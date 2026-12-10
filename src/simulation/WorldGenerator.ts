import {
  BOUNDARY_WAVE_AMPLITUDE,
  SPAWN_SAFE_RADIUS,
  WORLD_RADIUS_LIMIT,
  getBiomeDef,
  getGroundDef,
  getOverlayDef,
  getWallDef,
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

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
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
  let f1 = 999;
  let f2 = 999;
  let nearestHash = 0;

  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = xi + dx;
      const cy = yi + dy;
      const px = cx + hash2D(cx, cy, seed + 17);
      const py = cy + hash2D(cx, cy, seed + 53);
      const dist = Math.hypot(x - px, y - py);
      if (dist < f1) {
        f2 = f1;
        f1 = dist;
        nearestHash = hash2D(cx, cy, seed + 131);
      } else if (dist < f2) {
        f2 = dist;
      }
    }
  }
  return { f1, edgeDist: f2 - f1, cellHash: nearestHash };
}

/**
 * Deterministic angular convolution smoothing for organic biome boundaries.
 */
function boundaryConvolutionOffset(angle: number, seed: number, chaos: number): number {
  const phase1 = hash2D(11, 23, seed) * Math.PI * 2;
  const phase2 = hash2D(37, 41, seed) * Math.PI * 2;
  const phase3 = hash2D(59, 73, seed) * Math.PI * 2;
  // 5-tap angular kernel convolution over harmonic waves
  let sum = 0;
  const kernel = [0.1, 0.2, 0.4, 0.2, 0.1];
  for (let k = -2; k <= 2; k++) {
    const a = angle + k * 0.08;
    const wave =
      Math.sin(a * 3 + phase1) * 0.55 +
      Math.sin(a * 7 + phase2) * 0.3 +
      Math.cos(a * 11 + phase3) * 0.15;
    sum += wave * kernel[k + 2];
  }
  return sum * BOUNDARY_WAVE_AMPLITUDE * chaos;
}

/**
 * Resolves the concentric biome at tile coordinates (tx, ty) matching Section 4.3.
 */
export function getBiomeIdAt(tx: number, ty: number, config: WorldConfig): BiomeId {
  const dist = Math.hypot(tx, ty);
  const angle = Math.atan2(ty, tx); // -PI..PI
  const normalizedAngle = ((angle * 180) / Math.PI + 360) % 360;
  const seedRotation = hash2D(7, 13, config.seed) * 360;
  const rotatedAngle = (normalizedAngle + seedRotation) % 360;

  const wave = boundaryConvolutionOffset(angle, config.seed, config.biomeChaos);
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

export function getBiomeAt(tx: number, ty: number, config: WorldConfig): BiomeDef {
  return getBiomeDef(getBiomeIdAt(tx, ty, config));
}

export function isTileWalkable(cell: number): boolean {
  const wallId = getWallId(cell);
  if (wallId !== WallId.None) return false;
  const overlayId = getOverlayId(cell);
  const overlayDef = getOverlayDef(overlayId);
  if (overlayDef?.blocksMovement) return false;
  if (overlayDef?.isBridge) return true;
  const groundDef = getGroundDef(getGroundId(cell));
  return groundDef.walkable;
}

export function doesTileBlockLight(cell: number): boolean {
  const wallId = getWallId(cell);
  if (wallId === WallId.None) return false;
  const wallDef = getWallDef(wallId);
  return wallDef ? wallDef.blocksLight : false;
}

export const VOID_REACH_CHAMBERS: { x: number; y: number; radius: number; ground: GroundId }[] = [
  // Void Reach Central Chamber + 6 surrounding Sub-Chambers (Section 4.3)
  { x: 1410, y: 120, radius: 16, ground: GroundId.VoidRift },
  { x: 1380, y: 0, radius: 11, ground: GroundId.VoidRift },
  { x: 1445, y: 80, radius: 9, ground: GroundId.VoidRift },
  { x: 1445, y: 160, radius: 9, ground: GroundId.VoidRift },
  { x: 1370, y: 165, radius: 9, ground: GroundId.VoidRift },
  { x: 1370, y: 75, radius: 9, ground: GroundId.VoidRift },
  { x: 0, y: -1390, radius: 13, ground: GroundId.VoidRift },
];

const BOSS_ARENAS: { x: number; y: number; radius: number; ground: GroundId }[] = [
  // Arc 1
  { x: 0, y: -64, radius: 11, ground: GroundId.Dirt },
  { x: 165, y: 12, radius: 12, ground: GroundId.Clay },
  { x: -250, y: -20, radius: 12, ground: GroundId.Stone },
  // Arc 2
  { x: 420, y: -220, radius: 13, ground: GroundId.Forest },
  { x: -180, y: 540, radius: 13, ground: GroundId.SunkenSand },
  { x: -520, y: -380, radius: 13, ground: GroundId.DesertSand },
  // Arc 3
  { x: 660, y: -140, radius: 14, ground: GroundId.Forest },
  { x: -120, y: 760, radius: 14, ground: GroundId.SunkenSand },
  { x: -780, y: -460, radius: 14, ground: GroundId.Crystal },
  // Arc 4
  { x: 880, y: 460, radius: 15, ground: GroundId.Crystal },
  // Arc 5
  { x: 195, y: -110, radius: 11, ground: GroundId.Clay },
  { x: 460, y: 240, radius: 12, ground: GroundId.Forest },
  { x: -340, y: 480, radius: 12, ground: GroundId.SunkenSand },
  { x: -620, y: -210, radius: 12, ground: GroundId.DesertSand },
  { x: 140, y: 640, radius: 13, ground: GroundId.SunkenSand },
  { x: 960, y: -320, radius: 13, ground: GroundId.Crystal },
  { x: -1150, y: 420, radius: 14, ground: GroundId.Fossil },
  ...VOID_REACH_CHAMBERS,
];

/**
 * Generates a single 64x64 chunk deterministically.
 */
export function generateChunkCells(cx: number, cy: number, config: WorldConfig): Uint32Array {
  const cells = new Uint32Array(CHUNK_TILE_COUNT);
  const startX = cx * CHUNK_SIZE;
  const startY = cy * CHUNK_SIZE;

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

      // Stamp open circular arenas for all 20 bosses & Void Reach chambers with perimeter torches
      let stampedArena = false;
      for (const arena of BOSS_ARENAS) {
        const adx = tx - arena.x;
        const ady = ty - arena.y;
        const adist = Math.hypot(adx, ady);
        if (adist <= arena.radius) {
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
        // Rich introductory copper ore wall pocket right outside sanctuary
        const nearOre =
          (tx === 10 && ty === 2) ||
          (tx === 10 && ty === -2) ||
          (tx === -10 && ty === 2) ||
          (tx === 2 && ty === -10) ||
          (tx === -2 && ty === 10);
        cells[idx] = packCell(
          GroundId.Dirt,
          WallId.Dirt,
          nearOre ? OverlayId.OreCopper : OverlayId.None,
        );
        continue;
      }

      const biome = getBiomeAt(tx, ty, config);

      // Inner chasm ring (140..150): bridgeable chasm with small rocky islands
      if (biome.id === 'inner_chasm') {
        const bridgeHint = Math.abs(tx) <= 1 && ty < 0 && dist < 143;
        cells[idx] = packCell(
          bridgeHint ? GroundId.Dirt : GroundId.Void,
          WallId.None,
          OverlayId.None,
        );
        continue;
      }

      // Great Barrier ring (450..470): solid seal wall
      if (biome.id === 'great_barrier') {
        cells[idx] = packCell(GroundId.Stone, WallId.GreatBarrier, OverlayId.None);
        continue;
      }

      // Voronoi tunnels & chambers + FBM wall pockets
      const vor = voronoi2D(tx * 0.055, ty * 0.055, config.seed + 307);
      const caveNoise = fbm2D(tx * 0.075, ty * 0.075, config.seed + 911, 3);
      const waterNoise = fbm2D(tx * 0.045, ty * 0.045, config.seed + 1777, 3);

      // Winding Voronoi corridor passages ensure explorable caverns everywhere
      const isTunnel = vor.edgeDist < 0.095 * config.cavernDensity;
      const isChamber = caveNoise < (1 - biome.wallDensity) * config.cavernDensity;

      let groundId = biome.groundId;
      let wallId = WallId.None;
      let overlayId = OverlayId.None;

      if (isTunnel || isChamber) {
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
          const propRoll = hash2D(tx, ty, config.seed + 4211);
          if (propRoll < 0.014) {
            overlayId = OverlayId.GlowMushroom;
          }
        }
      } else {
        // Solid wall with embedded ore veins
        wallId = biome.wallId;
        const oreCluster = fbm2D(tx * 0.18, ty * 0.18, config.seed + 6011, 2);
        const oreRoll = hash2D(tx, ty, config.seed + 8831);
        const threshold = biome.oreChance * config.oreDensity;
        if (oreCluster > 0.62 && oreRoll < threshold * 2.4 && biome.primaryOreId !== OverlayId.None) {
          overlayId =
            oreRoll < threshold * 0.65 && biome.secondaryOreId !== OverlayId.None
              ? biome.secondaryOreId
              : biome.primaryOreId;
        }
      }

      cells[idx] = packCell(groundId, wallId, overlayId);
    }
  }

  return cells;
}

export const DEFAULT_WORLD_CONFIG: WorldConfig = {
  seed: 20260417,
  biomeChaos: 0.75,
  oreDensity: 1.0,
  cavernDensity: 1.0,
};
