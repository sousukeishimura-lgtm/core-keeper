import { GroundId, OverlayId, WallId } from './world';

export type ItemCategory =
  | 'tool'
  | 'weapon'
  | 'armor'
  | 'shield'
  | 'ring'
  | 'block'
  | 'bridge'
  | 'light'
  | 'station'
  | 'chest'
  | 'ore'
  | 'material'
  | 'consumable'
  | 'ingredient'
  | 'cooked_food'
  | 'currency'
  | 'boss_core'
  | 'automation'
  | 'bomb'
  | 'seed'
  | 'fish'
  | 'valuable'
  | 'ranch'
  | 'pouch';

export type PouchKind = 'ore' | 'seed' | 'fish' | 'valuable';
export type PouchTier = 'small' | 'medium' | 'large';

export interface PouchState {
  kind: PouchKind;
  tier: PouchTier;
  slots: (InventorySlot | null)[];
}

export type PlayerPouchesState = Record<PouchKind, PouchState>;

export type EquipSlotKey = 'helmet' | 'chest' | 'legs' | 'offhand' | 'ring1' | 'ring2';

export type FoodQuality = 'normal' | 'rare' | 'epic';

export interface FoodBuffSpec {
  damagePct?: number;
  miningPct?: number;
  armorFlat?: number;
  moveSpeedPct?: number;
  critPct?: number;
  hpRegenPerSec?: number;
  durationSec?: number;
}

export interface CookedDishData {
  pairKey: string;
  ingredientIds: [string, string];
  dishName: string;
  quality: FoodQuality;
  dualGoldenBonus: boolean;
  hungerRestore: number;
  hpRestore: number;
  permanentMaxHpBonus: number;
  permanentHpSourceIds: string[];
  buffs: FoodBuffSpec;
}

export interface ItemDef {
  id: string;
  name: string;
  category: ItemCategory;
  roleHint: string;
  maxStack: number;
  miningDamage?: number;
  attackDamage?: number;
  attackCooldownMs?: number;
  attackRange?: number;
  isRanged?: boolean;
  projectileSpeed?: number;
  projectileColor?: string;
  damageType?: 'melee' | 'ranged' | 'magic';
  critChance?: number;
  armor?: number;
  maxHpBonus?: number;
  miningFlatBonus?: number;
  blockReduction?: number; // 0..0.9 (shield block beyond 75% armor cap)
  equipSlot?: EquipSlotKey;
  maxDurability?: number;
  reinforceMaterialId?: string;
  reinforceCost?: number;
  placeWallId?: WallId;
  placeGroundId?: GroundId;
  placeOverlayId?: OverlayId;
  directional?: boolean;
  hungerRestore?: number;
  hpRestore?: number;
  // Phase 3 cooking ingredient fields
  isCookable?: boolean;
  isGolden?: boolean;
  isLegendary?: boolean;
  permanentMaxHpOnce?: number;
  cookBuffs?: FoodBuffSpec;
  cookPrefix?: string;
  cookSuffix?: string;
  // Phase 5 bomb, pouch & ranch feed fields
  bombDamage?: number;
  bombRadius?: number;
  bombWallDamage?: number;
  bombEntityDamage?: number;
  bombFuseSec?: number;
  pouchKind?: PouchKind;
  pouchTier?: PouchTier;
  feedKind?: 'crop' | 'bug' | 'kelp';
  iconTile: number;
  accentHex: string;
}

export interface InventorySlot {
  itemId: string;
  count: number;
  durability?: number;
  maxDurability?: number;
  reinforced?: boolean;
  cookedData?: CookedDishData;
}

export type EquipmentLoadout = Record<EquipSlotKey, InventorySlot | null>;

export interface ChestEntity {
  id: string;
  tx: number;
  ty: number;
  label: string;
  locked?: boolean;
  slots: (InventorySlot | null)[]; // 18 slots
}

export interface RecipeIngredient {
  itemId: string;
  count: number;
}

export interface RecipeDef {
  id: string;
  outputItemId: string;
  outputCount: number;
  station: 'hand' | 'workbench' | 'furnace';
  minTier: number; // 0 = hand, 1..8 = workbench tiers (higher includes all lower)
  category: 'station' | 'tool' | 'weapon' | 'armor' | 'material' | 'build' | 'automation' | 'ranch';
  ingredients: RecipeIngredient[];
}
