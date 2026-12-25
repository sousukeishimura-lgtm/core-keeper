import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, StatementSync } from 'node:sqlite';
import {
  DEFAULT_ONLINE_SEED,
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  SCHEMA_VERSION,
  SERVER_CHUNK_BYTE_LENGTH,
  SERVER_CHUNK_TILE_COUNT,
} from '../../shared/constants';
import { FirestoreSyncAdapter } from './FirestoreSyncAdapter';

export interface StoredPlayerRecord {
  playerId: string;
  nickname: string;
  tokenHash: string;
  x: number;
  y: number;
  hp: number;
  inventoryJson: string;
  lastSeenAt: number;
}

export interface StoredContainerRecord {
  id: string;
  cx: number;
  cy: number;
  x: number;
  y: number;
  type: string;
  dataJson: string;
}

export interface StoredWorldDropRecord {
  id: number;
  itemId: string;
  count: number;
  x: number;
  y: number;
  metaJson: string;
  createdAt: number;
}

export interface DirtyFlushPayload {
  meta?: Record<string, string>;
  chunks: Array<{ cx: number; cy: number; cells: Uint32Array }>;
  players: StoredPlayerRecord[];
  containers?: StoredContainerRecord[];
  deletedContainerIds?: string[];
}

export function hashReconnectToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function verifyTokenHashConstantTime(expectedHex: string, actualHex: string): boolean {
  if (expectedHex.length !== actualHex.length || expectedHex.length === 0) {
    return false;
  }
  const a = Buffer.from(expectedHex, 'hex');
  const b = Buffer.from(actualHex, 'hex');
  if (a.length !== b.length || a.length === 0) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

/**
 * Validates that a persisted or cloud-supplied schema_version string is a safe
 * integer between 1 and SCHEMA_VERSION (inclusive). Rejects future/corrupt schemas.
 */
export function validateSchemaVersion(rawVersion: string): number {
  const trimmed = rawVersion.trim();
  if (!/^\d+$/.test(trimmed)) {
    throw new Error(`Unsupported database schema_version: ${rawVersion} (max supported: ${SCHEMA_VERSION})`);
  }
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > SCHEMA_VERSION) {
    throw new Error(`Unsupported database schema_version: ${rawVersion} (max supported: ${SCHEMA_VERSION})`);
  }
  return parsed;
}

/**
 * Single-file SQLite repository using Node.js built-in `node:sqlite` in WAL mode.
 * Supports atomic dirty-set batch flushing, strict parameterized queries, and
 * optional write-behind Cloud Firestore persistence.
 */
export class WorldRepository {
  private readonly db: DatabaseSync;
  private readonly cloudSync: FirestoreSyncAdapter | null;
  private closed = false;

  private readonly stmtGetMeta: StatementSync;
  private readonly stmtUpsertMeta: StatementSync;
  private readonly stmtGetChunk: StatementSync;
  private readonly stmtUpsertChunk: StatementSync;
  private readonly stmtGetContainersByChunk: StatementSync;
  private readonly stmtUpsertContainer: StatementSync;
  private readonly stmtDeleteContainer: StatementSync;
  private readonly stmtGetPlayerByTokenHash: StatementSync;
  private readonly stmtGetPlayerById: StatementSync;
  private readonly stmtUpsertPlayer: StatementSync;
  private readonly stmtGetAllWorldDrops: StatementSync;
  private readonly stmtUpsertWorldDrop: StatementSync;
  private readonly stmtDeleteWorldDrop: StatementSync;

  constructor(options?: {
    dbPath?: string;
    baseDataDir?: string;
    enableCloudSync?: boolean;
    cloudSync?: FirestoreSyncAdapter | null;
  }) {
    const requestedPath = options?.dbPath;
    let resolvedDbPath: string;

    if (requestedPath === ':memory:') {
      resolvedDbPath = ':memory:';
    } else {
      const baseDir = path.resolve(options?.baseDataDir ?? path.join(process.cwd(), 'data'));
      const target = path.resolve(requestedPath ?? path.join(baseDir, 'world.sqlite'));
      if (!target.startsWith(baseDir + path.sep)) {
        throw new Error('Database path must remain confined inside the data directory');
      }
      fs.mkdirSync(path.dirname(target), { recursive: true });
      resolvedDbPath = target;
    }

    if (options?.cloudSync !== undefined) {
      this.cloudSync = options.cloudSync;
    } else if (resolvedDbPath === ':memory:' || options?.enableCloudSync === false) {
      this.cloudSync = null;
    } else {
      this.cloudSync = new FirestoreSyncAdapter();
    }

    this.db = new DatabaseSync(resolvedDbPath);
    if (resolvedDbPath !== ':memory:') {
      this.db.exec('PRAGMA journal_mode = WAL;');
      this.db.exec('PRAGMA synchronous = NORMAL;');
      this.db.exec('PRAGMA busy_timeout = 5000;');
    }

    const schemaSql = fs.readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');
    this.db.exec(schemaSql);

    this.stmtGetMeta = this.db.prepare('SELECT value FROM world_meta WHERE key = ?');
    this.stmtUpsertMeta = this.db.prepare(
      'INSERT INTO world_meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    );
    this.stmtGetChunk = this.db.prepare(
      'SELECT tiles_blob FROM chunks WHERE cx = ? AND cy = ?',
    );
    this.stmtUpsertChunk = this.db.prepare(
      'INSERT INTO chunks (cx, cy, tiles_blob, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(cx, cy) DO UPDATE SET tiles_blob = excluded.tiles_blob, updated_at = excluded.updated_at',
    );
    this.stmtGetContainersByChunk = this.db.prepare(
      'SELECT id, cx, cy, x, y, type, data_json FROM containers WHERE cx = ? AND cy = ?',
    );
    this.stmtUpsertContainer = this.db.prepare(
      'INSERT INTO containers (id, cx, cy, x, y, type, data_json) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET cx = excluded.cx, cy = excluded.cy, x = excluded.x, y = excluded.y, type = excluded.type, data_json = excluded.data_json',
    );
    this.stmtDeleteContainer = this.db.prepare('DELETE FROM containers WHERE id = ?');
    this.stmtGetPlayerByTokenHash = this.db.prepare(
      'SELECT player_id, nickname, token_hash, x, y, hp, inventory_json, last_seen_at FROM players WHERE token_hash = ?',
    );
    this.stmtGetPlayerById = this.db.prepare(
      'SELECT player_id, nickname, token_hash, x, y, hp, inventory_json, last_seen_at FROM players WHERE player_id = ?',
    );
    this.stmtUpsertPlayer = this.db.prepare(
      'INSERT INTO players (player_id, nickname, token_hash, x, y, hp, inventory_json, last_seen_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(player_id) DO UPDATE SET nickname = excluded.nickname, token_hash = excluded.token_hash, x = excluded.x, y = excluded.y, hp = excluded.hp, inventory_json = excluded.inventory_json, last_seen_at = excluded.last_seen_at',
    );
    this.stmtGetAllWorldDrops = this.db.prepare(
      'SELECT id, item_id, count, x, y, meta_json, created_at FROM world_drops ORDER BY id ASC',
    );
    this.stmtUpsertWorldDrop = this.db.prepare(
      'INSERT INTO world_drops (id, item_id, count, x, y, meta_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET item_id = excluded.item_id, count = excluded.count, x = excluded.x, y = excluded.y, meta_json = excluded.meta_json',
    );
    this.stmtDeleteWorldDrop = this.db.prepare('DELETE FROM world_drops WHERE id = ?');

    const existingSchemaVersion = this.getMeta('schema_version');
    if (existingSchemaVersion === null) {
      // Seed local schema_version directly without enqueueing a cloud write before hydrateFromCloud().
      this.stmtUpsertMeta.run('schema_version', String(SCHEMA_VERSION));
    } else {
      try {
        validateSchemaVersion(existingSchemaVersion);
      } catch (err) {
        this.closed = true;
        this.db.close();
        throw err;
      }
    }
  }

  /**
   * Restores cloud-persisted world state into the local SQLite database inside a
   * single atomic transaction. Safe no-op when Cloud Firestore sync is disabled.
   */
  public async hydrateFromCloud(): Promise<boolean> {
    if (this.closed || !this.cloudSync?.isEnabled()) {
      return false;
    }
    const snapshot = await this.cloudSync.loadAll();
    if (!snapshot) {
      return false;
    }

    const metaEntries = Object.entries(snapshot.meta);
    if (
      metaEntries.length === 0 &&
      snapshot.chunks.length === 0 &&
      snapshot.containers.length === 0 &&
      snapshot.players.length === 0
    ) {
      return false;
    }

    if (snapshot.meta.schema_version !== undefined) {
      validateSchemaVersion(snapshot.meta.schema_version);
    }

    let hydratedChunks = 0;
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const [k, v] of metaEntries) {
        this.stmtUpsertMeta.run(k, v);
      }

      for (const chunk of snapshot.chunks) {
        let decoded: Buffer;
        try {
          decoded = Buffer.from(chunk.tilesBase64, 'base64');
        } catch {
          console.warn(`[WorldRepository] Skipping invalid base64 chunk (${chunk.cx}, ${chunk.cy})`);
          continue;
        }
        if (decoded.byteLength !== SERVER_CHUNK_BYTE_LENGTH) {
          console.warn(
            `[WorldRepository] Skipping malformed cloud chunk (${chunk.cx}, ${chunk.cy}): expected ${SERVER_CHUNK_BYTE_LENGTH} bytes, got ${decoded.byteLength}`,
          );
          continue;
        }
        const blob = new Uint8Array(decoded.buffer, decoded.byteOffset, decoded.byteLength);
        this.stmtUpsertChunk.run(chunk.cx, chunk.cy, blob, chunk.updatedAt);
        hydratedChunks++;
      }

      for (const c of snapshot.containers) {
        this.stmtUpsertContainer.run(c.id, c.cx, c.cy, c.x, c.y, c.type, c.dataJson);
      }

      for (const p of snapshot.players) {
        this.stmtUpsertPlayer.run(
          p.playerId,
          p.nickname,
          p.tokenHash,
          p.x,
          p.y,
          Math.round(p.hp),
          p.inventoryJson,
          p.lastSeenAt,
        );
      }

      this.db.exec('COMMIT;');
      console.log(
        `[WorldRepository] Hydrated from Cloud Firestore: ${metaEntries.length} meta, ${hydratedChunks} chunks, ${snapshot.containers.length} containers, ${snapshot.players.length} players`,
      );
      return true;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore secondary rollback error
      }
      throw err;
    }
  }

  public async flushCloudPending(timeoutMs = 5000): Promise<void> {
    if (!this.cloudSync?.isEnabled()) return;
    await this.cloudSync.flushNow(timeoutMs);
  }

  public getJournalMode(): string {
    const row = this.db.prepare('PRAGMA journal_mode').get() as
      | { journal_mode?: string }
      | undefined;
    return String(row?.journal_mode ?? '').toLowerCase();
  }

  public getMeta(key: string): string | null {
    const row = this.stmtGetMeta.get(key) as { value?: string } | undefined;
    return typeof row?.value === 'string' ? row.value : null;
  }

  public setMeta(key: string, value: string): void {
    this.stmtUpsertMeta.run(key, value);
    this.cloudSync?.enqueueMeta(key, value);
  }

  public getOrInitSeed(defaultSeed = DEFAULT_ONLINE_SEED): number {
    const existing = this.getMeta('seed');
    if (existing !== null) {
      const parsed = Number(existing);
      if (Number.isInteger(parsed) && parsed > 0) {
        return parsed;
      }
    }
    this.setMeta('seed', String(defaultSeed));
    return defaultSeed;
  }

  public getWorldTick(): number {
    const raw = this.getMeta('world_tick');
    const parsed = raw !== null ? Number(raw) : 0;
    return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : 0;
  }

  public loadChunk(cx: number, cy: number): Uint32Array | null {
    const row = this.stmtGetChunk.get(cx, cy) as { tiles_blob?: Uint8Array } | undefined;
    if (!row?.tiles_blob) return null;
    const bytes = row.tiles_blob;
    if (bytes.byteLength !== SERVER_CHUNK_BYTE_LENGTH) {
      return null;
    }
    const copy = new Uint8Array(SERVER_CHUNK_BYTE_LENGTH);
    copy.set(bytes);
    return new Uint32Array(copy.buffer, 0, SERVER_CHUNK_TILE_COUNT);
  }

  public loadContainersInChunk(cx: number, cy: number): StoredContainerRecord[] {
    const rows = this.stmtGetContainersByChunk.all(cx, cy) as Array<{
      id: string;
      cx: number;
      cy: number;
      x: number;
      y: number;
      type: string;
      data_json: string;
    }>;
    return rows.map((r) => ({
      id: r.id,
      cx: r.cx,
      cy: r.cy,
      x: r.x,
      y: r.y,
      type: r.type,
      dataJson: r.data_json,
    }));
  }

  public getPlayerByToken(rawToken: string): StoredPlayerRecord | null {
    if (typeof rawToken !== 'string' || rawToken.length < 16 || rawToken.length > 256) {
      return null;
    }
    const hashed = hashReconnectToken(rawToken);
    const row = this.stmtGetPlayerByTokenHash.get(hashed) as
      | {
          player_id: string;
          nickname: string;
          token_hash: string;
          x: number;
          y: number;
          hp: number;
          inventory_json: string;
          last_seen_at: number;
        }
      | undefined;
    if (!row) return null;
    if (!verifyTokenHashConstantTime(row.token_hash, hashed)) {
      return null;
    }
    return {
      playerId: row.player_id,
      nickname: row.nickname,
      tokenHash: row.token_hash,
      x: row.x,
      y: row.y,
      hp: row.hp,
      inventoryJson: row.inventory_json,
      lastSeenAt: row.last_seen_at,
    };
  }

  public getPlayerById(playerId: string): StoredPlayerRecord | null {
    const row = this.stmtGetPlayerById.get(playerId) as
      | {
          player_id: string;
          nickname: string;
          token_hash: string;
          x: number;
          y: number;
          hp: number;
          inventory_json: string;
          last_seen_at: number;
        }
      | undefined;
    if (!row) return null;
    return {
      playerId: row.player_id,
      nickname: row.nickname,
      tokenHash: row.token_hash,
      x: row.x,
      y: row.y,
      hp: row.hp,
      inventoryJson: row.inventory_json,
      lastSeenAt: row.last_seen_at,
    };
  }

  public createPlayer(
    nickname: string,
    spawnX = DEFAULT_SPAWN_X,
    spawnY = DEFAULT_SPAWN_Y,
  ): { player: StoredPlayerRecord; rawToken: string } {
    const playerId = crypto.randomUUID();
    const rawToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = hashReconnectToken(rawToken);
    const now = Date.now();
    const record: StoredPlayerRecord = {
      playerId,
      nickname,
      tokenHash,
      x: spawnX,
      y: spawnY,
      hp: 100,
      inventoryJson: '{}',
      lastSeenAt: now,
    };
    this.savePlayerImmediate(record);
    return { player: record, rawToken };
  }

  public savePlayerImmediate(player: StoredPlayerRecord): void {
    if (this.closed) return;
    this.stmtUpsertPlayer.run(
      player.playerId,
      player.nickname,
      player.tokenHash,
      player.x,
      player.y,
      Math.round(player.hp),
      player.inventoryJson,
      player.lastSeenAt,
    );
    this.cloudSync?.enqueuePlayer(player);
  }

  public loadWorldDrops(): StoredWorldDropRecord[] {
    if (this.closed) return [];
    const rows = this.stmtGetAllWorldDrops.all() as Array<{
      id: number;
      item_id: string;
      count: number;
      x: number;
      y: number;
      meta_json: string;
      created_at: number;
    }>;
    return rows.map((r) => ({
      id: r.id,
      itemId: r.item_id,
      count: r.count,
      x: r.x,
      y: r.y,
      metaJson: r.meta_json,
      createdAt: r.created_at,
    }));
  }

  public upsertWorldDrop(drop: StoredWorldDropRecord): void {
    if (this.closed) return;
    this.stmtUpsertWorldDrop.run(
      drop.id,
      drop.itemId,
      drop.count,
      drop.x,
      drop.y,
      drop.metaJson,
      drop.createdAt,
    );
  }

  public deleteWorldDrop(id: number): void {
    if (this.closed) return;
    this.stmtDeleteWorldDrop.run(id);
  }

  /**
   * Atomically flushes dirty chunks, players, containers, and world_meta
   * inside a single SQLite transaction. Skips opening a transaction if empty.
   */
  public flushDirtyBatch(payload: DirtyFlushPayload): number {
    if (this.closed) return 0;
    const metaEntries = payload.meta ? Object.entries(payload.meta) : [];
    const containers = payload.containers ?? [];
    const deletedContainerIds = payload.deletedContainerIds ?? [];
    const totalOps =
      metaEntries.length +
      payload.chunks.length +
      payload.players.length +
      containers.length +
      deletedContainerIds.length;
    if (totalOps === 0) return 0;

    const now = Date.now();
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      for (const [k, v] of metaEntries) {
        this.stmtUpsertMeta.run(k, v);
      }
      for (const chunk of payload.chunks) {
        const blob = new Uint8Array(
          chunk.cells.buffer,
          chunk.cells.byteOffset,
          chunk.cells.byteLength,
        );
        this.stmtUpsertChunk.run(chunk.cx, chunk.cy, blob, now);
      }
      for (const p of payload.players) {
        this.stmtUpsertPlayer.run(
          p.playerId,
          p.nickname,
          p.tokenHash,
          p.x,
          p.y,
          Math.round(p.hp),
          p.inventoryJson,
          p.lastSeenAt,
        );
      }
      for (const c of containers) {
        this.stmtUpsertContainer.run(c.id, c.cx, c.cy, c.x, c.y, c.type, c.dataJson);
      }
      for (const id of deletedContainerIds) {
        this.stmtDeleteContainer.run(id);
      }
      this.db.exec('COMMIT;');
      this.cloudSync?.enqueueDirtyBatch(payload);
      return totalOps;
    } catch (err) {
      try {
        this.db.exec('ROLLBACK;');
      } catch {
        // Ignore secondary rollback error
      }
      throw err;
    }
  }

  public close(): void {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
