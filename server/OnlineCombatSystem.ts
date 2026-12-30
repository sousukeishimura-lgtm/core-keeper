import { canOccupyShared, isCellWalkableShared } from '../shared/collision';
import {
  ARC1_BOSS_RESPAWN_COOLDOWN_SEC,
  ONLINE_DROP_LIFETIME_SEC,
  ONLINE_DROP_MAX_COUNT,
  ONLINE_IMPORTANT_DROP_MAX_COUNT,
  ONLINE_PLAYER_INVULN_SEC,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PROJECTILE_MAX_COUNT,
  ONLINE_REGULAR_MOB_CAP,
  ONLINE_REGULAR_MOB_DESPAWN_RADIUS,
  ONLINE_REGULAR_MOB_SPAWN_RADIUS,
  serverChunkCoord,
  serverChunkKey,
} from '../shared/constants';
import {
  type CombatEventMessage,
  type DropSnapshot,
  type EnemySnapshot,
  type ProjectileSnapshot,
  sanitizeCookedDishData,
} from '../shared/protocol';
import { ALL_BOSSES, getEnemyDef, getItemDef } from '../src/data/registry';
import {
  BOSS_LEASH_HOME_DIST,
  BOSS_LEASH_PLAYER_DIST,
  type StagedEnemyMultipliers,
  computeEnemyContactDamage,
  computeIncomingDamage,
  computeOutgoingDamage,
  computeStagedEnemyMultipliers,
  getScaledEnemyStats,
  getWeaponProjectileSpeed,
  rollEnemyDrops,
} from '../src/simulation/CombatSystem';
import { MobSpawnSystem } from '../src/simulation/MobSpawnSystem';
import {
  getBiomeAt,
  getBossSpawnAnchorForConfig,
  isTileWalkable,
} from '../src/simulation/WorldGenerator';
import type {
  ActiveBossHud,
  EnemyDef,
  EnemyInstance,
  ProjectileInstance,
} from '../src/types/entity';
import type { CookedDishData } from '../src/types/item';
import { OverlayId, WallId, type WorldConfig, getOverlayId, getWallId } from '../src/types/world';

export const ONLINE_SPATIAL_CELL_SIZE = 8;

function spatialCellKey(cx: number, cy: number): string {
  return `${cx},${cy}`;
}

export function buildSpatialGrid<T extends { x: number; y: number }>(
  items: readonly T[],
  cellSize = ONLINE_SPATIAL_CELL_SIZE,
): Map<string, T[]> {
  const grid = new Map<string, T[]>();
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const cx = Math.floor(item.x / cellSize);
    const cy = Math.floor(item.y / cellSize);
    const key = spatialCellKey(cx, cy);
    let bucket = grid.get(key);
    if (!bucket) {
      bucket = [];
      grid.set(key, bucket);
    }
    bucket.push(item);
  }
  return grid;
}

export function forEachSpatialNeighbor<T>(
  grid: ReadonlyMap<string, readonly T[]>,
  x: number,
  y: number,
  visitor: (item: T) => boolean | void,
  cellSize = ONLINE_SPATIAL_CELL_SIZE,
): void {
  const cx = Math.floor(x / cellSize);
  const cy = Math.floor(y / cellSize);
  for (let oy = -1; oy <= 1; oy++) {
    for (let ox = -1; ox <= 1; ox++) {
      const bucket = grid.get(spatialCellKey(cx + ox, cy + oy));
      if (!bucket) continue;
      for (let i = 0; i < bucket.length; i++) {
        if (visitor(bucket[i]) === false) return;
      }
    }
  }
}

export interface OnlineCombatPlayerView {
  playerId: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facingX: number;
  facingY: number;
  hp: number;
  invulnSec: number;
  blocking: boolean;
  dead: boolean;
  armor: number;
  hasShield: boolean;
  blockReduction: number;
  attackCooldownUntilMs: number;
  attackCooldownDurationMs?: number;
  swingUntilMs: number;
  foodDamagePct?: number;
  foodCritPct?: number;
}

export interface OnlineDropSlotMeta {
  durability?: number;
  maxDurability?: number;
  reinforced?: boolean;
  cookedData?: CookedDishData;
  priority?: boolean;
}

export interface OnlineDropEntry extends DropSnapshot {
  age: number;
  durability?: number;
  maxDurability?: number;
  reinforced?: boolean;
  cookedData?: CookedDishData;
  priority?: boolean;
}

export interface RestorableWorldDropRecord {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  metaJson: string;
}

export function isImportantDrop(itemId: string, meta?: OnlineDropSlotMeta): boolean {
  if (meta?.priority) return true;
  if (getItemDef(itemId)?.category === 'boss_core') return true;
  if (
    meta?.durability !== undefined ||
    meta?.maxDurability !== undefined ||
    Boolean(meta?.reinforced) ||
    Boolean(meta?.cookedData)
  ) {
    return true;
  }
  return false;
}

function cloneCookedDishData(c: CookedDishData): CookedDishData {
  return {
    ...c,
    ingredientIds: [c.ingredientIds[0], c.ingredientIds[1]],
    permanentHpSourceIds: [...c.permanentHpSourceIds],
    buffs: { ...c.buffs },
  };
}

function cookedDataEquals(a: CookedDishData, b: CookedDishData): boolean {
  if (
    a.pairKey !== b.pairKey ||
    a.dishName !== b.dishName ||
    a.quality !== b.quality ||
    a.dualGoldenBonus !== b.dualGoldenBonus ||
    a.hungerRestore !== b.hungerRestore ||
    a.hpRestore !== b.hpRestore ||
    a.permanentMaxHpBonus !== b.permanentMaxHpBonus ||
    a.ingredientIds[0] !== b.ingredientIds[0] ||
    a.ingredientIds[1] !== b.ingredientIds[1] ||
    a.permanentHpSourceIds.length !== b.permanentHpSourceIds.length
  ) {
    return false;
  }
  for (let i = 0; i < a.permanentHpSourceIds.length; i++) {
    if (a.permanentHpSourceIds[i] !== b.permanentHpSourceIds[i]) return false;
  }
  return (
    a.buffs.damagePct === b.buffs.damagePct &&
    a.buffs.miningPct === b.buffs.miningPct &&
    a.buffs.armorFlat === b.buffs.armorFlat &&
    a.buffs.moveSpeedPct === b.buffs.moveSpeedPct &&
    a.buffs.critPct === b.buffs.critPct &&
    a.buffs.hpRegenPerSec === b.buffs.hpRegenPerSec &&
    a.buffs.durationSec === b.buffs.durationSec
  );
}

function getBossCoreItemIds(def: EnemyDef): string[] {
  const ids: string[] = [];
  for (let i = 0; i < def.drops.length; i++) {
    const itemId = def.drops[i].itemId;
    if (getItemDef(itemId)?.category === 'boss_core' && !ids.includes(itemId)) {
      ids.push(itemId);
    }
  }
  return ids;
}

interface EnemyStageCacheEntry {
  x: number;
  y: number;
  defeatedBossCount: number;
  onlinePlayerCount: number;
  mult: StagedEnemyMultipliers;
}

export interface OnlineCombatHost {
  getWorldConfig: () => WorldConfig;
  getSimTimeSec: () => number;
  getPlayers: () => Iterable<OnlineCombatPlayerView>;
  getTile: (tx: number, ty: number) => number;
  getLoadedTileFast: (tx: number, ty: number) => number;
  getDefeatedBossCount?: () => number;
  getOnlinePlayerCount?: () => number;
  isCoreSocketed?: (coreItemId: string) => boolean;
  onPlayerDamaged: (playerId: string, finalDamage: number, blocked: boolean) => void;
  onPlayerArmorDamaged?: (playerId: string) => void;
  onPlayerShieldBlocked?: (playerId: string) => void;
  onPlayerWeaponUsed?: (playerId: string) => void;
  onPlayerPickupItem: (
    playerId: string,
    itemId: string,
    count: number,
    meta?: OnlineDropSlotMeta,
  ) => number;
  onDefeatedBossChanged: () => void;
  onSaveImportantDrop?: (drop: OnlineDropEntry) => void;
  onDeleteImportantDrop?: (dropId: number) => void;
  broadcastEventAt: (x: number, y: number, event: CombatEventMessage) => void;
  sendEventToPlayer: (playerId: string, event: CombatEventMessage) => void;
}

export class OnlineCombatSystem {
  public enemies: EnemyInstance[] = [];
  public projectiles: ProjectileInstance[] = [];
  public drops: OnlineDropEntry[] = [];

  private readonly host: OnlineCombatHost;
  private readonly mobSpawner = new MobSpawnSystem();
  private readonly enemyStageCache = new Map<number, EnemyStageCacheEntry>();
  private readonly lastBossKillSimSec = new Map<string, number>();
  private defeatedBossIds = new Set<string>();
  private nextEnemyUid = 1;
  private nextProjectileUid = 1;
  private nextDropId = 1;
  private lastSpawnEvalSec = -5;
  private initialMobsSeeded = false;
  private spawnPlayerCursor = 0;

  constructor(host: OnlineCombatHost, initialDefeatedBossIds: string[] = []) {
    this.host = host;
    this.defeatedBossIds = new Set(initialDefeatedBossIds);
  }

  public getDefeatedBossIds(): string[] {
    return Array.from(this.defeatedBossIds);
  }

  public clearTransientEntities(): void {
    this.enemies.length = 0;
    this.projectiles.length = 0;
    this.drops = this.drops.filter((d) => isImportantDrop(d.itemId, d));
    this.enemyStageCache.clear();
    this.initialMobsSeeded = false;
  }

  public restoreImportantDrops(records: readonly RestorableWorldDropRecord[]): void {
    const existingIds = new Set<number>();
    let maxSeenId = 0;
    for (let i = 0; i < this.drops.length; i++) {
      existingIds.add(this.drops[i].id);
      if (this.drops[i].id > maxSeenId) maxSeenId = this.drops[i].id;
    }

    for (let i = 0; i < records.length; i++) {
      const rec = records[i];
      if (!rec || !Number.isInteger(rec.id) || rec.id <= 0) continue;
      if (rec.id > maxSeenId) maxSeenId = rec.id;
      if (existingIds.has(rec.id)) continue;
      if (typeof rec.itemId !== 'string' || rec.itemId.length === 0) continue;
      if (!Number.isInteger(rec.count) || rec.count <= 0) continue;
      if (!Number.isFinite(rec.x) || !Number.isFinite(rec.y)) continue;
      if (typeof rec.metaJson !== 'string') continue;

      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(rec.metaJson);
      } catch {
        continue;
      }
      if (!parsedRaw || typeof parsedRaw !== 'object' || Array.isArray(parsedRaw)) continue;
      const metaObj = parsedRaw as Record<string, unknown>;

      let durability: number | undefined;
      if (metaObj.durability !== undefined) {
        if (
          typeof metaObj.durability !== 'number' ||
          !Number.isFinite(metaObj.durability) ||
          metaObj.durability < 0
        ) {
          continue;
        }
        durability = metaObj.durability;
      }

      let maxDurability: number | undefined;
      if (metaObj.maxDurability !== undefined) {
        if (
          typeof metaObj.maxDurability !== 'number' ||
          !Number.isFinite(metaObj.maxDurability) ||
          metaObj.maxDurability <= 0
        ) {
          continue;
        }
        maxDurability = metaObj.maxDurability;
      }

      let reinforced: boolean | undefined;
      if (metaObj.reinforced !== undefined) {
        if (typeof metaObj.reinforced !== 'boolean') continue;
        if (metaObj.reinforced) reinforced = true;
      }

      let priority: boolean | undefined;
      if (metaObj.priority !== undefined) {
        if (typeof metaObj.priority !== 'boolean') continue;
        if (metaObj.priority) priority = true;
      }

      let cookedData: CookedDishData | undefined;
      if (metaObj.cookedData !== undefined) {
        const sanitized = sanitizeCookedDishData(metaObj.cookedData);
        if (!sanitized) continue;
        cookedData = sanitized;
      }

      if (!getItemDef(rec.itemId) && !cookedData) continue;

      const entry: OnlineDropEntry = {
        id: rec.id,
        itemId: rec.itemId,
        count: rec.count,
        x: rec.x,
        y: rec.y,
        vx: 0,
        vy: 0,
        age: 0,
        durability,
        maxDurability,
        reinforced,
        cookedData,
        priority,
      };
      this.drops.push(entry);
      existingIds.add(rec.id);
    }

    if (maxSeenId >= this.nextDropId) {
      this.nextDropId = maxSeenId + 1;
    }
  }

  public getActiveEnemyCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state !== 'dying') count++;
    }
    return count;
  }

  private getStageMultipliers(x: number, y: number): StagedEnemyMultipliers {
    const defeatedBossCount = this.host.getDefeatedBossCount
      ? this.host.getDefeatedBossCount()
      : this.defeatedBossIds.size;
    const onlinePlayerCount = this.host.getOnlinePlayerCount
      ? this.host.getOnlinePlayerCount()
      : 1;
    return computeStagedEnemyMultipliers({
      distFromCore: Math.hypot(x, y),
      defeatedBossCount,
      hardMode: Boolean(this.host.getWorldConfig().hardMode),
      onlinePlayerCount,
    });
  }

  private getCachedEnemyStageMultipliers(e: EnemyInstance): StagedEnemyMultipliers {
    const defeatedBossCount = this.host.getDefeatedBossCount
      ? this.host.getDefeatedBossCount()
      : this.defeatedBossIds.size;
    const onlinePlayerCount = this.host.getOnlinePlayerCount
      ? this.host.getOnlinePlayerCount()
      : 1;
    const cached = this.enemyStageCache.get(e.uid);
    if (
      cached &&
      cached.defeatedBossCount === defeatedBossCount &&
      cached.onlinePlayerCount === onlinePlayerCount
    ) {
      const dx = e.x - cached.x;
      const dy = e.y - cached.y;
      if (dx * dx + dy * dy <= 64) {
        return cached.mult;
      }
    }
    const mult = computeStagedEnemyMultipliers({
      distFromCore: Math.hypot(e.x, e.y),
      defeatedBossCount,
      hardMode: Boolean(this.host.getWorldConfig().hardMode),
      onlinePlayerCount,
    });
    this.enemyStageCache.set(e.uid, {
      x: e.x,
      y: e.y,
      defeatedBossCount,
      onlinePlayerCount,
      mult,
    });
    return mult;
  }

  public spawnWorldDrop(
    x: number,
    y: number,
    itemId: string,
    count: number,
    meta?: OnlineDropSlotMeta,
  ): boolean {
    if (count <= 0) return false;
    const isPriority = Boolean(meta?.priority);
    const important = isImportantDrop(itemId, meta);

    if (important) {
      let importantCount = 0;
      for (let i = 0; i < this.drops.length; i++) {
        if (isImportantDrop(this.drops[i].itemId, this.drops[i])) importantCount++;
      }
      if (importantCount >= ONLINE_IMPORTANT_DROP_MAX_COUNT) {
        const def = getItemDef(itemId);
        const canStackMeta =
          Boolean(def && def.maxStack > 1) &&
          meta?.durability === undefined &&
          meta?.maxDurability === undefined &&
          !meta?.reinforced;
        if (canStackMeta && def) {
          const tileX = Math.floor(x);
          const tileY = Math.floor(y);
          for (let i = 0; i < this.drops.length; i++) {
            const existing = this.drops[i];
            if (!isImportantDrop(existing.itemId, existing)) continue;
            if (Math.floor(existing.x) !== tileX || Math.floor(existing.y) !== tileY) continue;
            if (existing.itemId !== itemId) continue;
            if (Boolean(existing.priority) !== isPriority) continue;
            if (
              existing.durability !== undefined ||
              existing.maxDurability !== undefined ||
              existing.reinforced
            ) {
              continue;
            }
            if (existing.cookedData || meta?.cookedData) {
              if (!existing.cookedData || !meta?.cookedData) continue;
              if (!cookedDataEquals(existing.cookedData, meta.cookedData)) continue;
            }
            if (existing.count + count > def.maxStack) continue;
            existing.count += count;
            this.host.onSaveImportantDrop?.(existing);
            return true;
          }
        }
        return false;
      }

      const entry: OnlineDropEntry = {
        id: this.nextDropId++,
        itemId,
        count,
        x,
        y,
        vx: (Math.random() - 0.5) * 2.2,
        vy: (Math.random() - 0.5) * 2.2,
        age: 0,
        durability: meta?.durability,
        maxDurability: meta?.maxDurability,
        reinforced: meta?.reinforced,
        cookedData: meta?.cookedData ? cloneCookedDishData(meta.cookedData) : undefined,
        priority: isPriority || undefined,
      };
      this.drops.push(entry);
      this.host.onSaveImportantDrop?.(entry);
      return true;
    }

    let normalCount = 0;
    let oldestNormalIdx = -1;
    for (let i = 0; i < this.drops.length; i++) {
      if (!isImportantDrop(this.drops[i].itemId, this.drops[i])) {
        normalCount++;
        if (oldestNormalIdx < 0) oldestNormalIdx = i;
      }
    }
    if (normalCount >= ONLINE_DROP_MAX_COUNT && oldestNormalIdx >= 0) {
      // Evict the oldest non-important drop so important drops are never lost.
      this.drops.splice(oldestNormalIdx, 1);
    }
    this.drops.push({
      id: this.nextDropId++,
      itemId,
      count,
      x,
      y,
      vx: (Math.random() - 0.5) * 2.2,
      vy: (Math.random() - 0.5) * 2.2,
      age: 0,
      durability: meta?.durability,
      maxDurability: meta?.maxDurability,
      reinforced: meta?.reinforced,
      cookedData: meta?.cookedData ? cloneCookedDishData(meta.cookedData) : undefined,
      priority: isPriority || undefined,
    });
    return true;
  }

  public ensureInitialCavernSlimes(): void {
    if (this.initialMobsSeeded) return;
    this.initialMobsSeeded = true;

    const slimeDef = getEnemyDef('slime_ling');
    if (!slimeDef) return;

    const spots: { x: number; y: number }[] = [
      { x: 18, y: 8 },
      { x: -18, y: 10 },
      { x: 10, y: -17 },
      { x: -16, y: -12 },
    ];
    const offsets: readonly [number, number][] = [
      [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
      [2, 0], [-2, 0], [0, 2], [0, -2],
    ];
    for (const spot of spots) {
      for (const [ox, oy] of offsets) {
        const tx = spot.x + ox;
        const ty = spot.y + oy;
        const dist = Math.hypot(tx + 0.5, ty + 0.5);
        if (dist < 15) continue;
        if (isTileWalkable(this.host.getTile(tx, ty))) {
          this.spawnEnemy(slimeDef, tx + 0.5, ty + 0.5);
          break;
        }
      }
    }
  }

  public spawnEnemy(def: EnemyDef, x: number, y: number): EnemyInstance {
    const stageMult = this.getStageMultipliers(x, y);
    const scaled = getScaledEnemyStats(def, Boolean(this.host.getWorldConfig().hardMode), stageMult);
    const inst: EnemyInstance = {
      uid: this.nextEnemyUid++,
      defId: def.id,
      name: def.name,
      isBoss: def.isBoss,
      policy: def.policy,
      x, y, homeX: x, homeY: y,
      vx: 0, vy: 0,
      hp: scaled.maxHp, maxHp: scaled.maxHp,
      damage: scaled.damage, armor: def.armor,
      speed: def.speed * stageMult.speedMult, radius: def.radius,
      state: 'idle', stateTimer: 0,
      cooldownTimer: 0.45 + Math.random() * 0.85,
      hitFlashTimer: 0, dyingTimer: 0,
      telegraphX: x, telegraphY: y, telegraphRadius: 0,
      orbitAngle: Math.random() * Math.PI * 2,
    };
    this.enemies.push(inst);
    return inst;
  }

  public step(dt: number): void {
    const alivePlayers: OnlineCombatPlayerView[] = [];
    for (const p of this.host.getPlayers()) {
      if (!p.dead && p.hp > 0) alivePlayers.push(p);
    }
    const playerGrid = buildSpatialGrid(alivePlayers);
    this.evaluateSpawnsIfDue(alivePlayers);
    this.stepEnemies(dt, alivePlayers, playerGrid);
    this.stepProjectiles(dt, playerGrid);
    this.stepDrops(dt, alivePlayers, playerGrid);
  }

  private canEnemyOccupy(wx: number, wy: number, radius: number): boolean {
    return canOccupyShared(wx, wy, (tx, ty) => this.host.getLoadedTileFast(tx, ty), radius, () => true);
  }

  private findNearestPlayer(x: number, y: number, players: OnlineCombatPlayerView[]) {
    let best: OnlineCombatPlayerView | null = null;
    let bestDistSq = Number.POSITIVE_INFINITY;
    let bestDx = 0;
    let bestDy = 0;
    for (let i = 0; i < players.length; i++) {
      const p = players[i];
      const dx = p.x - x;
      const dy = p.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = p;
        bestDx = dx;
        bestDy = dy;
      }
    }
    return best ? { player: best, dist: Math.sqrt(bestDistSq), dx: bestDx, dy: bestDy } : null;
  }

  private findNearestPlayerInGrid(
    x: number,
    y: number,
    playerGrid: ReadonlyMap<string, readonly OnlineCombatPlayerView[]>,
  ): { player: OnlineCombatPlayerView; dist: number; dx: number; dy: number } | null {
    const state: {
      player: OnlineCombatPlayerView | null;
      distSq: number;
      dx: number;
      dy: number;
    } = {
      player: null,
      distSq: Number.POSITIVE_INFINITY,
      dx: 0,
      dy: 0,
    };
    forEachSpatialNeighbor(playerGrid, x, y, (p) => {
      const dx = p.x - x;
      const dy = p.y - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < state.distSq) {
        state.distSq = dSq;
        state.player = p;
        state.dx = dx;
        state.dy = dy;
      }
    });
    return state.player
      ? { player: state.player, dist: Math.sqrt(state.distSq), dx: state.dx, dy: state.dy }
      : null;
  }

  private evaluateSpawnsIfDue(alivePlayers: OnlineCombatPlayerView[]): void {
    if (alivePlayers.length === 0) return;
    const simTimeSec = this.host.getSimTimeSec();
    if (simTimeSec - this.lastSpawnEvalSec < 1.8) return;
    this.lastSpawnEvalSec = simTimeSec;

    const cfg = this.host.getWorldConfig();
    for (const bossDef of ALL_BOSSES) {
      if (this.defeatedBossIds.has(bossDef.id)) {
        if (bossDef.arc !== 1 || !this.host.isCoreSocketed) continue;
        const coreIds = getBossCoreItemIds(bossDef);
        const hasUnsocketedCore = coreIds.some((cid) => !this.host.isCoreSocketed!(cid));
        if (!hasUnsocketedCore) continue;
        const lastKill = this.lastBossKillSimSec.get(bossDef.id);
        if (lastKill !== undefined && simTimeSec - lastKill < ARC1_BOSS_RESPAWN_COOLDOWN_SEC) {
          continue;
        }
      }
      if (this.enemies.some((e) => e.defId === bossDef.id)) continue;
      const anchor = getBossSpawnAnchorForConfig(bossDef.id, cfg) ?? bossDef.spawnAnchor;
      if (!anchor) continue;
      if (alivePlayers.some((p) => Math.hypot(p.x - anchor.x, p.y - anchor.y) <= 28)) {
        this.spawnEnemy(bossDef, anchor.x + 0.5, anchor.y + 0.5);
        this.host.broadcastEventAt(anchor.x + 0.5, anchor.y + 0.5, {
          type: 'combat_event',
          kind: 'boss_spawn',
          x: anchor.x + 0.5,
          y: anchor.y + 0.5,
          label: bossDef.name,
        });
      }
    }

    let regularCount = this.enemies.reduce((acc, e) => (!e.isBoss && e.state !== 'dying' ? acc + 1 : acc), 0);
    const playerCount = alivePlayers.length;
    const startIdx = this.spawnPlayerCursor % playerCount;
    for (let offset = 0; offset < playerCount; offset++) {
      if (regularCount >= ONLINE_REGULAR_MOB_CAP) break;
      const remainingPlayers = playerCount - offset;
      const perPlayerBudget = Math.max(
        2,
        Math.ceil((ONLINE_REGULAR_MOB_CAP - regularCount) / remainingPlayers),
      );
      const p = alivePlayers[(startIdx + offset) % playerCount];
      const candidates = this.mobSpawner.evaluateSpawns({
        playerX: p.x,
        playerY: p.y,
        simTimeSec,
        activeRegularMobCount: regularCount,
        maxRegularMobs: Math.min(ONLINE_REGULAR_MOB_CAP, regularCount + perPlayerBudget),
        maxRadiusTiles: ONLINE_REGULAR_MOB_SPAWN_RADIUS,
        getBiomeId: (tx, ty) => getBiomeAt(tx, ty, cfg).id,
        isWalkable: (tx, ty) => {
          const cell = this.host.getLoadedTileFast(tx, ty);
          return cell !== 0 && isTileWalkable(cell);
        },
      });
      for (const c of candidates) {
        if (regularCount >= ONLINE_REGULAR_MOB_CAP) break;
        const def = getEnemyDef(c.enemyDefId);
        if (def) {
          this.spawnEnemy(def, c.tx + 0.5, c.ty + 0.5);
          regularCount++;
        }
      }
    }
    this.spawnPlayerCursor = (startIdx + 1) % playerCount;
  }

  private stepEnemies(
    dt: number,
    alivePlayers: OnlineCombatPlayerView[],
    playerGrid: ReadonlyMap<string, readonly OnlineCombatPlayerView[]>,
  ): void {
    let activeAttackTokens = 0;
    const activeEnemies: EnemyInstance[] = [];
    for (const e of this.enemies) {
      if (e.state === 'windup' || e.state === 'attack') activeAttackTokens++;
      if (e.state !== 'dying') activeEnemies.push(e);
    }
    const enemyGrid = buildSpatialGrid(activeEnemies);

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      if (e.cooldownTimer > 0) e.cooldownTimer = Math.max(0, e.cooldownTimer - dt);

      if (e.state === 'dying') {
        e.dyingTimer -= dt;
        if (e.dyingTimer <= 0) {
          this.enemyStageCache.delete(e.uid);
          this.enemies.splice(i, 1);
        }
        continue;
      }

      const def = getEnemyDef(e.defId);
      if (!def) continue;

      const nearest = this.findNearestPlayer(e.x, e.y, alivePlayers);
      if (!nearest) {
        if (e.isBoss && Math.hypot(e.x - e.homeX, e.y - e.homeY) > 1.5) {
          e.x = e.homeX; e.y = e.homeY; e.hp = e.maxHp;
        }
        e.state = 'idle'; e.vx *= 0.8; e.vy *= 0.8; e.telegraphRadius = 0;
        continue;
      }

      const { player: target, dist, dx, dy } = nearest;

      if (e.isBoss) {
        const homeDist = Math.hypot(e.x - e.homeX, e.y - e.homeY);
        if (homeDist >= BOSS_LEASH_HOME_DIST || (dist >= BOSS_LEASH_PLAYER_DIST && homeDist > 1.5)) {
          e.x = e.homeX; e.y = e.homeY; e.vx = 0; e.vy = 0; e.hp = e.maxHp;
          e.state = 'idle'; e.stateTimer = 0; e.telegraphRadius = 0;
          continue;
        }
      }

      if (!e.isBoss && dist > ONLINE_REGULAR_MOB_DESPAWN_RADIUS) {
        this.enemyStageCache.delete(e.uid);
        this.enemies.splice(i, 1);
        continue;
      }

      const nx = dist > 0.01 ? dx / dist : 0;
      const ny = dist > 0.01 ? dy / dist : 1;

      if (e.state === 'windup') {
        e.vx *= 0.8; e.vy *= 0.8; e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.state = 'attack';
          this.executeEnemyAttack(e, def, target, nx, ny, alivePlayers);
        }
        continue;
      }

      const stageMult = this.getCachedEnemyStageMultipliers(e);

      if (e.state === 'attack') {
        e.stateTimer -= dt;
        const nextX = e.x + e.vx * dt;
        const nextY = e.y + e.vy * dt;
        if (e.policy === 'boss_worm' || this.canEnemyOccupy(nextX, nextY, e.radius * 0.7)) {
          e.x = nextX; e.y = nextY;
        }
        forEachSpatialNeighbor(playerGrid, e.x, e.y, (p) => {
          if (p.invulnSec > 0) return;
          if (Math.hypot(p.x - e.x, p.y - e.y) <= e.radius + ONLINE_PLAYER_RADIUS + 0.35) {
            this.applyDamageToPlayer(p, e.damage, false);
          }
        });
        if (e.stateTimer <= 0) {
          e.state = 'recover';
          e.stateTimer = 0.35;
          e.cooldownTimer = def.attackCooldownSec * stageMult.cooldownMult;
        }
        continue;
      }

      if (e.state === 'recover') {
        e.vx *= 0.78; e.vy *= 0.78; e.stateTimer -= dt;
        if (e.stateTimer <= 0) e.state = 'move';
        continue;
      }

      if (dist <= def.aggroRange) {
        e.state = 'move';
        const canAttack =
          dist <= def.attackRange &&
          e.cooldownTimer <= 0 &&
          (e.isBoss || activeAttackTokens < stageMult.attackTokens);

        if (canAttack) {
          e.state = 'windup'; e.stateTimer = def.windupSec;
          e.telegraphX = e.policy === 'boss_slime' ? target.x : e.x + nx * Math.min(dist, e.policy === 'charger' ? 3.0 : 2.2);
          e.telegraphY = e.policy === 'boss_slime' ? target.y : e.y + ny * Math.min(dist, e.policy === 'charger' ? 3.0 : 2.2);
          e.telegraphRadius = e.policy === 'boss_slime' ? 2.8 : e.policy === 'charger' ? 1.45 : e.isBoss ? 2.15 : 1.15;
          activeAttackTokens++;
          continue;
        }

        let targetVx = nx * e.speed;
        let targetVy = ny * e.speed;
        if (e.policy === 'kiter' || e.policy === 'boss_mage') {
          const desiredDist = e.isBoss ? 6.5 : 5.2;
          targetVx = dist < desiredDist - 1.0 ? -nx * e.speed * 0.9 : -ny * e.speed * 0.85;
          targetVy = dist < desiredDist - 1.0 ? -ny * e.speed * 0.9 : nx * e.speed * 0.85;
        } else if (e.policy === 'boss_worm') {
          e.orbitAngle += dt * 1.4;
          targetVx = (nx * 0.75 + Math.cos(e.orbitAngle) * 0.45) * e.speed;
          targetVy = (ny * 0.75 + Math.sin(e.orbitAngle) * 0.45) * e.speed;
        }

        // Spatial-grid soft separation force so packs fan out and flank instead of stacking
        let sepX = 0;
        let sepY = 0;
        forEachSpatialNeighbor(enemyGrid, e.x, e.y, (other) => {
          if (other.uid === e.uid || other.state === 'dying') return;
          const ox = e.x - other.x;
          const oy = e.y - other.y;
          const minDist = e.radius + other.radius + 0.35;
          const dSq = ox * ox + oy * oy;
          if (dSq < minDist * minDist) {
            if (dSq > 1e-6) {
              const d = Math.sqrt(dSq);
              const push = ((minDist - d) / minDist) * 2.8;
              sepX += (ox / d) * push;
              sepY += (oy / d) * push;
            } else {
              sepX += (i & 1 ? 1 : -1) * 1.2;
              sepY += (i & 2 ? 1 : -1) * 1.2;
            }
          }
        });
        targetVx += sepX;
        targetVy += sepY;

        e.vx += (targetVx - e.vx) * 0.25;
        e.vy += (targetVy - e.vy) * 0.25;

        const mx = e.x + e.vx * dt;
        const my = e.y + e.vy * dt;
        if (e.policy === 'boss_worm') {
          e.x = mx; e.y = my;
        } else {
          if (this.canEnemyOccupy(mx, e.y, e.radius * 0.65)) e.x = mx;
          if (this.canEnemyOccupy(e.x, my, e.radius * 0.65)) e.y = my;
        }

        forEachSpatialNeighbor(playerGrid, e.x, e.y, (p) => {
          if (p.dead || p.hp <= 0 || p.invulnSec > 0) return;
          if (Math.hypot(p.x - e.x, p.y - e.y) <= e.radius + ONLINE_PLAYER_RADIUS + 0.12) {
            this.applyDamageToPlayer(p, computeEnemyContactDamage(e.damage, stageMult.contactDmgMult), false);
          }
        });
      } else {
        e.state = 'idle'; e.vx *= 0.8; e.vy *= 0.8;
      }
    }
  }

  private executeEnemyAttack(
    e: EnemyInstance,
    def: EnemyDef,
    target: OnlineCombatPlayerView,
    nx: number,
    ny: number,
    alivePlayers: OnlineCombatPlayerView[],
  ): void {
    if (e.policy === 'kiter' || e.policy === 'boss_mage' || e.policy === 'boss_titan') {
      e.stateTimer = 0.2;
      const baseAngle = Math.atan2(target.y - e.y, target.x - e.x);
      const offsets = e.policy === 'boss_titan' ? [-0.52, -0.26, 0, 0.26, 0.52] : e.policy === 'boss_mage' ? [-0.36, 0, 0.36] : [0];
      for (const off of offsets) {
        const a = baseAngle + off;
        this.spawnProjectile(false, e.x, e.y, Math.cos(a) * 9.2, Math.sin(a) * 9.2, e.damage, e.isBoss ? 0.32 : 0.26, def.primaryHex);
      }
    } else if (e.policy === 'boss_commander' || e.policy === 'boss_void') {
      e.stateTimer = 0.25;
      const bolts = e.policy === 'boss_void' ? 8 : 6;
      const baseAngle = Math.atan2(ny, nx) + this.host.getSimTimeSec() * 0.4;
      for (let k = 0; k < bolts; k++) {
        const a = baseAngle + (k * Math.PI * 2) / bolts;
        this.spawnProjectile(false, e.x, e.y, Math.cos(a) * 9.8, Math.sin(a) * 9.8, e.damage, 0.34, def.accentHex);
      }
    } else if (e.policy === 'boss_slime') {
      const occR = e.radius * 0.65;
      let landX = e.x;
      let landY = e.y;
      if (this.canEnemyOccupy(e.telegraphX, e.telegraphY, occR)) {
        landX = e.telegraphX;
        landY = e.telegraphY;
      } else {
        const steps = 8;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const cx = e.x + (e.telegraphX - e.x) * t;
          const cy = e.y + (e.telegraphY - e.y) * t;
          if (this.canEnemyOccupy(cx, cy, occR)) {
            landX = cx;
            landY = cy;
          } else {
            break;
          }
        }
      }
      e.x = landX; e.y = landY;
      e.vx = 0; e.vy = 0; e.stateTimer = 0.22;
      for (const p of alivePlayers) {
        if (Math.hypot(p.x - e.x, p.y - e.y) <= e.telegraphRadius) {
          this.applyDamageToPlayer(p, e.damage, false);
        }
      }
    } else {
      const burst = e.policy === 'boss_dragon' ? 12.8 : e.isBoss ? 11.5 : 9.4;
      e.vx = nx * burst; e.vy = ny * burst; e.stateTimer = e.isBoss ? 0.45 : 0.26;
    }
  }

  private spawnProjectile(
    fromPlayer: boolean, x: number, y: number, vx: number, vy: number,
    damage: number, radius: number, colorHex: string, isCrit = false, ownerPlayerId?: string,
  ): void {
    if (this.projectiles.length >= ONLINE_PROJECTILE_MAX_COUNT) this.projectiles.shift();
    this.projectiles.push({
      uid: this.nextProjectileUid++, fromPlayer, x, y, vx, vy, damage, radius, life: 1.8, colorHex, isCrit, ownerPlayerId,
    });
  }

  private stepProjectiles(
    dt: number,
    playerGrid: ReadonlyMap<string, readonly OnlineCombatPlayerView[]>,
  ): void {
    const activeEnemies: EnemyInstance[] = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.hp > 0 && e.state !== 'dying') activeEnemies.push(e);
    }
    const enemyGrid = buildSpatialGrid(activeEnemies);

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.projectiles.splice(i, 1);
        continue;
      }
      const dx = p.vx * dt;
      const dy = p.vy * dt;
      const moveDist = Math.hypot(dx, dy);
      const substeps = Math.max(1, Math.ceil(moveDist / 0.35));
      const stepDx = dx / substeps;
      const stepDy = dy / substeps;
      let hitWall = false;
      for (let s = 0; s < substeps; s++) {
        p.x += stepDx;
        p.y += stepDy;
        const cell = this.host.getLoadedTileFast(Math.floor(p.x), Math.floor(p.y));
        if (cell === 0 || getWallId(cell) !== WallId.None) {
          hitWall = true;
          break;
        }
      }
      if (hitWall) {
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.fromPlayer) {
        let hit = false;
        forEachSpatialNeighbor(enemyGrid, p.x, p.y, (e) => {
          if (e.hp <= 0 || e.state === 'dying') return;
          if (Math.hypot(e.x - p.x, e.y - p.y) <= e.radius + p.radius) {
            this.damageEnemy(e, p.damage, Boolean(p.isCrit), p.vx, p.vy, p.ownerPlayerId);
            hit = true;
            return false;
          }
        });
        if (hit) this.projectiles.splice(i, 1);
      } else {
        let hitPlayer = false;
        forEachSpatialNeighbor(playerGrid, p.x, p.y, (pl) => {
          if (pl.dead || pl.hp <= 0 || pl.invulnSec > 0) return;
          if (Math.hypot(pl.x - p.x, pl.y - p.y) <= ONLINE_PLAYER_RADIUS + p.radius) {
            this.applyDamageToPlayer(pl, p.damage, Boolean(p.armorIgnoring));
            hitPlayer = true;
            return false;
          }
        });
        if (hitPlayer) this.projectiles.splice(i, 1);
      }
    }
  }

  private stepDrops(
    dt: number,
    alivePlayers: OnlineCombatPlayerView[],
    playerGrid: ReadonlyMap<string, readonly OnlineCombatPlayerView[]>,
  ): void {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += dt;
      const important = isImportantDrop(d.itemId, d);
      if (!important && d.age >= ONLINE_DROP_LIFETIME_SEC) {
        this.drops.splice(i, 1);
        continue;
      }
      const nextDropX = d.x + d.vx * dt;
      const nextDropY = d.y + d.vy * dt;
      const cellX = this.host.getLoadedTileFast(Math.floor(nextDropX), Math.floor(d.y));
      if (cellX !== 0 && isCellWalkableShared(cellX, true)) {
        d.x = nextDropX;
      } else {
        d.vx = 0;
      }
      const cellY = this.host.getLoadedTileFast(Math.floor(d.x), Math.floor(nextDropY));
      if (cellY !== 0 && isCellWalkableShared(cellY, true)) {
        d.y = nextDropY;
      } else {
        d.vy = 0;
      }
      d.vx *= 0.84;
      d.vy *= 0.84;
      if (d.age <= 0.18 || alivePlayers.length === 0) continue;
      const nearest = this.findNearestPlayerInGrid(d.x, d.y, playerGrid);
      if (!nearest) continue;
      const { player: p, dist, dx, dy } = nearest;
      if (dist < 2.3) {
        const pull = (1 - dist / 2.3) * 9.5;
        d.x += (dx / Math.max(0.05, dist)) * pull * dt;
        d.y += (dy / Math.max(0.05, dist)) * pull * dt;
      }
      if (dist < 0.6) {
        const meta: OnlineDropSlotMeta | undefined =
          d.durability !== undefined ||
          d.maxDurability !== undefined ||
          d.reinforced ||
          d.cookedData
            ? {
                durability: d.durability,
                maxDurability: d.maxDurability,
                reinforced: d.reinforced,
                cookedData: d.cookedData,
              }
            : undefined;
        const rem = this.host.onPlayerPickupItem(p.playerId, d.itemId, d.count, meta);
        const pickedCount = d.count - rem;
        if (pickedCount > 0) {
          this.host.sendEventToPlayer(p.playerId, {
            type: 'combat_event', kind: 'pickup', x: d.x, y: d.y,
            itemId: d.itemId, count: pickedCount, actorId: p.playerId,
          });
        }
        if (rem <= 0) {
          this.drops.splice(i, 1);
          if (important) {
            this.host.onDeleteImportantDrop?.(d.id);
          }
        } else if (pickedCount > 0) {
          d.count = rem;
          if (important) {
            this.host.onSaveImportantDrop?.(d);
          }
        }
      }
    }
  }

  public tryPlayerAttack(
    player: OnlineCombatPlayerView,
    aimX: number,
    aimY: number,
    itemId: string | undefined,
    nowMs: number,
    opts?: { broken?: boolean; reinforced?: boolean },
  ): boolean {
    if (player.dead || player.hp <= 0) return false;
    const item = !opts?.broken && itemId ? getItemDef(itemId) : undefined;
    const cooldownMs = Math.max(160, item?.attackCooldownMs ?? 320);
    const attackRemaining = player.attackCooldownUntilMs - nowMs;
    const maxWindow = player.attackCooldownDurationMs ?? Math.max(cooldownMs, 1500);
    if (player.attackCooldownUntilMs > 0 && attackRemaining > 0 && attackRemaining <= maxWindow) {
      return false;
    }
    const isWeapon = item?.category === 'weapon';
    const baseDamage = isWeapon && item?.attackDamage ? Math.min(450, item.attackDamage) : 6;
    const critChance = Math.min(
      0.85,
      (isWeapon && item?.critChance ? Math.min(0.85, item.critChance) : 0.05) +
        Math.max(0, Math.min(0.85, player.foodCritPct ?? 0)),
    );
    const percentBonus = Math.max(0, Math.min(2.0, player.foodDamagePct ?? 0));
    const applyReinforced = isWeapon && Boolean(opts?.reinforced);

    const len = Math.hypot(aimX - player.x, aimY - player.y);
    const nx = len > 0.01 ? (aimX - player.x) / len : player.facingX || 0;
    const ny = len > 0.01 ? (aimY - player.y) / len : player.facingY || 1;
    player.facingX = nx; player.facingY = ny;

    if (isWeapon && item?.isRanged) {
      player.attackCooldownUntilMs = nowMs + cooldownMs;
      player.attackCooldownDurationMs = cooldownMs;
      player.swingUntilMs = nowMs + Math.round(cooldownMs * 0.75);
      const roll = computeOutgoingDamage({
        baseDamage,
        percentBonus,
        critChance,
        reinforced: applyReinforced,
      });
      const projSpeed = getWeaponProjectileSpeed(item);
      const spawnX = player.x + nx * 0.5;
      const spawnY = player.y + ny * 0.5;
      const midCell = this.host.getLoadedTileFast(
        Math.floor(player.x + nx * 0.25),
        Math.floor(player.y + ny * 0.25),
      );
      const spawnCell = this.host.getLoadedTileFast(Math.floor(spawnX), Math.floor(spawnY));
      const blockedAtSpawn =
        midCell === 0 ||
        getWallId(midCell) !== WallId.None ||
        spawnCell === 0 ||
        getWallId(spawnCell) !== WallId.None;
      if (!blockedAtSpawn) {
        this.spawnProjectile(
          true,
          spawnX,
          spawnY,
          nx * projSpeed,
          ny * projSpeed,
          roll.damage,
          0.26,
          item.projectileColor ?? item.accentHex,
          roll.isCrit,
          player.playerId,
        );
      }
      this.host.onPlayerWeaponUsed?.(player.playerId);
      this.host.broadcastEventAt(player.x, player.y, {
        type: 'combat_event', kind: 'player_slash', x: player.x + nx * 0.55, y: player.y + ny * 0.55,
        yaw: Math.atan2(nx, ny), colorHex: item.accentHex, actorId: player.playerId,
      });
      return true;
    }

    const reach = item?.attackRange ?? 2.15;
    const targets = this.enemies.filter((e) => {
      if (e.hp <= 0 || e.state === 'dying') return false;
      const d = Math.hypot(e.x - player.x, e.y - player.y);
      if (d > reach + e.radius) return false;
      return ((e.x - player.x) * nx + (e.y - player.y) * ny) / Math.max(0.01, d) >= 0.15 || d < 1.3;
    });
    if (targets.length === 0 && !isWeapon) return false;

    player.attackCooldownUntilMs = nowMs + cooldownMs;
    player.attackCooldownDurationMs = cooldownMs;
    player.swingUntilMs = nowMs + Math.round(cooldownMs * 0.8);
    this.host.broadcastEventAt(player.x, player.y, {
      type: 'combat_event', kind: 'player_slash', x: player.x + nx * 0.55, y: player.y + ny * 0.55,
      yaw: Math.atan2(nx, ny), colorHex: item?.accentHex ?? '#f59e0b', actorId: player.playerId,
    });
    if (isWeapon && targets.length > 0) {
      this.host.onPlayerWeaponUsed?.(player.playerId);
    }
    for (const e of targets) {
      const roll = computeOutgoingDamage({
        baseDamage,
        percentBonus,
        critChance,
        reinforced: applyReinforced,
      });
      this.damageEnemy(e, roll.damage, roll.isCrit, e.x - player.x, e.y - player.y, player.playerId);
    }
    return true;
  }

  private applyDamageToPlayer(player: OnlineCombatPlayerView, rawDamage: number, armorIgnoring: boolean): void {
    if (player.dead || player.hp <= 0 || (player.invulnSec > 0 && !armorIgnoring)) return;
    const canBlock = player.blocking && player.hasShield;
    const res = computeIncomingDamage({
      rawDamage,
      armor: player.armor,
      isBlocking: canBlock,
      shieldBlockReduction: canBlock ? player.blockReduction : 0,
      armorIgnoring,
    });
    player.hp = Math.max(0, player.hp - res.finalDamage);
    if (player.hp <= 0) {
      player.dead = true;
      player.blocking = false;
    }
    if (!armorIgnoring) {
      player.invulnSec = ONLINE_PLAYER_INVULN_SEC;
      if (res.blocked) {
        this.host.onPlayerShieldBlocked?.(player.playerId);
      } else if (res.finalDamage > 0) {
        this.host.onPlayerArmorDamaged?.(player.playerId);
      }
    }
    this.host.onPlayerDamaged(player.playerId, res.finalDamage, res.blocked);
    this.host.broadcastEventAt(player.x, player.y, {
      type: 'combat_event', kind: res.blocked ? 'player_block' : 'player_hurt',
      x: player.x, y: player.y, value: res.finalDamage, actorId: player.playerId,
    });
  }

  private damageEnemy(e: EnemyInstance, rawDmg: number, isCrit: boolean, dirX: number, dirY: number, actorId?: string): void {
    if (e.hp <= 0 || e.state === 'dying') return;
    const mitigation = computeIncomingDamage({ rawDamage: rawDmg, armor: e.armor });
    e.hp = Math.max(0, e.hp - mitigation.finalDamage);
    e.hitFlashTimer = 0.14;
    const len = Math.max(0.01, Math.hypot(dirX, dirY));
    const kb = e.isBoss ? 1.2 : 3.4;
    e.vx += (dirX / len) * kb; e.vy += (dirY / len) * kb;

    this.host.broadcastEventAt(e.x, e.y, {
      type: 'combat_event', kind: 'enemy_hit', x: e.x, y: e.y,
      value: mitigation.finalDamage, isCrit, actorId,
    });

    if (e.hp <= 0) {
      e.state = 'dying'; e.dyingTimer = 0.35;
      const def = getEnemyDef(e.defId);
      if (def) {
        const wasAlreadyDefeated = def.isBoss && this.defeatedBossIds.has(def.id);
        if (def.isBoss) {
          this.lastBossKillSimSec.set(def.id, this.host.getSimTimeSec());
          if (!wasAlreadyDefeated) {
            this.defeatedBossIds.add(def.id);
            this.host.onDefeatedBossChanged();
          }
        }
        if (wasAlreadyDefeated && def.arc === 1) {
          const coreIds = getBossCoreItemIds(def);
          for (const coreId of coreIds) {
            if (!(this.host.isCoreSocketed?.(coreId) ?? false)) {
              this.spawnWorldDrop(e.x, e.y, coreId, 1);
            }
          }
        } else {
          const drops = rollEnemyDrops(def, Boolean(this.host.getWorldConfig().hardMode));
          drops.push({ itemId: 'ancient_coin', count: def.isBoss ? 120 : 8 + Math.floor(Math.random() * 14) });
          const foodId = e.defId.includes('slime') || e.defId === 'cavern_brute' ? 'slime_meat' : 'cave_berry';
          if (def.isBoss || Math.random() < 0.45) {
            drops.push({ itemId: foodId, count: def.isBoss ? 2 : 1 });
          }
          for (const d of drops) {
            this.spawnWorldDrop(e.x, e.y, d.itemId, d.count);
          }
        }
        this.host.broadcastEventAt(e.x, e.y, {
          type: 'combat_event', kind: 'enemy_die', x: e.x, y: e.y,
          actorId, label: def.isBoss ? def.name : undefined,
          isBoss: def.isBoss ? true : undefined,
        });
      }
    }
  }

  /**
   * Builds per-server-chunk spatial buckets once per tick (O(M)) so per-viewer AOI
   * snapshot assembly runs in O(subscribedChunks) instead of O(players * entities).
   */
  public buildAoiSnapshotBuckets(): {
    enemiesByChunk: Map<string, EnemySnapshot[]>;
    projectilesByChunk: Map<string, ProjectileSnapshot[]>;
    dropsByChunk: Map<string, DropSnapshot[]>;
  } {
    const enemiesByChunk = new Map<string, EnemySnapshot[]>();
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      const key = serverChunkKey(serverChunkCoord(Math.floor(e.x)), serverChunkCoord(Math.floor(e.y)));
      let bucket = enemiesByChunk.get(key);
      if (!bucket) {
        bucket = [];
        enemiesByChunk.set(key, bucket);
      }
      bucket.push({
        uid: e.uid, defId: e.defId, name: e.name, isBoss: e.isBoss, policy: e.policy,
        x: e.x, y: e.y, vx: e.vx, vy: e.vy, hp: e.hp, maxHp: e.maxHp, radius: e.radius,
        state: e.state, stateTimer: e.stateTimer, hitFlash: e.hitFlashTimer > 0, dyingTimer: e.dyingTimer,
        telegraphX: e.telegraphX, telegraphY: e.telegraphY, telegraphRadius: e.telegraphRadius,
      });
    }

    const projectilesByChunk = new Map<string, ProjectileSnapshot[]>();
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      const key = serverChunkKey(serverChunkCoord(Math.floor(p.x)), serverChunkCoord(Math.floor(p.y)));
      let bucket = projectilesByChunk.get(key);
      if (!bucket) {
        bucket = [];
        projectilesByChunk.set(key, bucket);
      }
      bucket.push({
        uid: p.uid, fromPlayer: p.fromPlayer, x: p.x, y: p.y,
        vx: p.vx, vy: p.vy, radius: p.radius, colorHex: p.colorHex,
      });
    }

    const dropsByChunk = new Map<string, DropSnapshot[]>();
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      const key = serverChunkKey(serverChunkCoord(Math.floor(d.x)), serverChunkCoord(Math.floor(d.y)));
      let bucket = dropsByChunk.get(key);
      if (!bucket) {
        bucket = [];
        dropsByChunk.set(key, bucket);
      }
      bucket.push({
        id: d.id, itemId: d.itemId, count: d.count, x: d.x, y: d.y, vx: d.vx, vy: d.vy,
      });
    }

    return { enemiesByChunk, projectilesByChunk, dropsByChunk };
  }

  public projectEnemiesForViewer(isVisible: (x: number, y: number) => boolean): EnemySnapshot[] {
    const out: EnemySnapshot[] = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!isVisible(e.x, e.y)) continue;
      out.push({
        uid: e.uid, defId: e.defId, name: e.name, isBoss: e.isBoss, policy: e.policy,
        x: e.x, y: e.y, vx: e.vx, vy: e.vy, hp: e.hp, maxHp: e.maxHp, radius: e.radius,
        state: e.state, stateTimer: e.stateTimer, hitFlash: e.hitFlashTimer > 0, dyingTimer: e.dyingTimer,
        telegraphX: e.telegraphX, telegraphY: e.telegraphY, telegraphRadius: e.telegraphRadius,
      });
    }
    return out;
  }

  public projectProjectilesForViewer(isVisible: (x: number, y: number) => boolean): ProjectileSnapshot[] {
    const out: ProjectileSnapshot[] = [];
    for (let i = 0; i < this.projectiles.length; i++) {
      const p = this.projectiles[i];
      if (!isVisible(p.x, p.y)) continue;
      out.push({
        uid: p.uid, fromPlayer: p.fromPlayer, x: p.x, y: p.y,
        vx: p.vx, vy: p.vy, radius: p.radius, colorHex: p.colorHex,
      });
    }
    return out;
  }

  public projectDropsForViewer(isVisible: (x: number, y: number) => boolean): DropSnapshot[] {
    const out: DropSnapshot[] = [];
    for (let i = 0; i < this.drops.length; i++) {
      const d = this.drops[i];
      if (!isVisible(d.x, d.y)) continue;
      out.push({
        id: d.id, itemId: d.itemId, count: d.count, x: d.x, y: d.y, vx: d.vx, vy: d.vy,
      });
    }
    return out;
  }

  public getActiveBossForPlayer(px: number, py: number): ActiveBossHud | null {
    let nearest: EnemyInstance | null = null;
    let bestDist = 28;
    for (const e of this.enemies) {
      if (!e.isBoss || e.state === 'dying') continue;
      const d = Math.hypot(e.x - px, e.y - py);
      if (d < bestDist) { bestDist = d; nearest = e; }
    }
    return nearest ? { name: nearest.name, hp: Math.ceil(nearest.hp), maxHp: Math.ceil(nearest.maxHp) } : null;
  }
}
