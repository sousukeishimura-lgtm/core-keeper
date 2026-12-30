import { getItemDef } from '../src/data/registry';
import type { EquipmentLoadout, InventorySlot } from '../src/types/item';

export type HeldVisualKind =
  | 'none'
  | 'pickaxe'
  | 'sword'
  | 'axe'
  | 'staff'
  | 'torch'
  | 'bomb'
  | 'consumable'
  | 'block';

export interface PlayerAppearance {
  heldItemId?: string | null;
  shieldItemId?: string | null;
  helmetItemId?: string | null;
  chestItemId?: string | null;
  legsItemId?: string | null;
}

export interface SlashArcStyle {
  innerRadius: number;
  outerRadius: number;
  arcSpan: number;
  durationSec: number;
  coreHex: string;
  glowScale: number;
}

export interface AmbientParticleProfile {
  colorHex: string;
  secondaryHex: string;
  speedY: number;
  driftSpeed: number;
  scale: number;
  opacity: number;
}

function sanitizeOptionalItemId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 48) return null;
  if (!/^[a-z0-9_]+$/i.test(trimmed)) return null;
  return trimmed;
}

function isUsableSlot(slot: InventorySlot | null | undefined): slot is InventorySlot {
  if (!slot || typeof slot.itemId !== 'string' || slot.itemId.length === 0) return false;
  if (slot.durability !== undefined && slot.durability <= 0) return false;
  return true;
}

/**
 * Extracts a lightweight, serializable visual appearance snapshot from inventory/loadout state.
 * Broken equipment (durability <= 0) is excluded so visuals accurately match active gear.
 */
export function extractPlayerAppearance(
  hotbar: readonly (InventorySlot | null)[],
  selectedHotbarIndex: number,
  loadouts: readonly EquipmentLoadout[],
  activeLoadoutIndex: number,
): PlayerAppearance {
  const safeHotbarIdx = Math.max(0, Math.min(hotbar.length - 1, Math.floor(selectedHotbarIndex || 0)));
  const heldSlot = hotbar[safeHotbarIdx];
  const heldItemId = heldSlot && heldSlot.count > 0 ? sanitizeOptionalItemId(heldSlot.itemId) : null;

  const safeLoadoutIdx = Math.max(
    0,
    Math.min(loadouts.length - 1, Math.floor(activeLoadoutIndex || 0)),
  );
  const loadout = loadouts[safeLoadoutIdx];

  return {
    heldItemId,
    shieldItemId: loadout && isUsableSlot(loadout.offhand)
      ? sanitizeOptionalItemId(loadout.offhand.itemId)
      : null,
    helmetItemId: loadout && isUsableSlot(loadout.helmet)
      ? sanitizeOptionalItemId(loadout.helmet.itemId)
      : null,
    chestItemId: loadout && isUsableSlot(loadout.chest)
      ? sanitizeOptionalItemId(loadout.chest.itemId)
      : null,
    legsItemId: loadout && isUsableSlot(loadout.legs)
      ? sanitizeOptionalItemId(loadout.legs.itemId)
      : null,
  };
}

export function sanitizePlayerAppearance(raw: unknown): PlayerAppearance | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  return {
    heldItemId: sanitizeOptionalItemId(obj.heldItemId),
    shieldItemId: sanitizeOptionalItemId(obj.shieldItemId),
    helmetItemId: sanitizeOptionalItemId(obj.helmetItemId),
    chestItemId: sanitizeOptionalItemId(obj.chestItemId),
    legsItemId: sanitizeOptionalItemId(obj.legsItemId),
  };
}

export function appearanceKey(a: PlayerAppearance | undefined): string {
  if (!a) return 'none';
  return `${a.heldItemId ?? ''}|${a.shieldItemId ?? ''}|${a.helmetItemId ?? ''}|${a.chestItemId ?? ''}|${a.legsItemId ?? ''}`;
}

export function resolveHeldVisualKind(itemId: string | null | undefined): HeldVisualKind {
  if (!itemId) return 'none';
  const def = getItemDef(itemId);
  const lower = itemId.toLowerCase();

  if (lower === 'torch' || def?.category === 'light') return 'torch';
  if (lower.includes('pickaxe') || def?.category === 'tool') {
    if (lower.includes('axe') && !lower.includes('pickaxe')) return 'axe';
    return 'pickaxe';
  }
  if (def?.category === 'bomb' || lower.includes('bomb')) return 'bomb';
  if (def?.damageType === 'magic' || lower.includes('staff') || lower.includes('wand') || lower.includes('tome')) {
    return 'staff';
  }
  if (def?.category === 'weapon') {
    if (lower.includes('axe') || lower.includes('halberd') || lower.includes('hammer')) return 'axe';
    return 'sword';
  }
  if (
    def?.category === 'consumable' ||
    def?.category === 'cooked_food' ||
    def?.category === 'ingredient'
  ) {
    return 'consumable';
  }
  if (
    def?.category === 'block' ||
    def?.category === 'bridge' ||
    def?.category === 'station' ||
    def?.category === 'chest'
  ) {
    return 'block';
  }
  return 'none';
}

export function getSlashArcStyle(kind: HeldVisualKind = 'sword'): SlashArcStyle {
  switch (kind) {
    case 'pickaxe':
      return {
        innerRadius: 0.42,
        outerRadius: 1.05,
        arcSpan: Math.PI * 0.72,
        durationSec: 0.16,
        coreHex: '#fff7ed',
        glowScale: 1.15,
      };
    case 'axe':
      return {
        innerRadius: 0.38,
        outerRadius: 1.32,
        arcSpan: Math.PI * 1.08,
        durationSec: 0.24,
        coreHex: '#fef08a',
        glowScale: 1.28,
      };
    case 'staff':
      return {
        innerRadius: 0.36,
        outerRadius: 1.18,
        arcSpan: Math.PI * 1.22,
        durationSec: 0.22,
        coreHex: '#e0f2fe',
        glowScale: 1.35,
      };
    case 'sword':
    default:
      return {
        innerRadius: 0.44,
        outerRadius: 1.24,
        arcSpan: Math.PI * 0.9,
        durationSec: 0.19,
        coreHex: '#fef9c3',
        glowScale: 1.22,
      };
  }
}

export const BIOME_AMBIENT_PROFILES: Record<import('../src/types/world').BiomeId, AmbientParticleProfile> = {
  primordial_dirt: {
    colorHex: '#93c5fd',
    secondaryHex: '#fde68a',
    speedY: 0.09,
    driftSpeed: 0.24,
    scale: 0.052,
    opacity: 0.48,
  },
  inner_chasm: {
    colorHex: '#64748b',
    secondaryHex: '#94a3b8',
    speedY: 0.07,
    driftSpeed: 0.2,
    scale: 0.05,
    opacity: 0.45,
  },
  red_clay: {
    colorHex: '#e7a977',
    secondaryHex: '#c084fc',
    speedY: 0.12,
    driftSpeed: 0.35,
    scale: 0.055,
    opacity: 0.55,
  },
  ancient_stone: {
    colorHex: '#7dd3fc',
    secondaryHex: '#cbd5e1',
    speedY: 0.15,
    driftSpeed: 0.26,
    scale: 0.056,
    opacity: 0.56,
  },
  great_barrier: {
    colorHex: '#60a5fa',
    secondaryHex: '#e2e8f0',
    speedY: 0.11,
    driftSpeed: 0.22,
    scale: 0.054,
    opacity: 0.52,
  },
  jade_forest: {
    colorHex: '#4ade80',
    secondaryHex: '#bef264',
    speedY: 0.14,
    driftSpeed: 0.32,
    scale: 0.058,
    opacity: 0.58,
  },
  sunken_sea: {
    colorHex: '#38bdf8',
    secondaryHex: '#7dd3fc',
    speedY: 0.18,
    driftSpeed: 0.28,
    scale: 0.06,
    opacity: 0.62,
  },
  scorching_desert: {
    colorHex: '#fb923c',
    secondaryHex: '#fde047',
    speedY: 0.42,
    driftSpeed: 0.45,
    scale: 0.062,
    opacity: 0.72,
  },
  starlight_frontier: {
    colorHex: '#e879f9',
    secondaryHex: '#38bdf8',
    speedY: 0.2,
    driftSpeed: 0.3,
    scale: 0.06,
    opacity: 0.66,
  },
  fossil_passage: {
    colorHex: '#d6b98c',
    secondaryHex: '#f59e0b',
    speedY: 0.13,
    driftSpeed: 0.29,
    scale: 0.057,
    opacity: 0.57,
  },
  void_reach: {
    colorHex: '#a78bfa',
    secondaryHex: '#f472b6',
    speedY: 0.16,
    driftSpeed: 0.38,
    scale: 0.058,
    opacity: 0.6,
  },
};

const LEGACY_BIOME_ALIASES: Record<string, import('../src/types/world').BiomeId> = {
  dirt_cavern: 'primordial_dirt',
  clay_caves: 'red_clay',
  forgotten_ruins: 'sunken_sea',
  wilderness: 'jade_forest',
  desert: 'scorching_desert',
  magma_core: 'scorching_desert',
  crystal_frontier: 'starlight_frontier',
  shimmering_frontier: 'starlight_frontier',
  passage: 'fossil_passage',
};

export function getAmbientParticleProfile(biomeId: string): AmbientParticleProfile {
  const canonical =
    (biomeId in BIOME_AMBIENT_PROFILES
      ? (biomeId as import('../src/types/world').BiomeId)
      : LEGACY_BIOME_ALIASES[biomeId]) ?? 'primordial_dirt';
  return BIOME_AMBIENT_PROFILES[canonical];
}

export interface BiomeAtmosphereProfile {
  fogHex: string;
  fogDensity: number;
  hemiSkyHex: string;
  hemiGroundHex: string;
  keyLightHex: string;
  footstepDustHex: string;
}

export const BIOME_ATMOSPHERE_PROFILES: Record<
  import('../src/types/world').BiomeId,
  BiomeAtmosphereProfile
> = {
  primordial_dirt: {
    fogHex: '#070911',
    fogDensity: 0.019,
    hemiSkyHex: '#7ca7d6',
    hemiGroundHex: '#231814',
    keyLightHex: '#ffe0b2',
    footstepDustHex: '#c7a480',
  },
  inner_chasm: {
    fogHex: '#05070e',
    fogDensity: 0.023,
    hemiSkyHex: '#64748b',
    hemiGroundHex: '#0f1320',
    keyLightHex: '#cbd5e1',
    footstepDustHex: '#94a3b8',
  },
  red_clay: {
    fogHex: '#140a0b',
    fogDensity: 0.02,
    hemiSkyHex: '#d89b78',
    hemiGroundHex: '#2a1310',
    keyLightHex: '#ffd2a6',
    footstepDustHex: '#d48262',
  },
  ancient_stone: {
    fogHex: '#080e16',
    fogDensity: 0.019,
    hemiSkyHex: '#8ab4d8',
    hemiGroundHex: '#18202c',
    keyLightHex: '#dbeafe',
    footstepDustHex: '#9aa8ba',
  },
  great_barrier: {
    fogHex: '#070c16',
    fogDensity: 0.021,
    hemiSkyHex: '#7aa7db',
    hemiGroundHex: '#141c2a',
    keyLightHex: '#cfe6ff',
    footstepDustHex: '#8fa3be',
  },
  jade_forest: {
    fogHex: '#06120d',
    fogDensity: 0.019,
    hemiSkyHex: '#72cf9d',
    hemiGroundHex: '#11261b',
    keyLightHex: '#d9f99d',
    footstepDustHex: '#68b882',
  },
  sunken_sea: {
    fogHex: '#05111c',
    fogDensity: 0.019,
    hemiSkyHex: '#67c8f0',
    hemiGroundHex: '#0e2233',
    keyLightHex: '#bae6fd',
    footstepDustHex: '#7cc7e0',
  },
  scorching_desert: {
    fogHex: '#170b06',
    fogDensity: 0.018,
    hemiSkyHex: '#f6b16a',
    hemiGroundHex: '#2d170c',
    keyLightHex: '#fde68a',
    footstepDustHex: '#e2b16e',
  },
  starlight_frontier: {
    fogHex: '#10081c',
    fogDensity: 0.019,
    hemiSkyHex: '#c490fa',
    hemiGroundHex: '#1f1233',
    keyLightHex: '#f0abfc',
    footstepDustHex: '#c4b5fd',
  },
  fossil_passage: {
    fogHex: '#100d0a',
    fogDensity: 0.021,
    hemiSkyHex: '#c4b394',
    hemiGroundHex: '#231d16',
    keyLightHex: '#fef3c7',
    footstepDustHex: '#b8aa90',
  },
  void_reach: {
    fogHex: '#0a0516',
    fogDensity: 0.022,
    hemiSkyHex: '#a78bfa',
    hemiGroundHex: '#170c2b',
    keyLightHex: '#ddd6fe',
    footstepDustHex: '#a78bfa',
  },
};

export function getBiomeAtmosphere(biomeId: string): BiomeAtmosphereProfile {
  const canonical =
    (biomeId in BIOME_ATMOSPHERE_PROFILES
      ? (biomeId as import('../src/types/world').BiomeId)
      : LEGACY_BIOME_ALIASES[biomeId]) ?? 'primordial_dirt';
  return BIOME_ATMOSPHERE_PROFILES[canonical];
}

export function wrapAmbientCoord(worldCoord: number, focusCoord: number, span: number): number {
  const half = span * 0.5;
  const rel = ((((worldCoord - focusCoord + half) % span) + span) % span) - half;
  return focusCoord + rel;
}

export function isRareDropItem(itemId: string): boolean {
  const def = getItemDef(itemId);
  if (!def) return false;
  if (def.category === 'boss_core' || def.isLegendary || def.isGolden) return true;
  if (def.category === 'valuable') return true;
  if (
    itemId.includes('ancient_gem') ||
    itemId.includes('solar_') ||
    itemId.includes('octarine') ||
    itemId.includes('galaxite') ||
    itemId.includes('pandorium') ||
    itemId.includes('core_')
  ) {
    return true;
  }
  return false;
}

/**
 * Pure bilinear lightmap sampler matching ChunkMeshManager's world-XZ UV space.
 * Writes normalized HDR RGB (multiplied by 2.15 to match tile shader exposure) into `out`.
 * Returns perceived luminance for optional readability floors.
 */
export function sampleLightmapBilinear(
  data: Uint8Array,
  originX: number,
  originY: number,
  size: number,
  wx: number,
  wz: number,
  fallbackR: number,
  fallbackG: number,
  fallbackB: number,
  out: { r: number; g: number; b: number },
): number {
  if (
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    size <= 1 ||
    data.length < size * size * 4
  ) {
    out.r = fallbackR;
    out.g = fallbackG;
    out.b = fallbackB;
    return out.r * 0.2126 + out.g * 0.7152 + out.b * 0.0722;
  }

  const u = (wx - originX) / size;
  const v = (wz - originY) / size;
  if (u < 0 || u > 1 || v < 0 || v > 1) {
    out.r = fallbackR;
    out.g = fallbackG;
    out.b = fallbackB;
    return out.r * 0.2126 + out.g * 0.7152 + out.b * 0.0722;
  }

  const fx = Math.max(0, Math.min(size - 1, wx - originX - 0.5));
  const fy = Math.max(0, Math.min(size - 1, wz - originY - 0.5));
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(size - 1, x0 + 1);
  const y1 = Math.min(size - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;

  const i00 = (y0 * size + x0) * 4;
  const i10 = (y0 * size + x1) * 4;
  const i01 = (y1 * size + x0) * 4;
  const i11 = (y1 * size + x1) * 4;

  const invScale = 1 / 255;
  const r0 = data[i00] + (data[i10] - data[i00]) * tx;
  const r1 = data[i01] + (data[i11] - data[i01]) * tx;
  const g0 = data[i00 + 1] + (data[i10 + 1] - data[i00 + 1]) * tx;
  const g1 = data[i01 + 1] + (data[i11 + 1] - data[i01 + 1]) * tx;
  const b0 = data[i00 + 2] + (data[i10 + 2] - data[i00 + 2]) * tx;
  const b1 = data[i01 + 2] + (data[i11 + 2] - data[i01 + 2]) * tx;

  out.r = (r0 + (r1 - r0) * ty) * invScale * 2.15;
  out.g = (g0 + (g1 - g0) * ty) * invScale * 2.15;
  out.b = (b0 + (b1 - b0) * ty) * invScale * 2.15;

  return out.r * 0.2126 + out.g * 0.7152 + out.b * 0.0722;
}
