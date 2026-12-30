import { sanitizeInventorySlotShared } from '../../shared/protocol';
import { ALL_RECIPES, MINING_CONFIG, SOUL_BOSS_DEFS, getItemDef, getSkillDef } from '../data/registry';
import { PlayerState } from '../types/entity';
import {
  ChestEntity,
  CookedDishData,
  EquipSlotKey,
  EquipmentLoadout,
  InventorySlot,
  PlayerPouchesState,
  PouchKind,
  PouchTier,
  RecipeDef,
} from '../types/item';
import { computeHungerStatus, computeSkillBonuses, createInitialSkillsState } from './SurvivalSystem';

export const CHEST_SLOT_COUNT = 18;
export const EQUIP_SLOT_KEYS: EquipSlotKey[] = [
  'helmet',
  'chest',
  'legs',
  'offhand',
  'ring1',
  'ring2',
];

export function canEquipItemInSlot(itemId: string, slotKey: EquipSlotKey): boolean {
  const def = getItemDef(itemId);
  if (!def?.equipSlot) return false;
  if (def.equipSlot === slotKey) return true;
  const isRing =
    def.category === 'ring' || def.equipSlot === 'ring1' || def.equipSlot === 'ring2';
  return isRing && (slotKey === 'ring1' || slotKey === 'ring2');
}

export const POUCH_KINDS: PouchKind[] = ['ore', 'seed', 'fish', 'valuable'];
export const POUCH_TIER_CAPACITIES: Record<PouchTier, number> = {
  small: 5,
  medium: 8,
  large: 10,
};
export const POUCH_LABELS: Record<PouchKind, { name: string; accentHex: string; short: string }> = {
  ore: { name: '鉱石ポーチ', accentHex: '#f59e0b', short: '鉱石' },
  seed: { name: '種ポーチ', accentHex: '#22c55e', short: '種' },
  fish: { name: '魚ポーチ', accentHex: '#38bdf8', short: '魚' },
  valuable: { name: '貴重品ポーチ', accentHex: '#c084fc', short: '貴重品' },
};

export function createInitialPouches(tier: PouchTier = 'small'): PlayerPouchesState {
  const cap = POUCH_TIER_CAPACITIES[tier];
  return {
    ore: { kind: 'ore', tier, slots: Array.from({ length: cap }, () => null) },
    seed: { kind: 'seed', tier, slots: Array.from({ length: cap }, () => null) },
    fish: { kind: 'fish', tier, slots: Array.from({ length: cap }, () => null) },
    valuable: { kind: 'valuable', tier, slots: Array.from({ length: cap }, () => null) },
  };
}

export function normalizePouches(saved?: Partial<PlayerPouchesState> | null): PlayerPouchesState {
  const base = createInitialPouches('small');
  if (!saved || typeof saved !== 'object') return base;
  for (const kind of POUCH_KINDS) {
    const entry = saved[kind];
    if (!entry || typeof entry !== 'object') continue;
    const tier: PouchTier =
      entry.tier === 'large' ? 'large' : entry.tier === 'medium' ? 'medium' : 'small';
    const cap = POUCH_TIER_CAPACITIES[tier];
    const srcSlots = Array.isArray(entry.slots) ? entry.slots : [];
    const slots: (InventorySlot | null)[] = Array.from({ length: cap }, (_, i) => {
      const sanitized = sanitizeInventorySlotShared(srcSlots[i]);
      if (!sanitized) return null;
      return classifyItemToPouch(sanitized.itemId) === kind ? sanitized : null;
    });
    base[kind] = { kind, tier, slots };
  }
  return base;
}

export function classifyItemToPouch(itemId: string): PouchKind | null {
  const def = getItemDef(itemId);
  if (!def) return null;
  if (def.category === 'ore') return 'ore';
  if (def.category === 'seed') return 'seed';
  if (def.category === 'fish' || itemId === 'cave_fish') return 'fish';
  if (def.category === 'valuable' || def.category === 'currency') return 'valuable';
  return null;
}

export function addItemToPouches(
  pouches: PlayerPouchesState,
  itemId: string,
  count: number,
): number {
  const kind = classifyItemToPouch(itemId);
  if (!kind) return count;
  return addItemToSlots(pouches[kind].slots, itemId, count);
}

export function getPouchUpgradeCost(tier: PouchTier): {
  nextTier: PouchTier;
  nextSlots: number;
  ingredients: { itemId: string; count: number }[];
} | null {
  if (tier === 'small') {
    return {
      nextTier: 'medium',
      nextSlots: POUCH_TIER_CAPACITIES.medium,
      ingredients: [
        { itemId: 'copper_ingot', count: 4 },
        { itemId: 'slime_gel', count: 6 },
      ],
    };
  }
  if (tier === 'medium') {
    return {
      nextTier: 'large',
      nextSlots: POUCH_TIER_CAPACITIES.large,
      ingredients: [
        { itemId: 'iron_ingot', count: 6 },
        { itemId: 'ranch_wool', count: 4 },
      ],
    };
  }
  return null;
}

export function upgradePouchTier(
  pouches: PlayerPouchesState,
  kind: PouchKind,
  player: PlayerState,
  nearbyChests: ChestEntity[],
): { ok: boolean; reason?: string; nextTier?: PouchTier } {
  const pouch = pouches[kind];
  const cost = getPouchUpgradeCost(pouch.tier);
  if (!cost) {
    return { ok: false, reason: 'すでに最大サイズ（大・10枠）です' };
  }
  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  for (const ing of cost.ingredients) {
    if ((counts.get(ing.itemId) ?? 0) < ing.count) {
      const name = getItemDef(ing.itemId)?.name ?? ing.itemId;
      return { ok: false, reason: `${name} ×${ing.count} が必要です` };
    }
  }
  for (const ing of cost.ingredients) {
    consumeItemAcrossSources(ing.itemId, ing.count, player.hotbar, player.inventory, nearbyChests, pouches);
  }
  pouch.tier = cost.nextTier;
  while (pouch.slots.length < cost.nextSlots) {
    pouch.slots.push(null);
  }
  return { ok: true, nextTier: cost.nextTier };
}

export function storeMatchingItemsToPouches(
  player: PlayerState,
  pouches: PlayerPouchesState,
): number {
  let movedStacks = 0;
  for (let i = 0; i < player.inventory.length; i++) {
    const slot = player.inventory[i];
    if (!slot) continue;
    const kind = classifyItemToPouch(slot.itemId);
    if (!kind) continue;
    const rem = transferSlotToSlots(pouches[kind].slots, slot);
    if (rem < slot.count) {
      movedStacks += 1;
      if (rem <= 0) {
        player.inventory[i] = null;
      } else {
        slot.count = rem;
      }
    }
  }
  return movedStacks;
}

export function createInventorySlot(itemId: string, count = 1): InventorySlot {
  const def = getItemDef(itemId);
  const slot: InventorySlot = { itemId, count };
  if (def?.maxDurability) {
    slot.maxDurability = def.maxDurability;
    slot.durability = def.maxDurability;
  }
  return slot;
}

export function createChestEntity(tx: number, ty: number, label = '木製チェスト'): ChestEntity {
  return {
    id: `chest_${tx}_${ty}`,
    tx,
    ty,
    label,
    slots: Array.from({ length: CHEST_SLOT_COUNT }, () => null),
  };
}

/**
 * Adds items into an array of slots (stacking first, then filling empty slots).
 * Returns remaining count that did not fit (0 = all added).
 */
export function addItemToSlots(
  slots: (InventorySlot | null)[],
  itemId: string,
  count: number,
): number {
  const def = getItemDef(itemId);
  if (!def || count <= 0) return count;
  let remaining = count;

  // Stack onto matching non-full slots (only if stackable > 1 and not distinct cooked meal)
  if (def.maxStack > 1) {
    for (const slot of slots) {
      if (slot && slot.itemId === itemId && !slot.cookedData && slot.count < def.maxStack) {
        const add = Math.min(remaining, def.maxStack - slot.count);
        slot.count += add;
        remaining -= add;
        if (remaining <= 0) return 0;
      }
    }
  }

  // Fill empty slots
  for (let i = 0; i < slots.length; i++) {
    if (!slots[i]) {
      const add = Math.min(remaining, def.maxStack);
      slots[i] = createInventorySlot(itemId, add);
      remaining -= add;
      if (remaining <= 0) return 0;
    }
  }

  return remaining;
}

export function addItemToPlayerDetailed(
  player: PlayerState,
  itemId: string,
  count: number,
): { added: number; remaining: number } {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount <= 0) return { added: 0, remaining: 0 };
  let rem = addItemToSlots(player.hotbar, itemId, safeCount);
  if (rem > 0) {
    rem = addItemToSlots(player.inventory, itemId, rem);
  }
  return { added: safeCount - rem, remaining: rem };
}

export function addItemToPlayerRemaining(
  player: PlayerState,
  itemId: string,
  count: number,
): number {
  return addItemToPlayerDetailed(player, itemId, count).remaining;
}

export function addItemToPlayer(player: PlayerState, itemId: string, count: number): boolean {
  return addItemToPlayerDetailed(player, itemId, count).added > 0;
}

export function cookedBuffsEqual(
  a: CookedDishData['buffs'] | undefined,
  b: CookedDishData['buffs'] | undefined,
): boolean {
  return (
    (a?.damagePct ?? 0) === (b?.damagePct ?? 0) &&
    (a?.miningPct ?? 0) === (b?.miningPct ?? 0) &&
    (a?.armorFlat ?? 0) === (b?.armorFlat ?? 0) &&
    (a?.moveSpeedPct ?? 0) === (b?.moveSpeedPct ?? 0) &&
    (a?.critPct ?? 0) === (b?.critPct ?? 0) &&
    (a?.hpRegenPerSec ?? 0) === (b?.hpRegenPerSec ?? 0) &&
    (a?.durationSec ?? 0) === (b?.durationSec ?? 0)
  );
}

export function cookedDishDataEqual(a: CookedDishData, b: CookedDishData): boolean {
  return (
    a.pairKey === b.pairKey &&
    a.quality === b.quality &&
    a.dualGoldenBonus === b.dualGoldenBonus &&
    a.hungerRestore === b.hungerRestore &&
    a.hpRestore === b.hpRestore &&
    a.permanentMaxHpBonus === b.permanentMaxHpBonus &&
    cookedBuffsEqual(a.buffs, b.buffs)
  );
}

export function addCookedDishToSlots(
  slots: (InventorySlot | null)[],
  dish: CookedDishData,
  count: number,
): number {
  const def = getItemDef('cooked_meal');
  const maxStack = def?.maxStack ?? 99;
  let remaining = count;

  for (const slot of slots) {
    if (
      slot &&
      slot.itemId === 'cooked_meal' &&
      slot.cookedData &&
      cookedDishDataEqual(slot.cookedData, dish) &&
      slot.count < maxStack
    ) {
      const add = Math.min(remaining, maxStack - slot.count);
      slot.count += add;
      remaining -= add;
      if (remaining <= 0) return 0;
    }
  }

  for (let i = 0; i < slots.length; i++) {
    if (!slots[i]) {
      const add = Math.min(remaining, maxStack);
      slots[i] = {
        itemId: 'cooked_meal',
        count: add,
        cookedData: {
          ...dish,
          ingredientIds: [...dish.ingredientIds] as [string, string],
          permanentHpSourceIds: [...dish.permanentHpSourceIds],
          buffs: { ...dish.buffs },
        },
      };
      remaining -= add;
      if (remaining <= 0) return 0;
    }
  }

  return remaining;
}

export function addCookedDishToPlayerDetailed(
  player: PlayerState,
  dish: CookedDishData,
  count: number,
): { added: number; remaining: number } {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount <= 0) return { added: 0, remaining: 0 };
  let rem = addCookedDishToSlots(player.hotbar, dish, safeCount);
  if (rem > 0) {
    rem = addCookedDishToSlots(player.inventory, dish, rem);
  }
  return { added: safeCount - rem, remaining: rem };
}

export function addCookedDishToPlayerRemaining(
  player: PlayerState,
  dish: CookedDishData,
  count: number,
): number {
  return addCookedDishToPlayerDetailed(player, dish, count).remaining;
}

/**
 * Checks whether two inventory slots can safely be merged into one stack
 * without losing distinct cookedData or durability/reinforcement metadata.
 */
export function canMergeSlots(a: InventorySlot, b: InventorySlot): boolean {
  if (a.itemId !== b.itemId) return false;
  const def = getItemDef(a.itemId);
  if (!def || def.maxStack <= 1) return false;
  if (a.durability !== undefined || b.durability !== undefined) return false;
  if (a.reinforced || b.reinforced) return false;
  if (a.cookedData || b.cookedData) {
    if (!a.cookedData || !b.cookedData) return false;
    return cookedDishDataEqual(a.cookedData, b.cookedData);
  }
  return true;
}

/**
 * Transfers an InventorySlot into a destination slot array while preserving
 * cookedData, durability, maxDurability, and reinforced state.
 * Returns remaining count that did not fit (0 = completely moved).
 */
export function transferSlotToSlots(
  destSlots: (InventorySlot | null)[],
  source: InventorySlot,
): number {
  if (source.count <= 0) return 0;
  if (source.cookedData) {
    return addCookedDishToSlots(destSlots, source.cookedData, source.count);
  }
  const def = getItemDef(source.itemId);
  if (
    !def ||
    def.maxStack <= 1 ||
    source.durability !== undefined ||
    source.reinforced
  ) {
    const emptyIdx = destSlots.findIndex((s) => s === null);
    if (emptyIdx === -1) return source.count;
    destSlots[emptyIdx] = { ...source };
    return 0;
  }
  return addItemToSlots(destSlots, source.itemId, source.count);
}

/**
 * Exact Section 5.4 nearby chest auto-reference rule:
 * Euclidean distance <= 10.0 tiles (wall-penetrating), sorted nearest-first,
 * capped at max 20 eligible chests (unlocked; empty chests still count toward the 20 cap).
 */
export function findNearbyEligibleChests(
  originX: number,
  originY: number,
  chests: ChestEntity[],
  maxRadius = MINING_CONFIG.chestCraftRadius,
  maxCount = MINING_CONFIG.chestCraftMaxCount,
): ChestEntity[] {
  const eligible: { chest: ChestEntity; dist: number }[] = [];
  for (const chest of chests) {
    if (chest.locked) continue;
    const dist = Math.hypot(chest.tx - originX, chest.ty - originY);
    if (dist <= maxRadius + 1e-9) {
      eligible.push({ chest, dist });
    }
  }
  eligible.sort((a, b) => a.dist - b.dist);
  return eligible.slice(0, maxCount).map((e) => e.chest);
}

function isGenericMaterialSlot(slot: InventorySlot): boolean {
  if (slot.cookedData) return false;
  if (slot.reinforced === true) return false;
  if (
    typeof slot.durability === 'number' &&
    typeof slot.maxDurability === 'number' &&
    slot.durability < slot.maxDurability
  ) {
    return false;
  }
  return true;
}

export function countAvailableMaterials(
  hotbar: (InventorySlot | null)[],
  inventory: (InventorySlot | null)[],
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): Map<string, number> {
  const counts = new Map<string, number>();
  const addFrom = (slots: (InventorySlot | null)[]) => {
    for (const s of slots) {
      if (!s || !isGenericMaterialSlot(s)) continue;
      counts.set(s.itemId, (counts.get(s.itemId) ?? 0) + s.count);
    }
  };
  addFrom(hotbar);
  addFrom(inventory);
  if (pouches) {
    for (const kind of POUCH_KINDS) {
      addFrom(pouches[kind].slots);
    }
  }
  for (const c of nearbyChests) {
    addFrom(c.slots);
  }
  return counts;
}

export function consumeItemAcrossSources(
  itemId: string,
  amount: number,
  hotbar: (InventorySlot | null)[],
  inventory: (InventorySlot | null)[],
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): boolean {
  const total = countAvailableMaterials(hotbar, inventory, nearbyChests, pouches).get(itemId) ?? 0;
  if (total < amount) return false;

  let remaining = amount;
  const pullFrom = (slots: (InventorySlot | null)[]) => {
    for (let i = 0; i < slots.length && remaining > 0; i++) {
      const s = slots[i];
      if (!s || s.itemId !== itemId || !isGenericMaterialSlot(s)) continue;
      const take = Math.min(remaining, s.count);
      s.count -= take;
      remaining -= take;
      if (s.count <= 0) slots[i] = null;
    }
  };

  // Pull from pouches -> main inventory -> hotbar -> nearest chests in order
  if (pouches) {
    for (const kind of POUCH_KINDS) {
      if (remaining <= 0) break;
      pullFrom(pouches[kind].slots);
    }
  }
  if (remaining > 0) pullFrom(inventory);
  if (remaining > 0) pullFrom(hotbar);
  for (const chest of nearbyChests) {
    if (remaining <= 0) break;
    pullFrom(chest.slots);
  }
  return remaining === 0;
}

export const ARC1_BOSS_CORE_IDS = ['core_slime', 'core_worm', 'core_mage'] as const;
const ARC1_BOSS_CORE_SET = new Set<string>(ARC1_BOSS_CORE_IDS);

export function isValidArc1BossCoreId(itemId: string): boolean {
  return ARC1_BOSS_CORE_SET.has(itemId);
}

/**
 * Checks whether `recipe` can legally be crafted at the currently open station kind & tier.
 */
export function isRecipeAllowedAtStation(
  recipe: RecipeDef,
  stationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce',
  stationTier: number,
): boolean {
  if (stationKind === 'furnace') {
    return recipe.station === 'furnace';
  }
  if (stationKind === 'workbench') {
    return recipe.station === 'hand' || (recipe.station === 'workbench' && recipe.minTier <= stationTier);
  }
  return recipe.station === 'hand';
}

/**
 * Returns recipes available at a given station. Higher-tier workbenches include all lower tiers.
 */
export function getAvailableRecipes(
  stationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce',
  stationTier: number,
): RecipeDef[] {
  return ALL_RECIPES.filter((r) => isRecipeAllowedAtStation(r, stationKind, stationTier));
}

export function canCraftRecipe(
  recipe: RecipeDef,
  available: Map<string, number>,
): boolean {
  for (const ing of recipe.ingredients) {
    if ((available.get(ing.itemId) ?? 0) < ing.count) {
      return false;
    }
  }
  return true;
}

function cloneSlot(slot: InventorySlot): InventorySlot {
  if (!slot.cookedData) return { ...slot };
  return {
    ...slot,
    cookedData: {
      ...slot.cookedData,
      ingredientIds: [slot.cookedData.ingredientIds[0], slot.cookedData.ingredientIds[1]],
      permanentHpSourceIds: [...slot.cookedData.permanentHpSourceIds],
      buffs: { ...slot.cookedData.buffs },
    },
  };
}

function cloneSlots(slots: (InventorySlot | null)[]): (InventorySlot | null)[] {
  return slots.map((s) => (s ? cloneSlot(s) : null));
}

export function craftRecipe(
  recipe: RecipeDef,
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): { ok: boolean; reason?: string } {
  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  if (!canCraftRecipe(recipe, counts)) {
    return { ok: false, reason: '素材が不足しています' };
  }

  // Snapshot slots so crafting is strictly atomic if output cannot fully fit
  const prevHotbar = cloneSlots(player.hotbar);
  const prevInventory = cloneSlots(player.inventory);
  const prevChests = nearbyChests.map((c) => cloneSlots(c.slots));
  const prevPouches = pouches
    ? POUCH_KINDS.map((k) => ({ kind: k, slots: cloneSlots(pouches[k].slots) }))
    : null;

  for (const ing of recipe.ingredients) {
    consumeItemAcrossSources(
      ing.itemId,
      ing.count,
      player.hotbar,
      player.inventory,
      nearbyChests,
      pouches,
    );
  }

  let rem = addItemToSlots(player.hotbar, recipe.outputItemId, recipe.outputCount);
  if (rem > 0) {
    rem = addItemToSlots(player.inventory, recipe.outputItemId, rem);
  }
  if (rem > 0 && pouches) {
    rem = addItemToPouches(pouches, recipe.outputItemId, rem);
  }
  if (rem > 0) {
    // Restore exact pre-craft state — zero material loss!
    for (let i = 0; i < prevHotbar.length; i++) player.hotbar[i] = prevHotbar[i];
    for (let i = 0; i < prevInventory.length; i++) player.inventory[i] = prevInventory[i];
    for (let cIdx = 0; cIdx < nearbyChests.length; cIdx++) {
      const target = nearbyChests[cIdx].slots;
      const snap = prevChests[cIdx];
      for (let i = 0; i < snap.length; i++) target[i] = snap[i];
    }
    if (pouches && prevPouches) {
      for (const entry of prevPouches) {
        for (let i = 0; i < entry.slots.length; i++) {
          pouches[entry.kind].slots[i] = entry.slots[i];
        }
      }
    }
    return { ok: false, reason: 'インベントリに空きがありません' };
  }
  return { ok: true };
}

const MAX_BATCH_CRAFT = 999;

export function isIngotRecipe(recipe: RecipeDef): boolean {
  return recipe.station === 'furnace' && recipe.outputItemId.endsWith('_ingot');
}

export function getMaxCraftableCount(
  recipe: RecipeDef,
  available: Map<string, number>,
): number {
  if (recipe.ingredients.length === 0) return 0;
  let maxTimes = MAX_BATCH_CRAFT;
  for (const ing of recipe.ingredients) {
    if (ing.count <= 0) continue;
    const have = available.get(ing.itemId) ?? 0;
    const possible = Math.floor(have / ing.count);
    if (possible < maxTimes) maxTimes = possible;
    if (maxTimes <= 0) return 0;
  }
  return maxTimes;
}

function computeDirectOutputCapacity(
  itemId: string,
  hotbar: (InventorySlot | null)[],
  inventory: (InventorySlot | null)[],
  pouches?: PlayerPouchesState,
): number {
  const def = getItemDef(itemId);
  const maxStack = def?.maxStack ?? 99;
  const canMergeStack = maxStack > 1 && !def?.maxDurability;
  let room = 0;
  const countInSlots = (slots: (InventorySlot | null)[]) => {
    for (let i = 0; i < slots.length; i++) {
      const s = slots[i];
      if (!s) {
        room += maxStack;
      } else if (
        canMergeStack &&
        s.itemId === itemId &&
        !s.cookedData &&
        !s.reinforced &&
        s.durability === undefined &&
        s.count < maxStack
      ) {
        room += maxStack - s.count;
      }
    }
  };
  countInSlots(hotbar);
  countInSlots(inventory);
  if (pouches) {
    const pouchKind = classifyItemToPouch(itemId);
    if (pouchKind) {
      countInSlots(pouches[pouchKind].slots);
    }
  }
  return room;
}

export function craftRecipeBatch(
  recipe: RecipeDef,
  requestedCount: number,
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): { ok: boolean; craftedTimes: number; outputTotal: number; reason?: string } {
  const outputDef = getItemDef(recipe.outputItemId);
  if (!outputDef) {
    return { ok: false, craftedTimes: 0, outputTotal: 0, reason: '製作できないアイテムです' };
  }
  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  const maxPossible = getMaxCraftableCount(recipe, counts);
  if (maxPossible <= 0) {
    return { ok: false, craftedTimes: 0, outputTotal: 0, reason: '素材が不足しています' };
  }

  const targetCount = Math.min(
    maxPossible,
    Math.max(1, Math.min(MAX_BATCH_CRAFT, Math.floor(requestedCount))),
  );

  const executeCraftInPlace = (times: number): number => {
    for (const ing of recipe.ingredients) {
      consumeItemAcrossSources(
        ing.itemId,
        ing.count * times,
        player.hotbar,
        player.inventory,
        nearbyChests,
        pouches,
      );
    }
    const totalOut = recipe.outputCount * times;
    let rem = addItemToSlots(player.hotbar, recipe.outputItemId, totalOut);
    if (rem > 0) {
      rem = addItemToSlots(player.inventory, recipe.outputItemId, rem);
    }
    if (rem > 0 && pouches) {
      rem = addItemToPouches(pouches, recipe.outputItemId, rem);
    }
    return rem;
  };

  // Fast path: if current slots already fit the full output without needing freed ingredient slots,
  // apply directly with zero array/slot cloning.
  const directRoom = computeDirectOutputCapacity(
    recipe.outputItemId,
    player.hotbar,
    player.inventory,
    pouches,
  );
  if (directRoom >= recipe.outputCount * targetCount) {
    const canBypassSnapshot = outputDef.maxStack > 1 && !outputDef.maxDurability;
    if (canBypassSnapshot) {
      const rem = executeCraftInPlace(targetCount);
      if (rem === 0) {
        return {
          ok: true,
          craftedTimes: targetCount,
          outputTotal: recipe.outputCount * targetCount,
        };
      }
    }
  }

  // Fallback path when inventory is near capacity and freed ingredient slots may unlock extra room.
  // Take ONE baseline snapshot and reuse it across binary search iterations (no double-cloning).
  const baseHotbar = cloneSlots(player.hotbar);
  const baseInventory = cloneSlots(player.inventory);
  const baseChests = nearbyChests.map((c) => cloneSlots(c.slots));
  const basePouches = pouches
    ? POUCH_KINDS.map((k) => ({ kind: k, slots: cloneSlots(pouches[k].slots) }))
    : null;

  const restoreFromBase = () => {
    for (let i = 0; i < baseHotbar.length; i++) {
      player.hotbar[i] = baseHotbar[i] ? cloneSlot(baseHotbar[i]!) : null;
    }
    for (let i = 0; i < baseInventory.length; i++) {
      player.inventory[i] = baseInventory[i] ? cloneSlot(baseInventory[i]!) : null;
    }
    for (let cIdx = 0; cIdx < nearbyChests.length; cIdx++) {
      const target = nearbyChests[cIdx].slots;
      const snap = baseChests[cIdx];
      for (let i = 0; i < snap.length; i++) {
        target[i] = snap[i] ? cloneSlot(snap[i]!) : null;
      }
    }
    if (pouches && basePouches) {
      for (const entry of basePouches) {
        for (let i = 0; i < entry.slots.length; i++) {
          pouches[entry.kind].slots[i] = entry.slots[i] ? cloneSlot(entry.slots[i]!) : null;
        }
      }
    }
  };

  if (executeCraftInPlace(targetCount) === 0) {
    return {
      ok: true,
      craftedTimes: targetCount,
      outputTotal: recipe.outputCount * targetCount,
    };
  }
  restoreFromBase();

  // Binary search the maximum batch that fits into available + freed slots
  let lo = 1;
  let hi = targetCount - 1;
  let best = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const ok = executeCraftInPlace(mid) === 0;
    restoreFromBase();
    if (ok) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (best > 0 && executeCraftInPlace(best) === 0) {
    return {
      ok: true,
      craftedTimes: best,
      outputTotal: recipe.outputCount * best,
    };
  }
  restoreFromBase();

  return { ok: false, craftedTimes: 0, outputTotal: 0, reason: 'インベントリに空きがありません' };
}

export function craftAllIngotsFromInventory(
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): {
  ok: boolean;
  totalIngots: number;
  craftedByItem: { itemId: string; count: number }[];
  reason?: string;
} {
  const ingotRecipes = ALL_RECIPES.filter(isIngotRecipe);
  const craftedByItem: { itemId: string; count: number }[] = [];
  let totalIngots = 0;
  let hadCraftableOre = false;
  let lastReason: string | undefined;

  for (const recipe of ingotRecipes) {
    const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
    const maxTimes = getMaxCraftableCount(recipe, counts);
    if (maxTimes <= 0) continue;
    hadCraftableOre = true;
    const res = craftRecipeBatch(recipe, maxTimes, player, nearbyChests, pouches);
    if (res.ok && res.outputTotal > 0) {
      totalIngots += res.outputTotal;
      craftedByItem.push({ itemId: recipe.outputItemId, count: res.outputTotal });
    } else if (res.reason) {
      lastReason = res.reason;
    }
  }

  if (totalIngots > 0) {
    return { ok: true, totalIngots, craftedByItem };
  }
  return {
    ok: false,
    totalIngots: 0,
    craftedByItem: [],
    reason: hadCraftableOre
      ? (lastReason ?? 'インベントリに空きがありません')
      : '精錬できる鉱石がインベントリにありません',
  };
}

/**
 * Exact Section 5.2 Reinforcement rule:
 * Consumes base material -> +15% stats (excluding attack speed), durability -> 200% (auto-repairs).
 */
export function reinforceEquipmentSlot(
  slot: InventorySlot,
  player: PlayerState,
  nearbyChests: ChestEntity[],
  pouches?: PlayerPouchesState,
): { ok: boolean; reason?: string } {
  const def = getItemDef(slot.itemId);
  if (!def || !def.maxDurability || !def.reinforceMaterialId || !def.reinforceCost) {
    return { ok: false, reason: 'このアイテムは補強できません' };
  }

  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests, pouches);
  const need = def.reinforceCost;
  if ((counts.get(def.reinforceMaterialId) ?? 0) < need) {
    const matName = getItemDef(def.reinforceMaterialId)?.name ?? def.reinforceMaterialId;
    return { ok: false, reason: `${matName} ×${need} が必要です` };
  }

  consumeItemAcrossSources(
    def.reinforceMaterialId,
    need,
    player.hotbar,
    player.inventory,
    nearbyChests,
    pouches,
  );

  slot.maxDurability = def.maxDurability;
  slot.durability = Math.round(def.maxDurability * MINING_CONFIG.reinforceDurabilityMultiplier);
  slot.reinforced = true;
  return { ok: true };
}

/**
 * Consumes durability on an equipment/tool slot.
 * Exact Section 5.2 rule: once durability drops to <= 100% (maxDurability), reinforcement expires.
 */
export function consumeSlotDurability(slot: InventorySlot | null, amount = 1): void {
  if (!slot || slot.durability === undefined || slot.maxDurability === undefined) return;
  slot.durability = Math.max(0, slot.durability - amount);
  if (slot.reinforced && slot.durability <= slot.maxDurability) {
    slot.reinforced = false;
  }
}

export function getActiveLoadout(player: PlayerState): EquipmentLoadout {
  return player.loadouts[player.activeLoadoutIndex] ?? player.loadouts[0];
}

export interface ComputedPlayerStats {
  armor: number;
  maxHp: number;
  miningFlatBonus: number;
  miningPercentBonus: number;
  blockReduction: number;
  hasShield: boolean;
  weaponDamage: number;
  critChance: number;
  moveSpeedMultiplier: number;
  hpRegenPerSec: number;
  wellFedThreshold: number;
  hungerDamagePct: number;
  hungerStrideBonus: number;
}

export function computePlayerStats(
  player: PlayerState,
  activeSoulIds: string[] = [],
): ComputedPlayerStats {
  const loadout = getActiveLoadout(player);
  const reinforceMult = 1 + MINING_CONFIG.reinforceStatBonus;
  const skillBonuses = computeSkillBonuses(player.skills ?? createInitialSkillsState());
  const food = player.activeFoodBuff?.buffs;

  // Aggregate active Toggleable Boss Souls (Arc 2-5), boosted by Summoning passive
  const summonMult = 1 + skillBonuses.summonBonusPct;
  let soulArmorFlat = 0;
  let soulMaxHp = 0;
  let soulDamagePct = 0;
  let soulMiningPct = 0;
  let soulMoveSpeedPct = 0;
  let soulCritPct = 0;
  let soulHpRegen = 0;
  for (const soulId of activeSoulIds) {
    const boss = SOUL_BOSS_DEFS.get(soulId);
    const b = boss?.soulBuffs;
    if (!b) continue;
    if (b.armorFlat) soulArmorFlat += Math.round(b.armorFlat * summonMult);
    if (b.maxHpBonus) soulMaxHp += Math.round(b.maxHpBonus * summonMult);
    if (b.damagePct) soulDamagePct += b.damagePct * summonMult;
    if (b.miningPct) soulMiningPct += b.miningPct * summonMult;
    if (b.moveSpeedPct) soulMoveSpeedPct += b.moveSpeedPct * summonMult;
    if (b.critPct) soulCritPct += b.critPct * summonMult;
    if (b.hpRegenPerSec) soulHpRegen += b.hpRegenPerSec * summonMult;
  }

  let armor = skillBonuses.armorFlat + (food?.armorFlat ?? 0) + soulArmorFlat;
  let maxHpBonus = skillBonuses.maxHpFlat + (player.permanentMaxHpBonus ?? 0) + soulMaxHp;
  // Include talent-derived miningFlat without double-counting miningLevel (which MiningSystem adds separately)
  const miningLevelPassive = (player.skills?.mining?.level ?? 0) * getSkillDef('mining').passivePerLevel;
  let miningFlatBonus = Math.max(0, Math.round(skillBonuses.miningFlat - miningLevelPassive));
  let blockReduction = 0;
  let hasShield = false;

  for (const key of EQUIP_SLOT_KEYS) {
    const slot = loadout[key];
    if (!slot) continue;
    const def = getItemDef(slot.itemId);
    if (!def) continue;
    const isBroken = slot.durability !== undefined && slot.durability <= 0;
    if (isBroken) continue;

    const mult = slot.reinforced ? reinforceMult : 1;
    if (def.armor) armor += def.armor * mult;
    if (def.maxHpBonus) maxHpBonus += def.maxHpBonus * mult;
    if (def.miningFlatBonus) miningFlatBonus += Math.round(def.miningFlatBonus * mult);
    if (def.blockReduction) {
      hasShield = true;
      blockReduction = Math.max(
        blockReduction,
        Math.min(0.9, def.blockReduction * mult + skillBonuses.blockBonusPct),
      );
    }
  }

  armor = Math.round(armor * (1 + skillBonuses.armorPct));

  // Selected hotbar weapon/tool attack power (broken weapons degrade to bare hands)
  const held = player.hotbar[player.selectedHotbarIndex];
  const heldBroken = Boolean(held && held.durability !== undefined && held.durability <= 0);
  const heldDef = held && !heldBroken ? getItemDef(held.itemId) : undefined;
  const heldMult = held && !heldBroken && held.reinforced ? reinforceMult : 1;
  const baseWeaponDamage = heldDef?.attackDamage
    ? Math.round(heldDef.attackDamage * heldMult)
    : 6;

  const weaponDamageType: 'melee' | 'ranged' | 'magic' =
    heldDef?.damageType ??
    (heldDef?.isRanged
      ? heldDef.id.includes('staff') || heldDef.id.includes('wand') || heldDef.id.includes('arcane')
        ? 'magic'
        : 'ranged'
      : 'melee');
  const styleDamagePct =
    weaponDamageType === 'magic'
      ? skillBonuses.magicDamagePct
      : weaponDamageType === 'ranged'
        ? skillBonuses.rangedDamagePct
        : skillBonuses.meleeDamagePct;
  const totalDamagePct =
    styleDamagePct + skillBonuses.allDamagePct + (food?.damagePct ?? 0) + soulDamagePct;
  const critChance = Math.min(
    0.85,
    (heldDef?.critChance ? heldDef.critChance * heldMult : 0.05) +
      skillBonuses.critChance +
      (food?.critPct ?? 0) +
      soulCritPct,
  );

  // Exact Section 5.3 Hunger Well-Fed (+5%) / Starving (up to -25%) modifiers
  const hungerStatus = computeHungerStatus(player.hunger, skillBonuses.wellFedThresholdReduction);

  const baseMaxHp = Math.round(100 + maxHpBonus);
  return {
    armor,
    maxHp: Math.round(baseMaxHp * hungerStatus.maxHpMultiplier),
    miningFlatBonus,
    miningPercentBonus: skillBonuses.miningDamagePct + (food?.miningPct ?? 0) + soulMiningPct,
    blockReduction,
    hasShield,
    weaponDamage: Math.round(baseWeaponDamage * (1 + totalDamagePct) * hungerStatus.damageMultiplier),
    critChance,
    moveSpeedMultiplier:
      1 + skillBonuses.moveSpeedPct + (food?.moveSpeedPct ?? 0) + soulMoveSpeedPct,
    hpRegenPerSec: skillBonuses.hpRegenPerSec + (food?.hpRegenPerSec ?? 0) + soulHpRegen,
    wellFedThreshold: hungerStatus.wellFedThreshold,
    hungerDamagePct: hungerStatus.deltaPct,
    hungerStrideBonus: skillBonuses.hungerStrideBonus,
  };
}

const CATEGORY_SORT_RANK: Record<string, number> = {
  tool: 0,
  weapon: 1,
  shield: 2,
  armor: 3,
  ring: 4,
  light: 5,
  bridge: 6,
  block: 7,
  ore: 8,
  material: 9,
  consumable: 10,
  cooked_food: 11,
  ingredient: 12,
  fish: 13,
  seed: 14,
  chest: 15,
  station: 16,
  automation: 17,
  ranch: 18,
  bomb: 19,
  valuable: 20,
  currency: 21,
  boss_core: 22,
  pouch: 23,
};

function chestContainsMatchingItem(chest: ChestEntity, slot: InventorySlot): boolean {
  for (let i = 0; i < chest.slots.length; i++) {
    const existing = chest.slots[i];
    if (!existing || existing.itemId !== slot.itemId) continue;
    if (slot.cookedData || existing.cookedData) {
      if (slot.cookedData && existing.cookedData && cookedDishDataEqual(slot.cookedData, existing.cookedData)) {
        return true;
      }
      continue;
    }
    return true;
  }
  return false;
}

/**
 * Quick-stacks eligible stackable items from player.inventory (never hotbar)
 * into nearby chests that already contain the same item type.
 * Skips boss cores, ancient_coin, non-stackable items, durability gear, and reinforced items.
 */
export function quickStackToNearbyChests(
  player: PlayerState,
  nearbyChests: ChestEntity[],
): { slotsMoved: number; itemsMoved: number; chestsTouched: number } {
  if (nearbyChests.length === 0) {
    return { slotsMoved: 0, itemsMoved: 0, chestsTouched: 0 };
  }

  let slotsMoved = 0;
  let itemsMoved = 0;
  const touchedChestIds = new Set<string>();

  for (let i = 0; i < player.inventory.length; i++) {
    const slot = player.inventory[i];
    if (!slot || slot.count <= 0) continue;
    if (slot.itemId === 'ancient_coin') continue;
    const def = getItemDef(slot.itemId);
    if (!def || def.category === 'boss_core') continue;
    if (def.maxStack <= 1 || slot.durability !== undefined || slot.reinforced) continue;

    let remaining = slot.count;
    let movedFromSlot = 0;
    for (let c = 0; c < nearbyChests.length && remaining > 0; c++) {
      const chest = nearbyChests[c];
      if (!chestContainsMatchingItem(chest, slot)) continue;
      const before = remaining;
      slot.count = remaining;
      remaining = transferSlotToSlots(chest.slots, slot);
      const delta = before - remaining;
      if (delta > 0) {
        movedFromSlot += delta;
        touchedChestIds.add(chest.id);
      }
    }

    if (movedFromSlot > 0) {
      slotsMoved++;
      itemsMoved += movedFromSlot;
      if (remaining <= 0) {
        player.inventory[i] = null;
      } else {
        slot.count = remaining;
      }
    } else {
      slot.count = remaining;
    }
  }

  return {
    slotsMoved,
    itemsMoved,
    chestsTouched: touchedChestIds.size,
  };
}

/**
 * Merges mergeable stacks in-place (respecting maxStack & metadata equality)
 * and sorts slots deterministically by category rank, itemId, dish name,
 * reinforcement status, and descending count. Returns true if anything changed.
 */
export function sortInventorySlots(slots: (InventorySlot | null)[]): boolean {
  const len = slots.length;
  const snapshotKey = (s: InventorySlot | null): string => {
    if (!s) return '_';
    return `${s.itemId}|${s.count}|${s.durability ?? ''}|${s.reinforced ? 1 : 0}|${s.cookedData?.pairKey ?? ''}|${s.cookedData?.quality ?? ''}`;
  };
  const beforeKeys = slots.map(snapshotKey);

  // Pass 1: compact and merge mergeable stacks
  const merged: InventorySlot[] = [];
  for (let i = 0; i < len; i++) {
    const src = slots[i];
    if (!src || src.count <= 0) continue;
    const def = getItemDef(src.itemId);
    const maxStack = def?.maxStack ?? 999;
    let rem = src.count;

    if (maxStack > 1 && src.durability === undefined && !src.reinforced) {
      for (let j = 0; j < merged.length && rem > 0; j++) {
        const dst = merged[j];
        if (!canMergeSlots(dst, src) || dst.count >= maxStack) continue;
        const add = Math.min(rem, maxStack - dst.count);
        dst.count += add;
        rem -= add;
      }
    }

    while (rem > 0) {
      const chunk = Math.min(rem, Math.max(1, maxStack));
      const cloned = cloneSlot(src);
      cloned.count = chunk;
      merged.push(cloned);
      rem -= chunk;
    }
  }

  // Pass 2: deterministic sort
  merged.sort((a, b) => {
    const catA = CATEGORY_SORT_RANK[getItemDef(a.itemId)?.category ?? ''] ?? 99;
    const catB = CATEGORY_SORT_RANK[getItemDef(b.itemId)?.category ?? ''] ?? 99;
    if (catA !== catB) return catA - catB;
    const idCmp = a.itemId.localeCompare(b.itemId);
    if (idCmp !== 0) return idCmp;
    const dishA = a.cookedData?.dishName ?? '';
    const dishB = b.cookedData?.dishName ?? '';
    if (dishA !== dishB) return dishA.localeCompare(dishB);
    const reA = a.reinforced ? 0 : 1;
    const reB = b.reinforced ? 0 : 1;
    if (reA !== reB) return reA - reB;
    if (b.count !== a.count) return b.count - a.count;
    return (b.durability ?? 0) - (a.durability ?? 0);
  });

  // Pass 3: write back in-place, keeping original length
  let changed = false;
  for (let i = 0; i < len; i++) {
    const nextSlot = i < merged.length ? merged[i] : null;
    slots[i] = nextSlot;
    if (snapshotKey(nextSlot) !== beforeKeys[i]) {
      changed = true;
    }
  }
  return changed;
}

