# Abyssal Core オンライン大型拡張 一括実装ガイド

- 対象コミット: `8b4a360`
- 実装対象（5機能一括）:
  1. **サーバー権威の敵・ボス・弾・ドロップ同期**（オフライン同等）
  2. **ミニマップ＆フルワールドマップへの味方表示**（色・ニックネーム付き）
  3. **画面端の味方オフスクリーン・インジケーター**（方向矢印＋距離表示）
  4. **オンラインチャット機能**（`Enter`送信・メッセージ履歴・レート制限・無害化）
  5. **初期地点（コア聖域 `0.5, 3.2`）へのワープ機能**（`Home`キー / UIボタン / サーバー権威クールダウン）

---

## 1. 変更ファイル一覧

| ファイル | 区分 | 主な変更内容 |
| :--- | :--- | :--- |
| `shared/constants.ts` | 変更 | 戦闘定数、チャット文字数/履歴上限、ワープクールダウン・座標を追加 |
| `shared/protocol.ts` | 変更 | `attack` / `block` / `respawn` / `chat` / `warp_home`、`EnemySnapshot` / `ProjectileSnapshot` / `DropSnapshot`、`combat_event` / `chat_message` を追加 |
| `server/OnlineCombatSystem.ts` | **新規** | サーバー権威の敵AI・ボス・弾・ドロップ先着回収・リーシュ処理 |
| `server/WorldSessionManager.ts` | 変更 | `attack` / `block` / `respawn` / `chat` / `warp_home` の検証と委譲 |
| `server/WorldSimulation.ts` | 変更 | 敵シミュレーション統合、全オンラインプレイヤーの軽量座標（マップ/画面端用）配信、チャット配信、初期地点ワープ処理 |
| `src/engine/WorldMapManager.ts` | 変更 | ミニマップおよび `WorldMapDataPayload` への味方（`allies`）受け渡し |
| `src/ui/WorldMapModal.tsx` | 変更 | フルワールドマップに味方の色付きマーカーとニックネームを描画 |
| `src/ui/AllyEdgeIndicators.tsx` | **新規** | 画面外にいる味方を画面端へ矢印＋色＋名前＋距離（タイル数）で投影表示 |
| `src/ui/ChatBox.tsx` | **新規** | オンライン用チャットUI（`Enter`開閉/送信・自動フェード・最新履歴） |
| `src/ui/HudOverlay.tsx` | 変更 | 初期地点ワープボタン（`Home` / タップ対応）の配置 |
| `src/engine/InputManager.ts` | 変更 | `Enter`（チャット開始）、`Home`（初期地点ワープ）コールバック追加 |
| `src/engine/GameEngine.ts` | 変更 | 上記すべての状態管理・補間・イベント処理・ワープ/チャットAPIの統合 |
| `src/App.tsx` | 変更 | `AllyEdgeIndicators`・`ChatBox`・ワープボタンの組み込み |

---

## 2. 共有定数 (`shared/constants.ts`)

既存ファイルの末尾（または `ONLINE_MAX_INTERACT_REACH` 付近）へ以下を追加します。

```ts
export const ONLINE_BLOCK_SPEED_MULTIPLIER = 0.58;
export const ONLINE_PLAYER_MAX_HP = 100;
export const ONLINE_PLAYER_INVULN_SEC = 0.55;
export const ONLINE_RESPAWN_INVULN_SEC = 2.0;
export const ONLINE_DEFAULT_SHIELD_BLOCK_REDUCTION = 0.55;

export const ONLINE_REGULAR_MOB_CAP = 28;
export const ONLINE_REGULAR_MOB_SPAWN_RADIUS = 56;
export const ONLINE_REGULAR_MOB_DESPAWN_RADIUS = 68;
export const ONLINE_MAX_ATTACK_TOKENS = 6;
export const ONLINE_DROP_MAX_COUNT = 240;
export const ONLINE_DROP_LIFETIME_SEC = 300;
export const ONLINE_PROJECTILE_MAX_COUNT = 180;

// チャット & 初期地点ワープ
export const ONLINE_CHAT_MAX_LENGTH = 160;
export const ONLINE_CHAT_HISTORY_LIMIT = 40;
export const ONLINE_CHAT_COOLDOWN_MS = 400;
export const ONLINE_WARP_HOME_COOLDOWN_MS = 5_000;
```

---

## 3. 通信プロトコル (`shared/protocol.ts`)

既存テスト互換性を保つため、`state_snapshot` の新規フィールドはすべてオプショナルにしています。

```ts
import type { ActiveBossHud, EnemyInstance, EnemyPolicy } from '../src/types/entity';
import type { Direction } from '../src/types/world';

export type OnlineConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting';

export interface RemotePlayerSnapshot {
  playerId: string;
  nickname: string;
  color: string;
  x: number;
  y: number;
  facingX: number;
  facingY: number;
  swinging: boolean;
  dashing: boolean;
  blocking?: boolean;
  dead?: boolean;
}

/** マップ・画面端インジケーター用（AOI外の全味方も含める軽量データ） */
export interface AllyMapMarker {
  playerId: string;
  nickname: string;
  color: string;
  x: number;
  y: number;
  dead?: boolean;
}

export interface SelfPlayerSnapshot {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  lastProcessedSeq: number;
  blocking?: boolean;
  dead?: boolean;
  invuln?: boolean;
}

export interface EnemySnapshot {
  uid: number;
  defId: string;
  name: string;
  isBoss: boolean;
  policy: EnemyPolicy;
  x: number;
  y: number;
  vx: number;
  vy: number;
  hp: number;
  maxHp: number;
  radius: number;
  state: EnemyInstance['state'];
  hitFlash: boolean;
  dyingTimer: number;
  telegraphX: number;
  telegraphY: number;
  telegraphRadius: number;
}

export interface ProjectileSnapshot {
  uid: number;
  fromPlayer: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  colorHex: string;
}

export interface DropSnapshot {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
}

export interface ChatMessageEntry {
  id: string;
  playerId: string;
  nickname: string;
  color: string;
  text: string;
  timestampMs: number;
  isSystem?: boolean;
}

export type CombatEventKind =
  | 'player_slash'
  | 'enemy_hit'
  | 'enemy_die'
  | 'player_hurt'
  | 'player_block'
  | 'boss_spawn'
  | 'pickup';

export interface CombatEventMessage {
  type: 'combat_event';
  kind: CombatEventKind;
  x: number;
  y: number;
  value?: number;
  isCrit?: boolean;
  actorId?: string;
  colorHex?: string;
  yaw?: number;
  label?: string;
  itemId?: string;
  count?: number;
}

export type ClientToServerMessage =
  | { type: 'auth'; nickname?: string; token?: string }
  | {
      type: 'input';
      seq: number;
      moveX: number;
      moveY: number;
      dt: number;
      facingX: number;
      facingY: number;
      dash?: boolean;
    }
  | { type: 'mine'; tx: number; ty: number; power?: number; bareHand?: boolean }
  | { type: 'place'; tx: number; ty: number; itemId: string; dir?: Direction }
  | { type: 'attack'; aimX: number; aimY: number; itemId?: string }
  | { type: 'block'; active: boolean }
  | { type: 'respawn' }
  | { type: 'chat'; text: string }
  | { type: 'warp_home' }
  | { type: 'ping'; clientTime: number };

export type ServerToClientMessage =
  | {
      type: 'welcome';
      playerId: string;
      nickname: string;
      token: string;
      seed: number;
      worldTick: number;
      x: number;
      y: number;
      hp: number;
      maxHp: number;
      color: string;
      onlineCount: number;
      dead?: boolean;
    }
  | { type: 'chunk_data'; cx: number; cy: number; cellsBase64: string }
  | { type: 'chunk_unload'; cx: number; cy: number }
  | {
      type: 'tile_delta';
      tx: number;
      ty: number;
      cell: number;
      damaged?: boolean;
      destroyed?: boolean;
      resisted?: boolean;
      placed?: boolean;
      actorId?: string;
    }
  | {
      type: 'state_snapshot';
      tick: number;
      self: SelfPlayerSnapshot;
      players: RemotePlayerSnapshot[];
      onlineCount: number;
      allies?: AllyMapMarker[];
      enemies?: EnemySnapshot[];
      projectiles?: ProjectileSnapshot[];
      drops?: DropSnapshot[];
      activeBoss?: ActiveBossHud | null;
    }
  | { type: 'chat_message'; entry: ChatMessageEntry }
  | CombatEventMessage
  | { type: 'player_left'; playerId: string; onlineCount: number }
  | { type: 'pong'; clientTime: number; serverTime: number }
  | { type: 'error'; code: string; message: string };

export function sanitizeNickname(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').replace(/\s+/g, ' ').trim();
  return cleaned.slice(0, 20);
}

export function sanitizeChatText(raw: unknown, maxLen = 160): string {
  if (typeof raw !== 'string') return '';
  const cleaned = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return cleaned.slice(0, maxLen);
}
```

---

## 4. サーバー側: `server/OnlineCombatSystem.ts`（新規）

既存の純粋関数（`CombatSystem.ts`・`MobSpawnSystem.ts`・`WorldGenerator.ts`・`shared/collision.ts`）を再利用し、マルチプレイヤー向けの敵スポーン・AI・ボス・弾・ドロップ先着回収を実装します。

```ts
import { canOccupyShared } from '../shared/collision';
import {
  ONLINE_DEFAULT_SHIELD_BLOCK_REDUCTION,
  ONLINE_DROP_LIFETIME_SEC,
  ONLINE_DROP_MAX_COUNT,
  ONLINE_MAX_ATTACK_TOKENS,
  ONLINE_PLAYER_INVULN_SEC,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PROJECTILE_MAX_COUNT,
  ONLINE_REGULAR_MOB_CAP,
  ONLINE_REGULAR_MOB_DESPAWN_RADIUS,
  ONLINE_REGULAR_MOB_SPAWN_RADIUS,
} from '../shared/constants';
import type {
  CombatEventMessage,
  DropSnapshot,
  EnemySnapshot,
  ProjectileSnapshot,
} from '../shared/protocol';
import { ALL_BOSSES, getEnemyDef, getItemDef } from '../src/data/registry';
import {
  BOSS_LEASH_HOME_DIST,
  BOSS_LEASH_PLAYER_DIST,
  computeIncomingDamage,
  computeOutgoingDamage,
  getScaledEnemyStats,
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
import { WallId, type WorldConfig, getWallId } from '../src/types/world';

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
  attackCooldownUntilMs: number;
  swingUntilMs: number;
}

export interface OnlineDropEntry extends DropSnapshot {
  age: number;
}

export interface OnlineCombatHost {
  getWorldConfig: () => WorldConfig;
  getSimTimeSec: () => number;
  getPlayers: () => Iterable<OnlineCombatPlayerView>;
  getTile: (tx: number, ty: number) => number;
  getLoadedTileFast: (tx: number, ty: number) => number;
  onPlayerDamaged: (playerId: string, finalDamage: number, blocked: boolean) => void;
  onDefeatedBossChanged: () => void;
  broadcastEventAt: (x: number, y: number, event: CombatEventMessage) => void;
  sendEventToPlayer: (playerId: string, event: CombatEventMessage) => void;
}

export class OnlineCombatSystem {
  public enemies: EnemyInstance[] = [];
  public projectiles: ProjectileInstance[] = [];
  public drops: OnlineDropEntry[] = [];

  private readonly host: OnlineCombatHost;
  private readonly mobSpawner = new MobSpawnSystem();
  private defeatedBossIds = new Set<string>();
  private nextEnemyUid = 1;
  private nextProjectileUid = 1;
  private nextDropId = 1;
  private lastSpawnEvalSec = -5;
  private initialMobsSeeded = false;

  constructor(host: OnlineCombatHost, initialDefeatedBossIds: string[] = []) {
    this.host = host;
    this.defeatedBossIds = new Set(initialDefeatedBossIds);
  }

  public getDefeatedBossIds(): string[] {
    return Array.from(this.defeatedBossIds);
  }

  public getActiveEnemyCount(): number {
    let count = 0;
    for (let i = 0; i < this.enemies.length; i++) {
      if (this.enemies[i].state !== 'dying') count++;
    }
    return count;
  }

  public ensureInitialCavernSlimes(): void {
    if (this.initialMobsSeeded) return;
    this.initialMobsSeeded = true;

    const slimeDef = getEnemyDef('slime_ling');
    const bruteDef = getEnemyDef('cavern_brute') ?? slimeDef;
    if (!slimeDef) return;

    const spots: { x: number; y: number; def: EnemyDef }[] = [
      { x: 14, y: 10, def: slimeDef },
      { x: -14, y: 12, def: slimeDef },
      { x: 8, y: -16, def: slimeDef },
      { x: -16, y: -12, def: slimeDef },
      { x: 18, y: -6, def: slimeDef },
      { x: -8, y: 17, def: slimeDef },
      { x: 15, y: -14, def: bruteDef ?? slimeDef },
    ];
    const offsets: readonly [number, number][] = [
      [0, 0], [1, 0], [-1, 0], [0, 1], [0, -1],
      [2, 0], [-2, 0], [0, 2], [0, -2],
    ];
    for (const spot of spots) {
      for (const [ox, oy] of offsets) {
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
    const scaled = getScaledEnemyStats(def, Boolean(this.host.getWorldConfig().hardMode));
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
      speed: def.speed, radius: def.radius,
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
    this.evaluateSpawnsIfDue(alivePlayers);
    this.stepEnemies(dt, alivePlayers);
    this.stepProjectiles(dt, alivePlayers);
    this.stepDrops(dt, alivePlayers);
  }

  private canEnemyOccupy(wx: number, wy: number, radius: number): boolean {
    return canOccupyShared(wx, wy, (tx, ty) => this.host.getLoadedTileFast(tx, ty), radius);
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

  private evaluateSpawnsIfDue(alivePlayers: OnlineCombatPlayerView[]): void {
    if (alivePlayers.length === 0) return;
    const simTimeSec = this.host.getSimTimeSec();
    if (simTimeSec - this.lastSpawnEvalSec < 1.8) return;
    this.lastSpawnEvalSec = simTimeSec;

    const cfg = this.host.getWorldConfig();
    for (const bossDef of ALL_BOSSES) {
      if (this.defeatedBossIds.has(bossDef.id)) continue;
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
    for (const p of alivePlayers) {
      if (regularCount >= ONLINE_REGULAR_MOB_CAP) break;
      const candidates = this.mobSpawner.evaluateSpawns({
        playerX: p.x,
        playerY: p.y,
        simTimeSec,
        activeRegularMobCount: regularCount,
        maxRegularMobs: ONLINE_REGULAR_MOB_CAP,
        maxRadiusTiles: ONLINE_REGULAR_MOB_SPAWN_RADIUS,
        getBiomeId: (tx, ty) => getBiomeAt(tx, ty, cfg).id,
        isWalkable: (tx, ty) => {
          const cell = this.host.getLoadedTileFast(tx, ty);
          return cell !== 0 && isTileWalkable(cell);
        },
      });
      for (const c of candidates) {
        const def = getEnemyDef(c.enemyDefId);
        if (def) {
          this.spawnEnemy(def, c.tx + 0.5, c.ty + 0.5);
          regularCount++;
        }
      }
    }
  }

  private stepEnemies(dt: number, alivePlayers: OnlineCombatPlayerView[]): void {
    let activeAttackTokens = 0;
    for (const e of this.enemies) {
      if (e.state === 'windup' || e.state === 'attack') activeAttackTokens++;
    }

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const e = this.enemies[i];
      if (e.hitFlashTimer > 0) e.hitFlashTimer = Math.max(0, e.hitFlashTimer - dt);
      if (e.cooldownTimer > 0) e.cooldownTimer = Math.max(0, e.cooldownTimer - dt);

      if (e.state === 'dying') {
        e.dyingTimer -= dt;
        if (e.dyingTimer <= 0) this.enemies.splice(i, 1);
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

      if (e.state === 'attack') {
        e.stateTimer -= dt;
        const nextX = e.x + e.vx * dt;
        const nextY = e.y + e.vy * dt;
        if (e.policy === 'boss_worm' || this.canEnemyOccupy(nextX, nextY, e.radius * 0.7)) {
          e.x = nextX; e.y = nextY;
        }
        for (const p of alivePlayers) {
          if (p.invulnSec > 0) continue;
          if (Math.hypot(p.x - e.x, p.y - e.y) <= e.radius + ONLINE_PLAYER_RADIUS + 0.35) {
            this.applyDamageToPlayer(p, e.damage, false);
          }
        }
        if (e.stateTimer <= 0) {
          e.state = 'recover'; e.stateTimer = 0.35; e.cooldownTimer = def.attackCooldownSec;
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
          (e.isBoss || activeAttackTokens < ONLINE_MAX_ATTACK_TOKENS);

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

        for (const p of alivePlayers) {
          if (p.invulnSec > 0) continue;
          if (Math.hypot(p.x - e.x, p.y - e.y) <= e.radius + ONLINE_PLAYER_RADIUS + 0.12) {
            this.applyDamageToPlayer(p, Math.round(e.damage * 0.75), false);
          }
        }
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
      if (this.canEnemyOccupy(e.telegraphX, e.telegraphY, e.radius * 0.65)) {
        e.x = e.telegraphX; e.y = e.telegraphY;
      }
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
    damage: number, radius: number, colorHex: string, isCrit = false,
  ): void {
    if (this.projectiles.length >= ONLINE_PROJECTILE_MAX_COUNT) this.projectiles.shift();
    this.projectiles.push({
      uid: this.nextProjectileUid++, fromPlayer, x, y, vx, vy, damage, radius, life: 1.8, colorHex, isCrit,
    });
  }

  private stepProjectiles(dt: number, alivePlayers: OnlineCombatPlayerView[]): void {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.life -= dt; p.x += p.vx * dt; p.y += p.vy * dt;
      if (p.life <= 0) { this.projectiles.splice(i, 1); continue; }
      const cell = this.host.getLoadedTileFast(Math.floor(p.x), Math.floor(p.y));
      if (cell === 0 || getWallId(cell) !== WallId.None) { this.projectiles.splice(i, 1); continue; }

      if (p.fromPlayer) {
        let hit = false;
        for (const e of this.enemies) {
          if (e.state === 'dying') continue;
          if (Math.hypot(e.x - p.x, e.y - p.y) <= e.radius + p.radius) {
            this.damageEnemy(e, p.damage, Boolean(p.isCrit), p.vx, p.vy);
            hit = true; break;
          }
        }
        if (hit) this.projectiles.splice(i, 1);
      } else {
        for (const pl of alivePlayers) {
          if (pl.invulnSec > 0) continue;
          if (Math.hypot(pl.x - p.x, pl.y - p.y) <= ONLINE_PLAYER_RADIUS + p.radius) {
            this.applyDamageToPlayer(pl, p.damage, Boolean(p.armorIgnoring));
            this.projectiles.splice(i, 1);
            break;
          }
        }
      }
    }
  }

  private stepDrops(dt: number, alivePlayers: OnlineCombatPlayerView[]): void {
    for (let i = this.drops.length - 1; i >= 0; i--) {
      const d = this.drops[i];
      d.age += dt;
      if (d.age >= ONLINE_DROP_LIFETIME_SEC) { this.drops.splice(i, 1); continue; }
      d.x += d.vx * dt; d.y += d.vy * dt; d.vx *= 0.84; d.vy *= 0.84;
      if (d.age <= 0.18 || alivePlayers.length === 0) continue;
      const nearest = this.findNearestPlayer(d.x, d.y, alivePlayers);
      if (!nearest) continue;
      const { player: p, dist, dx, dy } = nearest;
      if (dist < 2.3) {
        const pull = (1 - dist / 2.3) * 9.5;
        d.x += (dx / Math.max(0.05, dist)) * pull * dt;
        d.y += (dy / Math.max(0.05, dist)) * pull * dt;
      }
      if (dist < 0.6) {
        const picked = this.drops.splice(i, 1)[0];
        this.host.sendEventToPlayer(p.playerId, {
          type: 'combat_event', kind: 'pickup', x: picked.x, y: picked.y,
          itemId: picked.itemId, count: picked.count, actorId: p.playerId,
        });
      }
    }
  }

  public tryPlayerAttack(
    player: OnlineCombatPlayerView, aimX: number, aimY: number, itemId: string | undefined, nowMs: number,
  ): boolean {
    if (player.dead || player.hp <= 0 || nowMs < player.attackCooldownUntilMs) return false;
    const item = itemId ? getItemDef(itemId) : undefined;
    const isWeapon = item?.category === 'weapon';
    const baseDamage = isWeapon && item?.attackDamage ? Math.min(450, item.attackDamage) : 6;
    const critChance = isWeapon && item?.critChance ? Math.min(0.85, item.critChance) : 0.05;
    const cooldownMs = Math.max(160, item?.attackCooldownMs ?? 320);

    const len = Math.hypot(aimX - player.x, aimY - player.y);
    const nx = len > 0.01 ? (aimX - player.x) / len : player.facingX || 0;
    const ny = len > 0.01 ? (aimY - player.y) / len : player.facingY || 1;
    player.facingX = nx; player.facingY = ny;

    if (isWeapon && item?.isRanged) {
      player.attackCooldownUntilMs = nowMs + cooldownMs;
      player.swingUntilMs = nowMs + Math.round(cooldownMs * 0.75);
      const roll = computeOutgoingDamage({ baseDamage, critChance });
      this.spawnProjectile(true, player.x + nx * 0.5, player.y + ny * 0.5, nx * 13.5, ny * 13.5, roll.damage, 0.26, item.accentHex, roll.isCrit);
      this.host.broadcastEventAt(player.x, player.y, {
        type: 'combat_event', kind: 'player_slash', x: player.x + nx * 0.55, y: player.y + ny * 0.55,
        yaw: Math.atan2(nx, ny), colorHex: item.accentHex, actorId: player.playerId,
      });
      return true;
    }

    const reach = item?.attackRange ?? 2.15;
    const targets = this.enemies.filter((e) => {
      if (e.state === 'dying') return false;
      const d = Math.hypot(e.x - player.x, e.y - player.y);
      if (d > reach + e.radius) return false;
      return ((e.x - player.x) * nx + (e.y - player.y) * ny) / Math.max(0.01, d) >= 0.15 || d < 1.3;
    });
    if (targets.length === 0 && !isWeapon) return false;

    player.attackCooldownUntilMs = nowMs + cooldownMs;
    player.swingUntilMs = nowMs + Math.round(cooldownMs * 0.8);
    this.host.broadcastEventAt(player.x, player.y, {
      type: 'combat_event', kind: 'player_slash', x: player.x + nx * 0.55, y: player.y + ny * 0.55,
      yaw: Math.atan2(nx, ny), colorHex: item?.accentHex ?? '#f59e0b', actorId: player.playerId,
    });
    for (const e of targets) {
      const roll = computeOutgoingDamage({ baseDamage, critChance });
      this.damageEnemy(e, roll.damage, roll.isCrit, e.x - player.x, e.y - player.y, player.playerId);
    }
    return true;
  }

  private applyDamageToPlayer(player: OnlineCombatPlayerView, rawDamage: number, armorIgnoring: boolean): void {
    if (player.dead || (player.invulnSec > 0 && !armorIgnoring)) return;
    const res = computeIncomingDamage({
      rawDamage, armor: 0, isBlocking: player.blocking,
      shieldBlockReduction: player.blocking ? ONLINE_DEFAULT_SHIELD_BLOCK_REDUCTION : 0,
      armorIgnoring,
    });
    player.hp = Math.max(0, player.hp - res.finalDamage);
    if (!armorIgnoring) player.invulnSec = ONLINE_PLAYER_INVULN_SEC;
    this.host.onPlayerDamaged(player.playerId, res.finalDamage, res.blocked);
    this.host.broadcastEventAt(player.x, player.y, {
      type: 'combat_event', kind: res.blocked ? 'player_block' : 'player_hurt',
      x: player.x, y: player.y, value: res.finalDamage, actorId: player.playerId,
    });
  }

  private damageEnemy(e: EnemyInstance, rawDmg: number, isCrit: boolean, dirX: number, dirY: number, actorId?: string): void {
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

    if (e.hp <= 0 && e.state !== 'dying') {
      e.state = 'dying'; e.dyingTimer = 0.35;
      const def = getEnemyDef(e.defId);
      if (def) {
        if (def.isBoss && !this.defeatedBossIds.has(def.id)) {
          this.defeatedBossIds.add(def.id);
          this.host.onDefeatedBossChanged();
        }
        const drops = rollEnemyDrops(def, Boolean(this.host.getWorldConfig().hardMode));
        drops.push({ itemId: 'ancient_coin', count: def.isBoss ? 120 : 8 + Math.floor(Math.random() * 14) });
        for (const d of drops) {
          if (this.drops.length >= ONLINE_DROP_MAX_COUNT) this.drops.shift();
          const ang = Math.random() * Math.PI * 2;
          this.drops.push({
            id: this.nextDropId++, itemId: d.itemId, count: d.count,
            x: e.x, y: e.y, vx: Math.cos(ang) * 1.8, vy: Math.sin(ang) * 1.8, age: 0,
          });
        }
        this.host.broadcastEventAt(e.x, e.y, {
          type: 'combat_event', kind: 'enemy_die', x: e.x, y: e.y,
          actorId, label: def.isBoss ? def.name : undefined,
        });
      }
    }
  }

  public projectEnemiesForViewer(isVisible: (x: number, y: number) => boolean): EnemySnapshot[] {
    return this.enemies
      .filter((e) => isVisible(e.x, e.y))
      .map((e) => ({
        uid: e.uid, defId: e.defId, name: e.name, isBoss: e.isBoss, policy: e.policy,
        x: e.x, y: e.y, vx: e.vx, vy: e.vy, hp: e.hp, maxHp: e.maxHp, radius: e.radius,
        state: e.state, hitFlash: e.hitFlashTimer > 0, dyingTimer: e.dyingTimer,
        telegraphX: e.telegraphX, telegraphY: e.telegraphY, telegraphRadius: e.telegraphRadius,
      }));
  }

  public projectProjectilesForViewer(isVisible: (x: number, y: number) => boolean): ProjectileSnapshot[] {
    return this.projectiles
      .filter((p) => isVisible(p.x, p.y))
      .map((p) => ({
        uid: p.uid, fromPlayer: p.fromPlayer, x: p.x, y: p.y,
        vx: p.vx, vy: p.vy, radius: p.radius, colorHex: p.colorHex,
      }));
  }

  public projectDropsForViewer(isVisible: (x: number, y: number) => boolean): DropSnapshot[] {
    return this.drops
      .filter((d) => isVisible(d.x, d.y))
      .map((d) => ({
        id: d.id, itemId: d.itemId, count: d.count, x: d.x, y: d.y, vx: d.vx, vy: d.vy,
      }));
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
```

---

## 5. サーバー側: `server/WorldSessionManager.ts` ＆ `server/WorldSimulation.ts`

### 5-1. `server/WorldSessionManager.ts` のメッセージハンドラ追記

```ts
    if (msg.type === 'attack') {
      if (!Number.isFinite(msg.aimX) || !Number.isFinite(msg.aimY)) return;
      const itemId =
        typeof msg.itemId === 'string' && msg.itemId.length > 0 && msg.itemId.length <= 64
          ? msg.itemId
          : undefined;
      this.simulation.handleAttack(session.playerId, msg.aimX, msg.aimY, itemId, nowMs);
      return;
    }

    if (msg.type === 'block') {
      this.simulation.handleBlock(session.playerId, Boolean(msg.active));
      return;
    }

    if (msg.type === 'respawn') {
      this.simulation.handleRespawn(session.playerId, nowMs);
      return;
    }

    if (msg.type === 'chat') {
      this.simulation.handleChat(session.playerId, msg.text, nowMs);
      return;
    }

    if (msg.type === 'warp_home') {
      this.simulation.handleWarpHome(session.playerId, nowMs);
    }
```

### 5-2. `server/WorldSimulation.ts` の追加メソッド・配信拡張

`OnlinePlayerRuntime` に以下を追加します。
```ts
  vx: number;
  vy: number;
  invulnSec: number;
  blocking: boolean;
  attackCooldownUntilMs: number;
  lastChatAtMs: number;
  lastWarpAtMs: number;
```

チャット・初期地点ワープ・戦闘用のメソッドを追加します。
```ts
  public handleChat(playerId: string, rawText: unknown, nowMs = Date.now()): boolean {
    const rt = this.players.get(playerId);
    if (!rt) return false;
    if (nowMs - rt.lastChatAtMs < ONLINE_CHAT_COOLDOWN_MS) return false;

    const text = sanitizeChatText(rawText, ONLINE_CHAT_MAX_LENGTH);
    if (!text) return false;

    rt.lastChatAtMs = nowMs;
    const entry = {
      id: `${nowMs}_${Math.random().toString(36).slice(2, 7)}`,
      playerId: rt.record.playerId,
      nickname: rt.record.nickname,
      color: rt.color,
      text,
      timestampMs: nowMs,
    };
    this.broadcastToAll({ type: 'chat_message', entry });
    return true;
  }

  public handleWarpHome(playerId: string, nowMs = Date.now()): boolean {
    const rt = this.players.get(playerId);
    if (!rt || rt.record.hp <= 0) return false;
    if (nowMs - rt.lastWarpAtMs < ONLINE_WARP_HOME_COOLDOWN_MS) {
      const remainSec = Math.ceil((ONLINE_WARP_HOME_COOLDOWN_MS - (nowMs - rt.lastWarpAtMs)) / 1000);
      rt.send({
        type: 'error',
        code: 'WARP_COOLDOWN',
        message: `ワープはあと ${remainSec} 秒後に使用できます`,
      });
      return false;
    }

    rt.lastWarpAtMs = nowMs;
    rt.record.x = DEFAULT_SPAWN_X;
    rt.record.y = DEFAULT_SPAWN_Y;
    rt.record.lastSeenAt = nowMs;
    rt.vx = 0;
    rt.vy = 0;
    rt.dashActiveSec = 0;
    rt.invulnSec = Math.max(rt.invulnSec, 1.0);
    rt.inputQueue.length = 0;
    this.dirtyPlayers.add(playerId);
    this.syncPlayerAoi(rt, nowMs, true);

    this.broadcastToAll({
      type: 'chat_message',
      entry: {
        id: `sys_${nowMs}_${Math.random().toString(36).slice(2, 6)}`,
        playerId: 'system',
        nickname: 'SYSTEM',
        color: '#38bdf8',
        text: `${rt.record.nickname} がコア聖域へ帰還しました`,
        timestampMs: nowMs,
        isSystem: true,
      },
    });
    return true;
  }

  private broadcastToAll(msg: ServerToClientMessage): void {
    for (const p of this.players.values()) {
      p.send(msg);
    }
  }
```

`state_snapshot` 配信時に、**AOI外の全味方も含む軽量な `allies` 配列**を同梱します。
```ts
    const allAllies: AllyMapMarker[] = [];
    for (const other of this.players.values()) {
      allAllies.push({
        playerId: other.record.playerId,
        nickname: other.record.nickname,
        color: other.color,
        x: other.record.x,
        y: other.record.y,
        dead: other.record.hp <= 0,
      });
    }

    // viewer ごとの送信時:
    const viewerAllies = allAllies.filter((a) => a.playerId !== viewer.record.playerId);
    viewer.send({
      type: 'state_snapshot',
      tick: this.worldTick,
      self: {
        x: viewer.record.x,
        y: viewer.record.y,
        hp: viewer.record.hp,
        maxHp: ONLINE_PLAYER_MAX_HP,
        lastProcessedSeq: viewer.lastProcessedSeq,
        blocking: viewer.blocking,
        dead: viewer.record.hp <= 0,
        invuln: viewer.invulnSec > 0,
      },
      players: visibleRemotes,
      allies: viewerAllies,
      onlineCount,
      enemies: this.combat.projectEnemiesForViewer(isVisible),
      projectiles: this.combat.projectProjectilesForViewer(isVisible),
      drops: this.combat.projectDropsForViewer(isVisible),
      activeBoss: this.combat.getActiveBossForPlayer(viewer.record.x, viewer.record.y),
    });
```

---

## 6. クライアントUI: 新規2コンポーネント

### 6-1. `src/ui/AllyEdgeIndicators.tsx`（画面端の味方インジケーター）

味方が画面外にいるとき、画面の端に沿って方向矢印・カラー・ニックネーム・距離（マス数）を表示します。

```tsx
import React from 'react';
import type { AllyMapMarker } from '../../shared/protocol';

interface AllyEdgeIndicatorsProps {
  allies: AllyMapMarker[];
  selfX: number;
  selfY: number;
}

export const AllyEdgeIndicators: React.FC<AllyEdgeIndicatorsProps> = ({
  allies,
  selfX,
  selfY,
}) => {
  if (allies.length === 0) return null;

  // 画面内に収まるおおよその半径（タイル単位）
  const VIEW_RADIUS_TILES = 9.5;
  const offscreen = allies
    .map((ally) => {
      const dx = ally.x - selfX;
      const dy = ally.y - selfY;
      const dist = Math.hypot(dx, dy);
      return { ally, dx, dy, dist, angle: Math.atan2(dy, dx) };
    })
    .filter((entry) => entry.dist > VIEW_RADIUS_TILES);

  if (offscreen.length === 0) return null;

  return (
    <div
      className="fixed inset-0 z-10 pointer-events-none overflow-hidden"
      aria-label="画面外の味方位置"
    >
      {offscreen.map(({ ally, dx, dy, dist, angle }) => {
        // 画面中心 (50%, 50%) から端（margin 42%）の矩形境界へ投影
        const absX = Math.max(0.001, Math.abs(dx));
        const absY = Math.max(0.001, Math.abs(dy));
        const maxExtent = 42;
        const scale = Math.min(maxExtent / absX, maxExtent / absY);
        const leftPct = 50 + dx * scale;
        const topPct = 50 + dy * scale;
        const deg = (angle * 180) / Math.PI;

        return (
          <div
            key={ally.playerId}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5 px-2 py-1 rounded-full border text-[11px] font-semibold shadow-lg"
            style={{
              left: `${leftPct}%`,
              top: `${topPct}%`,
              backgroundColor: 'rgba(11, 14, 21, 0.86)',
              borderColor: ally.dead ? '#ef4444' : ally.color,
              color: '#f8f3e6',
            }}
          >
            <span
              className="inline-block w-2.5 h-2.5 rounded-full shrink-0"
              style={{
                backgroundColor: ally.dead ? '#ef4444' : ally.color,
                transform: `rotate(${deg}deg)`,
              }}
            />
            <span className="max-w-[84px] truncate">{ally.nickname}</span>
            <span className="font-mono-num text-[10px] text-[#cbd5e1]">
              {Math.round(dist)}m
            </span>
          </div>
        );
      })}
    </div>
  );
};
```

### 6-2. `src/ui/ChatBox.tsx`（チャット機能）

`Enter` キーで入力欄にフォーカス／送信、`Esc` でキャンセル、非フォーカス時は最新メッセージのみ控えめに表示します。

```tsx
import React, { useEffect, useRef, useState } from 'react';
import type { ChatMessageEntry } from '../../shared/protocol';

interface ChatBoxProps {
  messages: ChatMessageEntry[];
  openSignal: number;
  onSend: (text: string) => void;
}

export const ChatBox: React.FC<ChatBoxProps> = ({ messages, openSignal, onSend }) => {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);
  const listEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (openSignal > 0) {
      setOpen(true);
      requestAnimationFrame(() => inputRef.current?.focus());
    }
  }, [openSignal]);

  useEffect(() => {
    listEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, open]);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = draft.trim();
    if (trimmed) {
      onSend(trimmed);
      setDraft('');
    }
    setOpen(false);
    inputRef.current?.blur();
  };

  return (
    <div className="fixed left-3 bottom-[84px] sm:bottom-[92px] z-20 w-[280px] sm:w-[320px] pointer-events-none flex flex-col gap-1.5">
      {/* メッセージログ */}
      {(open || messages.length > 0) && (
        <div
          className={`rounded-md px-2.5 py-2 space-y-1 max-h-[160px] overflow-y-auto transition-opacity ${
            open
              ? 'abyss-panel pointer-events-auto opacity-100'
              : 'bg-[#0b0e15]/60 opacity-85'
          }`}
        >
          {(open ? messages : messages.slice(-4)).map((m) => (
            <div key={m.id} className="text-[11px] leading-snug break-words">
              <span
                className="font-semibold mr-1.5"
                style={{ color: m.isSystem ? '#7dd3fc' : m.color }}
              >
                {m.isSystem ? '[SYS]' : m.nickname}:
              </span>
              <span className={m.isSystem ? 'text-[#bae6fd]' : 'text-[#f5ecd7]'}>{m.text}</span>
            </div>
          ))}
          <div ref={listEndRef} />
        </div>
      )}

      {/* 入力フォーム */}
      {open ? (
        <form onSubmit={handleSubmit} className="pointer-events-auto flex gap-1.5">
          <input
            ref={inputRef}
            type="text"
            maxLength={160}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                setOpen(false);
                setDraft('');
              }
            }}
            placeholder="チャットを入力 (Enter送信 / Esc閉じる)"
            className="flex-1 min-h-[34px] px-2.5 text-xs bg-[#0c1018]/95 text-[#f5ecd7] border border-[#38bdf8]/60 rounded focus:outline-none"
          />
          <button
            type="submit"
            className="px-2.5 text-xs font-bold bg-[#38bdf8] text-[#08131d] rounded cursor-pointer"
          >
            送信
          </button>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => {
            setOpen(true);
            requestAnimationFrame(() => inputRef.current?.focus());
          }}
          className="pointer-events-auto self-start px-2 py-1 text-[10px] font-medium text-[#d6ceb9] bg-[#0c1018]/75 border border-[#8c7e66]/35 rounded hover:border-[#38bdf8]/60 cursor-pointer"
        >
          チャット [Enter]
        </button>
      )}
    </div>
  );
};
```

---

## 7. マップへの味方表示 (`WorldMapManager.ts` / `WorldMapModal.tsx`)

### `src/engine/WorldMapManager.ts`
`renderMinimap()` に第4引数 `allies: ReadonlyArray<AllyMapMarker> = []` を追加し、敵マーカー描画の直後に味方を描画します。

```ts
    for (const ally of allies) {
      const ax = (Math.floor(ally.x) - ptx + tilesHalf) * scale;
      const ay = (Math.floor(ally.y) - pty + tilesHalf) * scale;
      if (ax >= 0 && ax < size && ay >= 0 && ay < size) {
        ctx.fillStyle = ally.dead ? '#ef4444' : ally.color || '#38bdf8';
        ctx.fillRect(ax - 2, ay - 2, 5, 5);
        ctx.strokeStyle = '#090b10';
        ctx.lineWidth = 1;
        ctx.strokeRect(ax - 2, ay - 2, 5, 5);
      }
    }
```

### `src/ui/WorldMapModal.tsx`
`WorldMapData` に `allies?: AllyMapMarker[];` を追加し、`drawMapNow()` 内のプレイヤーマーカー描画直前に味方とニックネームを描画します。

```ts
    if (data.allies) {
      for (const ally of data.allies) {
        const ax = toScreenX(ally.x);
        const ay = toScreenY(ally.y);
        if (ax < -40 || ay < -40 || ax > width + 40 || ay > height + 40) continue;
        ctx.beginPath();
        ctx.arc(ax, ay, 5, 0, Math.PI * 2);
        ctx.fillStyle = ally.dead ? '#ef4444' : ally.color || '#38bdf8';
        ctx.fill();
        ctx.strokeStyle = '#0c0e13';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.font = '11px "Noto Sans JP", sans-serif';
        ctx.strokeStyle = 'rgba(8, 10, 15, 0.95)';
        ctx.lineWidth = 3;
        ctx.strokeText(ally.nickname, ax + 8, ay + 4);
        ctx.fillStyle = ally.color || '#bae6fd';
        ctx.fillText(ally.nickname, ax + 8, ay + 4);
      }
    }
```

---

## 8. `InputManager.ts` / `HudOverlay.tsx` / `GameEngine.ts` / `App.tsx` 配線

1. **`src/engine/InputManager.ts`**:
   - `InputCallbacks` に `onOpenChat?: () => void;` と `onWarpHome?: () => void;` を追加。
   - `onKeyDown`（`!this.modalOpen && document.body.dataset.state === 'playing'`）に以下を追加:
     - `code === 'Enter'` → `this.cb.onOpenChat?.()`
     - `code === 'Home'` → `this.cb.onWarpHome?.()`
2. **`src/ui/HudOverlay.tsx`**:
   - オンライン時の左パネルまたは右上クイックボタン列に「帰還 (`Home`)」ボタンを追加し、`onWarpHome()` を呼び出す。
3. **`src/engine/GameEngine.ts`**:
   - `private onlineAllies: AllyMapMarker[] = [];`
   - `private chatMessages: ChatMessageEntry[] = [];`
   - `sendChat(text: string)` → `this.netClient.send({ type: 'chat', text })`
   - `warpToHome()` → オンライン時は `this.netClient.send({ type: 'warp_home' })`、ローカル時は `void this.teleportTo(0, 3)`
   - `handleOnlineServerMessage` の `state_snapshot` で `this.onlineAllies = msg.allies ?? [];` を保存し、`case 'chat_message':` で `this.chatMessages` に追記（`ONLINE_CHAT_HISTORY_LIMIT` 件まで保持）。
   - `emitHud()` で `onlineAllies` と `chatMessages` をスナップショットに含めて `App.tsx` へ渡す。
4. **`src/App.tsx`**:
   - `hud.phase === 'playing' && hud.playMode === 'online'` のときに `<AllyEdgeIndicators />` と `<ChatBox />` をマウントする。

---

## 9. 実装後の確認コマンド

```bash
npm run lint
npm test
npm run dev
```