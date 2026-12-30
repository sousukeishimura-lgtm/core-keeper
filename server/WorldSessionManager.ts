import type { RawData, WebSocket } from 'ws';
import {
  AUTH_CREATE_MAX_PER_IP_PER_MIN,
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  EMPTY_WORLD_UNLOAD_GRACE_MS,
  RATE_LIMIT_MAX_PER_SEC,
  WS_AUTH_TIMEOUT_MS,
  WS_MAX_CONNECTIONS,
  WS_MAX_CONNECTIONS_PER_IP,
  WS_MAX_UNAUTH_CONNECTIONS,
} from '../shared/constants';
import {
  ClientToServerMessage,
  OnlineSlotRef,
  PROTOCOL_VERSION,
  ServerToClientMessage,
  sanitizeNickname,
} from '../shared/protocol';
import type { EquipSlotKey } from '../src/types/item';
import { Direction } from '../src/types/world';
import { WorldSimulation } from './WorldSimulation';
import { WorldRepository } from './storage/WorldRepository';

export interface WorldSessionManagerOptions {
  authTimeoutMs?: number;
  maxConnections?: number;
  maxConnectionsPerIp?: number;
  maxUnauthConnections?: number;
  maxCreatesPerIpPerMin?: number;
}

interface ClientSession {
  ws: WebSocket;
  clientIp: string;
  playerId: string | null;
  authenticated: boolean;
  isAlive: boolean;
  lastRateNoticeMs: number;
  authTimer: ReturnType<typeof setTimeout> | null;
  closing: boolean;
}

const VALID_EQUIP_SLOT_KEYS = new Set<EquipSlotKey>([
  'helmet',
  'chest',
  'legs',
  'offhand',
  'ring1',
  'ring2',
]);

function isValidOnlineSlotRef(raw: unknown): raw is OnlineSlotRef {
  if (!raw || typeof raw !== 'object') return false;
  const ref = raw as Partial<OnlineSlotRef>;
  if (ref.container === 'hotbar') {
    return typeof ref.index === 'number' && Number.isInteger(ref.index) && ref.index >= 0 && ref.index < 10;
  }
  if (ref.container === 'inventory') {
    return typeof ref.index === 'number' && Number.isInteger(ref.index) && ref.index >= 0 && ref.index < 30;
  }
  if (ref.container === 'equip') {
    return typeof ref.slotKey === 'string' && VALID_EQUIP_SLOT_KEYS.has(ref.slotKey as EquipSlotKey);
  }
  return false;
}

export class SlidingRateLimiter {
  private tokens: number;
  private lastRefillMs: number;
  private readonly capacity: number;

  constructor(maxPerSec = RATE_LIMIT_MAX_PER_SEC, nowMs = Date.now()) {
    this.capacity = maxPerSec;
    this.tokens = maxPerSec;
    this.lastRefillMs = nowMs;
  }

  public tryConsume(nowMs = Date.now()): boolean {
    const elapsedSec = Math.max(0, (nowMs - this.lastRefillMs) / 1000);
    if (elapsedSec > 0) {
      this.tokens = Math.min(this.capacity, this.tokens + elapsedSec * this.capacity);
      this.lastRefillMs = nowMs;
    }
    if (this.tokens < 1) {
      return false;
    }
    this.tokens -= 1;
    return true;
  }
}

/**
 * Manages WebSocket sessions, token-hashed player authentication & reconnection,
 * auth timeouts, per-IP account creation rate limits, per-socket rate limiting,
 * heartbeat checks, and safe empty-world unloading.
 */
export class WorldSessionManager {
  private readonly repo: WorldRepository;
  private readonly simulation: WorldSimulation;
  private readonly sessions = new Map<WebSocket, ClientSession>();
  private readonly playerSockets = new Map<string, WebSocket>();
  private readonly rateLimiters = new Map<WebSocket, SlidingRateLimiter>();
  private readonly ipCreateHistory = new Map<string, number[]>();

  private readonly authTimeoutMs: number;
  private readonly maxConnections: number;
  private readonly maxConnectionsPerIp: number;
  private readonly maxUnauthConnections: number;
  private readonly maxCreatesPerIpPerMin: number;

  private emptyUnloadTimer: ReturnType<typeof setTimeout> | null = null;
  private shuttingDown = false;

  constructor(
    repo: WorldRepository,
    simulation: WorldSimulation,
    options: WorldSessionManagerOptions = {},
  ) {
    this.repo = repo;
    this.simulation = simulation;
    this.authTimeoutMs = options.authTimeoutMs ?? WS_AUTH_TIMEOUT_MS;
    this.maxConnections = options.maxConnections ?? WS_MAX_CONNECTIONS;
    this.maxConnectionsPerIp = options.maxConnectionsPerIp ?? WS_MAX_CONNECTIONS_PER_IP;
    this.maxUnauthConnections = options.maxUnauthConnections ?? WS_MAX_UNAUTH_CONNECTIONS;
    this.maxCreatesPerIpPerMin = options.maxCreatesPerIpPerMin ?? AUTH_CREATE_MAX_PER_IP_PER_MIN;
  }

  public getConnectionCount(): number {
    return this.sessions.size;
  }

  private tryConsumeIpCreateQuota(clientIp: string, nowMs: number): boolean {
    const cutoff = nowMs - 60_000;
    const prev = this.ipCreateHistory.get(clientIp) ?? [];
    const active = prev.filter((ts) => ts > cutoff);
    if (active.length >= this.maxCreatesPerIpPerMin) {
      this.ipCreateHistory.set(clientIp, active);
      return false;
    }
    active.push(nowMs);
    this.ipCreateHistory.set(clientIp, active);
    if (this.ipCreateHistory.size > 1024) {
      for (const [ip, list] of this.ipCreateHistory.entries()) {
        const fresh = list.filter((ts) => ts > cutoff);
        if (fresh.length === 0) this.ipCreateHistory.delete(ip);
        else this.ipCreateHistory.set(ip, fresh);
      }
    }
    return true;
  }

  public handleConnection(ws: WebSocket, clientIp = 'unknown'): void {
    if (this.shuttingDown) {
      ws.close(1001, 'Server shutting down');
      return;
    }

    if (this.sessions.size >= this.maxConnections) {
      ws.close(1013, 'Server full');
      return;
    }

    let ipConnections = 0;
    let unauthConnections = 0;
    for (const existing of this.sessions.values()) {
      if (existing.clientIp === clientIp) ipConnections++;
      if (!existing.authenticated) unauthConnections++;
    }
    if (ipConnections >= this.maxConnectionsPerIp) {
      ws.close(1013, 'Too many connections from IP');
      return;
    }
    if (unauthConnections >= this.maxUnauthConnections) {
      ws.close(1013, 'Too many unauthenticated connections');
      return;
    }

    if (this.emptyUnloadTimer) {
      clearTimeout(this.emptyUnloadTimer);
      this.emptyUnloadTimer = null;
    }

    const session: ClientSession = {
      ws,
      clientIp,
      playerId: null,
      authenticated: false,
      isAlive: true,
      lastRateNoticeMs: 0,
      authTimer: null,
      closing: false,
    };

    if (this.authTimeoutMs > 0) {
      session.authTimer = setTimeout(() => {
        session.authTimer = null;
        if (!session.authenticated) {
          session.closing = true;
          ws.removeAllListeners('message');
          try {
            ws.close(4002, 'Auth timeout');
          } catch {
            // Ignore
          }
          this.handleDisconnect(ws);
        }
      }, this.authTimeoutMs);
    }

    this.sessions.set(ws, session);
    this.rateLimiters.set(
      ws,
      new SlidingRateLimiter(RATE_LIMIT_MAX_PER_SEC, this.simulation.getMonotonicNowMs()),
    );

    ws.on('pong', () => {
      session.isAlive = true;
    });

    ws.on('message', (raw: RawData) => {
      this.handleMessage(ws, session, raw);
    });

    ws.on('close', () => {
      this.handleDisconnect(ws);
    });

    ws.on('error', () => {
      this.handleDisconnect(ws);
    });
  }

  public checkHeartbeats(): void {
    for (const [ws, session] of this.sessions.entries()) {
      if (!session.isAlive) {
        session.closing = true;
        ws.removeAllListeners('message');
        ws.terminate();
        this.handleDisconnect(ws);
        continue;
      }
      session.isAlive = false;
      try {
        ws.ping();
      } catch {
        this.handleDisconnect(ws);
      }
    }
  }

  public sendJson(ws: WebSocket, msg: ServerToClientMessage): void {
    const session = this.sessions.get(ws);
    if (session?.closing) return;
    if (ws.readyState !== ws.OPEN) return;
    const buffered = ws.bufferedAmount ?? 0;
    if (buffered > 4 * 1024 * 1024) {
      if (session) session.closing = true;
      ws.removeAllListeners('message');
      try {
        ws.close(1008, 'Slow consumer');
      } catch {
        // Ignore
      }
      queueMicrotask(() => {
        this.handleDisconnect(ws);
      });
      return;
    }
    if (buffered > 1024 * 1024 && msg.type === 'state_snapshot') {
      return;
    }
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Ignore transient socket send failures
    }
  }

  private decodeRawData(raw: RawData): string {
    if (typeof raw === 'string') return raw;
    if (Buffer.isBuffer(raw)) return raw.toString('utf8');
    if (Array.isArray(raw)) return Buffer.concat(raw).toString('utf8');
    return Buffer.from(raw).toString('utf8');
  }

  private handleMessage(ws: WebSocket, session: ClientSession, raw: RawData): void {
    if (this.shuttingDown || session.closing || !this.sessions.has(ws)) return;

    const nowMs = this.simulation.getMonotonicNowMs();
    session.isAlive = true;

    const limiter = this.rateLimiters.get(ws);
    if (limiter && !limiter.tryConsume(nowMs)) {
      if (nowMs - session.lastRateNoticeMs >= 2000) {
        session.lastRateNoticeMs = nowMs;
        this.sendJson(ws, {
          type: 'error',
          code: 'RATE_LIMITED',
          message: '送信頻度が上限を超えました',
        });
      }
      return;
    }

    let parsed: unknown;
    try {
      const text = this.decodeRawData(raw);
      parsed = JSON.parse(text);
    } catch {
      this.sendJson(ws, {
        type: 'error',
        code: 'INVALID_JSON',
        message: '不正なメッセージ形式です',
      });
      return;
    }

    if (!parsed || typeof parsed !== 'object' || typeof (parsed as { type?: unknown }).type !== 'string') {
      return;
    }

    const msg = parsed as ClientToServerMessage;
    if (msg.type === 'ping') {
      const clientTime = typeof msg.clientTime === 'number' && Number.isFinite(msg.clientTime) ? msg.clientTime : 0;
      this.sendJson(ws, { type: 'pong', clientTime, serverTime: nowMs });
      return;
    }

    if (msg.type === 'auth') {
      this.handleAuth(ws, session, msg, nowMs);
      return;
    }

    if (!session.authenticated || !session.playerId) {
      this.sendJson(ws, {
        type: 'error',
        code: 'UNAUTHORIZED',
        message: '認証が完了していません',
      });
      return;
    }

    if (msg.type === 'input') {
      if (
        typeof msg.seq !== 'number' ||
        !Number.isSafeInteger(msg.seq) ||
        msg.seq <= 0 ||
        typeof msg.moveX !== 'number' ||
        typeof msg.moveY !== 'number' ||
        typeof msg.dt !== 'number'
      ) {
        return;
      }
      let facingX = Number.isFinite(msg.facingX) ? msg.facingX : 0;
      let facingY = Number.isFinite(msg.facingY) ? msg.facingY : 1;
      const facingLen = Math.hypot(facingX, facingY);
      if (facingLen > 0.001) {
        facingX /= facingLen;
        facingY /= facingLen;
      } else {
        facingX = 0;
        facingY = 1;
      }
      const teleportEpoch =
        typeof msg.teleportEpoch === 'number' && Number.isInteger(msg.teleportEpoch) && msg.teleportEpoch >= 0
          ? msg.teleportEpoch
          : undefined;
      this.simulation.enqueueInput(session.playerId, {
        seq: msg.seq,
        moveX: Math.max(-1, Math.min(1, Number.isFinite(msg.moveX) ? msg.moveX : 0)),
        moveY: Math.max(-1, Math.min(1, Number.isFinite(msg.moveY) ? msg.moveY : 0)),
        dt: Math.max(0.005, Math.min(0.075, Number.isFinite(msg.dt) ? msg.dt : 0.05)),
        facingX,
        facingY,
        dash: Boolean(msg.dash),
        teleportEpoch,
      });
      return;
    }

    if (msg.type === 'mine') {
      if (!Number.isInteger(msg.tx) || !Number.isInteger(msg.ty)) return;
      const power = typeof msg.power === 'number' && Number.isFinite(msg.power) ? msg.power : 42;
      const actionSeq =
        typeof msg.actionSeq === 'number' && Number.isSafeInteger(msg.actionSeq) && msg.actionSeq >= 0
          ? msg.actionSeq
          : undefined;
      this.simulation.handleMine(
        session.playerId,
        msg.tx,
        msg.ty,
        power,
        Boolean(msg.bareHand),
        nowMs,
        actionSeq,
      );
      return;
    }

    if (msg.type === 'place') {
      if (
        !Number.isInteger(msg.tx) ||
        !Number.isInteger(msg.ty) ||
        typeof msg.itemId !== 'string' ||
        msg.itemId.length === 0 ||
        msg.itemId.length > 64
      ) {
        return;
      }
      const dir: Direction =
        msg.dir === 0 || msg.dir === 1 || msg.dir === 2 || msg.dir === 3 ? msg.dir : 1;
      this.simulation.handlePlace(session.playerId, msg.tx, msg.ty, msg.itemId, dir, nowMs);
      return;
    }

    if (msg.type === 'select_hotbar') {
      if (typeof msg.index === 'number' && Number.isInteger(msg.index)) {
        this.simulation.handleSelectHotbar(session.playerId, msg.index);
      }
      return;
    }

    if (msg.type === 'switch_loadout') {
      if (typeof msg.index === 'number' && Number.isInteger(msg.index)) {
        this.simulation.handleSwitchLoadout(session.playerId, msg.index);
      }
      return;
    }

    if (msg.type === 'swap_inv_slot') {
      if (isValidOnlineSlotRef(msg.a) && isValidOnlineSlotRef(msg.b)) {
        this.simulation.handleSwapInvSlot(session.playerId, msg.a, msg.b);
      }
      return;
    }

    if (msg.type === 'quick_equip') {
      if (isValidOnlineSlotRef(msg.ref)) {
        this.simulation.handleQuickEquip(session.playerId, msg.ref);
      }
      return;
    }

    if (msg.type === 'craft_recipe') {
      if (typeof msg.recipeId === 'string' && msg.recipeId.length > 0 && msg.recipeId.length <= 64) {
        const count =
          typeof msg.count === 'number' && Number.isFinite(msg.count)
            ? Math.max(1, Math.min(999, Math.floor(msg.count)))
            : 1;
        this.simulation.handleCraftRecipe(session.playerId, msg.recipeId, count);
      }
      return;
    }

    if (msg.type === 'craft_all_ingots') {
      this.simulation.handleCraftAllIngots(session.playerId);
      return;
    }

    if (msg.type === 'reinforce_slot') {
      if (isValidOnlineSlotRef(msg.ref)) {
        this.simulation.handleReinforceSlot(session.playerId, msg.ref);
      }
      return;
    }

    if (msg.type === 'socket_core') {
      if (typeof msg.coreItemId === 'string' && msg.coreItemId.length > 0 && msg.coreItemId.length <= 64) {
        this.simulation.handleSocketCore(session.playerId, msg.coreItemId);
      }
      return;
    }

    if (msg.type === 'chest_open') {
      if (typeof msg.chestId !== 'string' || msg.chestId.length === 0 || msg.chestId.length > 48) {
        return;
      }
      this.simulation.handleChestOpen(session.playerId, msg.chestId);
      return;
    }

    if (msg.type === 'chest_action') {
      if (typeof msg.chestId !== 'string' || msg.chestId.length === 0 || msg.chestId.length > 48) {
        return;
      }
      if (msg.action === 'rename' && typeof msg.label === 'string' && msg.label.length <= 128) {
        this.simulation.handleChestAction(session.playerId, msg);
      } else if (msg.action === 'deposit_all') {
        this.simulation.handleChestAction(session.playerId, msg);
      } else if (
        msg.action === 'quick_transfer' &&
        (msg.from === 'chest' || msg.from === 'inventory' || msg.from === 'hotbar') &&
        Number.isInteger(msg.index)
      ) {
        this.simulation.handleChestAction(session.playerId, msg);
      } else if (
        msg.action === 'swap' &&
        msg.a &&
        msg.b &&
        (msg.a.container === 'chest' || msg.a.container === 'inventory' || msg.a.container === 'hotbar') &&
        (msg.b.container === 'chest' || msg.b.container === 'inventory' || msg.b.container === 'hotbar') &&
        Number.isInteger(msg.a.index) &&
        Number.isInteger(msg.b.index)
      ) {
        this.simulation.handleChestAction(session.playerId, msg);
      }
      return;
    }

    if (msg.type === 'use_item') {
      if (
        (msg.container !== 'hotbar' && msg.container !== 'inventory') ||
        !Number.isInteger(msg.index)
      ) {
        return;
      }
      this.simulation.handleUseItem(session.playerId, msg.container, msg.index);
      return;
    }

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
      if (typeof msg.text !== 'string' || msg.text.length === 0 || msg.text.length > 512) return;
      this.simulation.handleChat(session.playerId, msg.text, nowMs);
      return;
    }

    if (msg.type === 'warp_home') {
      this.simulation.handleWarpHome(session.playerId, nowMs);
      return;
    }

    if (msg.type === 'warp_arena') {
      if (typeof msg.bossId !== 'string' || msg.bossId.length === 0 || msg.bossId.length > 64) {
        return;
      }
      this.simulation.handleWarpArena(session.playerId, msg.bossId, nowMs);
      return;
    }

    if (msg.type === 'warp_ally') {
      if (
        typeof msg.targetPlayerId !== 'string' ||
        msg.targetPlayerId.length === 0 ||
        msg.targetPlayerId.length > 64
      ) {
        return;
      }
      this.simulation.handleWarpAlly(session.playerId, msg.targetPlayerId, nowMs);
    }
  }

  private handleAuth(
    ws: WebSocket,
    session: ClientSession,
    msg: Extract<ClientToServerMessage, { type: 'auth' }>,
    nowMs: number,
  ): void {
    if (
      typeof msg.protocolVersion === 'number' &&
      Number.isFinite(msg.protocolVersion) &&
      msg.protocolVersion !== PROTOCOL_VERSION
    ) {
      this.sendJson(ws, {
        type: 'error',
        code: 'PROTOCOL_VERSION_MISMATCH',
        message: `クライアントのバージョンがサーバー (v${PROTOCOL_VERSION}) と一致しません。ページを再読み込みしてください`,
      });
    }
    const requestedNickname = sanitizeNickname(msg.nickname);
    const rawToken = typeof msg.token === 'string' ? msg.token.trim() : '';
    const boundedToken = rawToken.length >= 16 && rawToken.length <= 256 ? rawToken : '';

    // C-2: Once authenticated, a socket may only update/rebind its own playerId;
    // it may NEVER switch to a different account or trigger new DB createPlayer calls.
    if (session.authenticated && session.playerId) {
      if (rawToken.length > 0 && !boundedToken) {
        this.sendJson(ws, {
          type: 'error',
          code: 'ALREADY_AUTHENTICATED',
          message: '接続済みソケットから別アカウントへ切替できません',
        });
        return;
      }
      if (boundedToken) {
        const tokenRecord = this.repo.getPlayerByToken(boundedToken);
        if (!tokenRecord || tokenRecord.playerId !== session.playerId) {
          this.sendJson(ws, {
            type: 'error',
            code: 'ALREADY_AUTHENTICATED',
            message: '接続済みソケットから別アカウントへ切替できません',
          });
          return;
        }
      }
      const existingRecord = this.repo.getPlayerById(session.playerId);
      if (existingRecord) {
        if (!requestedNickname) {
          return;
        }
        this.simulation.renamePlayer(session.playerId, requestedNickname, boundedToken, nowMs);
      }
      return;
    }

    let record = boundedToken ? this.repo.getPlayerByToken(boundedToken) : null;
    let issuedToken = boundedToken;

    if (record) {
      if (requestedNickname && requestedNickname !== record.nickname) {
        record.nickname = requestedNickname;
        this.repo.savePlayerImmediate(record);
      }
    } else {
      if (!this.tryConsumeIpCreateQuota(session.clientIp, nowMs)) {
        this.sendJson(ws, {
          type: 'error',
          code: 'ACCOUNT_RATE_LIMITED',
          message: '新規キャラクター作成の回数制限に達しました。しばらくお待ちください',
        });
        session.closing = true;
        ws.removeAllListeners('message');
        try {
          ws.close(4003, 'Account creation rate limited');
        } catch {
          // Ignore
        }
        this.handleDisconnect(ws);
        return;
      }
      const fallbackName =
        requestedNickname || `探掘者${Math.floor(100 + Math.random() * 900)}`;
      const created = this.repo.createPlayer(fallbackName, DEFAULT_SPAWN_X, DEFAULT_SPAWN_Y);
      record = created.player;
      issuedToken = created.rawToken;
    }

    // If this player already has an active socket, cleanly displace the older socket
    // while preserving the live in-memory runtime state (no 30s rollback teleport or ghost player_left).
    const prevWs = this.playerSockets.get(record.playerId);
    if (prevWs && prevWs !== ws) {
      const prevSession = this.sessions.get(prevWs);
      if (prevSession) {
        if (prevSession.authTimer) {
          clearTimeout(prevSession.authTimer);
          prevSession.authTimer = null;
        }
        prevSession.closing = true;
        prevSession.playerId = null;
        prevSession.authenticated = false;
      }
      prevWs.removeAllListeners('message');
      this.sessions.delete(prevWs);
      this.rateLimiters.delete(prevWs);
      try {
        prevWs.close(4001, 'Session replaced by a newer connection');
      } catch {
        // Ignore
      }
    }

    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    session.playerId = record.playerId;
    session.authenticated = true;
    this.playerSockets.set(record.playerId, ws);

    const sendFn = (outbound: ServerToClientMessage) => {
      this.sendJson(ws, outbound);
    };
    const rebound = this.simulation.rebindPlayer(
      record.playerId,
      record.nickname,
      issuedToken,
      sendFn,
    );
    if (!rebound) {
      this.simulation.attachPlayer(record, issuedToken, sendFn);
    }
  }

  private handleDisconnect(ws: WebSocket): void {
    const session = this.sessions.get(ws);
    if (!session) return;
    if (session.authTimer) {
      clearTimeout(session.authTimer);
      session.authTimer = null;
    }
    this.sessions.delete(ws);
    this.rateLimiters.delete(ws);

    if (session.playerId) {
      const currentWs = this.playerSockets.get(session.playerId);
      if (currentWs === ws) {
        this.playerSockets.delete(session.playerId);
        this.simulation.detachPlayer(session.playerId, this.simulation.getMonotonicNowMs());
      } else if (!currentWs) {
        this.simulation.detachPlayer(session.playerId, this.simulation.getMonotonicNowMs());
      }
    }

    // When last player leaves, flush after grace period and unload idle chunks safely
    if (!this.shuttingDown && this.simulation.getOnlinePlayerCount() === 0 && !this.emptyUnloadTimer) {
      this.emptyUnloadTimer = setTimeout(() => {
        this.emptyUnloadTimer = null;
        if (this.simulation.getOnlinePlayerCount() === 0) {
          this.simulation.flushDirty(this.simulation.getMonotonicNowMs());
          this.simulation.unloadIdleChunks(this.simulation.getMonotonicNowMs(), true);
        }
      }, EMPTY_WORLD_UNLOAD_GRACE_MS);
    }
  }

  public shutdown(): void {
    this.shuttingDown = true;
    if (this.emptyUnloadTimer) {
      clearTimeout(this.emptyUnloadTimer);
      this.emptyUnloadTimer = null;
    }
    for (const [ws, session] of this.sessions.entries()) {
      if (session.authTimer) {
        clearTimeout(session.authTimer);
        session.authTimer = null;
      }
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // Ignore
      }
    }
    this.sessions.clear();
    this.playerSockets.clear();
    this.rateLimiters.clear();
  }
}
