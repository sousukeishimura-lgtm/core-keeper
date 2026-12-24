import { MINING_CONFIG, getItemDef } from '../src/data/registry';
import type { ActiveBossHud, EnemyInstance, EnemyPolicy } from '../src/types/entity';
import type {
  ChestEntity,
  CookedDishData,
  EquipSlotKey,
  EquipmentLoadout,
  FoodBuffSpec,
  FoodQuality,
  InventorySlot,
} from '../src/types/item';
import type { Direction } from '../src/types/world';
import type { PlayerAppearance } from './appearance';
import { ONLINE_PLAYER_MAX_HP } from './constants';

export type OnlineConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface RemotePlayerSnapshot {
  playerId: string;
  nickname: string;
  color: string;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  swinging: boolean;
  dashing: boolean;
  blocking?: boolean;
  dead?: boolean;
  appearance?: PlayerAppearance;
}

/** Lightweight marker for minimap, world map & offscreen edge indicators (includes players outside AOI) */
export interface AllyMapMarker {
  playerId: string;
  nickname: string;
  color: string;
  x: number;
  y: number;
  dead?: boolean;
}

export interface OnlinePlayerInventoryState {
  hotbar: (InventorySlot | null)[];
  inventory: (InventorySlot | null)[];
  loadouts: [EquipmentLoadout, EquipmentLoadout, EquipmentLoadout];
  activeLoadoutIndex: number;
  selectedHotbarIndex: number;
  tilesMined: number;
  blocksPlaced: number;
  permanentMaxHpBonus?: number;
  consumedPermanentHpIds?: string[];
}

export interface SelfPlayerSnapshot {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  lastProcessedSeq: number;
  blocking?: boolean;
  dead?: boolean;
  invuln?: boolean;
  armor?: number;
  hasShield?: boolean;
  blockReduction?: number;
  permanentMaxHpBonus?: number;
  teleportEpoch?: number;
  moveSpeedMult?: number;
}

export interface EnemySnapshot {
  uid: number;
  defId: string;
  name: string;
  isBoss: boolean;
  policy: EnemyPolicy;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  radius: number;
  state: EnemyInstance['state'];
  hitFlash: boolean;
  dyingTimer: number;
  telegraphX: number;
  telegraphY: number;
  telegraphRadius: number;
}

export interface ProjectileSnapshot {
  uid: number;
  fromPlayer: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  colorHex: string;
}

export interface DropSnapshot {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ChatMessageEntry {
  id: string;
  playerId: string;
  nickname: string;
  color: string;
  text: string;
  timestampMs: number;
  isSystem?: boolean;
}

export type CombatEventKind =
  | 'player_slash'
  | 'enemy_hit'
  | 'enemy_die'
  | 'player_hurt'
  | 'player_block'
  | 'boss_spawn'
  | 'pickup';

export interface CombatEventMessage {
  type: 'combat_event';
  kind: CombatEventKind;
  x: number;
  y: number;
  value?: number;
  isCrit?: boolean;
  actorId?: string;
  colorHex?: string;
  yaw?: number;
  label?: string;
  itemId?: string;
  count?: number;
}

export type ChestSlotContainer = 'chest' | 'inventory' | 'hotbar';

export interface ChestSwapEndpoint {
  container: ChestSlotContainer;
  index: number;
}

export type ChestActionMessage =
  | { type: 'chest_action'; action: 'rename'; chestId: string; label: string }
  | { type: 'chest_action'; action: 'deposit_all'; chestId: string }
  | {
      type: 'chest_action';
      action: 'quick_transfer';
      chestId: string;
      from: ChestSlotContainer;
      index: number;
    }
  | {
      type: 'chest_action';
      action: 'swap';
      chestId: string;
      a: ChestSwapEndpoint;
      b: ChestSwapEndpoint;
    };

export interface OnlineSlotRef {
  container: 'hotbar' | 'inventory' | 'equip';
  index?: number;
  slotKey?: EquipSlotKey;
}

export type ClientToServerMessage =
  | {
      type: 'auth';
      nickname?: string;
      token?: string;
    }
  | {
      type: 'input';
      seq: number;
      moveX: number;
      moveY: number;
      dt: number;
      facingX: number;
      facingY: number;
      dash?: boolean;
      teleportEpoch?: number;
    }
  | {
      type: 'mine';
      tx: number;
      ty: number;
      power?: number;
      bareHand?: boolean;
    }
  | {
      type: 'place';
      tx: number;
      ty: number;
      itemId: string;
      dir?: Direction;
    }
  | { type: 'select_hotbar'; index: number }
  | { type: 'switch_loadout'; index: number }
  | { type: 'swap_inv_slot'; a: OnlineSlotRef; b: OnlineSlotRef }
  | { type: 'quick_equip'; ref: OnlineSlotRef }
  | { type: 'craft_recipe'; recipeId: string; count?: number }
  | { type: 'craft_all_ingots' }
  | { type: 'reinforce_slot'; ref: OnlineSlotRef }
  | { type: 'socket_core'; coreItemId: string }
  | { type: 'chest_open'; chestId: string }
  | ChestActionMessage
  | { type: 'use_item'; container: 'hotbar' | 'inventory'; index: number }
  | { type: 'attack'; aimX: number; aimY: number; itemId?: string }
  | { type: 'block'; active: boolean }
  | { type: 'respawn' }
  | { type: 'chat'; text: string }
  | { type: 'warp_home' }
  | { type: 'warp_arena'; bossId: string }
  | { type: 'warp_ally'; targetPlayerId: string }
  | {
      type: 'ping';
      clientTime: number;
    };

export type ServerToClientMessage =
  | {
      type: 'welcome';
      playerId: string;
      nickname: string;
      token: string;
      seed: number;
      worldTick: number;
      x: number;
      y: number;
      hp: number;
      maxHp: number;
      color: string;
      onlineCount: number;
      dead?: boolean;
      teleportEpoch?: number;
      socketedCoreIds?: string[];
      greatBarrierUnlocked?: boolean;
      inventoryState?: OnlinePlayerInventoryState;
    }
  | {
      type: 'chunk_data';
      cx: number;
      cy: number;
      cellsBase64: string;
      dirs?: Array<{ tx: number; ty: number; dir: Direction }>;
    }
  | {
      type: 'chunk_unload';
      cx: number;
      cy: number;
    }
  | {
      type: 'tile_delta';
      tx: number;
      ty: number;
      cell: number;
      dir?: Direction;
      damaged?: boolean;
      destroyed?: boolean;
      resisted?: boolean;
      placed?: boolean;
      itemId?: string;
      actorId?: string;
      remainingHp?: number;
      maxHp?: number;
      drops?: { itemId: string; count: number }[];
      xpGained?: number;
    }
  | {
      type: 'state_snapshot';
      tick: number;
      self: SelfPlayerSnapshot;
      players: RemotePlayerSnapshot[];
      onlineCount: number;
      allies?: AllyMapMarker[];
      enemies?: EnemySnapshot[];
      projectiles?: ProjectileSnapshot[];
      drops?: DropSnapshot[];
      activeBoss?: ActiveBossHud | null;
    }
  | { type: 'world_meta_sync'; socketedCoreIds: string[]; greatBarrierUnlocked: boolean }
  | { type: 'chat_message'; entry: ChatMessageEntry }
  | { type: 'chest_sync'; chest: ChestEntity }
  | { type: 'chest_remove'; chestId: string }
  | { type: 'inventory_sync'; inventoryState: OnlinePlayerInventoryState }
  | {
      type: 'action_feedback';
      action: 'craft' | 'craft_all_ingots' | 'reinforce' | 'use_item';
      itemId?: string;
      label?: string;
      count?: number;
      craftedTimes?: number;
      summary?: string;
      hpHeal?: number;
      hungerGain?: number;
      permGained?: number;
      cookedData?: CookedDishData;
    }
  | CombatEventMessage
  | {
      type: 'player_left';
      playerId: string;
      onlineCount: number;
    }
  | {
      type: 'pong';
      clientTime: number;
      serverTime: number;
    }
  | {
      type: 'error';
      code: string;
      message: string;
    };

export function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // Strip control characters and collapse whitespace; safe plain text for React text bindings
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 20);
}

export function sanitizeChatText(raw: unknown, maxLen = 160): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, maxLen);
}

export function sanitizeChestLabel(raw: unknown): string {
  if (typeof raw !== 'string') return '木製チェスト';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 20) || '木製チェスト';
}

export const VALID_FOOD_QUALITIES = new Set<FoodQuality>(['normal', 'rare', 'epic']);

export function finiteOr(val: unknown, fallback: number, min?: number, max?: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  const low = min !== undefined ? Math.max(min, n) : n;
  return max !== undefined ? Math.min(max, low) : low;
}

export function sanitizeFoodBuffSpec(raw: unknown): FoodBuffSpec {
  if (!raw || typeof raw !== 'object') return {};
  const src = raw as Record<string, unknown>;
  const out: FoodBuffSpec = {};
  if (typeof src.damagePct === 'number' && Number.isFinite(src.damagePct)) {
    out.damagePct = Math.max(0, Math.min(2.0, src.damagePct));
  }
  if (typeof src.miningPct === 'number' && Number.isFinite(src.miningPct)) {
    out.miningPct = Math.max(0, Math.min(2.0, src.miningPct));
  }
  if (typeof src.armorFlat === 'number' && Number.isFinite(src.armorFlat)) {
    out.armorFlat = Math.max(0, Math.min(500, src.armorFlat));
  }
  if (typeof src.moveSpeedPct === 'number' && Number.isFinite(src.moveSpeedPct)) {
    out.moveSpeedPct = Math.max(0, Math.min(1.0, src.moveSpeedPct));
  }
  if (typeof src.critPct === 'number' && Number.isFinite(src.critPct)) {
    out.critPct = Math.max(0, Math.min(0.85, src.critPct));
  }
  if (typeof src.hpRegenPerSec === 'number' && Number.isFinite(src.hpRegenPerSec)) {
    out.hpRegenPerSec = Math.max(0, Math.min(100, src.hpRegenPerSec));
  }
  if (typeof src.durationSec === 'number' && Number.isFinite(src.durationSec)) {
    out.durationSec = Math.max(0, Math.min(7200, src.durationSec));
  }
  return out;
}

export function sanitizeStringArray(raw: unknown, maxItems = 64, maxLen = 64): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const entry of raw) {
    if (out.length >= maxItems) break;
    if (typeof entry === 'string' && entry.length > 0) {
      out.push(entry.slice(0, maxLen));
    }
  }
  return out;
}

export function sanitizeCookedDishData(raw: unknown): CookedDishData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.pairKey !== 'string' || obj.pairKey.length === 0) return null;
  if (typeof obj.dishName !== 'string' || obj.dishName.length === 0) return null;
  if (
    !Array.isArray(obj.ingredientIds) ||
    obj.ingredientIds.length !== 2 ||
    typeof obj.ingredientIds[0] !== 'string' ||
    typeof obj.ingredientIds[1] !== 'string' ||
    obj.ingredientIds[0].length === 0 ||
    obj.ingredientIds[1].length === 0
  ) {
    return null;
  }
  const quality: FoodQuality = VALID_FOOD_QUALITIES.has(obj.quality as FoodQuality)
    ? (obj.quality as FoodQuality)
    : 'normal';
  return {
    pairKey: obj.pairKey.slice(0, 128),
    ingredientIds: [obj.ingredientIds[0].slice(0, 64), obj.ingredientIds[1].slice(0, 64)],
    dishName: obj.dishName.slice(0, 64),
    quality,
    dualGoldenBonus: Boolean(obj.dualGoldenBonus),
    hungerRestore: finiteOr(obj.hungerRestore, 0, 0, 1000),
    hpRestore: finiteOr(obj.hpRestore, 0, 0, 10000),
    permanentMaxHpBonus: finiteOr(obj.permanentMaxHpBonus, 0, 0, 1000),
    permanentHpSourceIds: sanitizeStringArray(obj.permanentHpSourceIds, 16, 64),
    buffs: sanitizeFoodBuffSpec(obj.buffs),
  };
}

export interface OnlinePlayerCombatStats {
  maxHp: number;
  armor: number;
  hasShield: boolean;
  blockReduction: number;
  permanentMaxHpBonus: number;
}

const COMBAT_EQUIP_KEYS: readonly EquipSlotKey[] = [
  'helmet',
  'chest',
  'legs',
  'offhand',
  'ring1',
  'ring2',
];

export function sanitizeInventorySlotShared(raw: unknown): InventorySlot | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<InventorySlot>;
  if (
    typeof candidate.itemId !== 'string' ||
    candidate.itemId.length === 0 ||
    candidate.itemId.length > 64
  ) {
    return null;
  }
  const def = getItemDef(candidate.itemId);
  const sanitizedCooked =
    candidate.cookedData !== undefined ? sanitizeCookedDishData(candidate.cookedData) : null;
  if (!def && !sanitizedCooked) return null;
  const maxStack = def ? def.maxStack : 99;
  const count =
    typeof candidate.count === 'number' && Number.isFinite(candidate.count)
      ? Math.max(1, Math.min(maxStack, Math.floor(candidate.count)))
      : 1;
  const slot: InventorySlot = { itemId: def ? def.id : candidate.itemId, count };
  if (def && typeof def.maxDurability === 'number' && def.maxDurability > 0) {
    slot.maxDurability = def.maxDurability;
    const reinforced = candidate.reinforced === true;
    const cap = reinforced
      ? Math.round(def.maxDurability * MINING_CONFIG.reinforceDurabilityMultiplier)
      : def.maxDurability;
    slot.durability =
      typeof candidate.durability === 'number' && Number.isFinite(candidate.durability)
        ? Math.max(0, Math.min(cap, Math.floor(candidate.durability)))
        : def.maxDurability;
    if (reinforced && slot.durability > slot.maxDurability) {
      slot.reinforced = true;
    }
  }
  if (sanitizedCooked) {
    slot.cookedData = sanitizedCooked;
  }
  return slot;
}

export function sanitizeEquipmentLoadoutShared(raw: unknown): EquipmentLoadout {
  const out: EquipmentLoadout = {
    helmet: null,
    chest: null,
    legs: null,
    offhand: null,
    ring1: null,
    ring2: null,
  };
  if (!raw || typeof raw !== 'object') return out;
  const rec = raw as Partial<Record<EquipSlotKey, unknown>>;
  for (const k of COMBAT_EQUIP_KEYS) {
    const slot = sanitizeInventorySlotShared(rec[k]);
    if (!slot) continue;
    const def = getItemDef(slot.itemId);
    if (!def?.equipSlot) continue;
    const matchesSlot =
      def.equipSlot === k ||
      ((def.equipSlot === 'ring1' || def.equipSlot === 'ring2') &&
        (k === 'ring1' || k === 'ring2'));
    if (matchesSlot) {
      out[k] = slot;
    }
  }
  return out;
}

export function computeOnlinePlayerCombatStats(
  invState: OnlinePlayerInventoryState,
  baseMaxHp = ONLINE_PLAYER_MAX_HP,
): OnlinePlayerCombatStats {
  const loadoutIdx = Math.max(0, Math.min(2, Math.floor(invState.activeLoadoutIndex || 0)));
  const loadout = invState.loadouts?.[loadoutIdx];
  const permanentMaxHpBonus = finiteOr(invState.permanentMaxHpBonus, 0, 0, 10000);

  let gearMaxHp = 0;
  let armor = 0;
  let hasShield = false;
  let blockReduction = 0;

  if (loadout) {
    for (const key of COMBAT_EQUIP_KEYS) {
      const slot = loadout[key];
      if (!slot) continue;
      if (slot.durability !== undefined && slot.durability <= 0) continue;
      const def = getItemDef(slot.itemId);
      if (!def) continue;
      const mult = slot.reinforced ? 1 + MINING_CONFIG.reinforceStatBonus : 1;
      if (def.maxHpBonus && def.maxHpBonus > 0) {
        gearMaxHp += def.maxHpBonus * mult;
      }
      if (def.armor && def.armor > 0) {
        armor += def.armor * mult;
      }
      if (def.category === 'shield' || (key === 'offhand' && (def.blockReduction ?? 0) > 0)) {
        hasShield = true;
        const red = (def.blockReduction ?? 0) * mult;
        if (red > blockReduction) {
          blockReduction = red;
        }
      }
    }
  }

  return {
    maxHp: Math.max(1, Math.round(baseMaxHp + gearMaxHp + permanentMaxHpBonus)),
    armor: Math.max(0, Math.round(armor)),
    hasShield,
    blockReduction: Math.min(0.9, Math.max(0, blockReduction)),
    permanentMaxHpBonus,
  };
}

