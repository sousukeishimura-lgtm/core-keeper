import { MINING_CONFIG } from '../data/registry';
import { BiomeId, MOB_CELL_SIZE } from '../types/world';

export interface MobSpawnCandidate {
  cellKey: string;
  tx: number;
  ty: number;
  enemyDefId: string;
}

interface WeightedMobEntry {
  id: string;
  weight: number;
}

const BIOME_MOB_POOLS: Partial<Record<BiomeId, readonly WeightedMobEntry[]>> = {
  primordial_dirt: [
    { id: 'slime_ling', weight: 0.7 },
    { id: 'cavern_brute', weight: 0.3 },
  ],
  red_clay: [
    { id: 'cavern_grub', weight: 0.6 },
    { id: 'clay_spitter', weight: 0.4 },
  ],
  ancient_stone: [
    { id: 'ruin_sentinel', weight: 0.75 },
    { id: 'cavern_grub', weight: 0.25 },
  ],
  jade_forest: [
    { id: 'jade_stalker', weight: 0.8 },
    { id: 'ruin_sentinel', weight: 0.2 },
  ],
  sunken_sea: [
    { id: 'sunken_crab', weight: 0.8 },
    { id: 'ruin_sentinel', weight: 0.2 },
  ],
  scorching_desert: [
    { id: 'desert_scorpion', weight: 0.8 },
    { id: 'ruin_sentinel', weight: 0.2 },
  ],
  starlight_frontier: [
    { id: 'crystal_golem', weight: 0.8 },
    { id: 'ruin_sentinel', weight: 0.2 },
  ],
  fossil_passage: [
    { id: 'fossil_hound', weight: 0.8 },
    { id: 'crystal_golem', weight: 0.2 },
  ],
  void_reach: [
    { id: 'void_wraith', weight: 0.8 },
    { id: 'crystal_golem', weight: 0.2 },
  ],
};

const OUTER_BIOMES = new Set<BiomeId>([
  'jade_forest',
  'sunken_sea',
  'scorching_desert',
  'starlight_frontier',
  'fossil_passage',
  'void_reach',
]);

// Deterministic offsets within 2–3 tiles for pack member placement around the cell anchor
const PACK_OFFSETS: readonly [number, number][] = [
  [2, 0],
  [-2, 0],
  [0, 2],
  [0, -2],
  [2, 2],
  [-2, 2],
  [2, -2],
  [-2, -2],
  [3, 1],
  [-3, 1],
  [1, 3],
  [-1, -3],
  [1, -2],
  [-1, 2],
  [2, -1],
  [-2, 1],
];

/**
 * Exact Section 4.1 16x16 Mob Spawn Grid:
 * Evaluates 16x16 cells within 208 tiles of the player on a 20-minute (1,200s) cycle,
 * spawning biome-specific packs while enforcing global mob cap and sanctuary safety radius.
 */
export class MobSpawnSystem {
  private cellLastSpawn = new Map<string, number>();

  public static getMobCellCoords(tx: number, ty: number): { mx: number; my: number; key: string } {
    const mx = Math.floor(tx / MOB_CELL_SIZE);
    const my = Math.floor(ty / MOB_CELL_SIZE);
    return { mx, my, key: `${mx},${my}` };
  }

  public static getBiomeEnemyPool(biomeId: BiomeId): string[] {
    const pool = BIOME_MOB_POOLS[biomeId];
    return pool ? pool.map((entry) => entry.id) : [];
  }

  public static pickEnemyForBiome(biomeId: BiomeId, rng: () => number = Math.random): string | null {
    const pool = BIOME_MOB_POOLS[biomeId];
    if (!pool || pool.length === 0) return null;
    if (pool.length === 1) return pool[0].id;

    let roll = rng();
    if (!Number.isFinite(roll) || roll < 0) roll = 0;
    if (roll >= 1) roll = 0.999999;

    let accum = 0;
    for (let i = 0; i < pool.length; i++) {
      accum += pool[i].weight;
      if (roll < accum) {
        return pool[i].id;
      }
    }
    return pool[pool.length - 1].id;
  }

  /**
   * Returns the number of currently tracked cooldown entries (for diagnostics & tests).
   */
  public getTrackedCellCount(): number {
    return this.cellLastSpawn.size;
  }

  /**
   * Checks 16x16 spawn cells in concentric rings out to 208 tiles (default) and returns
   * pack spawn candidates for cells whose 20-minute cycle has elapsed.
   * Evicts expired cooldown entries so memory never grows unboundedly.
   */
  public evaluateSpawns(params: {
    playerX: number;
    playerY: number;
    simTimeSec: number;
    activeRegularMobCount: number;
    maxRegularMobs?: number;
    maxRadiusTiles?: number;
    getBiomeId: (tx: number, ty: number) => BiomeId;
    isWalkable: (tx: number, ty: number) => boolean;
    rng?: () => number;
  }): MobSpawnCandidate[] {
    const cycleSec = MINING_CONFIG.mobSpawnCycleSec; // 1200s (20 min)

    // Evict expired cooldown entries to keep cellLastSpawn bounded
    for (const [key, lastTime] of this.cellLastSpawn.entries()) {
      if (params.simTimeSec - lastTime >= cycleSec) {
        this.cellLastSpawn.delete(key);
      }
    }

    const maxMobs = params.maxRegularMobs ?? 28;
    if (params.activeRegularMobCount >= maxMobs) return [];

    const rng = params.rng ?? Math.random;
    const radius = Math.max(16, params.maxRadiusTiles ?? MINING_CONFIG.mobSpawnRadiusTiles);
    const radiusSq = radius * radius;
    const minCellDistSq = 100; // 10^2
    const minCoreCellDistSq = 225; // 15^2
    const minTileDistSq = 121; // 11^2
    const minCoreTileDistSq = 144; // 12^2

    const pCell = MobSpawnSystem.getMobCellCoords(Math.floor(params.playerX), Math.floor(params.playerY));
    const maxCellOffset = Math.ceil(radius / MOB_CELL_SIZE);
    const results: MobSpawnCandidate[] = [];

    const tryCell = (dx: number, dy: number): boolean => {
      if (params.activeRegularMobCount + results.length >= maxMobs) return false;

      const mx = pCell.mx + dx;
      const my = pCell.my + dy;
      const cellCenterX = mx * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
      const cellCenterY = my * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
      const pdx = cellCenterX - params.playerX;
      const pdy = cellCenterY - params.playerY;
      const distFromPlayerSq = pdx * pdx + pdy * pdy;
      if (distFromPlayerSq > radiusSq || distFromPlayerSq < minCellDistSq) return true;
      const distFromCoreSq = cellCenterX * cellCenterX + cellCenterY * cellCenterY;
      if (distFromCoreSq < minCoreCellDistSq) return true;

      const key = `${mx},${my}`;
      const lastTime = this.cellLastSpawn.get(key);
      if (lastTime !== undefined && params.simTimeSec - lastTime < cycleSec) {
        return true;
      }

      // Try up to 4 random anchor spots inside this 16x16 cell
      for (let attempt = 0; attempt < 4; attempt++) {
        const tx = mx * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
        const ty = my * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
        const tdx = tx - params.playerX;
        const tdy = ty - params.playerY;
        const tileDistSq = tdx * tdx + tdy * tdy;
        if (tileDistSq < minTileDistSq || tileDistSq > radiusSq) continue;
        if (tx * tx + ty * ty <= minCoreTileDistSq) continue;
        if (!params.isWalkable(tx, ty)) continue;

        const anchorBiome = params.getBiomeId(tx, ty);
        const leadEnemyId = MobSpawnSystem.pickEnemyForBiome(anchorBiome, rng);
        if (!leadEnemyId) continue;

        // Mark 16x16 cell cooldown strictly once per triggered pack event
        this.cellLastSpawn.set(key, params.simTimeSec);
        results.push({ cellKey: key, tx, ty, enemyDefId: leadEnemyId });

        // Pack spawn: 2–3 mobs in inner biomes, 2–4 mobs in outer biomes (within maxMobs budget)
        const isOuter = OUTER_BIOMES.has(anchorBiome);
        const desiredPackSize = isOuter
          ? 2 + Math.floor(rng() * 3) // 2..4
          : 2 + Math.floor(rng() * 2); // 2..3
        const remainingBudget = maxMobs - (params.activeRegularMobCount + results.length);
        const extraToSpawn = Math.min(desiredPackSize - 1, remainingBudget);

        if (extraToSpawn > 0) {
          const startIdx = Math.floor(rng() * PACK_OFFSETS.length);
          let spawnedExtra = 0;
          for (let k = 0; k < PACK_OFFSETS.length && spawnedExtra < extraToSpawn; k++) {
            const [ox, oy] = PACK_OFFSETS[(startIdx + k) % PACK_OFFSETS.length];
            const ptx = tx + ox;
            const pty = ty + oy;
            const ptdx = ptx - params.playerX;
            const ptdy = pty - params.playerY;
            const pDistSq = ptdx * ptdx + ptdy * ptdy;
            if (pDistSq < minTileDistSq || pDistSq > radiusSq) continue;
            if (ptx * ptx + pty * pty <= minCoreTileDistSq) continue;
            if (!params.isWalkable(ptx, pty)) continue;

            const packBiome = params.getBiomeId(ptx, pty);
            const packEnemyId = MobSpawnSystem.pickEnemyForBiome(packBiome, rng);
            if (!packEnemyId) continue;

            results.push({ cellKey: key, tx: ptx, ty: pty, enemyDefId: packEnemyId });
            spawnedExtra++;
          }
        }
        break;
      }
      return true;
    };

    // Expand ring-by-ring from the player out to the full 208-tile radius:
    // prioritizes nearby active gameplay cells while still reaching outer rings up to 208 tiles.
    for (let ring = 0; ring <= maxCellOffset; ring++) {
      if (params.activeRegularMobCount + results.length >= maxMobs) return results;
      if (ring === 0) {
        if (!tryCell(0, 0)) return results;
        continue;
      }
      for (let dx = -ring; dx <= ring; dx++) {
        if (!tryCell(dx, -ring)) return results;
        if (!tryCell(dx, ring)) return results;
      }
      for (let dy = -ring + 1; dy <= ring - 1; dy++) {
        if (!tryCell(-ring, dy)) return results;
        if (!tryCell(ring, dy)) return results;
      }
    }

    return results;
  }

  public reset(): void {
    this.cellLastSpawn.clear();
  }
}
