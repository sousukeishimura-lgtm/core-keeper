import type { RawData, WebSocket } from 'ws';
import {
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  EMPTY_WORLD_UNLOAD_GRACE_MS,
  RATE_LIMIT_MAX_PER_SEC,
} from '../shared/constants';
import {
  ClientToServerMessage,
  ServerToClientMessage,
  sanitizeNickname,
} from '../shared/protocol';
import { Direction } from '../src/types/world';
import { WorldSimulation } from './WorldSimulation';
import { WorldRepository } from './storage/WorldRepository';

interface ClientSession {
  ws: WebSocket;
  playerId: string | null;
  authenticated: boolean;
  isAlive: boolean;
  lastRateNoticeMs: number;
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
 * per-socket rate limiting, heartbeat checks, and safe empty-world unloading.
 */
export class WorldSessionManager {
  private readonly repo: WorldRepository;
  private readonly simulation: WorldSimulation;
  private readonly sessions = new Map<WebSocket, ClientSession>();
  private readonly playerSockets = new Map<string, WebSocket>();
  private readonly rateLimiters = new Map<WebSocket, SlidingRateLimiter>();

  private emptyUnloadTimer: ReturnType<typeof setTimeout> | null = null;
  private shuttingDown = false;

  constructor(repo: WorldRepository, simulation: WorldSimulation) {
    this.repo = repo;
    this.simulation = simulation;
  }

  public handleConnection(ws: WebSocket): void {
    if (this.shuttingDown) {
      ws.close(1001, 'Server shutting down');
      return;
    }

    if (this.emptyUnloadTimer) {
      clearTimeout(this.emptyUnloadTimer);
      this.emptyUnloadTimer = null;
    }

    const session: ClientSession = {
      ws,
      playerId: null,
      authenticated: false,
      isAlive: true,
      lastRateNoticeMs: 0,
    };
    this.sessions.set(ws, session);
    this.rateLimiters.set(ws, new SlidingRateLimiter(RATE_LIMIT_MAX_PER_SEC));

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
    if (ws.readyState !== ws.OPEN) return;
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
    if (this.shuttingDown) return;

    const nowMs = Date.now();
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
      this.handleAuth(ws, session, msg);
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
        !Number.isInteger(msg.seq) ||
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
      this.simulation.enqueueInput(session.playerId, {
        seq: msg.seq,
        moveX: Math.max(-1, Math.min(1, Number.isFinite(msg.moveX) ? msg.moveX : 0)),
        moveY: Math.max(-1, Math.min(1, Number.isFinite(msg.moveY) ? msg.moveY : 0)),
        dt: Math.max(0.005, Math.min(0.075, Number.isFinite(msg.dt) ? msg.dt : 0.05)),
        facingX,
        facingY,
        dash: Boolean(msg.dash),
      });
      return;
    }

    if (msg.type === 'mine') {
      if (!Number.isInteger(msg.tx) || !Number.isInteger(msg.ty)) return;
      const power = typeof msg.power === 'number' && Number.isFinite(msg.power) ? msg.power : 42;
      this.simulation.handleMine(
        session.playerId,
        msg.tx,
        msg.ty,
        power,
        Boolean(msg.bareHand),
        nowMs,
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

    if (msg.type === 'sync_inventory') {
      this.simulation.syncPlayerInventory(session.playerId, msg.inventoryState);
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
      if (msg.action === 'rename' && typeof msg.label === 'string') {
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
      this.simulation.handleChat(session.playerId, msg.text, nowMs);
      return;
    }

    if (msg.type === 'warp_home') {
      this.simulation.handleWarpHome(session.playerId, nowMs);
      return;
    }

    if (msg.type === 'warp_arena') {
      this.simulation.handleWarpArena(session.playerId, msg.bossId, nowMs);
      return;
    }

    if (msg.type === 'warp_ally') {
      this.simulation.handleWarpAlly(session.playerId, msg.targetPlayerId, nowMs);
    }
  }

  private handleAuth(
    ws: WebSocket,
    session: ClientSession,
    msg: Extract<ClientToServerMessage, { type: 'auth' }>,
  ): void {
    const requestedNickname = sanitizeNickname(msg.nickname);
    const rawToken = typeof msg.token === 'string' ? msg.token.trim() : '';

    // If this socket is already authenticated and sends auth without a new token,
    // seamlessly rebind in place instead of spawning a ghost player record.
    if (session.authenticated && session.playerId && rawToken.length < 16) {
      const existingRecord = this.repo.getPlayerById(session.playerId);
      if (existingRecord) {
        const rebound = this.simulation.rebindPlayer(
          session.playerId,
          requestedNickname || existingRecord.nickname,
          '',
          (outbound) => {
            this.sendJson(ws, outbound);
          },
        );
        if (rebound && requestedNickname) {
          this.repo.savePlayerImmediate(rebound.record);
        }
        return;
      }
    }

    let record = rawToken.length >= 16 ? this.repo.getPlayerByToken(rawToken) : null;
    let issuedToken = rawToken;

    if (record) {
      if (requestedNickname && requestedNickname !== record.nickname) {
        record.nickname = requestedNickname;
        this.repo.savePlayerImmediate(record);
      }
    } else {
      const fallbackName =
        requestedNickname || `探掘者${Math.floor(100 + Math.random() * 900)}`;
      const created = this.repo.createPlayer(fallbackName, DEFAULT_SPAWN_X, DEFAULT_SPAWN_Y);
      record = created.player;
      issuedToken = created.rawToken;
    }

    // If this same socket switched to a different playerId, cleanly detach the old player first
    if (session.authenticated && session.playerId && session.playerId !== record.playerId) {
      if (this.playerSockets.get(session.playerId) === ws) {
        this.playerSockets.delete(session.playerId);
      }
      this.simulation.detachPlayer(session.playerId, Date.now());
    }

    // If this player already has an active socket, cleanly displace the older socket
    // while preserving the live in-memory runtime state (no 30s rollback teleport or ghost player_left).
    const prevWs = this.playerSockets.get(record.playerId);
    if (prevWs && prevWs !== ws) {
      const prevSession = this.sessions.get(prevWs);
      if (prevSession) {
        prevSession.playerId = null;
        prevSession.authenticated = false;
      }
      this.sessions.delete(prevWs);
      this.rateLimiters.delete(prevWs);
      try {
        prevWs.close(4001, 'Session replaced by a newer connection');
      } catch {
        // Ignore
      }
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
    this.sessions.delete(ws);
    this.rateLimiters.delete(ws);

    if (session.playerId) {
      if (this.playerSockets.get(session.playerId) === ws) {
        this.playerSockets.delete(session.playerId);
      }
      this.simulation.detachPlayer(session.playerId, Date.now());
    }

    // When last player leaves, flush after grace period and unload idle chunks safely
    if (!this.shuttingDown && this.simulation.getOnlinePlayerCount() === 0 && !this.emptyUnloadTimer) {
      this.emptyUnloadTimer = setTimeout(() => {
        this.emptyUnloadTimer = null;
        if (this.simulation.getOnlinePlayerCount() === 0) {
          this.simulation.flushDirty(Date.now());
          this.simulation.unloadIdleChunks(Date.now(), true);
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
    for (const ws of this.sessions.keys()) {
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
