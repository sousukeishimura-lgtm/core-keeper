import automationRaw from './automation.json';
import biomesRaw from './biomes.json';
import bossesRaw from './bosses.json';
import cattleRaw from './cattle.json';
import itemsRaw from './items.json';
import recipesRaw from './recipes.json';
import skillsRaw from './skills.json';
import tilesRaw from './tiles.json';
import { CattleSpeciesDef, EnemyDef, SkillDef, SkillId } from '../types/entity';
import { EquipmentLoadout, InventorySlot, ItemDef, RecipeDef } from '../types/item';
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

export const AUTOMATION_CONFIG = automationRaw;
export const CATTLE_CONFIG = cattleRaw.config;
export const ALL_CATTLE_SPECIES: CattleSpeciesDef[] = cattleRaw.species as CattleSpeciesDef[];
export const CATTLE_SPECIES_DEFS = new Map<string, CattleSpeciesDef>();
for (const sp of ALL_CATTLE_SPECIES) {
  CATTLE_SPECIES_DEFS.set(sp.id, sp);
}
export function getCattleSpeciesDef(id: string): CattleSpeciesDef | undefined {
  return CATTLE_SPECIES_DEFS.get(id);
}

export const MINING_CONFIG = tilesRaw.miningConfig;
export const SKILL_CONFIG = skillsRaw.config;
export const WORLD_RADIUS_LIMIT = biomesRaw.worldRadiusLimit;
export const SPAWN_SAFE_RADIUS = biomesRaw.spawnSafeRadius;
export const BOUNDARY_WAVE_AMPLITUDE = biomesRaw.boundaryWaveAmplitude;

export const GROUND_DEFS = new Map<GroundId, TileGroundDef>();
for (const g of tilesRaw.grounds) {
  GROUND_DEFS.set(g.id as GroundId, g as TileGroundDef);
}

export const WALL_DEFS = new Map<WallId, TileWallDef>();
for (const w of tilesRaw.walls) {
  WALL_DEFS.set(w.id as WallId, w as TileWallDef);
}

export const OVERLAY_DEFS = new Map<OverlayId, TileOverlayDef>();
for (const o of tilesRaw.overlays) {
  OVERLAY_DEFS.set(o.id as OverlayId, o as TileOverlayDef);
}

export const BIOME_DEFS = new Map<BiomeId, BiomeDef>();
export const ALL_BIOMES: BiomeDef[] = biomesRaw.biomes as BiomeDef[];
for (const b of ALL_BIOMES) {
  BIOME_DEFS.set(b.id, b);
}

export const ITEM_DEFS = new Map<string, ItemDef>();
export const ALL_ITEMS: ItemDef[] = itemsRaw.items as ItemDef[];
for (const item of ALL_ITEMS) {
  ITEM_DEFS.set(item.id, item);
}

export const ALL_RECIPES: RecipeDef[] = recipesRaw.recipes as RecipeDef[];
export const RECIPE_DEFS = new Map<string, RecipeDef>();
for (const r of ALL_RECIPES) {
  RECIPE_DEFS.set(r.id, r);
}

export const ALL_SKILLS: SkillDef[] = skillsRaw.skills as SkillDef[];
export const SKILL_DEFS = new Map<SkillId, SkillDef>();
for (const s of ALL_SKILLS) {
  SKILL_DEFS.set(s.id, s);
}

export function getSkillDef(id: SkillId): SkillDef {
  return SKILL_DEFS.get(id) ?? ALL_SKILLS[0];
}

export const ALL_ENEMIES: EnemyDef[] = bossesRaw.enemies as EnemyDef[];
export const ENEMY_DEFS = new Map<string, EnemyDef>();
export const ALL_BOSSES: EnemyDef[] = [];
export const ARC1_BOSSES: EnemyDef[] = [];
export const SOUL_BOSS_DEFS = new Map<string, EnemyDef>();
for (const e of ALL_ENEMIES) {
  ENEMY_DEFS.set(e.id, e);
  if (e.isBoss) {
    ALL_BOSSES.push(e);
    if (e.arc === 1) {
      ARC1_BOSSES.push(e);
    }
    if (e.soulId) {
      SOUL_BOSS_DEFS.set(e.soulId, e);
    }
  }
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
  return itemsRaw.starterHotbar.map((slot) => (slot ? { ...slot } : null));
}

export function createStarterInventory(): (InventorySlot | null)[] {
  const slots: (InventorySlot | null)[] = Array.from({ length: 30 }, () => null);
  const starter = (itemsRaw.starterInventory ?? []) as InventorySlot[];
  for (let i = 0; i < starter.length && i < 30; i++) {
    slots[i] = { ...starter[i] };
  }
  return slots;
}

export function getGroundDef(id: GroundId): TileGroundDef {
  return GROUND_DEFS.get(id) ?? GROUND_DEFS.get(GroundId.Void)!;
}

export function getWallDef(id: WallId): TileWallDef | undefined {
  if (id === WallId.None) return undefined;
  return WALL_DEFS.get(id);
}

export function getOverlayDef(id: OverlayId): TileOverlayDef | undefined {
  if (id === OverlayId.None) return undefined;
  return OVERLAY_DEFS.get(id);
}

export function getBiomeDef(id: BiomeId): BiomeDef {
  return BIOME_DEFS.get(id) ?? BIOME_DEFS.get('primordial_dirt')!;
}

export function getItemDef(id: string): ItemDef | undefined {
  return ITEM_DEFS.get(id);
}

export function getEnemyDef(id: string): EnemyDef | undefined {
  return ENEMY_DEFS.get(id);
}
