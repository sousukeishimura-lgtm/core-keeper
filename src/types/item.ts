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
  | 'automation';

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
  category: 'station' | 'tool' | 'weapon' | 'armor' | 'material' | 'build' | 'automation';
  ingredients: RecipeIngredient[];
}
