import { stepPlayerPositionShared } from '../shared/collision';
import {
  AUTOSAVE_INTERVAL_MS,
  CHUNK_UNLOAD_GRACE_MS,
  DEFAULT_ONLINE_SEED,
  MAX_MOVE_INPUTS_PER_TICK,
  ONLINE_DASH_COOLDOWN_SEC,
  ONLINE_DASH_DURATION_SEC,
  ONLINE_DASH_SPEED_MULTIPLIER,
  ONLINE_MAX_INTERACT_REACH,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PLAYER_SPEED,
  REMOTE_AVATAR_PALETTE,
  SERVER_TICK_DT,
  SERVER_TICK_MS,
  serverChunkCoord,
  serverChunkKey,
  serverLocalCoord,
  serverLocalIndex,
} from '../shared/constants';
import { RemotePlayerSnapshot, ServerToClientMessage } from '../shared/protocol';
import { applyMiningHit, tickWallRegeneration, tryPlaceItemAt } from '../src/simulation/MiningSystem';
import { ActiveWallDamage, Direction, WallId, getWallId, setCellDamageStage } from '../src/types/world';
import { ChunkProjector } from './ChunkProjector';
import { ServerWorldGenerator } from './WorldGenerator';
import { StoredPlayerRecord, WorldRepository } from './storage/WorldRepository';

export interface QueuedMoveInput {
  seq: number;
  moveX: number;
  moveY: number;
  dt: number;
  facingX: number;
  facingY: number;
  dash: boolean;
}

export interface OnlinePlayerRuntime {
  record: StoredPlayerRecord;
  color: string;
  facingX: number;
  facingY: number;
  lastProcessedSeq: number;
  inputQueue: QueuedMoveInput[];
  dashActiveSec: number;
  dashCooldownSec: number;
  dashDirX: number;
  dashDirY: number;
  swingUntilMs: number;
  send: (msg: ServerToClientMessage) => void;
}

interface LoadedChunkEntry {
  cx: number;
  cy: number;
  key: string;
  cells: Uint32Array;
  lastUnreferencedAt: number | null;
}

export function encodeCellsToBase64(cells: Uint32Array): string {
  return Buffer.from(cells.buffer, cells.byteOffset, cells.byteLength).toString('base64');
}

export function pickAvatarColor(playerId: string): string {
  let hash = 0;
  for (let i = 0; i < playerId.length; i++) {
    hash = (Math.imul(hash, 31) + playerId.charCodeAt(i)) | 0;
  }
  return REMOTE_AVATAR_PALETTE[Math.abs(hash) % REMOTE_AVATAR_PALETTE.length];
}

/**
 * Authoritative 20Hz world simulation managing chunk streaming, collision-verified
 * player movement, mining/placement mutations, wall regeneration, dirty-set autosave,
 * and idle chunk unloading.
 */
export class WorldSimulation {
  private readonly repo: WorldRepository;
  private readonly generator: ServerWorldGenerator;
  private readonly projector = new ChunkProjector();

  private readonly chunks = new Map<string, LoadedChunkEntry>();
  private readonly dirtyChunks = new Set<string>();
  private readonly players = new Map<string, OnlinePlayerRuntime>();
  private readonly dirtyPlayers = new Set<string>();
  private readonly wallDamage = new Map<string, ActiveWallDamage>();

  private worldTick: number;
  private simTimeSec = 0;
  private dirtyMeta = false;
  private lastAutoSaveMs = Date.now();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(repo: WorldRepository, defaultSeed = DEFAULT_ONLINE_SEED) {
    this.repo = repo;
    const seed = this.repo.getOrInitSeed(defaultSeed);
    this.worldTick = this.repo.getWorldTick();
    this.generator = new ServerWorldGenerator(seed);
  }

  public getSeed(): number {
    return this.generator.getSeed();
  }

  public getWorldTick(): number {
    return this.worldTick;
  }

  public getOnlinePlayerCount(): number {
    return this.players.size;
  }

  public getLoadedChunkCount(): number {
    return this.chunks.size;
  }

  public getDirtyChunkCount(): number {
    return this.dirtyChunks.size;
  }

  public start(): void {
    if (this.tickTimer) return;
    this.lastAutoSaveMs = Date.now();
    this.tickTimer = setInterval(() => {
      this.stepTick(Date.now());
    }, SERVER_TICK_MS);
  }

  public stop(): void {
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  public ensureChunkLoaded(cx: number, cy: number): LoadedChunkEntry {
    const key = serverChunkKey(cx, cy);
    const existing = this.chunks.get(key);
    if (existing) {
      existing.lastUnreferencedAt = null;
      return existing;
    }
    const persisted = this.repo.loadChunk(cx, cy);
    const cells = persisted ?? this.generator.generateChunk16(cx, cy);
    const entry: LoadedChunkEntry = {
      cx,
      cy,
      key,
      cells,
      lastUnreferencedAt: null,
    };
    this.chunks.set(key, entry);
    return entry;
  }

  public getTile(tx: number, ty: number): number {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    const chunk = this.ensureChunkLoaded(cx, cy);
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public getLoadedTileFast(tx: number, ty: number): number {
    const key = serverChunkKey(serverChunkCoord(tx), serverChunkCoord(ty));
    const chunk = this.chunks.get(key);
    if (!chunk) return 0;
    return chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))];
  }

  public setTile(tx: number, ty: number, cell: number): void {
    const cx = serverChunkCoord(tx);
    const cy = serverChunkCoord(ty);
    const chunk = this.ensureChunkLoaded(cx, cy);
    chunk.cells[serverLocalIndex(serverLocalCoord(tx), serverLocalCoord(ty))] = cell >>> 0;
    this.dirtyChunks.add(chunk.key);
  }

  public rebindPlayer(
    playerId: string,
    nickname: string,
    rawToken: string,
    send: (msg: ServerToClientMessage) => void,
  ): OnlinePlayerRuntime | null {
    const runtime = this.players.get(playerId);
    if (!runtime) return null;

    if (nickname && nickname !== runtime.record.nickname) {
      runtime.record.nickname = nickname;
      this.dirtyPlayers.add(playerId);
    }
    runtime.record.lastSeenAt = Date.now();
    // Reset seq tracking because the reconnecting client resets PredictionBuffer to seq=1
    runtime.lastProcessedSeq = 0;
    runtime.inputQueue.length = 0;
    runtime.send = send;

    send({
      type: 'welcome',
      playerId: runtime.record.playerId,
      nickname: runtime.record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: 100,
      color: runtime.color,
      onlineCount: this.players.size,
    });

    // Force resend all 5x5 AOI chunks so reconnecting client starts with exact server terrain
    this.syncPlayerAoi(runtime, Date.now(), true);
    return runtime;
  }

  public attachPlayer(
    record: StoredPlayerRecord,
    rawToken: string,
    send: (msg: ServerToClientMessage) => void,
  ): OnlinePlayerRuntime {
    const existing = this.rebindPlayer(record.playerId, record.nickname, rawToken, send);
    if (existing) {
      return existing;
    }

    const runtime: OnlinePlayerRuntime = {
      record: { ...record, lastSeenAt: Date.now() },
      color: pickAvatarColor(record.playerId),
      facingX: 0,
      facingY: 1,
      lastProcessedSeq: 0,
      inputQueue: [],
      dashActiveSec: 0,
      dashCooldownSec: 0,
      dashDirX: 0,
      dashDirY: 1,
      swingUntilMs: 0,
      send,
    };

    this.players.set(record.playerId, runtime);
    this.dirtyPlayers.add(record.playerId);

    // Send welcome packet first
    send({
      type: 'welcome',
      playerId: record.playerId,
      nickname: record.nickname,
      token: rawToken,
      seed: this.getSeed(),
      worldTick: this.worldTick,
      x: runtime.record.x,
      y: runtime.record.y,
      hp: runtime.record.hp,
      maxHp: 100,
      color: runtime.color,
      onlineCount: this.players.size,
    });

    // Stream initial 5x5 AOI chunks around player
    this.syncPlayerAoi(runtime, Date.now(), false);
    return runtime;
  }

  public detachPlayer(playerId: string, nowMs = Date.now()): void {
    const runtime = this.players.get(playerId);
    if (!runtime) return;

    runtime.record.lastSeenAt = nowMs;
    this.repo.savePlayerImmediate(runtime.record);
    this.dirtyPlayers.delete(playerId);
    this.players.delete(playerId);

    const releasedKeys = this.projector.removePlayer(playerId);
    for (const key of releasedKeys) {
      if (!this.projector.hasSubscribers(key)) {
        const chunk = this.chunks.get(key);
        if (chunk) {
          chunk.lastUnreferencedAt = nowMs;
        }
      }
    }

    // Notify remaining players
    const onlineCount = this.players.size;
    for (const other of this.players.values()) {
      other.send({
        type: 'player_left',
        playerId,
        onlineCount,
      });
    }
  }

  public enqueueInput(playerId: string, input: QueuedMoveInput): void {
    const runtime = this.players.get(playerId);
    if (!runtime) return;
    if (!Number.isInteger(input.seq) || input.seq <= runtime.lastProcessedSeq) return;
    if (runtime.inputQueue.length >= MAX_MOVE_INPUTS_PER_TICK * 3) {
      // Keep the most recent inputs under congestion
      runtime.inputQueue.shift();
    }
    runtime.inputQueue.push(input);
  }

  public handleMine(
    playerId: string,
    tx: number,
    ty: number,
    requestedPower = 42,
    bareHand = false,
    nowMs = Date.now(),
  ): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime) return false;
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return false;

    const dist = Math.hypot(tx + 0.5 - runtime.record.x, ty + 0.5 - runtime.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH) return false;

    runtime.swingUntilMs = nowMs + 220;
    const clampedPower = Math.max(4, Math.min(250, Number.isFinite(requestedPower) ? requestedPower : 42));
    const cell = this.getTile(tx, ty);
    const result = applyMiningHit(
      tx,
      ty,
      cell,
      this.wallDamage,
      clampedPower,
      Boolean(bareHand),
      this.simTimeSec,
      false,
    );

    if (!result.hit) return false;

    if (result.newCell !== cell) {
      this.setTile(tx, ty, result.newCell);
    }

    this.broadcastTileDelta(tx, ty, {
      type: 'tile_delta',
      tx,
      ty,
      cell: result.newCell,
      damaged: !result.resisted && !result.destroyed,
      destroyed: result.destroyed,
      resisted: result.resisted,
      actorId: playerId,
    });
    return true;
  }

  public handlePlace(
    playerId: string,
    tx: number,
    ty: number,
    itemId: string,
    dir: Direction = 1,
    nowMs = Date.now(),
  ): boolean {
    const runtime = this.players.get(playerId);
    if (!runtime) return false;
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return false;
    if (typeof itemId !== 'string' || itemId.length === 0 || itemId.length > 64) return false;

    const dist = Math.hypot(tx + 0.5 - runtime.record.x, ty + 0.5 - runtime.record.y);
    if (dist > ONLINE_MAX_INTERACT_REACH) return false;

    // Prevent placing a solid obstacle over any online player's bounding box
    const isOverlappingAnyPlayer = Array.from(this.players.values()).some(
      (p) =>
        Math.floor(p.record.x - ONLINE_PLAYER_RADIUS) <= tx &&
        Math.floor(p.record.x + ONLINE_PLAYER_RADIUS) >= tx &&
        Math.floor(p.record.y - ONLINE_PLAYER_RADIUS) <= ty &&
        Math.floor(p.record.y + ONLINE_PLAYER_RADIUS) >= ty,
    );

    const cell = this.getTile(tx, ty);
    const res = tryPlaceItemAt(cell, itemId, isOverlappingAnyPlayer);
    if (!res.placed || res.newCell === cell) {
      return false;
    }

    void dir;
    runtime.swingUntilMs = nowMs + 160;
    this.setTile(tx, ty, res.newCell);
    this.broadcastTileDelta(tx, ty, {
      type: 'tile_delta',
      tx,
      ty,
      cell: res.newCell,
      placed: true,
      actorId: playerId,
    });
    return true;
  }

  public stepTick(nowMs = Date.now()): void {
    const hasActiveWorld = this.players.size > 0 || this.wallDamage.size > 0;
    if (hasActiveWorld) {
      this.worldTick++;
      this.simTimeSec += SERVER_TICK_DT;
      this.dirtyMeta = true;
    }

    // 1. Process player inputs (capped at MAX_MOVE_INPUTS_PER_TICK per player)
    const tileLookup = (tx: number, ty: number) => this.getTile(tx, ty);

    for (const runtime of this.players.values()) {
      if (runtime.dashCooldownSec > 0) {
        runtime.dashCooldownSec = Math.max(0, runtime.dashCooldownSec - SERVER_TICK_DT);
      }

      const toProcess = runtime.inputQueue.splice(0, MAX_MOVE_INPUTS_PER_TICK);
      let moved = false;

      if (toProcess.length > 0) {
        for (const inp of toProcess) {
          if (inp.dash && runtime.dashCooldownSec <= 0 && runtime.dashActiveSec <= 0) {
            let dx = inp.moveX;
            let dy = inp.moveY;
            let mag = Math.hypot(dx, dy);
            if (mag <= 0.05) {
              dx = inp.facingX;
              dy = inp.facingY;
              mag = Math.hypot(dx, dy);
            }
            if (mag <= 0.001) {
              dx = 0;
              dy = 1;
              mag = 1;
            }
            runtime.dashDirX = dx / mag;
            runtime.dashDirY = dy / mag;
            runtime.dashActiveSec = ONLINE_DASH_DURATION_SEC;
            runtime.dashCooldownSec = ONLINE_DASH_COOLDOWN_SEC;
          }

          const stepDt = Math.max(0.005, Math.min(0.075, inp.dt));
          let moveX = inp.moveX;
          let moveY = inp.moveY;
          let speed = ONLINE_PLAYER_SPEED;

          if (runtime.dashActiveSec > 0) {
            moveX = runtime.dashDirX;
            moveY = runtime.dashDirY;
            speed = ONLINE_PLAYER_SPEED * ONLINE_DASH_SPEED_MULTIPLIER;
            runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - stepDt);
          }

          const prevX = runtime.record.x;
          const prevY = runtime.record.y;
          const res = stepPlayerPositionShared(
            prevX,
            prevY,
            { moveX, moveY, dt: stepDt, speed },
            tileLookup,
            ONLINE_PLAYER_RADIUS,
          );
          runtime.record.x = res.x;
          runtime.record.y = res.y;
          if (Math.hypot(inp.facingX, inp.facingY) > 0.05) {
            runtime.facingX = inp.facingX;
            runtime.facingY = inp.facingY;
          }
          runtime.lastProcessedSeq = Math.max(runtime.lastProcessedSeq, inp.seq);
          if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
            moved = true;
          }
        }
      } else if (runtime.dashActiveSec > 0) {
        // Continue active dash even if a packet briefly lagged
        const prevX = runtime.record.x;
        const prevY = runtime.record.y;
        const res = stepPlayerPositionShared(
          prevX,
          prevY,
          {
            moveX: runtime.dashDirX,
            moveY: runtime.dashDirY,
            dt: SERVER_TICK_DT,
            speed: ONLINE_PLAYER_SPEED * ONLINE_DASH_SPEED_MULTIPLIER,
          },
          tileLookup,
          ONLINE_PLAYER_RADIUS,
        );
        runtime.record.x = res.x;
        runtime.record.y = res.y;
        runtime.dashActiveSec = Math.max(0, runtime.dashActiveSec - SERVER_TICK_DT);
        if (Math.abs(res.x - prevX) > 1e-5 || Math.abs(res.y - prevY) > 1e-5) {
          moved = true;
        }
      }

      if (moved) {
        runtime.record.lastSeenAt = nowMs;
        this.dirtyPlayers.add(runtime.record.playerId);
        this.syncPlayerAoi(runtime, nowMs);
      }
    }

    // 2. Wall 5.0-second self-regeneration
    const healed = tickWallRegeneration(this.wallDamage, this.simTimeSec);
    for (const pos of healed) {
      const cell = this.getLoadedTileFast(pos.tx, pos.ty);
      if (cell !== 0 && getWallId(cell) !== WallId.None) {
        const nextCell = setCellDamageStage(cell, 0);
        this.setTile(pos.tx, pos.ty, nextCell);
        this.broadcastTileDelta(pos.tx, pos.ty, {
          type: 'tile_delta',
          tx: pos.tx,
          ty: pos.ty,
          cell: nextCell,
        });
      }
    }

    // 3. Broadcast per-player state snapshots (AOI-filtered remote players)
    const onlineCount = this.players.size;
    if (onlineCount > 0) {
      for (const viewer of this.players.values()) {
        const visibleRemotes: RemotePlayerSnapshot[] = [];
        for (const other of this.players.values()) {
          if (other.record.playerId === viewer.record.playerId) continue;
          const otherChunkKey = serverChunkKey(
            serverChunkCoord(Math.floor(other.record.x)),
            serverChunkCoord(Math.floor(other.record.y)),
          );
          if (!this.projector.isSubscribed(viewer.record.playerId, otherChunkKey)) {
            continue;
          }
          visibleRemotes.push({
            playerId: other.record.playerId,
            nickname: other.record.nickname,
            color: other.color,
            x: other.record.x,
            y: other.record.y,
            facingX: other.facingX,
            facingY: other.facingY,
            swinging: other.swingUntilMs > nowMs,
            dashing: other.dashActiveSec > 0,
          });
        }

        viewer.send({
          type: 'state_snapshot',
          tick: this.worldTick,
          self: {
            x: viewer.record.x,
            y: viewer.record.y,
            hp: viewer.record.hp,
            maxHp: 100,
            lastProcessedSeq: viewer.lastProcessedSeq,
          },
          players: visibleRemotes,
          onlineCount,
        });
      }
    }

    // 4. Periodic 30-second dirty batch autosave + idle chunk unload
    if (nowMs - this.lastAutoSaveMs >= AUTOSAVE_INTERVAL_MS) {
      this.lastAutoSaveMs = nowMs;
      this.flushDirty(nowMs);
      this.unloadIdleChunks(nowMs, false);
    }
  }

  private syncPlayerAoi(runtime: OnlinePlayerRuntime, nowMs: number, forceSendAll = false): void {
    const diff = this.projector.updatePlayerAoi(
      runtime.record.playerId,
      runtime.record.x,
      runtime.record.y,
    );

    if (forceSendAll) {
      const enteredKeys = new Set(diff.entered.map((e) => e.key));
      for (const key of this.projector.getPlayerSubscribedKeys(runtime.record.playerId)) {
        if (enteredKeys.has(key)) continue;
        const comma = key.indexOf(',');
        const cx = Number(key.slice(0, comma));
        const cy = Number(key.slice(comma + 1));
        const entry = this.ensureChunkLoaded(cx, cy);
        entry.lastUnreferencedAt = null;
        runtime.send({
          type: 'chunk_data',
          cx: entry.cx,
          cy: entry.cy,
          cellsBase64: encodeCellsToBase64(entry.cells),
        });
      }
    }

    for (const c of diff.entered) {
      const entry = this.ensureChunkLoaded(c.cx, c.cy);
      entry.lastUnreferencedAt = null;
      runtime.send({
        type: 'chunk_data',
        cx: entry.cx,
        cy: entry.cy,
        cellsBase64: encodeCellsToBase64(entry.cells),
      });
    }

    for (const c of diff.exited) {
      runtime.send({
        type: 'chunk_unload',
        cx: c.cx,
        cy: c.cy,
      });
      if (!this.projector.hasSubscribers(c.key)) {
        const entry = this.chunks.get(c.key);
        if (entry) {
          entry.lastUnreferencedAt = nowMs;
        }
      }
    }
  }

  private broadcastTileDelta(tx: number, ty: number, msg: ServerToClientMessage): void {
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) return;
    const subscribers = this.projector.getSubscribersForTile(tx, ty);
    for (const playerId of subscribers) {
      const runtime = this.players.get(playerId);
      if (runtime) {
        runtime.send(msg);
      }
    }
  }

  /**
   * Flushes all currently dirty chunks, players, and world_tick in a single SQLite transaction.
   */
  public flushDirty(nowMs = Date.now()): number {
    if (this.dirtyChunks.size === 0 && this.dirtyPlayers.size === 0 && !this.dirtyMeta) {
      return 0;
    }

    const chunksToSave: Array<{ cx: number; cy: number; cells: Uint32Array }> = [];
    for (const key of this.dirtyChunks) {
      const chunk = this.chunks.get(key);
      if (chunk) {
        chunksToSave.push({ cx: chunk.cx, cy: chunk.cy, cells: chunk.cells });
      }
    }

    const playersToSave: StoredPlayerRecord[] = [];
    for (const pid of this.dirtyPlayers) {
      const runtime = this.players.get(pid);
      if (runtime) {
        runtime.record.lastSeenAt = nowMs;
        playersToSave.push(runtime.record);
      }
    }

    const meta = this.dirtyMeta
      ? { world_tick: String(this.worldTick), seed: String(this.getSeed()) }
      : undefined;

    const ops = this.repo.flushDirtyBatch({
      meta,
      chunks: chunksToSave,
      players: playersToSave,
    });

    this.dirtyChunks.clear();
    this.dirtyPlayers.clear();
    this.dirtyMeta = false;
    return ops;
  }

  /**
   * Flushes any dirty idle chunks and frees memory for chunks unreferenced beyond the grace period.
   */
  public unloadIdleChunks(nowMs = Date.now(), forceAll = false): number {
    const candidates: LoadedChunkEntry[] = [];
    for (const chunk of this.chunks.values()) {
      if (this.projector.hasSubscribers(chunk.key)) continue;
      if (
        forceAll ||
        (chunk.lastUnreferencedAt !== null &&
          nowMs - chunk.lastUnreferencedAt >= CHUNK_UNLOAD_GRACE_MS)
      ) {
        candidates.push(chunk);
      }
    }

    if (candidates.length === 0) return 0;

    // Reset any in-progress wall damage cracks inside chunks being unloaded
    // so walls do not remain visually cracked forever when players return.
    const candidateKeys = new Set(candidates.map((c) => c.key));
    for (const [dmgKey, dmg] of this.wallDamage.entries()) {
      const cKey = serverChunkKey(serverChunkCoord(dmg.tx), serverChunkCoord(dmg.ty));
      if (!candidateKeys.has(cKey)) continue;
      const chunk = this.chunks.get(cKey);
      if (chunk) {
        const idx = serverLocalIndex(serverLocalCoord(dmg.tx), serverLocalCoord(dmg.ty));
        const cell = chunk.cells[idx];
        if (cell !== 0 && getWallId(cell) !== WallId.None) {
          chunk.cells[idx] = setCellDamageStage(cell, 0);
          this.dirtyChunks.add(cKey);
        }
      }
      this.wallDamage.delete(dmgKey);
    }

    const dirtyToFlush: Array<{ cx: number; cy: number; cells: Uint32Array }> = [];
    for (const c of candidates) {
      if (this.dirtyChunks.has(c.key)) {
        dirtyToFlush.push({ cx: c.cx, cy: c.cy, cells: c.cells });
      }
    }
    if (dirtyToFlush.length > 0) {
      this.repo.flushDirtyBatch({ chunks: dirtyToFlush, players: [] });
      for (const c of dirtyToFlush) {
        this.dirtyChunks.delete(serverChunkKey(c.cx, c.cy));
      }
    }

    for (const c of candidates) {
      this.chunks.delete(c.key);
    }
    return candidates.length;
  }

  /**
   * Forces a complete synchronous flush of all connected players, dirty chunks,
   * and metadata — invoked on SIGINT/SIGTERM graceful shutdown.
   */
  public flushAllSync(nowMs = Date.now()): number {
    for (const pid of this.players.keys()) {
      this.dirtyPlayers.add(pid);
    }
    this.dirtyMeta = true;
    return this.flushDirty(nowMs);
  }
}
