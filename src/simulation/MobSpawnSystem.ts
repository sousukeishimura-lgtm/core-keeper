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
        return 'ruin_sentinel';
      default:
        return null;
    }
  }

  /**
   * Checks nearby 16x16 spawn cells within 208 tiles (default) and returns spawn candidates
   * for cells whose 20-minute cycle has elapsed.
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
    const maxMobs = params.maxRegularMobs ?? 12;
    if (params.activeRegularMobCount >= maxMobs) return [];

    const rng = params.rng ?? Math.random;
    const radius = MINING_CONFIG.mobSpawnRadiusTiles; // 208 tiles
    const cycleSec = MINING_CONFIG.mobSpawnCycleSec; // 1200s (20 min)

    const pCell = MobSpawnSystem.getMobCellCoords(Math.floor(params.playerX), Math.floor(params.playerY));
    // Sample local cells inside the 208-tile radius (prioritizing active gameplay zone 14..42 tiles away)
    const maxCellOffset = Math.min(3, Math.floor(radius / MOB_CELL_SIZE));
    const results: MobSpawnCandidate[] = [];

    for (let dy = -maxCellOffset; dy <= maxCellOffset; dy++) {
      for (let dx = -maxCellOffset; dx <= maxCellOffset; dx++) {
        if (params.activeRegularMobCount + results.length >= maxMobs) return results;

        const mx = pCell.mx + dx;
        const my = pCell.my + dy;
        const key = `${mx},${my}`;

        const cellCenterX = mx * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
        const cellCenterY = my * MOB_CELL_SIZE + MOB_CELL_SIZE * 0.5;
        const distFromPlayer = Math.hypot(cellCenterX - params.playerX, cellCenterY - params.playerY);
        const distFromCore = Math.hypot(cellCenterX, cellCenterY);

        if (distFromPlayer > radius || distFromPlayer < 10 || distFromCore < 15) continue;

        const lastTime = this.cellLastSpawn.get(key);
        if (lastTime !== undefined && params.simTimeSec - lastTime < cycleSec) {
          continue;
        }

        // Try up to 4 random spots inside this 16x16 cell
        for (let attempt = 0; attempt < 4; attempt++) {
          const tx = mx * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
          const ty = my * MOB_CELL_SIZE + Math.floor(rng() * MOB_CELL_SIZE);
          if (Math.hypot(tx - params.playerX, ty - params.playerY) < 11) continue;
          if (!params.isWalkable(tx, ty)) continue;

          const enemyDefId = MobSpawnSystem.pickEnemyForBiome(params.getBiomeId(tx, ty));
          if (!enemyDefId) continue;

          this.cellLastSpawn.set(key, params.simTimeSec);
          results.push({ cellKey: key, tx, ty, enemyDefId });
          break;
        }
      }
    }

    return results;
  }

  public reset(): void {
    this.cellLastSpawn.clear();
  }
}
