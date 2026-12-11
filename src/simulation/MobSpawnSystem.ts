import { MINING_CONFIG } from '../data/registry';
import { BiomeId, MOB_CELL_SIZE } from '../types/world';

export interface MobSpawnCandidate {
  cellKey: string;
  tx: number;
  ty: number;
  enemyDefId: string;
}

/**
 * Exact Section 4.1 16x16 Mob Spawn Grid:
 * Evaluates 16x16 cells within 208 tiles of the player on a 20-minute (1,200s) cycle.
 */
export class MobSpawnSystem {
  private cellLastSpawn = new Map<string, number>();

  public static getMobCellCoords(tx: number, ty: number): { mx: number; my: number; key: string } {
    const mx = Math.floor(tx / MOB_CELL_SIZE);
    const my = Math.floor(ty / MOB_CELL_SIZE);
    return { mx, my, key: `${mx},${my}` };
  }

  public static pickEnemyForBiome(biomeId: BiomeId): string | null {
    switch (biomeId) {
      case 'primordial_dirt':
        return 'slime_ling';
      case 'red_clay':
        return 'cavern_grub';
      case 'ancient_stone':
      case 'jade_forest':
      case 'sunken_sea':
      case 'scorching_desert':
      case 'starlight_frontier':
      case 'fossil_passage':
      case 'void_reach':
        return 'ruin_sentinel';
      default:
        return null;
    }
  }

  /**
   * Returns the number of currently tracked cooldown entries (for diagnostics & tests).
   */
  public getTrackedCellCount(): number {
    return this.cellLastSpawn.size;
  }

  /**
   * Checks 16x16 spawn cells in concentric rings out to 208 tiles (default) and returns
   * spawn candidates for cells whose 20-minute cycle has elapsed.
   * Evicts expired cooldown entries so memory never grows unboundedly.
   */
  public evaluateSpawns(params: {
    playerX: number;
    playerY: number;
    simTimeSec: number;
    activeRegularMobCount: number;
    maxRegularMobs?: number;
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

    const maxMobs = params.maxRegularMobs ?? 12;
    if (params.activeRegularMobCount >= maxMobs) return [];

    const rng = params.rng ?? Math.random;
    const radius = MINING_CONFIG.mobSpawnRadiusTiles; // 208 tiles

    const pCell = MobSpawnSystem.getMobCellCoords(Math.floor(params.playerX), Math.floor(params.playerY));
    const maxCellOffset = Math.ceil(radius / MOB_CELL_SIZE);
    const results: MobSpawnCandidate[] = [];

    const tryCell = (dx: number, dy: number): boolean => {
      if (params.activeRegularMobCount + results.length >= maxMobs) return false;

      const mx = pCell.mx + dx;
      const my = pCell.my + dy;
      const key = `${mx},${my}`;

      const cellCenterX = mx * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
      const cellCenterY = my * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
      const distFromPlayer = Math.hypot(cellCenterX - params.playerX, cellCenterY - params.playerY);
      const distFromCore = Math.hypot(cellCenterX, cellCenterY);

      if (distFromPlayer > radius || distFromPlayer < 10 || distFromCore < 15) return true;

      const lastTime = this.cellLastSpawn.get(key);
      if (lastTime !== undefined && params.simTimeSec - lastTime < cycleSec) {
        return true;
      }

      // Try up to 4 random spots inside this 16x16 cell
      for (let attempt = 0; attempt < 4; attempt++) {
        const tx = mx * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
        const ty = my * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
        const tileDist = Math.hypot(tx - params.playerX, ty - params.playerY);
        if (tileDist < 11 || tileDist > radius) continue;
        if (!params.isWalkable(tx, ty)) continue;

        const enemyDefId = MobSpawnSystem.pickEnemyForBiome(params.getBiomeId(tx, ty));
        if (!enemyDefId) continue;

        this.cellLastSpawn.set(key, params.simTimeSec);
        results.push({ cellKey: key, tx, ty, enemyDefId });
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
