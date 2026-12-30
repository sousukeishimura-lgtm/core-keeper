import {
  ALL_BOSSES,
  ALL_CATTLE_SPECIES,
  BOUNDARY_WAVE_AMPLITUDE,
  GROUND_WALKABLE,
  OVERLAY_BLOCKS_MOVEMENT,
  OVERLAY_IS_BRIDGE,
  SPAWN_SAFE_RADIUS,
  WALL_BLOCKS_LIGHT,
  WORLD_RADIUS_LIMIT,
  getBiomeDef,
} from '../data/registry';
import {
  BiomeDef,
  BiomeId,
  CHUNK_SIZE,
  CHUNK_TILE_COUNT,
  GroundId,
  OverlayId,
  WallId,
  WorldConfig,
  getGroundId,
  getOverlayId,
  getWallId,
  localIndex,
  packCell,
} from '../types/world';

/**
 * Deterministic 32-bit hash & Mulberry32 PRNG for reproducible worlds.
 */
export function hash2D(x: number, y: number, seed: number): number {
  let h = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

/**
 * 2D smooth value noise in [0, 1].
 */
export function valueNoise2D(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = smoothstep(xf);
  const v = smoothstep(yf);

  const n00 = hash2D(xi, yi, seed);
  const n10 = hash2D(xi + 1, yi, seed);
  const n01 = hash2D(xi, yi + 1, seed);
  const n11 = hash2D(xi + 1, yi + 1, seed);

  const nx0 = n00 + (n10 - n00) * u;
  const nx1 = n01 + (n11 - n01) * u;
  return nx0 + (nx1 - nx0) * v;
}

/**
 * Multi-octave fractal Brownian motion noise in [0, 1].
 */
export function fbm2D(x: number, y: number, seed: number, octaves = 3): number {
  let value = 0;
  let amplitude = 0.5;
  let frequency = 1.0;
  let norm = 0;
  for (let i = 0; i < octaves; i++) {
    value += amplitude * valueNoise2D(x * frequency, y * frequency, seed + i * 97);
    norm += amplitude;
    amplitude *= 0.5;
    frequency *= 2.02;
  }
  return value / norm;
}

/**
 * Voronoi cellular distance metrics (f1 = nearest feature, f2 - f1 = edge ridge).
 * Used for chasms, winding cavern tunnels, and underground rivers.
 */
export function voronoi2D(
  x: number,
  y: number,
  seed: number,
): { f1: number; edgeDist: number; cellHash: number } {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let f1Sq = 999999;
  let f2Sq = 999999;
  let nearestHash = 0;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx;
      const cy = yi + dy;
      const px = cx + hash2D(cx, cy, seed + 17);
      const py = cy + hash2D(cx, cy, seed + 53);
      const ddx = x - px;
      const ddy = y - py;
      const distSq = ddx * ddx + ddy * ddy;
      if (distSq < f1Sq) {
        f2Sq = f1Sq;
        f1Sq = distSq;
        nearestHash = hash2D(cx, cy, seed + 131);
      } else if (distSq < f2Sq) {
        f2Sq = distSq;
      }
    }
  }
  const f1 = Math.sqrt(f1Sq);
  const f2 = Math.sqrt(f2Sq);
  return { f1, edgeDist: f2 - f1, cellHash: nearestHash };
}

function voronoiEdgeDist(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  let f1Sq = 999999;
  let f2Sq = 999999;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx;
      const cy = yi + dy;
      const px = cx + hash2D(cx, cy, seed + 17);
      const py = cy + hash2D(cx, cy, seed + 53);
      const ddx = x - px;
      const ddy = y - py;
      const distSq = ddx * ddx + ddy * ddy;
      if (distSq < f1Sq) {
        f2Sq = f1Sq;
        f1Sq = distSq;
      } else if (distSq < f2Sq) {
        f2Sq = distSq;
      }
    }
  }
  return Math.sqrt(f2Sq) - Math.sqrt(f1Sq);
}

const BOUNDARY_LUT_SIZE = 720; // 0.5-degree angular resolution covering full [0, 2*PI)
const TWO_PI = Math.PI * 2;
const RAD_TO_LUT = BOUNDARY_LUT_SIZE / TWO_PI;

interface SeedBiomeConstants {
  phase1: number;
  phase2: number;
  phase3: number;
  seedRotation: number;
  boundaryWaveLut: Float32Array;
}

const seedConstantsCache = new Map<number, SeedBiomeConstants>();
const BOUNDARY_KERNEL = [0.1, 0.2, 0.4, 0.2, 0.1] as const;

function buildBoundaryWaveLut(phase1: number, phase2: number, phase3: number): Float32Array {
  const lut = new Float32Array(BOUNDARY_LUT_SIZE);
  for (let i = 0; i < BOUNDARY_LUT_SIZE; i++) {
    const angle = (i / BOUNDARY_LUT_SIZE) * TWO_PI;
    let sum = 0;
    for (let k = -2; k <= 2; k++) {
      const a = angle + k * 0.08;
      const wave =
        Math.sin(a * 3 + phase1) * 0.55 +
        Math.sin(a * 7 + phase2) * 0.3 +
        Math.cos(a * 11 + phase3) * 0.15;
      sum += wave * BOUNDARY_KERNEL[k + 2];
    }
    lut[i] = sum * BOUNDARY_WAVE_AMPLITUDE;
  }
  return lut;
}

function getSeedConstants(seed: number): SeedBiomeConstants {
  let cached = seedConstantsCache.get(seed);
  if (!cached) {
    if (seedConstantsCache.size >= 64) {
      const oldest = seedConstantsCache.keys().next().value;
      if (oldest !== undefined) seedConstantsCache.delete(oldest);
    }
    const phase1 = hash2D(11, 23, seed) * TWO_PI;
    const phase2 = hash2D(37, 41, seed) * TWO_PI;
    const phase3 = hash2D(59, 73, seed) * TWO_PI;
    cached = {
      phase1,
      phase2,
      phase3,
      seedRotation: hash2D(7, 13, seed) * 360,
      boundaryWaveLut: buildBoundaryWaveLut(phase1, phase2, phase3),
    };
    seedConstantsCache.set(seed, cached);
  }
  return cached;
}

/**
 * Deterministic angular convolution smoothing for organic biome boundaries
 * via linearly interpolated 720-entry per-seed LUT (zero trig calls per tile).
 */
function boundaryConvolutionOffset(angle: number, constants: SeedBiomeConstants, chaos: number): number {
  const norm = angle < 0 ? angle + TWO_PI : angle >= TWO_PI ? angle - TWO_PI : angle;
  const pos = norm * RAD_TO_LUT;
  const idx0 = Math.floor(pos) % BOUNDARY_LUT_SIZE;
  const idx1 = idx0 + 1 >= BOUNDARY_LUT_SIZE ? 0 : idx0 + 1;
  const frac = pos - Math.floor(pos);
  const lut = constants.boundaryWaveLut;
  return (lut[idx0] + (lut[idx1] - lut[idx0]) * frac) * chaos;
}

function resolveBiomeIdWithDist(
  tx: number,
  ty: number,
  dist: number,
  constants: SeedBiomeConstants,
  biomeChaos: number,
): BiomeId {
  const angle = Math.atan2(ty, tx); // -PI..PI
  const normalizedAngle = ((angle * 180) / Math.PI + 360) % 360;
  const rotatedAngle = (normalizedAngle + constants.seedRotation) % 360;

  const wave = boundaryConvolutionOffset(angle, constants, biomeChaos);
  const warpedDist = Math.max(0, dist + wave * (dist > 30 ? 1 : dist / 30));

  if (warpedDist < 140) return 'primordial_dirt';
  if (warpedDist < 150) return 'inner_chasm';

  if (warpedDist < 450) {
    // 50% Red Clay / 50% Ancient Stone with 5-degree gap filled by primordial dirt
    if (rotatedAngle < 2.5 || Math.abs(rotatedAngle - 180) < 2.5 || rotatedAngle > 357.5) {
      return 'primordial_dirt';
    }
    return rotatedAngle < 180 ? 'red_clay' : 'ancient_stone';
  }

  // Great Barrier at 450..470 with subtle wave
  if (warpedDist < 470) return 'great_barrier';

  if (warpedDist < 1000) {
    // Three 120-degree sectors with 5-degree gaps
    const sectorAngle = rotatedAngle % 120;
    if (sectorAngle < 2.5 || sectorAngle > 117.5) {
      return 'primordial_dirt';
    }
    if (rotatedAngle < 120) return 'jade_forest';
    if (rotatedAngle < 240) return 'sunken_sea';
    return 'scorching_desert';
  }

  if (warpedDist < 1200) return 'starlight_frontier';
  if (warpedDist < 1320) return 'fossil_passage';
  return 'void_reach';
}

/**
 * Resolves the concentric biome at tile coordinates (tx, ty) matching Section 4.3.
 */
export function getBiomeIdAt(tx: number, ty: number, config: WorldConfig): BiomeId {
  return resolveBiomeIdWithDist(
    tx,
    ty,
    Math.hypot(tx, ty),
    getSeedConstants(config.seed),
    config.biomeChaos,
  );
}

export function getBiomeAt(tx: number, ty: number, config: WorldConfig): BiomeDef {
  return getBiomeDef(getBiomeIdAt(tx, ty, config));
}

export function isTileWalkable(cell: number): boolean {
  if (getWallId(cell) !== WallId.None) return false;
  const ov = getOverlayId(cell);
  if (OVERLAY_BLOCKS_MOVEMENT[ov] === 1) return false;
  if (OVERLAY_IS_BRIDGE[ov] === 1) return true;
  return GROUND_WALKABLE[getGroundId(cell)] === 1;
}

export function doesTileBlockLight(cell: number): boolean {
  return WALL_BLOCKS_LIGHT[(cell >>> 8) & 0xff] === 1;
}

export interface BossArenaPlacement {
  bossId?: string;
  biomeId: BiomeId;
  x: number;
  y: number;
  radius: number;
  ground: GroundId;
}

const VOID_BOSS_RADIUS: Record<string, number> = {
  boss_abyssal_eclipse: 16,
  boss_nimruza: 13,
  boss_oblidra: 14,
};

function buildVoidReachChambers(): {
  x: number;
  y: number;
  radius: number;
  ground: GroundId;
  bossId?: string;
}[] {
  const voidBosses = ALL_BOSSES.filter((b) => b.biomeId === 'void_reach' && b.spawnAnchor);
  const eclipse = voidBosses.find((b) => b.id === 'boss_abyssal_eclipse');
  const others = voidBosses.filter((b) => b.id !== 'boss_abyssal_eclipse');
  const ordered = eclipse ? [eclipse, ...others] : voidBosses;

  const chambers: {
    x: number;
    y: number;
    radius: number;
    ground: GroundId;
    bossId?: string;
  }[] = ordered.map((b) => ({
    bossId: b.id,
    x: b.spawnAnchor!.x,
    y: b.spawnAnchor!.y,
    radius: VOID_BOSS_RADIUS[b.id] ?? 13,
    ground: GroundId.VoidRift,
  }));

  const cx = eclipse?.spawnAnchor?.x ?? 0;
  const cy = eclipse?.spawnAnchor?.y ?? 1750;
  chambers.push(
    { x: cx + 35, y: cy - 40, radius: 9, ground: GroundId.VoidRift },
    { x: cx + 35, y: cy + 40, radius: 9, ground: GroundId.VoidRift },
    { x: cx - 35, y: cy + 40, radius: 9, ground: GroundId.VoidRift },
    { x: cx - 35, y: cy - 40, radius: 9, ground: GroundId.VoidRift },
  );
  return chambers;
}

export const VOID_REACH_CHAMBERS: { x: number; y: number; radius: number; ground: GroundId; bossId?: string }[] =
  buildVoidReachChambers();

interface BossArenaSpec {
  bossId: string;
  biomeId: BiomeId;
  baseDist: number;
  rotatedDeg: number;
  radius: number;
  ground: GroundId;
  postBarrier?: boolean;
}

/**
 * Polar boss arena specifications in the biome-rotated coordinate frame.
 * Every sector-biome boss is placed cleanly inside its biome sector for any world seed,
 * and every post-barrier boss is kept safely beyond Great Barrier + wave margin.
 */
const BOSS_ARENA_SPECS: readonly BossArenaSpec[] = [
  // Arc 1
  { bossId: 'boss_glurch_slime', biomeId: 'primordial_dirt', baseDist: 64, rotatedDeg: 270, radius: 11, ground: GroundId.Dirt },
  { bossId: 'boss_ghorm_worm', biomeId: 'red_clay', baseDist: 230, rotatedDeg: 90, radius: 12, ground: GroundId.Clay },
  { bossId: 'boss_malugaz_mage', biomeId: 'ancient_stone', baseDist: 265, rotatedDeg: 270, radius: 12, ground: GroundId.Stone },
  // Arc 2 (outside Great Barrier: 470 + wave + radius + margin)
  { bossId: 'boss_jade_titan', biomeId: 'jade_forest', baseDist: 555, rotatedDeg: 60, radius: 13, ground: GroundId.Forest, postBarrier: true },
  { bossId: 'boss_sunken_titan', biomeId: 'sunken_sea', baseDist: 570, rotatedDeg: 180, radius: 13, ground: GroundId.SunkenSand, postBarrier: true },
  { bossId: 'boss_desert_titan', biomeId: 'scorching_desert', baseDist: 585, rotatedDeg: 300, radius: 13, ground: GroundId.DesertSand, postBarrier: true },
  // Arc 3
  { bossId: 'boss_hydra_wood', biomeId: 'jade_forest', baseDist: 760, rotatedDeg: 84, radius: 14, ground: GroundId.Forest, postBarrier: true },
  { bossId: 'boss_hydra_frost', biomeId: 'sunken_sea', baseDist: 810, rotatedDeg: 180, radius: 14, ground: GroundId.SunkenSand, postBarrier: true },
  { bossId: 'boss_hydra_flame', biomeId: 'starlight_frontier', baseDist: 1095, rotatedDeg: 215, radius: 14, ground: GroundId.Crystal, postBarrier: true },
  // Arc 4
  { bossId: 'boss_core_commander', biomeId: 'starlight_frontier', baseDist: 1100, rotatedDeg: 35, radius: 15, ground: GroundId.Crystal, postBarrier: true },
  // Arc 5
  { bossId: 'boss_hive_mother', biomeId: 'red_clay', baseDist: 305, rotatedDeg: 45, radius: 11, ground: GroundId.Clay },
  { bossId: 'boss_ivy_slime', biomeId: 'jade_forest', baseDist: 640, rotatedDeg: 34, radius: 12, ground: GroundId.Forest, postBarrier: true },
  { bossId: 'boss_morpha_slime', biomeId: 'sunken_sea', baseDist: 645, rotatedDeg: 150, radius: 12, ground: GroundId.SunkenSand, postBarrier: true },
  { bossId: 'boss_igneous_slime', biomeId: 'scorching_desert', baseDist: 690, rotatedDeg: 274, radius: 12, ground: GroundId.DesertSand, postBarrier: true },
  { bossId: 'boss_atlantean_worm', biomeId: 'sunken_sea', baseDist: 715, rotatedDeg: 210, radius: 13, ground: GroundId.SunkenSand, postBarrier: true },
  { bossId: 'boss_crystal_warden', biomeId: 'starlight_frontier', baseDist: 1095, rotatedDeg: 330, radius: 13, ground: GroundId.Crystal, postBarrier: true },
  { bossId: 'boss_fossil_behemoth', biomeId: 'fossil_passage', baseDist: 1260, rotatedDeg: 160, radius: 14, ground: GroundId.Fossil, postBarrier: true },
];

const bossArenasCache = new Map<string, BossArenaPlacement[]>();

/**
 * Computes deterministic, seed-aligned boss arena placements for a given WorldConfig.
 */
export function getBossArenasForConfig(config: WorldConfig): BossArenaPlacement[] {
  const cacheKey = `${config.seed}:${config.biomeChaos}`;
  const cached = bossArenasCache.get(cacheKey);
  if (cached) return cached;

  if (bossArenasCache.size >= 32) {
    const oldest = bossArenasCache.keys().next().value;
    if (oldest !== undefined) bossArenasCache.delete(oldest);
  }

  const constants = getSeedConstants(config.seed);
  const maxWave = BOUNDARY_WAVE_AMPLITUDE * Math.max(0, config.biomeChaos);
  const outerSafetyFloor = Math.ceil(470 + maxWave + 22);

  const arenas: BossArenaPlacement[] = BOSS_ARENA_SPECS.map((spec) => {
    let dist = spec.baseDist;
    if (spec.postBarrier) {
      dist = Math.max(dist, outerSafetyFloor + spec.radius);
    }
    const worldDeg = (((spec.rotatedDeg - constants.seedRotation) % 360) + 360) % 360;
    const rad = (worldDeg * Math.PI) / 180;
    return {
      bossId: spec.bossId,
      biomeId: spec.biomeId,
      x: Math.round(Math.cos(rad) * dist),
      y: Math.round(Math.sin(rad) * dist),
      radius: spec.radius,
      ground: spec.ground,
    };
  });

  for (const ch of VOID_REACH_CHAMBERS) {
    arenas.push({
      bossId: ch.bossId,
      biomeId: 'void_reach',
      x: ch.x,
      y: ch.y,
      radius: ch.radius,
      ground: ch.ground,
    });
  }

  bossArenasCache.set(cacheKey, arenas);
  return arenas;
}

/**
 * Returns the deterministic seed-aligned spawn coordinates for a boss ID.
 */
export function getBossSpawnAnchorForConfig(
  bossId: string,
  config: WorldConfig,
): { x: number; y: number } | null {
  const arenas = getBossArenasForConfig(config);
  const match = arenas.find((a) => a.bossId === bossId);
  return match ? { x: match.x, y: match.y } : null;
}

/**
 * Resolves a boss definition's spawn anchor tuple [x, y] deterministically for a WorldConfig.
 */
export function resolveBossAnchor(
  bossDef: { id: string; spawnAnchor?: { x: number; y: number } | [number, number] },
  config: WorldConfig,
): [number, number] {
  const resolved = getBossSpawnAnchorForConfig(bossDef.id, config);
  if (resolved) return [resolved.x, resolved.y];
  if (Array.isArray(bossDef.spawnAnchor)) {
    return [bossDef.spawnAnchor[0], bossDef.spawnAnchor[1]];
  }
  if (bossDef.spawnAnchor) {
    return [bossDef.spawnAnchor.x, bossDef.spawnAnchor.y];
  }
  return [0, 0];
}

export interface RuinRoomPlacement {
  cx: number;
  cy: number;
  centerTx: number;
  centerTy: number;
  halfSize: number;
  biomeId: BiomeId;
  groundId: GroundId;
  wallId: WallId;
}

/**
 * Deterministically selects an optional 5x5 ancient ruin treasure room wholly inside
 * chunk (cx, cy), away from spawn sanctuary, boss arenas, inner chasm, and Great Barrier.
 */
export function getRuinRoomPlacementForChunk(
  cx: number,
  cy: number,
  config: WorldConfig,
): RuinRoomPlacement | null {
  if (hash2D(cx, cy, config.seed + 29137) >= 0.28) return null;

  const halfSize = 2;
  const localX = 12 + Math.floor(hash2D(cx, cy, config.seed + 29153) * 40);
  const localY = 12 + Math.floor(hash2D(cx, cy, config.seed + 29173) * 40);
  const centerTx = cx * CHUNK_SIZE + localX;
  const centerTy = cy * CHUNK_SIZE + localY;
  const dist = Math.hypot(centerTx, centerTy);
  if (dist <= SPAWN_SAFE_RADIUS + 26 || dist >= WORLD_RADIUS_LIMIT - 20) return null;

  const biomeId = getBiomeIdAt(centerTx, centerTy, config);
  if (biomeId === 'inner_chasm' || biomeId === 'great_barrier') return null;

  // Reject if any corner touches a forbidden ring biome
  const corners: Array<[number, number]> = [
    [centerTx - halfSize, centerTy - halfSize],
    [centerTx + halfSize, centerTy - halfSize],
    [centerTx - halfSize, centerTy + halfSize],
    [centerTx + halfSize, centerTy + halfSize],
  ];
  for (let i = 0; i < corners.length; i++) {
    const cornerBiome = getBiomeIdAt(corners[i][0], corners[i][1], config);
    if (cornerBiome === 'inner_chasm' || cornerBiome === 'great_barrier') return null;
  }

  const allArenas = getBossArenasForConfig(config);
  for (let i = 0; i < allArenas.length; i++) {
    const a = allArenas[i];
    const dx = centerTx - a.x;
    const dy = centerTy - a.y;
    const minDist = a.radius + 8;
    if (dx * dx + dy * dy <= minDist * minDist) return null;
  }

  const biomeDef = getBiomeDef(biomeId);
  const wallId =
    biomeDef.wallId !== WallId.None &&
    biomeDef.wallId !== WallId.GreatBarrier &&
    biomeDef.wallId !== WallId.Obsidian
      ? biomeDef.wallId
      : WallId.Stone;

  return {
    cx,
    cy,
    centerTx,
    centerTy,
    halfSize,
    biomeId,
    groundId: GroundId.Sanctuary,
    wallId,
  };
}

/**
 * Generates a single 64x64 chunk deterministically.
 */
export function generateChunkCells(cx: number, cy: number, config: WorldConfig): Uint32Array {
  const cells = new Uint32Array(CHUNK_TILE_COUNT);
  const startX = cx * CHUNK_SIZE;
  const startY = cy * CHUNK_SIZE;
  const endX = startX + CHUNK_SIZE - 1;
  const endY = startY + CHUNK_SIZE - 1;

  // Pre-filter arenas intersecting this chunk's AABB so the inner 4,096-tile loop skips irrelevant arenas
  const allArenas = getBossArenasForConfig(config);
  const chunkArenas: BossArenaPlacement[] = [];
  for (let i = 0; i < allArenas.length; i++) {
    const a = allArenas[i];
    if (
      a.x + a.radius >= startX &&
      a.x - a.radius <= endX &&
      a.y + a.radius >= startY &&
      a.y - a.radius <= endY
    ) {
      chunkArenas.push(a);
    }
  }

  const seed = config.seed;
  const biomeChaos = config.biomeChaos;
  const cavernDensity = config.cavernDensity;
  const oreDensity = config.oreDensity;
  const tunnelThresh = 0.095 * cavernDensity;
  const constants = getSeedConstants(seed);

  for (let ly = 0; ly < CHUNK_SIZE; ly++) {
    const ty = startY + ly;
    for (let lx = 0; lx < CHUNK_SIZE; lx++) {
      const tx = startX + lx;
      const idx = localIndex(lx, ly);
      const dist = Math.hypot(tx, ty);

      // World outer rim: indestructible obsidian
      if (dist > WORLD_RADIUS_LIMIT) {
        cells[idx] = packCell(GroundId.VoidRift, WallId.Obsidian, OverlayId.None);
        continue;
      }

      // Stamp open circular arenas for bosses & Void Reach chambers (never punching through Great Barrier)
      if (chunkArenas.length > 0) {
        let stampedArena = false;
        for (let i = 0; i < chunkArenas.length; i++) {
          const arena = chunkArenas[i];
          const adx = tx - arena.x;
          const ady = ty - arena.y;
          if (adx * adx + ady * ady <= arena.radius * arena.radius) {
            if (resolveBiomeIdWithDist(tx, ty, dist, constants, biomeChaos) === 'great_barrier') {
              break;
            }
            const torchRing = Math.max(5, Math.min(8, Math.floor(arena.radius * 0.65)));
            const isTorch =
              (Math.abs(adx) === torchRing && ady === 0) ||
              (Math.abs(ady) === torchRing && adx === 0);
            cells[idx] = packCell(
              arena.ground,
              WallId.None,
              isTorch ? OverlayId.Torch : OverlayId.None,
            );
            stampedArena = true;
            break;
          }
        }
        if (stampedArena) continue;
      }

      // Guaranteed illuminated Abyssal Core sanctuary chamber at (0, 0)
      if (dist <= SPAWN_SAFE_RADIUS + 2) {
        const isInnerRing = dist <= 5.6;
        const isChamberFloor = dist <= SPAWN_SAFE_RADIUS - 0.5;
        // 4 cardinal corridors (>= 3 tiles wide) leading out into the cavern
        const inCardinalCorridor =
          (Math.abs(tx) <= 1 && Math.abs(ty) <= SPAWN_SAFE_RADIUS + 3) ||
          (Math.abs(ty) <= 1 && Math.abs(tx) <= SPAWN_SAFE_RADIUS + 3);

        if (tx === 0 && ty === 0) {
          cells[idx] = packCell(GroundId.Sanctuary, WallId.None, OverlayId.CorePedestal);
          continue;
        }
        if (Math.abs(tx) === 4 && Math.abs(ty) === 4) {
          cells[idx] = packCell(GroundId.Sanctuary, WallId.None, OverlayId.Torch);
          continue;
        }
        if (isInnerRing) {
          cells[idx] = packCell(GroundId.Sanctuary, WallId.None, OverlayId.None);
          continue;
        }
        if (isChamberFloor || inCardinalCorridor) {
          // Place a couple of friendly glowing mushrooms on the chamber rim
          const isMushroom =
            (tx === -6 && ty === 2) ||
            (tx === 6 && ty === -2) ||
            (tx === 2 && ty === 6);
          cells[idx] = packCell(
            GroundId.Dirt,
            WallId.None,
            isMushroom ? OverlayId.GlowMushroom : OverlayId.None,
          );
          continue;
        }
        // Rich introductory copper ore wall pocket & ancient wood root pockets right outside sanctuary
        const nearOre =
          (tx === 10 && ty === 2) ||
          (tx === 10 && ty === -2) ||
          (tx === -10 && ty === 2) ||
          (tx === 2 && ty === -10) ||
          (tx === -2 && ty === 10);
        const nearWoodRoot =
          !nearOre &&
          ((tx === 10 && ty === 4) ||
            (tx === -10 && ty === -4) ||
            (tx === 4 && ty === 10) ||
            (tx === -4 && ty === -10));
        cells[idx] = packCell(
          GroundId.Dirt,
          nearWoodRoot ? WallId.Wood : WallId.Dirt,
          nearOre ? OverlayId.OreCopper : OverlayId.None,
        );
        continue;
      }

      const biome = getBiomeDef(resolveBiomeIdWithDist(tx, ty, dist, constants, biomeChaos));

      // Inner chasm ring (140..150): dramatic canyon with rocky stepping-stone islands & cardinal crossings
      if (biome.id === 'inner_chasm') {
        const islandNoise = fbm2D(tx * 0.16, ty * 0.16, seed + 2207, 2);
        const onCardinalCrossing =
          (Math.abs(tx) <= 1 || Math.abs(ty) <= 1) && (dist < 143.5 || dist > 146.5);
        const isRockyIsland = islandNoise > 0.54;
        if (onCardinalCrossing) {
          cells[idx] = packCell(GroundId.Stone, WallId.None, OverlayId.None);
        } else if (isRockyIsland) {
          const isPillar = islandNoise > 0.72;
          const isOrePillar = isPillar && hash2D(tx, ty, seed + 2251) < 0.28;
          cells[idx] = packCell(
            GroundId.Dirt,
            isPillar ? WallId.Dirt : WallId.None,
            isOrePillar ? OverlayId.OreCopper : OverlayId.None,
          );
        } else {
          cells[idx] = packCell(GroundId.Void, WallId.None, OverlayId.None);
        }
        continue;
      }

      // Great Barrier ring (450..470): solid seal wall
      if (biome.id === 'great_barrier') {
        cells[idx] = packCell(GroundId.Stone, WallId.GreatBarrier, OverlayId.None);
        continue;
      }

      // FBM chamber test first; skip Voronoi edge calculation when already open chamber
      const caveNoise = fbm2D(tx * 0.075, ty * 0.075, seed + 911, 3);
      const isChamber = caveNoise < (1 - biome.wallDensity) * cavernDensity;
      const isTunnel = !isChamber && voronoiEdgeDist(tx * 0.055, ty * 0.055, seed + 307) < tunnelThresh;

      let groundId = biome.groundId;
      let wallId = WallId.None;
      let overlayId = OverlayId.None;

      if (isTunnel || isChamber) {
        const waterNoise = fbm2D(tx * 0.045, ty * 0.045, seed + 1777, 3);
        // Open floor — occasionally water, lava (desert), or chasm pockets
        if (biome.id === 'sunken_sea' && waterNoise > 0.53) {
          groundId = GroundId.Water;
        } else if (biome.id === 'scorching_desert' && waterNoise > 0.72) {
          groundId = GroundId.Lava;
        } else if (waterNoise > 0.76 && dist > 22) {
          groundId = GroundId.Water;
        } else if (waterNoise < 0.16 && dist > 36 && biome.id !== 'primordial_dirt') {
          groundId = GroundId.Void;
        }

        // Ambient bioluminescent mushrooms in open dirt/forest caverns
        if (
          groundId === biome.groundId &&
          (biome.id === 'primordial_dirt' || biome.id === 'jade_forest' || biome.id === 'red_clay')
        ) {
          const propRoll = hash2D(tx, ty, seed + 4211);
          if (propRoll < 0.014) {
            overlayId = OverlayId.GlowMushroom;
          }
        }

        // Deterministic natural giant ore boulders in open caverns (outside sanctuary & arenas)
        if (
          overlayId === OverlayId.None &&
          groundId === biome.groundId &&
          dist > SPAWN_SAFE_RADIUS + 4 &&
          (tx & 7) === 3 &&
          (ty & 7) === 3 &&
          hash2D(tx, ty, seed + 13107) < 0.08
        ) {
          if (biome.id === 'primordial_dirt') {
            overlayId = OverlayId.OreBoulderCopper;
          } else if (biome.id === 'red_clay') {
            overlayId = OverlayId.OreBoulderTin;
          } else if (biome.id === 'ancient_stone') {
            overlayId = OverlayId.OreBoulderIron;
          } else if (biome.id === 'jade_forest') {
            overlayId = OverlayId.OreBoulderCrimson;
          } else if (
            biome.id === 'sunken_sea' ||
            biome.id === 'scorching_desert' ||
            biome.id === 'starlight_frontier' ||
            biome.id === 'fossil_passage' ||
            biome.id === 'void_reach'
          ) {
            overlayId = OverlayId.OreBoulderGold;
          }
        }
      } else {
        // Solid wall with embedded ore veins (hash gate skips FBM for non-candidate tiles)
        wallId = biome.wallId;
        const oreRoll = hash2D(tx, ty, seed + 8831);
        const threshold = biome.oreChance * oreDensity;
        if (biome.primaryOreId !== OverlayId.None && oreRoll < threshold * 2.4) {
          const oreCluster = fbm2D(tx * 0.18, ty * 0.18, seed + 6011, 2);
          if (oreCluster > 0.62) {
            overlayId =
              oreRoll < threshold * 0.65 && biome.secondaryOreId !== OverlayId.None
                ? biome.secondaryOreId
                : biome.primaryOreId;
          }
        }
        if (
          overlayId === OverlayId.None &&
          (biome.id === 'primordial_dirt' || biome.id === 'jade_forest')
        ) {
          // Natural underground tree roots / timber veins
          const woodRoll = hash2D(tx, ty, seed + 9127);
          const isDirtBiome = biome.id === 'primordial_dirt';
          if (woodRoll < (isDirtBiome ? 0.28 : 0.42)) {
            const woodCluster = fbm2D(tx * 0.17, ty * 0.17, seed + 7331, 2);
            if (woodCluster > (isDirtBiome ? 0.66 : 0.58)) {
              wallId = WallId.Wood;
            }
          }
        }
      }

      cells[idx] = packCell(groundId, wallId, overlayId);
    }
  }

  return cells;
}

/**
 * Computes deterministic wild cattle spawns for a newly generated chunk,
 * ensuring every cattle species (including Wool Bambuck for ranch_wool) is
 * reachable in normal exploration without demo kits.
 */
export function getWildCattleSpawnsInChunk(
  cx: number,
  cy: number,
  cells: Uint32Array,
  config: WorldConfig,
): { speciesId: string; x: number; y: number }[] {
  if (hash2D(cx, cy, config.seed + 17713) >= 0.55) return [];

  const startX = cx * CHUNK_SIZE;
  const startY = cy * CHUNK_SIZE;
  const allArenas = getBossArenasForConfig(config);

  for (let ly = 4; ly < CHUNK_SIZE - 4; ly += 4) {
    for (let lx = 4; lx < CHUNK_SIZE - 4; lx += 4) {
      const tx = startX + lx;
      const ty = startY + ly;
      if (Math.hypot(tx, ty) <= SPAWN_SAFE_RADIUS + 4) continue;

      const cell = cells[localIndex(lx, ly)];
      if (!isTileWalkable(cell)) continue;
      if (getOverlayId(cell) !== OverlayId.None) continue;

      const inArena = allArenas.some((a) => {
        const dx = tx - a.x;
        const dy = ty - a.y;
        return dx * dx + dy * dy <= (a.radius + 2) * (a.radius + 2);
      });
      if (inArena) continue;

      const biomeId = getBiomeIdAt(tx, ty, config);
      const matching = ALL_CATTLE_SPECIES.filter((s) => s.biomeId === biomeId);
      if (matching.length === 0) continue;

      const pickIdx = Math.floor(hash2D(tx, ty, config.seed + 19333) * matching.length) % matching.length;
      return [{ speciesId: matching[pickIdx].id, x: tx + 0.5, y: ty + 0.5 }];
    }
  }
  return [];
}

export const DEFAULT_WORLD_CONFIG: WorldConfig = {
  seed: 20260417,
  biomeChaos: 0.75,
  oreDensity: 1.0,
  cavernDensity: 1.0,
};
