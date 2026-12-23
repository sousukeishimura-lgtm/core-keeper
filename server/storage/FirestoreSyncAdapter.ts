import { Firestore } from '@google-cloud/firestore';
import { SERVER_CHUNK_BYTE_LENGTH } from '../../shared/constants';
import type {
  DirtyFlushPayload,
  StoredContainerRecord,
  StoredPlayerRecord,
} from './WorldRepository';

export interface CloudChunkRecord {
  cx: number;
  cy: number;
  tilesBase64: string;
  updatedAt: number;
}

export interface CloudWorldSnapshot {
  meta: Record<string, string>;
  chunks: CloudChunkRecord[];
  containers: StoredContainerRecord[];
  players: StoredPlayerRecord[];
}

export interface FirestoreDocRefLike {
  id: string;
}

export interface FirestoreQueryDocLike {
  id: string;
  data: () => Record<string, unknown>;
}

export interface FirestoreCollectionLike {
  doc: (id: string) => FirestoreDocRefLike;
  get: () => Promise<{ docs: FirestoreQueryDocLike[] }>;
}

export interface FirestoreRootDocLike {
  collection: (name: string) => FirestoreCollectionLike;
}

export interface FirestoreWriteBatchLike {
  set: (ref: FirestoreDocRefLike, data: Record<string, unknown>, options?: { merge?: boolean }) => void;
  delete: (ref: FirestoreDocRefLike) => void;
  commit: () => Promise<unknown>;
}

export interface FirestoreClientLike {
  collection: (name: string) => { doc: (id: string) => FirestoreRootDocLike };
  batch: () => FirestoreWriteBatchLike;
}

export interface FirestoreSyncAdapterOptions {
  worldId?: string;
  enabled?: boolean;
  debounceMs?: number;
  maxBatchOps?: number;
  client?: FirestoreClientLike;
}

const DEFAULT_DEBOUNCE_MS = 1000;
const DEFAULT_MAX_BATCH_OPS = 400;

function isCredentialDisableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const msg = String((err as { message?: unknown }).message ?? '');
  const code = (err as { code?: unknown }).code;
  return (
    code === 7 || // PERMISSION_DENIED
    code === 16 || // UNAUTHENTICATED
    msg.includes('Could not load the default credentials') ||
    msg.includes('Unable to detect a Project Id') ||
    msg.includes('GOOGLE_APPLICATION_CREDENTIALS')
  );
}

/**
 * Asynchronous write-behind + startup-hydration Cloud Firestore adapter for
 * Abyssal Core's online SQLite world. Automatically disables itself cleanly
 * when `DISABLE_FIRESTORE_SYNC === 'true'` or when GCP credentials are absent.
 */
export class FirestoreSyncAdapter {
  private readonly worldId: string;
  private readonly debounceMs: number;
  private readonly maxBatchOps: number;
  private client: FirestoreClientLike | null = null;
  private enabled = false;
  private disabledLogged = false;

  private pendingMeta = new Map<string, string>();
  private pendingChunks = new Map<string, CloudChunkRecord>();
  private pendingContainers = new Map<string, StoredContainerRecord>();
  private pendingDeletedContainers = new Set<string>();
  private pendingPlayers = new Map<string, StoredPlayerRecord>();

  private debounceTimer: ReturnType<typeof setTimeout> | null = null;
  private flushChain: Promise<void> = Promise.resolve();

  constructor(options: FirestoreSyncAdapterOptions = {}) {
    this.worldId = (options.worldId || process.env.ONLINE_WORLD_ID || 'default').trim() || 'default';
    this.debounceMs = Math.max(0, options.debounceMs ?? DEFAULT_DEBOUNCE_MS);
    this.maxBatchOps = Math.max(1, Math.min(450, options.maxBatchOps ?? DEFAULT_MAX_BATCH_OPS));

    if (options.enabled === false || process.env.DISABLE_FIRESTORE_SYNC === 'true') {
      this.disable('disabled by configuration');
      return;
    }

    if (options.client) {
      this.client = options.client;
      this.enabled = true;
      return;
    }

    try {
      const db = new Firestore();
      this.client = db as unknown as FirestoreClientLike;
      this.enabled = true;
    } catch (err) {
      this.disable(`initialization failed (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  private disable(reason: string): void {
    this.enabled = false;
    this.client = null;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }
    this.pendingMeta.clear();
    this.pendingChunks.clear();
    this.pendingContainers.clear();
    this.pendingDeletedContainers.clear();
    this.pendingPlayers.clear();
    if (!this.disabledLogged) {
      this.disabledLogged = true;
      console.log(`[FirestoreSync] Sync disabled: ${reason}`);
    }
  }

  public isEnabled(): boolean {
    return this.enabled && this.client !== null;
  }

  public getWorldId(): string {
    return this.worldId;
  }

  public getPendingOpCount(): number {
    return (
      this.pendingMeta.size +
      this.pendingChunks.size +
      this.pendingContainers.size +
      this.pendingDeletedContainers.size +
      this.pendingPlayers.size
    );
  }

  private getWorldRoot(): FirestoreRootDocLike {
    if (!this.client) {
      throw new Error('Firestore client unavailable');
    }
    return this.client.collection('abyssal_worlds').doc(this.worldId);
  }

  public async loadAll(): Promise<CloudWorldSnapshot | null> {
    if (!this.isEnabled()) return null;
    try {
      const root = this.getWorldRoot();
      const [metaSnap, chunksSnap, containersSnap, playersSnap] = await Promise.all([
        root.collection('meta').get(),
        root.collection('chunks').get(),
        root.collection('containers').get(),
        root.collection('players').get(),
      ]);

      const meta: Record<string, string> = {};
      for (const doc of metaSnap.docs) {
        const d = doc.data();
        if (typeof d.value === 'string') {
          meta[doc.id] = d.value;
        }
      }

      const chunks: CloudChunkRecord[] = [];
      for (const doc of chunksSnap.docs) {
        const d = doc.data();
        if (
          typeof d.cx === 'number' &&
          Number.isInteger(d.cx) &&
          typeof d.cy === 'number' &&
          Number.isInteger(d.cy) &&
          typeof d.tilesBase64 === 'string'
        ) {
          chunks.push({
            cx: d.cx,
            cy: d.cy,
            tilesBase64: d.tilesBase64,
            updatedAt: typeof d.updatedAt === 'number' && Number.isFinite(d.updatedAt) ? d.updatedAt : Date.now(),
          });
        }
      }

      const containers: StoredContainerRecord[] = [];
      for (const doc of containersSnap.docs) {
        const d = doc.data();
        if (
          typeof d.id === 'string' &&
          typeof d.cx === 'number' &&
          typeof d.cy === 'number' &&
          typeof d.x === 'number' &&
          typeof d.y === 'number' &&
          typeof d.type === 'string' &&
          typeof d.dataJson === 'string'
        ) {
          containers.push({
            id: d.id,
            cx: d.cx,
            cy: d.cy,
            x: d.x,
            y: d.y,
            type: d.type,
            dataJson: d.dataJson,
          });
        }
      }

      const players: StoredPlayerRecord[] = [];
      for (const doc of playersSnap.docs) {
        const d = doc.data();
        if (
          typeof d.playerId === 'string' &&
          typeof d.nickname === 'string' &&
          typeof d.tokenHash === 'string' &&
          typeof d.x === 'number' &&
          typeof d.y === 'number' &&
          typeof d.hp === 'number' &&
          typeof d.inventoryJson === 'string' &&
          typeof d.lastSeenAt === 'number'
        ) {
          players.push({
            playerId: d.playerId,
            nickname: d.nickname,
            tokenHash: d.tokenHash,
            x: d.x,
            y: d.y,
            hp: d.hp,
            inventoryJson: d.inventoryJson,
            lastSeenAt: d.lastSeenAt,
          });
        }
      }

      return { meta, chunks, containers, players };
    } catch (err) {
      if (isCredentialDisableError(err)) {
        this.disable('Cloud Firestore credentials unavailable');
        return null;
      }
      console.warn('[FirestoreSync] loadAll failed:', err);
      return null;
    }
  }

  public enqueueMeta(key: string, value: string): void {
    if (!this.isEnabled()) return;
    this.pendingMeta.set(key, value);
    this.scheduleFlush();
  }

  public enqueuePlayer(player: StoredPlayerRecord): void {
    if (!this.isEnabled()) return;
    this.pendingPlayers.set(player.playerId, { ...player });
    this.scheduleFlush();
  }

  public enqueueDirtyBatch(payload: DirtyFlushPayload): void {
    if (!this.isEnabled()) return;
    let added = false;

    if (payload.meta) {
      for (const [k, v] of Object.entries(payload.meta)) {
        this.pendingMeta.set(k, v);
        added = true;
      }
    }

    const now = Date.now();
    for (const chunk of payload.chunks) {
      if (chunk.cells.byteLength !== SERVER_CHUNK_BYTE_LENGTH) continue;
      const buf = Buffer.from(chunk.cells.buffer, chunk.cells.byteOffset, chunk.cells.byteLength);
      this.pendingChunks.set(`${chunk.cx}_${chunk.cy}`, {
        cx: chunk.cx,
        cy: chunk.cy,
        tilesBase64: buf.toString('base64'),
        updatedAt: now,
      });
      added = true;
    }

    for (const player of payload.players) {
      this.pendingPlayers.set(player.playerId, { ...player });
      added = true;
    }

    if (payload.containers) {
      for (const container of payload.containers) {
        this.pendingDeletedContainers.delete(container.id);
        this.pendingContainers.set(container.id, { ...container });
        added = true;
      }
    }

    if (payload.deletedContainerIds) {
      for (const id of payload.deletedContainerIds) {
        this.pendingContainers.delete(id);
        this.pendingDeletedContainers.add(id);
        added = true;
      }
    }

    if (added) {
      this.scheduleFlush();
    }
  }

  private scheduleFlush(): void {
    if (!this.isEnabled()) return;
    if (this.debounceTimer !== null) return;
    this.debounceTimer = setTimeout(() => {
      this.debounceTimer = null;
      void this.triggerSerializedFlush();
    }, this.debounceMs);
    if (typeof (this.debounceTimer as { unref?: () => void }).unref === 'function') {
      (this.debounceTimer as { unref: () => void }).unref();
    }
  }

  private triggerSerializedFlush(): Promise<void> {
    this.flushChain = this.flushChain
      .catch(() => {})
      .then(() => this.drainPendingOnce());
    return this.flushChain;
  }

  private async drainPendingOnce(): Promise<void> {
    if (!this.isEnabled() || !this.client) return;
    if (this.getPendingOpCount() === 0) return;

    // Take current snapshot of pending maps and clear them atomically before async I/O
    const metaBatch = this.pendingMeta;
    const chunksBatch = this.pendingChunks;
    const containersBatch = this.pendingContainers;
    const deletedBatch = this.pendingDeletedContainers;
    const playersBatch = this.pendingPlayers;

    this.pendingMeta = new Map();
    this.pendingChunks = new Map();
    this.pendingContainers = new Map();
    this.pendingDeletedContainers = new Set();
    this.pendingPlayers = new Map();

    type PendingOp =
      | { kind: 'meta'; key: string; value: string }
      | { kind: 'chunk'; key: string; record: CloudChunkRecord }
      | { kind: 'container'; id: string; record: StoredContainerRecord }
      | { kind: 'delete_container'; id: string }
      | { kind: 'player'; id: string; record: StoredPlayerRecord };

    const ops: PendingOp[] = [];
    for (const [key, value] of metaBatch) {
      ops.push({ kind: 'meta', key, value });
    }
    for (const [key, record] of chunksBatch) {
      ops.push({ kind: 'chunk', key, record });
    }
    for (const [id, record] of containersBatch) {
      ops.push({ kind: 'container', id, record });
    }
    for (const id of deletedBatch) {
      ops.push({ kind: 'delete_container', id });
    }
    for (const [id, record] of playersBatch) {
      ops.push({ kind: 'player', id, record });
    }

    const root = this.getWorldRoot();
    const metaCol = root.collection('meta');
    const chunksCol = root.collection('chunks');
    const containersCol = root.collection('containers');
    const playersCol = root.collection('players');

    for (let offset = 0; offset < ops.length; offset += this.maxBatchOps) {
      const slice = ops.slice(offset, offset + this.maxBatchOps);
      const batch = this.client.batch();
      for (const op of slice) {
        if (op.kind === 'meta') {
          batch.set(metaCol.doc(op.key), { value: op.value });
        } else if (op.kind === 'chunk') {
          batch.set(chunksCol.doc(op.key), {
            cx: op.record.cx,
            cy: op.record.cy,
            tilesBase64: op.record.tilesBase64,
            updatedAt: op.record.updatedAt,
          });
        } else if (op.kind === 'container') {
          batch.set(containersCol.doc(op.id), { ...op.record });
        } else if (op.kind === 'delete_container') {
          batch.delete(containersCol.doc(op.id));
        } else {
          batch.set(playersCol.doc(op.id), { ...op.record });
        }
      }

      try {
        await batch.commit();
      } catch (err) {
        if (isCredentialDisableError(err)) {
          this.disable('Cloud Firestore write credentials unavailable');
          return;
        }
        console.warn('[FirestoreSync] Batch commit failed, requeuing remaining ops:', err);
        // Requeue this slice and all subsequent uncommitted ops without overwriting newer enqueues
        for (let i = offset; i < ops.length; i++) {
          const op = ops[i];
          if (op.kind === 'meta') {
            if (!this.pendingMeta.has(op.key)) this.pendingMeta.set(op.key, op.value);
          } else if (op.kind === 'chunk') {
            if (!this.pendingChunks.has(op.key)) this.pendingChunks.set(op.key, op.record);
          } else if (op.kind === 'container') {
            if (!this.pendingContainers.has(op.id) && !this.pendingDeletedContainers.has(op.id)) {
              this.pendingContainers.set(op.id, op.record);
            }
          } else if (op.kind === 'delete_container') {
            if (!this.pendingContainers.has(op.id)) {
              this.pendingDeletedContainers.add(op.id);
            }
          } else {
            if (!this.pendingPlayers.has(op.id)) this.pendingPlayers.set(op.id, op.record);
          }
        }
        return;
      }
    }
  }

  public async flushNow(timeoutMs = 5000): Promise<void> {
    if (!this.isEnabled()) return;
    if (this.debounceTimer !== null) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = null;
    }

    const work = (async () => {
      await this.triggerSerializedFlush();
      // If more writes arrived during the first flush, do one more drain pass
      if (this.isEnabled() && this.getPendingOpCount() > 0) {
        await this.triggerSerializedFlush();
      }
    })();

    if (timeoutMs <= 0) {
      await work;
      return;
    }

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<void>((resolve) => {
      timeoutHandle = setTimeout(resolve, timeoutMs);
      if (typeof (timeoutHandle as { unref?: () => void }).unref === 'function') {
        (timeoutHandle as { unref: () => void }).unref();
      }
    });

    try {
      await Promise.race([work, timeoutPromise]);
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
      }
    }
  }
}
