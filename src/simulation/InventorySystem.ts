import { ALL_RECIPES, MINING_CONFIG, getItemDef } from '../data/registry';
import { PlayerState } from '../types/entity';
import {
  ChestEntity,
  CookedDishData,
  EquipSlotKey,
  EquipmentLoadout,
  InventorySlot,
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

export function addItemToPlayer(player: PlayerState, itemId: string, count: number): boolean {
  let rem = addItemToSlots(player.hotbar, itemId, count);
  if (rem > 0) {
    rem = addItemToSlots(player.inventory, itemId, rem);
  }
  return rem < count;
}

function addCookedDishToSlots(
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
      slot.cookedData.pairKey === dish.pairKey &&
      slot.cookedData.quality === dish.quality &&
      slot.cookedData.dualGoldenBonus === dish.dualGoldenBonus &&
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

export function addCookedDishToPlayer(
  player: PlayerState,
  dish: CookedDishData,
  count: number,
): boolean {
  let rem = addCookedDishToSlots(player.hotbar, dish, count);
  if (rem > 0) {
    rem = addCookedDishToSlots(player.inventory, dish, rem);
  }
  return rem < count;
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

export function countAvailableMaterials(
  hotbar: (InventorySlot | null)[],
  inventory: (InventorySlot | null)[],
  nearbyChests: ChestEntity[],
): Map<string, number> {
  const counts = new Map<string, number>();
  const addFrom = (slots: (InventorySlot | null)[]) => {
    for (const s of slots) {
      if (!s) continue;
      counts.set(s.itemId, (counts.get(s.itemId) ?? 0) + s.count);
    }
  };
  addFrom(hotbar);
  addFrom(inventory);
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
): boolean {
  const total = countAvailableMaterials(hotbar, inventory, nearbyChests).get(itemId) ?? 0;
  if (total < amount) return false;

  let remaining = amount;
  const pullFrom = (slots: (InventorySlot | null)[]) => {
    for (let i = 0; i < slots.length && remaining > 0; i++) {
      const s = slots[i];
      if (!s || s.itemId !== itemId) continue;
      const take = Math.min(remaining, s.count);
      s.count -= take;
      remaining -= take;
      if (s.count <= 0) slots[i] = null;
    }
  };

  // Pull from main inventory -> hotbar -> nearest chests in order
  pullFrom(inventory);
  if (remaining > 0) pullFrom(hotbar);
  for (const chest of nearbyChests) {
    if (remaining <= 0) break;
    pullFrom(chest.slots);
  }
  return remaining === 0;
}

/**
 * Returns recipes available at a given station. Higher-tier workbenches include all lower tiers.
 */
export function getAvailableRecipes(
  stationKind: 'hand' | 'workbench' | 'furnace' | 'reinforce',
  stationTier: number,
): RecipeDef[] {
  if (stationKind === 'furnace') {
    return ALL_RECIPES.filter((r) => r.station === 'furnace');
  }
  if (stationKind === 'workbench') {
    return ALL_RECIPES.filter(
      (r) => r.station === 'hand' || (r.station === 'workbench' && r.minTier <= stationTier),
    );
  }
  return ALL_RECIPES.filter((r) => r.station === 'hand');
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

export function craftRecipe(
  recipe: RecipeDef,
  player: PlayerState,
  nearbyChests: ChestEntity[],
): { ok: boolean; reason?: string } {
  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests);
  if (!canCraftRecipe(recipe, counts)) {
    return { ok: false, reason: '素材が不足しています' };
  }

  for (const ing of recipe.ingredients) {
    consumeItemAcrossSources(ing.itemId, ing.count, player.hotbar, player.inventory, nearbyChests);
  }

  const added = addItemToPlayer(player, recipe.outputItemId, recipe.outputCount);
  if (!added) {
    return { ok: false, reason: 'インベントリに空きがありません' };
  }
  return { ok: true };
}

/**
 * Exact Section 5.2 Reinforcement rule:
 * Consumes base material -> +15% stats (excluding attack speed), durability -> 200% (auto-repairs).
 */
export function reinforceEquipmentSlot(
  slot: InventorySlot,
  player: PlayerState,
  nearbyChests: ChestEntity[],
): { ok: boolean; reason?: string } {
  const def = getItemDef(slot.itemId);
  if (!def || !def.maxDurability || !def.reinforceMaterialId || !def.reinforceCost) {
    return { ok: false, reason: 'このアイテムは補強できません' };
  }

  const counts = countAvailableMaterials(player.hotbar, player.inventory, nearbyChests);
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

export function computePlayerStats(player: PlayerState): ComputedPlayerStats {
  const loadout = getActiveLoadout(player);
  const reinforceMult = 1 + MINING_CONFIG.reinforceStatBonus;
  const skillBonuses = computeSkillBonuses(player.skills ?? createInitialSkillsState());
  const food = player.activeFoodBuff?.buffs;

  let armor = skillBonuses.armorFlat + (food?.armorFlat ?? 0);
  let maxHpBonus = skillBonuses.maxHpFlat + (player.permanentMaxHpBonus ?? 0);
  let miningFlatBonus = 0;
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
    if (def.armor) armor += Math.round(def.armor * mult);
    if (def.maxHpBonus) maxHpBonus += Math.round(def.maxHpBonus * mult);
    if (def.miningFlatBonus) miningFlatBonus += Math.round(def.miningFlatBonus * mult);
    if (def.blockReduction) {
      hasShield = true;
      blockReduction = Math.min(0.9, def.blockReduction * mult + skillBonuses.blockBonusPct);
    }
  }

  armor = Math.round(armor * (1 + skillBonuses.armorPct));

  // Selected hotbar weapon/tool attack power
  const held = player.hotbar[player.selectedHotbarIndex];
  const heldDef = held ? getItemDef(held.itemId) : undefined;
  const heldMult = held?.reinforced ? reinforceMult : 1;
  const baseWeaponDamage = heldDef?.attackDamage
    ? Math.round(heldDef.attackDamage * heldMult)
    : 6;

  const styleDamagePct = heldDef?.isRanged
    ? skillBonuses.rangedDamagePct + skillBonuses.magicDamagePct
    : skillBonuses.meleeDamagePct;
  const totalDamagePct = styleDamagePct + skillBonuses.allDamagePct + (food?.damagePct ?? 0);
  const critChance = Math.min(
    0.85,
    (heldDef?.critChance ? heldDef.critChance * heldMult : 0.05) +
      skillBonuses.critChance +
      (food?.critPct ?? 0),
  );

  // Exact Section 5.3 Hunger Well-Fed (+5%) / Starving (up to -25%) modifiers
  const hungerStatus = computeHungerStatus(player.hunger, skillBonuses.wellFedThresholdReduction);

  const baseMaxHp = 100 + maxHpBonus;
  return {
    armor,
    maxHp: Math.round(baseMaxHp * hungerStatus.maxHpMultiplier),
    miningFlatBonus,
    miningPercentBonus: skillBonuses.miningDamagePct + (food?.miningPct ?? 0),
    blockReduction,
    hasShield,
    weaponDamage: Math.round(baseWeaponDamage * (1 + totalDamagePct) * hungerStatus.damageMultiplier),
    critChance,
    moveSpeedMultiplier: 1 + skillBonuses.moveSpeedPct + (food?.moveSpeedPct ?? 0),
    hpRegenPerSec: skillBonuses.hpRegenPerSec + (food?.hpRegenPerSec ?? 0),
    wellFedThreshold: hungerStatus.wellFedThreshold,
    hungerDamagePct: hungerStatus.deltaPct,
    hungerStrideBonus: skillBonuses.hungerStrideBonus,
  };
}
