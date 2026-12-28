import automationJson from './automation.json';
import biomesJson from './biomes.json';
import bossesJson from './bosses.json';
import cattleJson from './cattle.json';
import itemsJson from './items.json';
import recipesJson from './recipes.json';
import skillsJson from './skills.json';
import tilesJson from './tiles.json';
import {
  CattleSpeciesDef,
  EnemyDef,
  SkillDef,
  SkillId,
} from '../types/entity';
import {
  EquipmentLoadout,
  InventorySlot,
  ItemDef,
  RecipeDef,
} from '../types/item';
import {
  BiomeDef,
  BiomeId,
  GroundId,
  OverlayId,
  TileGroundDef,
  TileOverlayDef,
  TileWallDef,
  WallId,
} from '../types/world';

export const WORLD_RADIUS_LIMIT: number = biomesJson.worldRadiusLimit;
export const SPAWN_SAFE_RADIUS: number = biomesJson.spawnSafeRadius;
export const BOUNDARY_WAVE_AMPLITUDE: number = biomesJson.boundaryWaveAmplitude;

export const BIOMES: BiomeDef[] = biomesJson.biomes as BiomeDef[];
export const BIOME_BY_ID = new Map<BiomeId, BiomeDef>(BIOMES.map((b) => [b.id, b]));
const BIOME_BY_ID_REC = Object.fromEntries(
  BIOMES.map((b) => [b.id, b]),
) as Record<BiomeId, BiomeDef>;

export function getBiomeDef(id: BiomeId): BiomeDef {
  return BIOME_BY_ID_REC[id] ?? BIOMES[0];
}

export const GROUND_DEFS = new Map<GroundId, TileGroundDef>(
  (tilesJson.grounds as TileGroundDef[]).map((g) => [g.id as GroundId, g]),
);

export const WALL_DEFS = new Map<WallId, TileWallDef>(
  (tilesJson.walls as TileWallDef[]).map((w) => [w.id as WallId, w]),
);

export const OVERLAY_DEFS = new Map<OverlayId, TileOverlayDef>(
  (tilesJson.overlays as TileOverlayDef[]).map((o) => [o.id as OverlayId, o]),
);

const FALLBACK_GROUND_DEF = GROUND_DEFS.get(GroundId.Void)!;
const FALLBACK_WALL_DEF = WALL_DEFS.get(WallId.None)!;

const GROUND_BY_ID: (TileGroundDef | undefined)[] = [];
const WALL_BY_ID: (TileWallDef | undefined)[] = [];
const OVERLAY_BY_ID: (TileOverlayDef | undefined)[] = [];

export const GROUND_WALKABLE = new Uint8Array(256);
export const WALL_BLOCKS_LIGHT = new Uint8Array(256);
export const OVERLAY_BLOCKS_MOVEMENT = new Uint8Array(256);
export const OVERLAY_IS_BRIDGE = new Uint8Array(256);

for (const g of GROUND_DEFS.values()) {
  GROUND_BY_ID[g.id] = g;
  if (g.id >= 0 && g.id < 256 && g.walkable) GROUND_WALKABLE[g.id] = 1;
}
for (const w of WALL_DEFS.values()) {
  WALL_BY_ID[w.id] = w;
  if (w.id >= 0 && w.id < 256 && w.blocksLight) WALL_BLOCKS_LIGHT[w.id] = 1;
}
for (const o of OVERLAY_DEFS.values()) {
  OVERLAY_BY_ID[o.id] = o;
  if (o.id >= 0 && o.id < 256) {
    if (o.blocksMovement) OVERLAY_BLOCKS_MOVEMENT[o.id] = 1;
    if (o.isBridge) OVERLAY_IS_BRIDGE[o.id] = 1;
  }
}

export const ALL_ITEMS: ItemDef[] = itemsJson.items as ItemDef[];
export const ITEM_DEFS = new Map<string, ItemDef>(ALL_ITEMS.map((item) => [item.id, item]));

export const ALL_RECIPES: RecipeDef[] = recipesJson.recipes as RecipeDef[];
export const RECIPE_DEFS = new Map<string, RecipeDef>(ALL_RECIPES.map((r) => [r.id, r]));

export const MINING_CONFIG = itemsJson.miningConfig;
export const DASH_CONFIG = itemsJson.dashConfig;

export const ENEMY_DEFS = new Map<string, EnemyDef>(
  (bossesJson.enemies as EnemyDef[]).map((e) => [e.id, e]),
);
export const ALL_BOSSES: EnemyDef[] = (bossesJson.enemies as EnemyDef[]).filter((e) => e.isBoss);
export const ARC1_BOSSES: EnemyDef[] = ALL_BOSSES.filter((b) => b.arc === 1);
export const SOUL_BOSS_DEFS = new Map<string, EnemyDef>(
  ALL_BOSSES.filter((b) => Boolean(b.soulId)).map((b) => [b.soulId!, b]),
);

export const SKILL_CONFIG = skillsJson.config;
export const ALL_SKILLS: SkillDef[] = skillsJson.skills as SkillDef[];
export const SKILL_DEFS = new Map<SkillId, SkillDef>(ALL_SKILLS.map((s) => [s.id, s]));

export const AUTOMATION_CONFIG = automationJson;

export const CATTLE_CONFIG = cattleJson.config;
export const ALL_CATTLE_SPECIES: CattleSpeciesDef[] = cattleJson.species as CattleSpeciesDef[];
export const CATTLE_SPECIES_LIST: CattleSpeciesDef[] = ALL_CATTLE_SPECIES;
export const CATTLE_SPECIES_DEFS = new Map<string, CattleSpeciesDef>(
  ALL_CATTLE_SPECIES.map((s) => [s.id, s]),
);

export function getGroundDef(id: GroundId): TileGroundDef {
  return GROUND_BY_ID[id] ?? FALLBACK_GROUND_DEF;
}

export function getWallDef(id: WallId): TileWallDef {
  return WALL_BY_ID[id] ?? FALLBACK_WALL_DEF;
}

export function getOverlayDef(id: OverlayId): TileOverlayDef | undefined {
  return OVERLAY_BY_ID[id];
}

export function getItemDef(id: string): ItemDef | undefined {
  return ITEM_DEFS.get(id);
}

export function getEnemyDef(id: string): EnemyDef | undefined {
  return ENEMY_DEFS.get(id);
}

export function getSkillDef(id: SkillId): SkillDef {
  return SKILL_DEFS.get(id) ?? ALL_SKILLS[0];
}

export function getCattleSpeciesDef(id: string): CattleSpeciesDef {
  return CATTLE_SPECIES_DEFS.get(id) ?? ALL_CATTLE_SPECIES[0];
}

export function createEmptyLoadout(): EquipmentLoadout {
  return {
    helmet: null,
    chest: null,
    legs: null,
    offhand: null,
    ring1: null,
    ring2: null,
  };
}

export function createStarterHotbar(): (InventorySlot | null)[] {
  const copperPick = getItemDef('copper_pickaxe');
  const slots: (InventorySlot | null)[] = Array.from({ length: 10 }, () => null);
  slots[0] = {
    itemId: 'copper_pickaxe',
    count: 1,
    durability: copperPick?.maxDurability,
    maxDurability: copperPick?.maxDurability,
  };
  slots[1] = { itemId: 'torch', count: 12 };
  slots[2] = { itemId: 'wood_bridge', count: 12 };
  slots[3] = { itemId: 'dirt_block', count: 16 };
  slots[4] = { itemId: 'cave_berry', count: 6 };
  slots[5] = { itemId: 'slime_potion', count: 3 };
  return slots;
}

export function createStarterInventory(): (InventorySlot | null)[] {
  const slots: (InventorySlot | null)[] = Array.from({ length: 30 }, () => null);
  slots[0] = { itemId: 'wood_plank', count: 12 };
  slots[1] = { itemId: 'glow_mushroom', count: 4 };
  return slots;
}

export const PHASE5_KIT_ITEMS: ReadonlyArray<{ itemId: string; count: number }> = [
  { itemId: 'bomb_basic', count: 12 },
  { itemId: 'feeding_trough', count: 2 },
  { itemId: 'hardened_sap', count: 2 },
  { itemId: 'live_bug', count: 12 },
  { itemId: 'glow_kelp', count: 12 },
  { itemId: 'cave_berry_seed', count: 10 },
  { itemId: 'abyssal_fish', count: 3 },
  { itemId: 'ancient_gem', count: 4 },
  { itemId: 'ranch_wool', count: 6 },
];
