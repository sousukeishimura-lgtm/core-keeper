import { ALL_CATTLE_SPECIES, CATTLE_CONFIG, getCattleSpeciesDef } from '../data/registry';
import {
  CattleColorGene,
  CattleEntity,
  FeedingTroughEntity,
  HardenedSapEntity,
  SavedCattleData,
} from '../types/entity';
import { WorldConfig, chunkKey } from '../types/world';
import { getWildCattleSpawnsInChunk } from './WorldGenerator';

export interface CattleTickResult {
  produced: { speciesId: string; itemId: string; count: number; x: number; y: number }[];
  grownIds: string[];
  bornBabies: CattleEntity[];
  consumedSapKeys: string[];
}

export interface CattleTickCallbacks {
  consumeGroundFood?: (
    x: number,
    y: number,
    acceptedIds: string[],
    radius: number,
  ) => string | null;
  isWalkable?: (tx: number, ty: number) => boolean;
}

const RARE_GENES: CattleColorGene[] = ['golden', 'prism', 'abyssal'];

export const MAX_CATTLE_SPAWNED_CHUNKS = 2048;

export function trySpawnWildCattleForFreshChunk(params: {
  playMode: 'local' | 'online';
  fromStorage: boolean;
  cx: number;
  cy: number;
  cells: Uint32Array;
  worldConfig: WorldConfig;
  spawnedChunks: Set<string>;
  cattle: CattleEntity[];
}): { registered: boolean; spawnedCount: number } {
  if (params.playMode !== 'local' || params.fromStorage) {
    return { registered: false, spawnedCount: 0 };
  }
  const key = chunkKey(params.cx, params.cy);
  if (params.spawnedChunks.has(key)) {
    return { registered: false, spawnedCount: 0 };
  }
  if (params.spawnedChunks.size < MAX_CATTLE_SPAWNED_CHUNKS) {
    params.spawnedChunks.add(key);
  }
  let spawnedCount = 0;
  if (params.cattle.length < CATTLE_CONFIG.maxCattleCount) {
    const spawns = getWildCattleSpawnsInChunk(
      params.cx,
      params.cy,
      params.cells,
      params.worldConfig,
    );
    for (const sp of spawns) {
      if (params.cattle.length >= CATTLE_CONFIG.maxCattleCount) break;
      const tooClose = params.cattle.some((c) => Math.hypot(c.x - sp.x, c.y - sp.y) < 6);
      if (!tooClose) {
        params.cattle.push(createCattleEntity(sp.speciesId, sp.x, sp.y));
        spawnedCount += 1;
      }
    }
  }
  return { registered: true, spawnedCount };
}

let cattleSeq = 1;

export function nextCattleId(speciesId: string): string {
  cattleSeq += 1;
  return `cattle_${speciesId}_${Date.now().toString(36)}_${cattleSeq}`;
}

export function createCattleEntity(
  speciesId: string,
  x: number,
  y: number,
  opts?: {
    isBaby?: boolean;
    colorGene?: CattleColorGene;
    hungerMeals?: number;
    cumulativeFeedings?: number;
    breedingEnabled?: boolean;
  },
  rng: () => number = Math.random,
): CattleEntity {
  const sp = getCattleSpeciesDef(speciesId) ?? ALL_CATTLE_SPECIES[0];
  const isBaby = Boolean(opts?.isBaby);
  const defaultMeals = isBaby ? 0 : CATTLE_CONFIG.adultWildStartMeals;
  const maxMeals = isBaby ? CATTLE_CONFIG.babyMaxMeals : CATTLE_CONFIG.adultMaxMeals;
  const hungerMeals = Math.max(0, Math.min(maxMeals, opts?.hungerMeals ?? defaultMeals));

  return {
    id: nextCattleId(sp.id),
    speciesId: sp.id,
    name: sp.name,
    x,
    y,
    homeX: x,
    homeY: y,
    isBaby,
    hungerMeals,
    digestTimerSec: 0,
    babyMealsDigested: 0,
    cumulativeFeedings: opts?.cumulativeFeedings ?? 0,
    breedingEnabled: opts?.breedingEnabled ?? true,
    breedingCooldownSec: 0,
    colorGene: opts?.colorGene ?? 'standard',
    wanderAngle: rng() * Math.PI * 2,
    wanderTimer: 1.5 + rng() * 2.5,
    totalProduced: 0,
  };
}

export function canCattleEatItem(speciesId: string, itemId: string): boolean {
  const sp = getCattleSpeciesDef(speciesId);
  if (!sp) return false;
  return sp.acceptedFeedIds.includes(itemId);
}

export function getCattleMaxMeals(cattle: CattleEntity): number {
  return cattle.isBaby ? CATTLE_CONFIG.babyMaxMeals : CATTLE_CONFIG.adultMaxMeals;
}

export function feedCattle(cattle: CattleEntity, itemId: string, meals = 1): boolean {
  if (!canCattleEatItem(cattle.speciesId, itemId)) return false;
  const maxMeals = getCattleMaxMeals(cattle);
  if (cattle.hungerMeals >= maxMeals) return false;
  const added = Math.min(meals, maxMeals - cattle.hungerMeals);
  if (added <= 0) return false;
  cattle.hungerMeals += added;
  cattle.cumulativeFeedings += added;
  return true;
}

/**
 * Safely stocks a feeding trough with `itemId`.
 * Rejects stocking a different feed type while the trough still holds another feed item
 * so existing stock is never overwritten/transmuted.
 */
export function tryStockTrough(
  trough: FeedingTroughEntity,
  itemId: string,
  addCount: number,
): { ok: boolean; added: number; reason?: string } {
  const safeAdd = Math.max(0, Math.floor(addCount));
  if (safeAdd <= 0) {
    return { ok: false, added: 0, reason: '補充数が不足しています' };
  }
  if (trough.feedItemId && trough.count > 0 && trough.feedItemId !== itemId) {
    return {
      ok: false,
      added: 0,
      reason: '別種の餌が入っているため補充できません（空にしてから補充してください）',
    };
  }
  trough.feedItemId = itemId;
  trough.count += safeAdd;
  return { ok: true, added: safeAdd };
}

export function resolveOffspringColorGene(
  parentA: CattleColorGene,
  parentB: CattleColorGene,
  mutationChance: number,
  rng: () => number = Math.random,
): CattleColorGene {
  if (rng() < mutationChance) {
    const idx = Math.floor(rng() * RARE_GENES.length) % RARE_GENES.length;
    return RARE_GENES[idx];
  }
  if (parentA === parentB) return parentA;
  return rng() < 0.5 ? parentA : parentB;
}

/**
 * Advances the 7-species cattle simulation by `dtSec` seconds.
 * Automatically subdivides large elapsed intervals (e.g. offline/bulk settle +20m/+1h)
 * into <= 60s steps so feeding -> digestion -> growth -> breeding chains resolve accurately.
 */
export function stepCattleSimulation(
  state: SavedCattleData,
  dtSec: number,
  callbacks: CattleTickCallbacks = {},
  rng: () => number = Math.random,
): CattleTickResult {
  const result: CattleTickResult = {
    produced: [],
    grownIds: [],
    bornBabies: [],
    consumedSapKeys: [],
  };
  if (dtSec <= 0 || state.cattle.length === 0) return result;

  const maxStep = 60;
  let remaining = dtSec;

  while (remaining > 0) {
    const step = Math.min(maxStep, remaining);
    remaining -= step;

    // 1. Hardened Sap generates live bugs for nearby hungry bug-eaters
    for (let sIdx = state.saps.length - 1; sIdx >= 0; sIdx--) {
      const sap = state.saps[sIdx];
      if (sap.charges <= 0) {
        result.consumedSapKeys.push(sap.key);
        state.saps.splice(sIdx, 1);
        continue;
      }
      sap.bugTimerSec += step;
      while (sap.bugTimerSec >= CATTLE_CONFIG.sapBugIntervalSec && sap.charges > 0) {
        const target = state.cattle.find((c) => {
          const sp = getCattleSpeciesDef(c.speciesId);
          if (!sp || sp.feedType !== 'bug') return false;
          if (c.hungerMeals >= getCattleMaxMeals(c)) return false;
          return Math.hypot(c.x - (sap.tx + 0.5), c.y - (sap.ty + 0.5)) <= CATTLE_CONFIG.sapBugRadiusTiles;
        });
        if (target) {
          sap.bugTimerSec -= CATTLE_CONFIG.sapBugIntervalSec;
          feedCattle(target, 'live_bug', 1);
          sap.charges -= 1;
        } else {
          sap.bugTimerSec = Math.min(sap.bugTimerSec, CATTLE_CONFIG.sapBugIntervalSec);
          break;
        }
      }
      if (sap.charges <= 0) {
        result.consumedSapKeys.push(sap.key);
        state.saps.splice(sIdx, 1);
      }
    }

    // 2. Auto-feed hungry cattle from nearby Feeding Troughs or ground drops
    for (const c of state.cattle) {
      const sp = getCattleSpeciesDef(c.speciesId);
      if (!sp) continue;
      const maxMeals = getCattleMaxMeals(c);

      if (c.hungerMeals < maxMeals) {
        for (const trough of state.troughs) {
          if (!trough.feedItemId || trough.count <= 0) continue;
          if (!sp.acceptedFeedIds.includes(trough.feedItemId)) continue;
          const dist = Math.hypot(c.x - (trough.tx + 0.5), c.y - (trough.ty + 0.5));
          if (dist <= CATTLE_CONFIG.troughFeedRadiusTiles) {
            const need = maxMeals - c.hungerMeals;
            const take = Math.min(need, trough.count);
            if (take > 0) {
              feedCattle(c, trough.feedItemId, take);
              trough.count -= take;
              if (trough.count <= 0) {
                trough.count = 0;
                trough.feedItemId = null;
              }
            }
            if (c.hungerMeals >= maxMeals) break;
          }
        }
      }

      if (c.hungerMeals < maxMeals && callbacks.consumeGroundFood) {
        const consumedId = callbacks.consumeGroundFood(c.x, c.y, sp.acceptedFeedIds, 3.0);
        if (consumedId) {
          feedCattle(c, consumedId, 1);
        }
      }
    }

    // 3. Digestion, production, baby growth & gentle wandering
    for (const c of state.cattle) {
      const sp = getCattleSpeciesDef(c.speciesId);
      if (!sp) continue;

      if (c.breedingCooldownSec > 0) {
        c.breedingCooldownSec = Math.max(0, c.breedingCooldownSec - step);
      }

      // Gentle wandering around home pen (only during real-time short frames)
      if (step <= 1.0) {
        c.wanderTimer -= step;
        if (c.wanderTimer <= 0) {
          c.wanderTimer = 2.0 + rng() * 3.0;
          const dxHome = c.homeX - c.x;
          const dyHome = c.homeY - c.y;
          if (Math.hypot(dxHome, dyHome) > 2.4) {
            c.wanderAngle = Math.atan2(dyHome, dxHome);
          } else {
            c.wanderAngle = rng() * Math.PI * 2;
          }
        }
        const walkSpeed = c.isBaby ? 0.55 : 0.42;
        const nx = c.x + Math.cos(c.wanderAngle) * walkSpeed * step;
        const ny = c.y + Math.sin(c.wanderAngle) * walkSpeed * step;
        const walkable = !callbacks.isWalkable || callbacks.isWalkable(Math.floor(nx), Math.floor(ny));
        if (walkable && Math.hypot(nx - c.homeX, ny - c.homeY) <= 3.0) {
          c.x = nx;
          c.y = ny;
        } else if (!walkable) {
          c.wanderAngle = (c.wanderAngle + Math.PI) % (Math.PI * 2);
        }
      }

      if (c.isBaby) {
        // Baby: max 1 meal, digests 1 meal every 20 min (1200s); 8 meals -> Adult
        if (c.hungerMeals >= 1) {
          c.digestTimerSec += step;
          if (c.digestTimerSec >= CATTLE_CONFIG.babyDigestIntervalSec) {
            c.digestTimerSec -= CATTLE_CONFIG.babyDigestIntervalSec;
            c.hungerMeals = Math.max(0, c.hungerMeals - 1);
            c.babyMealsDigested += 1;
            if (c.babyMealsDigested >= CATTLE_CONFIG.babyMealsToGrow) {
              c.isBaby = false;
              c.hungerMeals = CATTLE_CONFIG.adultWildStartMeals;
              c.digestTimerSec = 0;
              result.grownIds.push(c.id);
            }
          }
        }
      } else {
        // Adult: max 4 meals, when >= 2 meals digests 2 meals every 10 min (600s) -> Produce
        if (c.hungerMeals >= CATTLE_CONFIG.adultDigestMealsConsumed) {
          c.digestTimerSec += step;
          while (
            c.digestTimerSec >= CATTLE_CONFIG.adultDigestIntervalSec &&
            c.hungerMeals >= CATTLE_CONFIG.adultDigestMealsConsumed
          ) {
            c.digestTimerSec -= CATTLE_CONFIG.adultDigestIntervalSec;
            c.hungerMeals -= CATTLE_CONFIG.adultDigestMealsConsumed;
            c.totalProduced += sp.produceCount;
            result.produced.push({
              speciesId: sp.id,
              itemId: sp.produceItemId,
              count: sp.produceCount,
              x: c.x,
              y: c.y,
            });
          }
        }
      }
    }

    // 4. Breeding check: 2 same-species adults with breedingEnabled, >= 30 feedings, cooldown 0
    const maxCattleCount = CATTLE_CONFIG.maxCattleCount ?? 40;
    if (state.cattle.length < maxCattleCount) {
      const adults = state.cattle.filter(
        (c) =>
          !c.isBaby &&
          c.breedingEnabled &&
          c.cumulativeFeedings >= CATTLE_CONFIG.breedingMinFeedings &&
          c.breedingCooldownSec <= 0,
      );
      const bredIds = new Set<string>();
      for (let i = 0; i < adults.length; i++) {
        if (state.cattle.length >= maxCattleCount) break;
        const a = adults[i];
        if (bredIds.has(a.id)) continue;
        const sp = getCattleSpeciesDef(a.speciesId);
        if (!sp) continue;

        for (let j = i + 1; j < adults.length; j++) {
          if (state.cattle.length >= maxCattleCount) break;
          const b = adults[j];
          if (bredIds.has(b.id) || b.speciesId !== a.speciesId) continue;
          const dist = Math.hypot(a.x - b.x, a.y - b.y);
          if (dist > CATTLE_CONFIG.breedingRadiusTiles) continue;

          const babyGene = resolveOffspringColorGene(
            a.colorGene,
            b.colorGene,
            sp.rareMutationChance,
            rng,
          );
          const baby = createCattleEntity(
            sp.id,
            (a.x + b.x) * 0.5,
            (a.y + b.y) * 0.5,
            {
              isBaby: true,
              colorGene: babyGene,
              hungerMeals: 0,
            },
            rng,
          );
          a.breedingCooldownSec = sp.breedingCooldownSec;
          b.breedingCooldownSec = sp.breedingCooldownSec;
          bredIds.add(a.id);
          bredIds.add(b.id);
          state.cattle.push(baby);
          result.bornBabies.push(baby);
          break;
        }
      }
    }
  }

  return result;
}

/**
 * Generates a ready-to-explore 7-species demo ranch beside the sanctuary so players
 * can test crop-eaters, bug-eaters (with Hardened Sap), kelp-eaters, and breeding right away.
 */
export function createDemoRanchState(
  anchorX: number,
  anchorY: number,
  rng: () => number = Math.random,
): SavedCattleData {
  const cattle: CattleEntity[] = [
    // 3 Crop/Mushroom eaters (Moomoo pair ready to breed + Bambuck + Moss Strolly)
    createCattleEntity(
      'moomoo_cavern',
      anchorX - 2.2,
      anchorY - 1.5,
      {
        hungerMeals: 4,
        cumulativeFeedings: 30,
      },
      rng,
    ),
    createCattleEntity(
      'moomoo_cavern',
      anchorX - 1.0,
      anchorY - 1.5,
      {
        hungerMeals: 4,
        cumulativeFeedings: 30,
        colorGene: 'golden',
      },
      rng,
    ),
    createCattleEntity(
      'bambuck_wool',
      anchorX + 0.5,
      anchorY - 1.6,
      {
        hungerMeals: 3,
        cumulativeFeedings: 12,
      },
      rng,
    ),
    createCattleEntity(
      'strolly_moss',
      anchorX + 2.0,
      anchorY - 1.4,
      {
        hungerMeals: 3,
        cumulativeFeedings: 10,
      },
      rng,
    ),
    // 3 Bug eaters (Dodo + Snail + v1.3 Prism Moth)
    createCattleEntity(
      'dodo_ember',
      anchorX - 2.0,
      anchorY + 1.4,
      {
        hungerMeals: 2,
        cumulativeFeedings: 8,
      },
      rng,
    ),
    createCattleEntity(
      'snale_amber',
      anchorX - 0.5,
      anchorY + 1.6,
      {
        hungerMeals: 2,
        cumulativeFeedings: 8,
      },
      rng,
    ),
    createCattleEntity(
      'moth_prism',
      anchorX + 1.0,
      anchorY + 1.5,
      {
        hungerMeals: 2,
        cumulativeFeedings: 14,
        colorGene: 'prism',
      },
      rng,
    ),
    // 1 Kelp eater (Tide Kelpie)
    createCattleEntity(
      'kelpie_tide',
      anchorX + 2.3,
      anchorY + 1.3,
      {
        hungerMeals: 3,
        cumulativeFeedings: 10,
      },
      rng,
    ),
  ];

  const troughs: FeedingTroughEntity[] = [
    {
      key: `${Math.floor(anchorX - 1)},${Math.floor(anchorY)}`,
      tx: Math.floor(anchorX - 1),
      ty: Math.floor(anchorY),
      feedItemId: 'cave_berry',
      count: 30,
    },
    {
      key: `${Math.floor(anchorX + 2)},${Math.floor(anchorY)}`,
      tx: Math.floor(anchorX + 2),
      ty: Math.floor(anchorY),
      feedItemId: 'glow_kelp',
      count: 20,
    },
  ];

  const saps: HardenedSapEntity[] = [
    {
      key: `${Math.floor(anchorX)},${Math.floor(anchorY + 2)}`,
      tx: Math.floor(anchorX),
      ty: Math.floor(anchorY + 2),
      charges: CATTLE_CONFIG.sapInitialCharges,
      bugTimerSec: 0,
    },
  ];

  return { cattle, troughs, saps };
}
