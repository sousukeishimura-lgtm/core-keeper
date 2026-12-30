import { resolveHeldVisualKind, type HeldVisualKind } from '../../shared/appearance';
import {
  ALL_BOSSES,
  getBiomeDef,
  getEnemyDef,
  getItemDef,
  getOverlayDef,
  getWallDef,
} from '../data/registry';
import {
  computeEnemyContactDamage,
  computeIncomingDamage,
  computeOutgoingDamage,
  computeStagedEnemyMultipliers,
  getScaledEnemyStats,
  getWeaponProjectileSpeed,
  rescaleEnemyForHardMode,
  rollEnemyDrops,
  shouldBossLeash,
} from '../simulation/CombatSystem';
import {
  ComputedPlayerStats,
  consumeSlotDurability,
  getActiveLoadout,
} from '../simulation/InventorySystem';
import { applyMiningHit, isBridgeBlockedByPlayers } from '../simulation/MiningSystem';
import { MobSpawnSystem } from '../simulation/MobSpawnSystem';
import { computeSkillBonuses, rollExtraOreDrops } from '../simulation/SurvivalSystem';
import {
  getBiomeAt,
  getBossSpawnAnchorForConfig,
  isTileWalkable,
} from '../simulation/WorldGenerator';
import {
  ActiveBomb,
  ActiveBossHud,
  BossStatusSummary,
  DroppedItem,
  EnemyDef,
  EnemyInstance,
  PlayerState,
  ProjectileInstance,
  SkillId,
} from '../types/entity';
import { FloatingTextKind } from '../renderer/FloatingTextOverlay';

export const LOCAL_PROJECTILE_MAX_COUNT = 200;

export function computeBombThrowVector(
  playerX: number,
  playerY: number,
  aimX: number,
  aimY: number,
  facingX: number,
  facingY: number,
): { dirX: number; dirY: number; throwDist: number } {
  const dxB = aimX - playerX;
  const dyB = aimY - playerY;
  const distB = Math.hypot(dxB, dyB);
  const throwDist = Math.min(3.5, Math.max(0.8, distB));
  if (distB < 0.05) {
    const faceLen = Math.hypot(facingX, facingY);
    if (faceLen > 1e-4) {
      return { dirX: facingX / faceLen, dirY: facingY / faceLen, throwDist };
    }
    return { dirX: 0, dirY: 1, throwDist };
  }
  return { dirX: dxB / distB, dirY: dyB / distB, throwDist };
}
import { ItemDef } from '../types/item';
import {
  ActiveWallDamage,
  OverlayId,
  WallId,
  WorldConfig,
  getOverlayId,
  getWallId,
} from '../types/world';

export const MAX_ATTACK_TOKENS = 6;
export const REGULAR_MOB_SPAWN_RADIUS_TILES = 56;
export const REGULAR_MOB_DESPAWN_RADIUS_TILES = 68;
const PLAYER_RADIUS = 0.28;

const BOSS_CORE_BY_ID: Record<string, string> = {
  boss_glurch_slime: 'core_slime',
  boss_ghorm_worm: 'core_worm',
  boss_malugaz_mage: 'core_mage',
};

export interface CombatAudioBridge {
  playBossRoar: () => void;
  playWallBreak: (pitch: number, panX?: number, relY?: number) => void;
  playSwordSwing: (panX?: number, relY?: number) => void;
  playPlaceBlock: (isLight: boolean, panX?: number, relY?: number) => void;
  playShieldBlock: () => void;
  playPlayerHurt: () => void;
  playEnemyHit: (isCrit: boolean, panX?: number, relY?: number) => void;
  playCoreAwaken: () => void;
  playBossDefeatFanfare?: () => void;
}

export interface CombatRendererBridge {
  spawnParticles: (
    x: number,
    y: number,
    z: number,
    hexColor: string,
    count: number,
    speed: number,
  ) => void;
  addCameraTrauma: (amount: number) => void;
  spawnSlashArc: (x: number, z: number, yaw: number, hexColor: string, kind?: HeldVisualKind) => void;
  spawnGuardBurst?: (x: number, z: number, hexColor?: string) => void;
  spawnBossDefeatBurst?: (x: number, z: number, hexColor?: string) => void;
  spawnFloatingText?: (
    x: number,
    y: number,
    z: number,
    text: string,
    kind: FloatingTextKind,
  ) => void;
}

export interface CombatHostBridge {
  getPlayer: () => PlayerState;
  getPlayerStats: () => ComputedPlayerStats;
  getWorldConfig: () => WorldConfig;
  getSimTimeSec: () => number;
  getGreatBarrierUnlocked: () => boolean;
  getDefeatedBossIds: () => Set<string>;
  getSocketedCoreIds: () => Set<string>;
  getUnlockedSoulIds: () => Set<string>;
  getActiveSoulIds: () => Set<string>;
  getWallDamageMap: () => Map<string, ActiveWallDamage>;
  getTile: (tx: number, ty: number) => number;
  getLoadedTileFast: (tx: number, ty: number) => number;
  setTile: (tx: number, ty: number, cell: number) => void;
  canEntityOccupy: (wx: number, wy: number, r: number) => boolean;
  isProjectileBlockedAt?: (tx: number, ty: number) => boolean;
  consumeSelectedHotbar: (amount?: number) => void;
  setActionCooldown: (sec: number) => void;
  setHitstop: (sec: number) => void;
  spawnDrop: (drop: Omit<DroppedItem, 'id'>) => void;
  getDroppedItems?: () => DroppedItem[];
  hasBossCoreItem?: (coreItemId: string) => boolean;
  grantGuaranteedDrop?: (itemId: string, count: number) => boolean;
  grantSkillXp: (skillId: SkillId, amount: number) => void;
  onOverlayDestroyed?: (tx: number, ty: number, overlayId: OverlayId) => void;
  onPlayerDeath: () => void;
  onStateMutated: () => void;
  markMinimapDirty: () => void;
  showToast: (msg: string) => void;
  emitHud: (force: boolean) => void;
  flushPendingChunksSync: (minAgeMs?: number) => void;
  audio: CombatAudioBridge;
  renderer: CombatRendererBridge;
  rng?: () => number;
}

export function resolveBombDamage(
  item: Pick<ItemDef, 'bombDamage' | 'bombWallDamage' | 'bombEntityDamage'>,
): { wallDamage: number; entityDamage: number } {
  return {
    wallDamage: item.bombWallDamage ?? item.bombDamage ?? 240,
    entityDamage: item.bombEntityDamage ?? item.bombDamage ?? 85,
  };
}

/**
 * Owns all runtime combat entities and loops:
 * enemies, boss spawning/leashing/summaries, 16x16 loaded-chunk-safe mob spawns,
 * projectiles, placed bombs, outgoing/incoming damage mitigation, and loot drops.
 */
export class CombatController {
  public enemies: EnemyInstance[] = [];
  public projectiles: ProjectileInstance[] = [];
  public activeBombs: ActiveBomb[] = [];
  public readonly enemyPrevPos = new Map<number, { x: number; y: number }>();

  private readonly host: CombatHostBridge;
  private readonly mobSpawner = new MobSpawnSystem();
  private nextEnemyUid = 1;
  private nextProjectileUid = 1;
  private nextBombUid = 1;
  private lastSpawnEvalSec = -5;

  constructor(host: CombatHostBridge) {
    this.host = host;
  }

  private rand(): number {
    return this.host.rng ? this.host.rng() : Math.random();
  }

  public reset(): void {
    this.enemies = [];
    this.projectiles = [];
    this.activeBombs = [];
    this.enemyPrevPos.clear();
    this.mobSpawner.reset();
    this.lastSpawnEvalSec = -5;
  }

  public clearSanctuaryOnRespawn(): void {
    this.projectiles = [];
    this.enemies = this.enemies.filter((e) => e.isBoss || Math.hypot(e.x, e.y) > 14);
  }

  private getStageMultipliers(
    x: number,
    y: number,
    hardMode = Boolean(this.host.getWorldConfig().hardMode),
  ) {
    return computeStagedEnemyMultipliers({
      distFromCore: Math.hypot(x, y),
      defeatedBossCount: this.host.getDefeatedBossIds().size,
      hardMode,
      onlinePlayerCount: 1,
    });
  }

  public rescaleForHardMode(isHard: boolean): void {
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state === 'dying') continue;
      const def = getEnemyDef(e.defId);
      if (def) {
        const stageMult = this.getStageMultipliers(e.x, e.y, isHard);
        rescaleEnemyForHardMode(e, def, isHard, stageMult);
        e.speed = def.speed * stageMult.speedMult;
      }
    }
  }

  public getActiveEnemyCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state !== 'dying') count++;
    }
    return count;
  }

  public snapshotEnemyPositions(): void {
    this.enemyPrevPos.clear();
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      this.enemyPrevPos.set(e.uid, { x: e.x, y: e.y });
    }
  }

  public seedInitialCavernSlimes(): void {
    const slimeDef = getEnemyDef('slime_ling');
    const bruteDef = getEnemyDef('cavern_brute') ?? slimeDef;
    if (!slimeDef) return;
    // 7 initial regular mobs (6 slime_ling + 1 cavern_brute), strictly outside sanctuary radius (> 12 tiles)
    const spots: { x: number; y: number; def: EnemyDef }[] = [
      { x: 14, y: 10, def: slimeDef },
      { x: -14, y: 12, def: slimeDef },
      { x: 8, y: -16, def: slimeDef },
      { x: -16, y: -12, def: slimeDef },
      { x: 18, y: -6, def: slimeDef },
      { x: -8, y: 17, def: slimeDef },
      { x: 15, y: -14, def: bruteDef ?? slimeDef },
    ];
    const searchOffsets: readonly [number, number][] = [
      [0, 0],
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
      [2, 0],
      [-2, 0],
      [0, 2],
      [0, -2],
    ];
    for (const spot of spots) {
      for (const [ox, oy] of searchOffsets) {
        const tx = spot.x + ox;
        const ty = spot.y + oy;
        if (Math.hypot(tx + 0.5, ty + 0.5) <= 12) continue;
        if (isTileWalkable(this.host.getTile(tx, ty))) {
          this.spawnEnemy(spot.def, tx + 0.5, ty + 0.5);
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
      x,
      y,
      homeX: x,
      homeY: y,
      vx: 0,
      vy: 0,
      hp: scaled.maxHp,
      maxHp: scaled.maxHp,
      damage: scaled.damage,
      armor: def.armor,
      speed: def.speed * stageMult.speedMult,
      radius: def.radius,
      state: 'idle',
      stateTimer: 0,
      // Stagger initial attack cooldowns (0.45..1.30s) so pack spawns never fire in lockstep
      cooldownTimer: 0.45 + this.rand() * 0.85,
      hitFlashTimer: 0,
      dyingTimer: 0,
      telegraphX: x,
      telegraphY: y,
      telegraphRadius: 0,
      orbitAngle: this.rand() * Math.PI * 2,
    };
    this.enemies.push(inst);
    return inst;
  }

  public ensureNearbyBossesSpawned(): void {
    const player = this.host.getPlayer();
    const defeatedBossIds = this.host.getDefeatedBossIds();
    const worldConfig = this.host.getWorldConfig();

    const socketedCoreIds = this.host.getSocketedCoreIds();
    const groundDrops = this.host.getDroppedItems?.();

    for (const bossDef of ALL_BOSSES) {
      if (defeatedBossIds.has(bossDef.id)) {
        const coreId = BOSS_CORE_BY_ID[bossDef.id];
        if (!coreId) continue;
        if (socketedCoreIds.has(coreId)) continue;
        if (this.host.hasBossCoreItem?.(coreId)) continue;
        if (groundDrops?.some((d) => d.itemId === coreId && d.count > 0)) continue;
      }
      if (this.enemies.some((e) => e.defId === bossDef.id)) continue;
      const anchor = getBossSpawnAnchorForConfig(bossDef.id, worldConfig) ?? bossDef.spawnAnchor;
      if (!anchor) continue;
      const dist = Math.hypot(player.x - anchor.x, player.y - anchor.y);
      if (dist <= 28) {
        this.spawnEnemy(bossDef, anchor.x + 0.5, anchor.y + 0.5);
        this.host.audio.playBossRoar();
        this.host.showToast(`強敵出現: ${bossDef.name}!`);
      }
    }
  }

  public evaluateSpawnsIfDue(): void {
    const simTimeSec = this.host.getSimTimeSec();
    if (simTimeSec - this.lastSpawnEvalSec < 1.8) return;
    this.lastSpawnEvalSec = simTimeSec;

    this.host.flushPendingChunksSync(600);
    this.ensureNearbyBossesSpawned();

    let regularCount = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.isBoss && e.state !== 'dying') regularCount++;
    }

    const player = this.host.getPlayer();
    const worldConfig = this.host.getWorldConfig();
    const candidates = this.mobSpawner.evaluateSpawns({
      playerX: player.x,
      playerY: player.y,
      simTimeSec,
      activeRegularMobCount: regularCount,
      maxRegularMobs: 28,
      // Stay strictly inside the 68-tile despawn threshold and only inspect loaded chunks (zero sync generation)
      maxRadiusTiles: REGULAR_MOB_SPAWN_RADIUS_TILES,
      getBiomeId: (tx, ty) => getBiomeAt(tx, ty, worldConfig).id,
      isWalkable: (tx, ty) => {
        const cell = this.host.getLoadedTileFast(tx, ty);
        return cell !== 0 && isTileWalkable(cell);
      },
      rng: this.host.rng,
    });
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const def = getEnemyDef(c.enemyDefId);
      if (def) this.spawnEnemy(def, c.tx + 0.5, c.ty + 0.5);
    }
  }

  public stepEnemies(dt: number): void {
    const player = this.host.getPlayer();

    let activeAttackTokens = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const st = this.enemies[i].state;
      if (st === 'windup' || st === 'attack') activeAttackTokens++;
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      if (e.cooldownTimer > 0) e.cooldownTimer = Math.max(0, e.cooldownTimer - dt);

      if (e.state === 'dying') {
        e.dyingTimer -= dt;
        if (e.dyingTimer <= 0) {
          this.enemies.splice(i, 1);
        }
        continue;
      }

      const def = getEnemyDef(e.defId);
      if (!def) continue;

      const dx = player.x - e.x;
      const dy = player.y - e.y;
      const dist = Math.hypot(dx, dy);

      // Boss leash: prevent terrain-phasing bosses from drifting infinitely away
      if (e.isBoss && shouldBossLeash(e, player.x, player.y)) {
        e.x = e.homeX;
        e.y = e.homeY;
        e.vx = 0;
        e.vy = 0;
        e.hp = e.maxHp;
        e.state = 'idle';
        e.stateTimer = 0;
        e.telegraphRadius = 0;
        continue;
      }

      // Despawn far-away regular mobs
      if (!e.isBoss && dist > REGULAR_MOB_DESPAWN_RADIUS_TILES) {
        this.enemies.splice(i, 1);
        continue;
      }

      const nx = dist > 0.01 ? dx / dist : 0;
      const ny = dist > 0.01 ? dy / dist : 1;

      if (e.state === 'windup') {
        if (Math.abs(e.vx) > 0.02 || Math.abs(e.vy) > 0.02) {
          this.stepEnemyAxisSeparated(e, e.vx * dt, e.vy * dt, 0.65);
        }
        e.vx *= 0.8;
        e.vy *= 0.8;
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) {
          e.state = 'attack';
          this.executeEnemyAttack(e, def, nx, ny);
        }
        continue;
      }

      if (e.state === 'attack') {
        e.stateTimer -= dt;
        this.stepEnemyAxisSeparated(e, e.vx * dt, e.vy * dt, 0.7);
        const postDist = Math.hypot(player.x - e.x, player.y - e.y);
        if (postDist <= e.radius + PLAYER_RADIUS + 0.35 && player.invulnTimer <= 0) {
          this.applyDamageToPlayer(e.damage, false, e.isBoss);
        }
        if (e.stateTimer <= 0) {
          e.state = 'recover';
          e.stateTimer = 0.35;
          const stageMult = this.getStageMultipliers(e.x, e.y);
          e.cooldownTimer = def.attackCooldownSec * stageMult.cooldownMult;
        }
        continue;
      }

      if (e.state === 'recover') {
        if (Math.abs(e.vx) > 0.02 || Math.abs(e.vy) > 0.02) {
          this.stepEnemyAxisSeparated(e, e.vx * dt, e.vy * dt, 0.65);
        }
        e.vx *= 0.78;
        e.vy *= 0.78;
        e.stateTimer -= dt;
        if (e.stateTimer <= 0) e.state = 'move';
        continue;
      }

      // Idle or Move toward/around player
      if (dist <= def.aggroRange) {
        e.state = 'move';

        // Trigger telegraphed attack if in range & staged token available
        const stageMaxTokens = Math.min(
          MAX_ATTACK_TOKENS,
          this.getStageMultipliers(e.x, e.y).attackTokens,
        );
        const canAttack =
          dist <= def.attackRange &&
          e.cooldownTimer <= 0 &&
          (e.isBoss || activeAttackTokens < stageMaxTokens);

        if (canAttack) {
          e.state = 'windup';
          e.stateTimer = def.windupSec;
          if (e.policy === 'boss_slime') {
            e.telegraphX = player.x;
            e.telegraphY = player.y;
            e.telegraphRadius = 2.8;
          } else if (e.policy === 'charger') {
            e.telegraphX = e.x + nx * Math.min(dist, 3.0);
            e.telegraphY = e.y + ny * Math.min(dist, 3.0);
            e.telegraphRadius = 1.45;
          } else {
            e.telegraphX = e.x + nx * Math.min(dist, 2.2);
            e.telegraphY = e.y + ny * Math.min(dist, 2.2);
            e.telegraphRadius = e.policy === 'boss_worm' ? 2.1 : e.isBoss ? 2.2 : 1.15;
          }
          activeAttackTokens++;
          continue;
        }

        // Distinct movement policies per archetype
        let targetVx = nx * e.speed;
        let targetVy = ny * e.speed;

        if (e.policy === 'kiter' || e.policy === 'boss_mage') {
          const desiredDist = e.isBoss ? 6.5 : 5.2;
          if (dist < desiredDist - 1.0) {
            targetVx = -nx * e.speed * 0.9;
            targetVy = -ny * e.speed * 0.9;
          } else {
            targetVx = -ny * e.speed * 0.85;
            targetVy = nx * e.speed * 0.85;
          }
        } else if (e.policy === 'boss_worm') {
          e.orbitAngle += dt * 1.4;
          targetVx = (nx * 0.75 + Math.cos(e.orbitAngle) * 0.45) * e.speed;
          targetVy = (ny * 0.75 + Math.sin(e.orbitAngle) * 0.45) * e.speed;
        }

        // Zero-allocation scalar soft separation force so packs fan out and flank instead of stacking
        let sepX = 0;
        let sepY = 0;
        for (let j = 0; j < this.enemies.length; j++) {
          if (j === i) continue;
          const other = this.enemies[j];
          if (other.state === 'dying') continue;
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
        }
        targetVx += sepX;
        targetVy += sepY;

        e.vx += (targetVx - e.vx) * 0.25;
        e.vy += (targetVy - e.vy) * 0.25;

        this.stepEnemyAxisSeparated(e, e.vx * dt, e.vy * dt, 0.65);

        // Contact damage if colliding closely
        const postMoveDist = Math.hypot(player.x - e.x, player.y - e.y);
        if (postMoveDist <= e.radius + PLAYER_RADIUS + 0.12 && player.invulnTimer <= 0) {
          const stageMult = this.getStageMultipliers(e.x, e.y);
          this.applyDamageToPlayer(
            computeEnemyContactDamage(e.damage, stageMult.contactDmgMult),
            false,
            e.isBoss,
          );
        }
      } else {
        e.state = 'idle';
        if (Math.abs(e.vx) > 0.02 || Math.abs(e.vy) > 0.02) {
          this.stepEnemyAxisSeparated(e, e.vx * dt, e.vy * dt, 0.65);
        }
        e.vx *= 0.8;
        e.vy *= 0.8;
      }
    }
  }

  private stepEnemyAxisSeparated(
    e: EnemyInstance,
    dx: number,
    dy: number,
    radiusScale = 0.65,
  ): void {
    const mx = e.x + dx;
    const my = e.y + dy;
    if (e.policy === 'boss_worm') {
      e.x = mx;
      e.y = my;
      return;
    }
    const r = e.radius * radiusScale;
    if (this.host.canEntityOccupy(mx, e.y, r)) e.x = mx;
    if (this.host.canEntityOccupy(e.x, my, r)) e.y = my;
  }

  private executeEnemyAttack(e: EnemyInstance, def: EnemyDef, nx: number, ny: number): void {
    const player = this.host.getPlayer();
    if (e.policy === 'kiter') {
      e.stateTimer = 0.15;
      // Predictive lead aiming based on player's current velocity
      const distToPlayer = Math.hypot(player.x - e.x, player.y - e.y);
      const leadSec = Math.min(0.45, distToPlayer / 14);
      const leadDx = player.x + player.vx * leadSec - e.x;
      const leadDy = player.y + player.vy * leadSec - e.y;
      const baseAngle = Math.atan2(leadDy, leadDx);
      if (def.damage >= 55) {
        const projSpeed = 9.0;
        const offsets = [-0.22, 0, 0.22];
        for (let k = 0; k < offsets.length; k++) {
          const a = baseAngle + offsets[k];
          this.spawnProjectile(
            false,
            e.x,
            e.y,
            Math.cos(a) * projSpeed,
            Math.sin(a) * projSpeed,
            e.damage,
            0.27,
            def.primaryHex,
          );
        }
      } else {
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          Math.cos(baseAngle) * 8.5,
          Math.sin(baseAngle) * 8.5,
          e.damage,
          0.26,
          def.primaryHex,
        );
      }
    } else if (e.policy === 'boss_mage' || e.policy === 'boss_titan') {
      e.stateTimer = 0.2;
      const baseAngle = Math.atan2(ny, nx);
      const offsets = e.policy === 'boss_titan' ? [-0.52, -0.26, 0, 0.26, 0.52] : [-0.36, 0, 0.36];
      for (const offset of offsets) {
        const a = baseAngle + offset;
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          Math.cos(a) * 9.4,
          Math.sin(a) * 9.4,
          e.damage,
          0.32,
          def.primaryHex,
        );
      }
    } else if (e.policy === 'boss_commander' || e.policy === 'boss_void') {
      e.stateTimer = 0.25;
      const bolts = e.policy === 'boss_void' ? 8 : 6;
      const baseAngle = Math.atan2(ny, nx) + this.host.getSimTimeSec() * 0.4;
      for (let k = 0; k < bolts; k++) {
        const a = baseAngle + (k * Math.PI * 2) / bolts;
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          Math.cos(a) * 9.8,
          Math.sin(a) * 9.8,
          e.damage,
          0.34,
          def.accentHex,
        );
      }
    } else if (e.policy === 'boss_slime') {
      const occR = e.radius * 0.65;
      let landX = e.x;
      let landY = e.y;
      if (this.host.canEntityOccupy(e.telegraphX, e.telegraphY, occR)) {
        landX = e.telegraphX;
        landY = e.telegraphY;
      } else {
        const steps = 8;
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const cx = e.x + (e.telegraphX - e.x) * t;
          const cy = e.y + (e.telegraphY - e.y) * t;
          if (this.host.canEntityOccupy(cx, cy, occR)) {
            landX = cx;
            landY = cy;
          } else {
            break;
          }
        }
      }
      e.x = landX;
      e.y = landY;
      e.vx = 0;
      e.vy = 0;
      e.stateTimer = 0.22;
      this.host.renderer.spawnParticles(e.x, 0.3, e.y, def.primaryHex, 18, 4.2);
      this.host.renderer.addCameraTrauma(0.36);
      const d = Math.hypot(player.x - e.x, player.y - e.y);
      if (d <= e.telegraphRadius) {
        this.applyDamageToPlayer(e.damage, false, true);
      }
    } else if (e.policy === 'boss_worm' || e.policy === 'boss_dragon' || e.policy === 'charger') {
      const burst = e.policy === 'boss_dragon' ? 12.8 : e.isBoss ? 11.5 : 10.2;
      e.vx = nx * burst;
      e.vy = ny * burst;
      e.stateTimer = e.isBoss ? 0.45 : 0.3;
      if (e.policy === 'boss_dragon') {
        this.spawnProjectile(
          false,
          e.x,
          e.y,
          nx * 10.5,
          ny * 10.5,
          e.damage * 0.85,
          0.34,
          def.accentHex,
        );
      }
    } else {
      // Leaper hop lunge
      e.vx = nx * 9.2;
      e.vy = ny * 9.2;
      e.stateTimer = 0.24;
    }
  }

  public spawnProjectile(
    fromPlayer: boolean,
    x: number,
    y: number,
    vx: number,
    vy: number,
    damage: number,
    radius: number,
    colorHex: string,
    isCrit = false,
    skillId?: 'magic' | 'ranged',
  ): void {
    if (this.projectiles.length >= LOCAL_PROJECTILE_MAX_COUNT) {
      this.projectiles.splice(0, this.projectiles.length - LOCAL_PROJECTILE_MAX_COUNT + 1);
    }
    this.projectiles.push({
      uid: this.nextProjectileUid++,
      fromPlayer,
      x,
      y,
      vx,
      vy,
      damage,
      radius,
      life: 1.8,
      colorHex,
      isCrit,
      skillId,
    });
  }

  public stepProjectiles(dt: number): void {
    const player = this.host.getPlayer();
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      if (p.life <= 0) {
        this.projectiles.splice(i, 1);
        continue;
      }

      const ptx = Math.floor(p.x);
      const pty = Math.floor(p.y);
      const cell = this.host.getLoadedTileFast(ptx, pty);
      const blockedByDoor = Boolean(this.host.isProjectileBlockedAt?.(ptx, pty));
      if (cell === 0 || getWallId(cell) !== WallId.None || blockedByDoor) {
        if (cell !== 0) {
          this.host.renderer.spawnParticles(p.x, 0.45, p.y, p.colorHex, 6, 2.0);
        }
        this.projectiles.splice(i, 1);
        continue;
      }

      if (p.fromPlayer) {
        let hit = false;
        for (let j = 0; j < this.enemies.length; j++) {
          const e = this.enemies[j];
          if (e.hp <= 0 || e.state === 'dying') continue;
          if (Math.hypot(e.x - p.x, e.y - p.y) <= e.radius + p.radius) {
            this.damageEnemy(e, p.damage, Boolean(p.isCrit), p.vx, p.vy);
            this.host.grantSkillXp(p.skillId ?? 'ranged', 2);
            hit = true;
            break;
          }
        }
        if (hit) this.projectiles.splice(i, 1);
      } else {
        if (player.hp > 0 && Math.hypot(player.x - p.x, player.y - p.y) <= PLAYER_RADIUS + p.radius) {
          this.applyDamageToPlayer(p.damage, Boolean(p.armorIgnoring), true);
          this.projectiles.splice(i, 1);
        }
      }
    }
  }

  public deployBomb(item: ItemDef, x: number, y: number): void {
    if (!item.bombRadius) return;
    const { wallDamage, entityDamage } = resolveBombDamage(item);
    this.activeBombs.push({
      uid: this.nextBombUid++,
      itemId: item.id,
      x,
      y,
      fuseRemainingSec: item.bombFuseSec ?? 1.4,
      maxFuseSec: item.bombFuseSec ?? 1.4,
      radius: item.bombRadius,
      wallDamage,
      entityDamage,
      colorHex: item.accentHex,
    });
    this.host.onStateMutated();
  }

  public stepActiveBombs(dt: number): void {
    for (let i = this.activeBombs.length - 1; i >= 0; i--) {
      const b = this.activeBombs[i];
      b.fuseRemainingSec -= dt;
      if (b.fuseRemainingSec <= 0) {
        this.detonateBomb(b);
        this.activeBombs.splice(i, 1);
      }
    }
  }

  private detonateBomb(bomb: ActiveBomb): void {
    const player = this.host.getPlayer();
    const greatBarrierUnlocked = this.host.getGreatBarrierUnlocked();
    const wallDamage = this.host.getWallDamageMap();
    const simTimeSec = this.host.getSimTimeSec();

    const cx = Math.floor(bomb.x);
    const cy = Math.floor(bomb.y);
    const rCeil = Math.ceil(bomb.radius);
    let brokenWalls = 0;

    const skillBonuses = computeSkillBonuses(player.skills);
    const expMult = 1 + skillBonuses.explosiveDamagePct;
    const effectiveWallDamage = Math.round(bomb.wallDamage * expMult);
    const effectiveEntityDamage = Math.round(bomb.entityDamage * expMult);

    for (let dy = -rCeil; dy <= rCeil; dy++) {
      for (let dx = -rCeil; dx <= rCeil; dx++) {
        const tx = cx + dx;
        const ty = cy + dy;
        const dist = Math.hypot(tx + 0.5 - bomb.x, ty + 0.5 - bomb.y);
        if (dist > bomb.radius) continue;
        const cell = this.host.getTile(tx, ty);
        const wId = getWallId(cell);
        const prevOvId = getOverlayId(cell);
        if (wId === WallId.None && prevOvId === OverlayId.None) continue;
        if (wId !== WallId.None) {
          const wDef = getWallDef(wId);
          if (!wDef || wDef.indestructible) continue;
          if (wId === WallId.GreatBarrier && !greatBarrierUnlocked) continue;
        } else {
          if (prevOvId === OverlayId.CorePedestal) continue;
          if (getOverlayDef(prevOvId)?.isBoulder) continue;
          if (isBridgeBlockedByPlayers(cell, tx, ty, [player], PLAYER_RADIUS)) continue;
        }
        const hitRes = applyMiningHit(
          tx,
          ty,
          cell,
          wallDamage,
          effectiveWallDamage,
          false,
          simTimeSec,
          greatBarrierUnlocked,
        );
        if (hitRes.hit) {
          if (hitRes.newCell !== cell) {
            this.host.setTile(tx, ty, hitRes.newCell);
          }
          if (hitRes.destroyed) {
            if (prevOvId !== OverlayId.None) {
              this.host.onOverlayDestroyed?.(tx, ty, prevOvId);
            }
            brokenWalls += 1;
            player.tilesMined += 1;
            const extraOres = rollExtraOreDrops(hitRes.drops, skillBonuses.extraOreChance);
            for (const drop of [...hitRes.drops, ...extraOres]) {
              this.host.spawnDrop({
                itemId: drop.itemId,
                count: drop.count,
                x: tx + 0.5,
                y: ty + 0.5,
                vx: (this.rand() - 0.5) * 2.4,
                vy: (this.rand() - 0.5) * 2.4,
                age: 0.1,
              });
            }
          }
        }
      }
    }

    let hitEnemies = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state === 'dying') continue;
      const dist = Math.hypot(e.x - bomb.x, e.y - bomb.y);
      if (dist <= bomb.radius + e.radius) {
        hitEnemies += 1;
        this.damageEnemy(e, effectiveEntityDamage, false, e.x - bomb.x, e.y - bomb.y);
      }
    }

    const playerDist = Math.hypot(player.x - bomb.x, player.y - bomb.y);
    if (playerDist <= bomb.radius + PLAYER_RADIUS) {
      this.applyDamageToPlayer(Math.max(1, Math.round(bomb.entityDamage * 0.5)), false, false);
    }

    const expXp = Math.max(3, brokenWalls * 2 + hitEnemies * 6);
    this.host.grantSkillXp('explosives', expXp);
    this.host.audio.playWallBreak(0.65, bomb.x - player.x, bomb.y - player.y);
    this.host.renderer.spawnParticles(bomb.x, 0.55, bomb.y, bomb.colorHex, 28, 5.2);
    this.host.renderer.addCameraTrauma(0.55);
    this.host.markMinimapDirty();
    this.host.onStateMutated();
    this.host.emitHud(true);
  }

  public applyDamageToPlayer(
    rawDamage: number,
    armorIgnoring: boolean,
    _isBossSource: boolean,
  ): void {
    const player = this.host.getPlayer();
    if (player.hp <= 0) return;
    if (player.invulnTimer > 0 && !armorIgnoring) return;
    const stats = this.host.getPlayerStats();
    const canBlock = player.blocking && stats.hasShield;
    const res = computeIncomingDamage({
      rawDamage,
      armor: stats.armor,
      isBlocking: canBlock,
      shieldBlockReduction: canBlock ? stats.blockReduction : 0,
      bossDamageReduction: 0,
      armorIgnoring,
    });

    player.hp = Math.max(0, player.hp - res.finalDamage);
    if (!armorIgnoring) {
      player.invulnTimer = 0.55;
    }

    if (res.blocked) {
      // Exact Section 5.2 rule: Shield durability consumed ONLY on actual block
      const shieldSlot = getActiveLoadout(player).offhand;
      consumeSlotDurability(shieldSlot, 1);
      this.host.grantSkillXp('vitality', 2);
      this.host.audio.playShieldBlock();
      this.host.setHitstop(0.02);
      if (this.host.renderer.spawnGuardBurst) {
        this.host.renderer.spawnGuardBurst(player.x, player.y, '#7dd3fc');
      } else {
        this.host.renderer.spawnParticles(player.x, 0.65, player.y, '#7dd3fc', 10, 2.8);
      }
      this.host.renderer.spawnFloatingText?.(
        player.x,
        1.35,
        player.y,
        `GUARD -${res.finalDamage}`,
        'guard',
      );
      this.host.showToast(`360° ガード成功! (被ダメ ${res.finalDamage})`);
    } else {
      const loadout = getActiveLoadout(player);
      consumeSlotDurability(loadout.helmet, 1);
      consumeSlotDurability(loadout.chest, 1);
      consumeSlotDurability(loadout.legs, 1);
      this.host.grantSkillXp('vitality', 1);
      this.host.audio.playPlayerHurt();
      this.host.renderer.spawnParticles(player.x, 0.55, player.y, '#ef4444', 10, 2.6);
      this.host.renderer.spawnFloatingText?.(
        player.x,
        1.35,
        player.y,
        `-${res.finalDamage}`,
        'player_hurt',
      );
      this.host.renderer.addCameraTrauma(0.32);
    }

    this.host.onStateMutated();
    if (player.hp <= 0) {
      this.host.onPlayerDeath();
    } else {
      this.host.emitHud(true);
    }
  }

  public damageEnemy(
    e: EnemyInstance,
    rawDmg: number,
    isCrit: boolean,
    dirX: number,
    dirY: number,
  ): void {
    if (e.hp <= 0 || e.state === 'dying') return;
    const player = this.host.getPlayer();
    const mitigation = computeIncomingDamage({ rawDamage: rawDmg, armor: e.armor });
    e.hp = Math.max(0, e.hp - mitigation.finalDamage);
    e.hitFlashTimer = 0.14;
    const len = Math.max(0.01, Math.hypot(dirX, dirY));
    const kb = e.isBoss ? 1.2 : 3.4;
    e.vx += (dirX / len) * kb;
    e.vy += (dirY / len) * kb;

    this.host.audio.playEnemyHit(isCrit, e.x - player.x, e.y - player.y);
    this.host.renderer.spawnParticles(
      e.x,
      0.55,
      e.y,
      isCrit ? '#fef08a' : '#f87171',
      isCrit ? 14 : 8,
      3.2,
    );
    this.host.renderer.spawnFloatingText?.(
      e.x,
      e.isBoss ? 1.75 : 1.25,
      e.y,
      isCrit ? `${mitigation.finalDamage}!` : `${mitigation.finalDamage}`,
      isCrit ? 'crit' : 'normal',
    );
    this.host.renderer.addCameraTrauma(isCrit ? 0.25 : 0.12);

    if (e.hp <= 0) {
      e.state = 'dying';
      e.dyingTimer = 0.35;
      player.enemiesDefeated += 1;
      this.host.setHitstop(e.isBoss ? 0.065 : 0.025);
      this.host.onStateMutated();

      const def = getEnemyDef(e.defId);
      if (def) {
        const defeatedBossIds = this.host.getDefeatedBossIds();
        const unlockedSoulIds = this.host.getUnlockedSoulIds();
        const activeSoulIds = this.host.getActiveSoulIds();
        if (def.isBoss) {
          defeatedBossIds.add(def.id);
          this.host.audio.playCoreAwaken();
          this.host.audio.playBossDefeatFanfare?.();
          this.host.renderer.spawnBossDefeatBurst?.(e.x, e.y, def.accentHex ?? '#fbbf24');
          if (def.soulId && !unlockedSoulIds.has(def.soulId)) {
            unlockedSoulIds.add(def.soulId);
            activeSoulIds.add(def.soulId);
            this.host.showToast(
              `${def.name}を撃破! 「${def.soulName ?? '巨人の魂'}」を解放・有効化!`,
            );
          } else {
            this.host.showToast(`${def.name} を撃破! 戦利品を回収しました!`);
          }
        }
        const drops = rollEnemyDrops(def, Boolean(this.host.getWorldConfig().hardMode), this.host.rng);
        drops.push({
          itemId: 'ancient_coin',
          count: def.isBoss ? 120 : 8 + Math.floor(this.rand() * 14),
        });
        if (this.rand() < (def.isBoss ? 1.0 : 0.45)) {
          const isSlimeDropper = def.id.includes('slime') || def.id === 'cavern_brute';
          drops.push({
            itemId: isSlimeDropper ? 'slime_meat' : 'cave_berry',
            count: def.isBoss ? 3 : 1,
          });
        }
        this.host.grantSkillXp('vitality', def.isBoss ? 12 : 4);
        if (activeSoulIds.size > 0) {
          this.host.grantSkillXp('summoning', def.isBoss ? 10 : 3);
        }
        for (const d of drops) {
          const itemDef = getItemDef(d.itemId);
          if (
            itemDef?.category === 'boss_core' &&
            this.host.grantGuaranteedDrop?.(d.itemId, d.count)
          ) {
            continue;
          }
          const ang = this.rand() * Math.PI * 2;
          this.host.spawnDrop({
            itemId: d.itemId,
            count: d.count,
            x: e.x,
            y: e.y,
            vx: Math.cos(ang) * 1.8,
            vy: Math.sin(ang) * 1.8,
            age: 0,
          });
        }
      }
      this.host.emitHud(true);
    }
  }

  public tryPerformCombatAttack(aimX: number, aimZ: number): boolean {
    const player = this.host.getPlayer();
    const slot = player.hotbar[player.selectedHotbarIndex];
    const isBroken = Boolean(slot && slot.durability !== undefined && slot.durability <= 0);
    const item = slot && !isBroken ? getItemDef(slot.itemId) : undefined;
    const isWeapon = item?.category === 'weapon';

    // Phase 5 Bomb deployment on primary click/button (prevent placement inside solid walls)
    if (item?.category === 'bomb' && item.bombRadius) {
      const { dirX, dirY, throwDist } = computeBombThrowVector(
        player.x,
        player.y,
        aimX,
        aimZ,
        player.facingX,
        player.facingY,
      );
      let bx = player.x + dirX * throwDist;
      let by = player.y + dirY * throwDist;
      if (getWallId(this.host.getTile(Math.floor(bx), Math.floor(by))) !== WallId.None) {
        let validFound = false;
        for (let step = 7; step >= 0; step--) {
          const candX = player.x + dirX * (throwDist * (step / 8));
          const candY = player.y + dirY * (throwDist * (step / 8));
          if (getWallId(this.host.getTile(Math.floor(candX), Math.floor(candY))) === WallId.None) {
            bx = candX;
            by = candY;
            validFound = true;
            break;
          }
        }
        if (!validFound) {
          this.host.showToast('壁の中には爆弾を設置できません');
          return true;
        }
      }
      this.deployBomb(item, bx, by);
      this.host.consumeSelectedHotbar(1);
      this.host.setActionCooldown(0.45);
      this.host.audio.playPlaceBlock(true, bx - player.x, by - player.y);
      this.host.showToast(`${item.name}を設置! 退避してください!`);
      this.host.emitHud(true);
      return true;
    }

    const dx = aimX - player.x;
    const dy = aimZ - player.y;
    const len = Math.max(0.01, Math.hypot(dx, dy));
    const nx = dx / len;
    const ny = dy / len;

    // Ranged/Magic weapon fires projectile even without melee enemy in range
    if (isWeapon && item?.isRanged) {
      const cooldownSec = (item.attackCooldownMs ?? 380) / 1000;
      this.host.setActionCooldown(cooldownSec);
      player.facingX = nx;
      player.facingY = ny;
      player.swingDuration = cooldownSec * 0.75;
      player.swingTimer = player.swingDuration;

      const stats = this.host.getPlayerStats();
      const roll = computeOutgoingDamage({
        baseDamage: stats.weaponDamage,
        critChance: stats.critChance,
        rng: this.host.rng,
      });
      const isMagicWeapon =
        item.damageType === 'magic' ||
        (!item.damageType &&
          (item.id.includes('staff') || item.id.includes('wand') || item.id.includes('arcane')));
      const projSpeed = getWeaponProjectileSpeed(item);
      this.spawnProjectile(
        true,
        player.x + nx * 0.5,
        player.y + ny * 0.5,
        nx * projSpeed,
        ny * projSpeed,
        roll.damage,
        0.26,
        item.projectileColor ?? item.accentHex,
        roll.isCrit,
        isMagicWeapon ? 'magic' : 'ranged',
      );
      consumeSlotDurability(slot, 1);
      this.host.onStateMutated();
      this.host.emitHud(true);
      this.host.audio.playSwordSwing(nx, ny);
      return true;
    }

    // Check melee cone for enemies
    const reach = item?.attackRange ?? 2.15;
    const targets: EnemyInstance[] = [];
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (e.state === 'dying') continue;
      const ex = e.x - player.x;
      const ey = e.y - player.y;
      const d = Math.hypot(ex, ey);
      if (d <= reach + e.radius) {
        const dot = (ex * nx + ey * ny) / Math.max(0.01, d);
        if (dot >= 0.15 || d < 1.3) {
          targets.push(e);
        }
      }
    }

    if (targets.length === 0 && !isWeapon) return false;

    const cooldownSec = (item?.attackCooldownMs ?? 320) / 1000;
    this.host.setActionCooldown(cooldownSec);
    player.facingX = nx;
    player.facingY = ny;
    player.swingDuration = cooldownSec * 0.8;
    player.swingTimer = player.swingDuration;

    const yaw = Math.atan2(nx, ny);
    this.host.renderer.spawnSlashArc(
      player.x + nx * 0.55,
      player.y + ny * 0.55,
      yaw,
      item?.accentHex ?? '#f59e0b',
      resolveHeldVisualKind(item ? slot?.itemId : undefined),
    );
    this.host.audio.playSwordSwing(nx, ny);

    if (targets.length > 0) {
      const stats = this.host.getPlayerStats();
      for (const e of targets) {
        const roll = computeOutgoingDamage({
          baseDamage: stats.weaponDamage,
          critChance: stats.critChance,
          rng: this.host.rng,
        });
        this.damageEnemy(e, roll.damage, roll.isCrit, e.x - player.x, e.y - player.y);
      }
      if (!isBroken) {
        consumeSlotDurability(slot, 1);
        this.host.onStateMutated();
      }
      this.host.grantSkillXp('melee', 2 * targets.length);
    }
    return true;
  }

  public buildBossSummaries(): BossStatusSummary[] {
    const player = this.host.getPlayer();
    const worldConfig = this.host.getWorldConfig();
    const defeatedBossIds = this.host.getDefeatedBossIds();
    const socketedCoreIds = this.host.getSocketedCoreIds();
    const unlockedSoulIds = this.host.getUnlockedSoulIds();
    const activeSoulIds = this.host.getActiveSoulIds();

    return ALL_BOSSES.map((b) => {
      const anchor = getBossSpawnAnchorForConfig(b.id, worldConfig) ?? b.spawnAnchor;
      const ax = anchor?.x ?? 0;
      const ay = anchor?.y ?? 0;
      const coreItemId = BOSS_CORE_BY_ID[b.id] ?? '';
      return {
        id: b.id,
        name: b.name,
        arc: b.arc ?? 5,
        biomeName: getBiomeDef(b.biomeId).name,
        anchorX: ax,
        anchorY: ay,
        distance: Math.round(Math.hypot(ax - player.x, ay - player.y)),
        defeated: defeatedBossIds.has(b.id),
        coreItemId,
        coreSocketed: coreItemId ? socketedCoreIds.has(coreItemId) : false,
        maxHp: b.maxHp,
        primaryHex: b.primaryHex,
        soulId: b.soulId,
        soulName: b.soulName,
        soulDescription: b.soulDescription,
        soulUnlocked: b.soulId ? unlockedSoulIds.has(b.soulId) : false,
        soulActive: b.soulId ? activeSoulIds.has(b.soulId) : false,
      };
    });
  }

  public getActiveBossHud(): ActiveBossHud | null {
    const player = this.host.getPlayer();
    let nearest: EnemyInstance | null = null;
    let bestDist = 28;
    for (let i = 0; i < this.enemies.length; i++) {
      const e = this.enemies[i];
      if (!e.isBoss || e.state === 'dying') continue;
      const d = Math.hypot(e.x - player.x, e.y - player.y);
      if (d < bestDist) {
        bestDist = d;
        nearest = e;
      }
    }
    if (!nearest) return null;
    return {
      name: nearest.name,
      hp: Math.ceil(nearest.hp),
      maxHp: Math.ceil(nearest.maxHp),
    };
  }
}
