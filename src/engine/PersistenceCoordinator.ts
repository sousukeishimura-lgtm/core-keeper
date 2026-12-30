import { parseImportedSaveFile, serializeSaveBundleToGzip } from '../storage/ExportImport';
import { LocalSettings, SaveManager } from '../storage/SaveManager';
import { SavedWorldMeta } from '../types/save';
import { ChunkData, chunkKey } from '../types/world';
import { WorkerRequest, WorkerResponse } from '../workers/workerProtocol';

export const EXPLORED_BIT_MASK = 1 << 28;

export interface SaveManagerLike {
  requestPersistentStorage: () => Promise<{ persisted: boolean; usedKb: number }>;
  getStorageUsageKb: () => Promise<number>;
  loadSettings: () => LocalSettings;
  saveSettings: (settings: LocalSettings) => void;
  saveWorldMeta: (meta: SavedWorldMeta) => Promise<boolean>;
  loadWorldMeta: (worldId?: string) => Promise<SavedWorldMeta | null>;
  saveChunkFallback: (worldId: string, cx: number, cy: number, cells: Uint32Array) => Promise<boolean>;
  loadChunkFallback: (worldId: string, cx: number, cy: number) => Promise<Uint32Array | null>;
  listAllFallbackChunks: (
    worldId: string,
  ) => Promise<{ cx: number; cy: number; buffer: ArrayBuffer }[]>;
  clearWorld: (worldId?: string) => Promise<void>;
}

export interface WorkerPersistenceBridge {
  isOpfsWorkerReady: () => boolean;
  hasWorker: () => boolean;
  nextRequestId: () => number;
  getWorldEpoch?: () => number;
  postWorker: (req: WorkerRequest, transfer?: Transferable[]) => void;
  sendWorkerRequest: (
    req: WorkerRequest & { requestId: number },
    transfer?: Transferable[],
    timeoutMs?: number,
  ) => Promise<WorkerResponse | null>;
}

export interface SaveSnapshotResult {
  metaSaved: boolean;
  chunkSaveFailures: number;
  storageUsedKb: number;
}

/**
 * Coordinates world metadata & chunk persistence across SaveManager (IndexedDB)
 * and the world Web Worker (OPFS), including gzip export/import merging and
 * in-flight deduplication for asynchronous chunk fallback loads.
 */
interface InFlightOpfsSave {
  worldId: string;
  cx: number;
  cy: number;
  cells: Uint32Array;
  chunk?: ChunkData;
  timer: ReturnType<typeof setTimeout>;
  saveSeq: number;
}

const OPFS_SAVE_TIMEOUT_MS = 15_000;

export class PersistenceCoordinator {
  private readonly saveManager: SaveManagerLike;
  private readonly inFlightChunkFallbacks = new Map<string, Promise<Uint32Array | null>>();
  private readonly inFlightPersistedLoads = new Map<string, Promise<Uint32Array | null>>();
  private readonly inFlightOpfsSaves = new Map<string, InFlightOpfsSave>();
  private opfsSaveSeq = 0;

  constructor(saveManager: SaveManagerLike = new SaveManager()) {
    this.saveManager = saveManager;
  }

  public requestPersistentStorage(): Promise<{ persisted: boolean; usedKb: number }> {
    return this.saveManager.requestPersistentStorage();
  }

  public getStorageUsageKb(): Promise<number> {
    return this.saveManager.getStorageUsageKb();
  }

  public loadSettings(): LocalSettings {
    return this.saveManager.loadSettings();
  }

  public saveSettings(settings: LocalSettings): void {
    this.saveManager.saveSettings(settings);
  }

  public loadWorldMeta(worldId: string): Promise<SavedWorldMeta | null> {
    return this.saveManager.loadWorldMeta(worldId);
  }

  public saveWorldMeta(meta: SavedWorldMeta): Promise<boolean> {
    return this.saveManager.saveWorldMeta(meta);
  }

  public clearWorld(worldId: string): Promise<void> {
    const prefix = `${worldId}:`;
    for (const [k, entry] of this.inFlightOpfsSaves.entries()) {
      if (k.startsWith(prefix)) {
        clearTimeout(entry.timer);
        this.inFlightOpfsSaves.delete(k);
      }
    }
    for (const k of Array.from(this.inFlightChunkFallbacks.keys())) {
      if (k.startsWith(prefix)) {
        this.inFlightChunkFallbacks.delete(k);
      }
    }
    for (const k of Array.from(this.inFlightPersistedLoads.keys())) {
      if (k.includes(`:${worldId}:`) || k.startsWith(prefix)) {
        this.inFlightPersistedLoads.delete(k);
      }
    }
    return this.saveManager.clearWorld(worldId);
  }

  public saveChunkFallback(
    worldId: string,
    cx: number,
    cy: number,
    cells: Uint32Array,
  ): Promise<boolean> {
    return this.saveManager.saveChunkFallback(worldId, cx, cy, cells);
  }

  /**
   * Deduplicates concurrent IndexedDB fallback loads for the same chunk coordinate
   * and guarantees in-flight entry cleanup in `finally`.
   */
  public loadChunkFallback(worldId: string, cx: number, cy: number): Promise<Uint32Array | null> {
    const key = `${worldId}:${cx},${cy}`;
    const existing = this.inFlightChunkFallbacks.get(key);
    if (existing) {
      return existing;
    }
    const promise = this.saveManager.loadChunkFallback(worldId, cx, cy).finally(() => {
      if (this.inFlightChunkFallbacks.get(key) === promise) {
        this.inFlightChunkFallbacks.delete(key);
      }
    });
    this.inFlightChunkFallbacks.set(key, promise);
    return promise;
  }

  /**
   * Queries OPFS via the world Web Worker first when available; only falls back to
   * IndexedDB when the worker reports `fromStorage === false`, times out, or errors.
   * Deduplicates concurrent calls per chunk key and world epoch.
   */
  public loadPersistedChunk(
    worldId: string,
    cx: number,
    cy: number,
    bridge: WorkerPersistenceBridge,
    timeoutMs = 2500,
  ): Promise<Uint32Array | null> {
    const worldEpoch = bridge.getWorldEpoch?.();
    const epochPrefix = typeof worldEpoch === 'number' ? `${worldEpoch}:` : '';
    const key = `${epochPrefix}${worldId}:${cx},${cy}`;
    const existing = this.inFlightPersistedLoads.get(key);
    if (existing) {
      return existing;
    }
    const promise = (async (): Promise<Uint32Array | null> => {
      if (bridge.isOpfsWorkerReady()) {
        try {
          const res = await bridge.sendWorkerRequest(
            {
              type: 'LOAD_OR_GENERATE_CHUNK',
              requestId: bridge.nextRequestId(),
              cx,
              cy,
              ...(typeof worldEpoch === 'number' ? { worldEpoch } : {}),
            },
            undefined,
            timeoutMs,
          );
          if (
            res &&
            res.type === 'CHUNK_DATA' &&
            res.fromStorage &&
            (worldEpoch === undefined || res.worldEpoch === undefined || res.worldEpoch === worldEpoch)
          ) {
            return new Uint32Array(res.buffer);
          }
        } catch {
          // Fall through to IndexedDB fallback
        }
      }
      return this.loadChunkFallback(worldId, cx, cy);
    })().finally(() => {
      if (this.inFlightPersistedLoads.get(key) === promise) {
        this.inFlightPersistedLoads.delete(key);
      }
    });
    this.inFlightPersistedLoads.set(key, promise);
    return promise;
  }

  public getInFlightFallbackCount(): number {
    return this.inFlightChunkFallbacks.size;
  }

  public getInFlightOpfsSaveCount(): number {
    return this.inFlightOpfsSaves.size;
  }

  public static isWorkerMessageCurrent(
    msgEpoch: number | undefined,
    currentEpoch: number,
    playMode: 'local' | 'online',
  ): boolean {
    if (playMode !== 'local') return false;
    if (msgEpoch !== undefined && msgEpoch !== currentEpoch) return false;
    return true;
  }

  public dispose(): void {
    for (const entry of this.inFlightOpfsSaves.values()) {
      clearTimeout(entry.timer);
    }
    this.inFlightOpfsSaves.clear();
    this.inFlightChunkFallbacks.clear();
    this.inFlightPersistedLoads.clear();
  }

  /**
   * Rescues all pending in-flight OPFS saves (e.g., when the Web Worker crashes or terminates)
   * into IndexedDB fallback storage, restoring `dirtySave = true` if fallback also fails.
   */
  public async handleOpfsWorkerError(worldId?: string): Promise<void> {
    const entries: Array<[string, InFlightOpfsSave]> = [];
    for (const [k, entry] of this.inFlightOpfsSaves.entries()) {
      if (!worldId || entry.worldId === worldId) {
        clearTimeout(entry.timer);
        this.inFlightOpfsSaves.delete(k);
        entries.push([k, entry]);
      }
    }
    await Promise.all(
      entries.map(async ([, entry]) => {
        const payload =
          entry.chunk && !entry.chunk.awaitingPersistedLoad
            ? entry.chunk.cells.slice()
            : entry.cells;
        const ok = await this.saveManager.saveChunkFallback(
          entry.worldId,
          entry.cx,
          entry.cy,
          payload,
        );
        if (entry.chunk && !entry.chunk.awaitingPersistedLoad) {
          entry.chunk.dirtySave = !ok;
        }
      }),
    );
  }

  /**
   * Handles worker `CHUNK_SAVED` acknowledgement.
   * If OPFS write succeeded, drops the rescue buffer.
   * If OPFS write failed (`persistedToOpfs === false`), rescues the chunk into
   * IndexedDB even if the chunk was already unloaded from memory.
   * If both OPFS and IndexedDB fail, restores `activeChunk.dirtySave = true`.
   */
  public async handleOpfsChunkSaved(
    worldId: string,
    cx: number,
    cy: number,
    persistedToOpfs: boolean,
    activeChunk?: ChunkData,
    saveSeq?: number,
  ): Promise<boolean> {
    const key = `${worldId}:${chunkKey(cx, cy)}`;
    const entry = this.inFlightOpfsSaves.get(key);
    if (saveSeq !== undefined && entry && entry.saveSeq !== saveSeq) {
      return true;
    }
    if (entry) {
      clearTimeout(entry.timer);
      this.inFlightOpfsSaves.delete(key);
    }

    if (persistedToOpfs) {
      return true;
    }

    const targetChunk = activeChunk ?? entry?.chunk;
    const payload =
      targetChunk && !targetChunk.awaitingPersistedLoad
        ? targetChunk.cells.slice()
        : entry?.cells;
    if (!payload) {
      if (targetChunk && !targetChunk.awaitingPersistedLoad) {
        targetChunk.dirtySave = true;
      }
      return false;
    }

    const ok = await this.saveManager.saveChunkFallback(worldId, cx, cy, payload);
    if (targetChunk && !targetChunk.awaitingPersistedLoad) {
      targetChunk.dirtySave = !ok;
    }
    return ok;
  }

  /**
   * Safely merges asynchronously restored chunk cells into an active in-memory chunk:
   * - If provisional terrain edits were tracked in `pendingEditIndices`, restores all
   *   unmodified cells from `savedCells` (OR-ing explored bits) while preserving only
   *   the locally edited cell indices, and keeps `dirtySave = true`.
   * - If `dirtyTerrain` is set without `pendingEditIndices`, skips overwrite to protect
   *   post-load local terrain changes.
   * - Always preserves current exploration bits via bitwise OR and marks the chunk for mesh rebuild.
   */
  public static mergeFallbackChunkIntoActive(
    current: ChunkData,
    savedCells: Uint32Array,
  ): boolean {
    const pendingEdits = current.pendingEditIndices;
    const hasTrackedPendingEdits = Boolean(pendingEdits && pendingEdits.size > 0);
    if (current.dirtyTerrain && !hasTrackedPendingEdits) {
      current.awaitingPersistedLoad = false;
      current.pendingEditIndices = undefined;
      return false;
    }
    const merged = savedCells.slice();
    const len = Math.min(merged.length, current.cells.length);
    for (let i = 0; i < len; i++) {
      if (hasTrackedPendingEdits && pendingEdits!.has(i)) {
        merged[i] = current.cells[i];
      } else {
        merged[i] = (merged[i] | (current.cells[i] & EXPLORED_BIT_MASK)) >>> 0;
      }
    }
    current.cells = merged;
    current.dirtyMesh = true;
    current.dirtySectorMask = 0xffff;
    current.awaitingPersistedLoad = false;
    current.pendingEditIndices = undefined;
    if (hasTrackedPendingEdits) {
      current.dirtySave = true;
    }
    return true;
  }

  public saveSingleChunk(
    worldId: string,
    chunk: ChunkData,
    bridge: WorkerPersistenceBridge,
  ): Promise<boolean> {
    // [H-1] Never overwrite persisted buildings with provisionally generated terrain
    if (chunk.awaitingPersistedLoad) {
      return Promise.resolve(true);
    }

    if (bridge.isOpfsWorkerReady()) {
      const key = `${worldId}:${chunk.key}`;
      const existing = this.inFlightOpfsSaves.get(key);
      if (existing) {
        clearTimeout(existing.timer);
      }
      const saveSeq = ++this.opfsSaveSeq;
      const rescueCopy = chunk.cells.slice();
      const workerCopy = chunk.cells.slice();
      const timer = setTimeout(() => {
        const timedOut = this.inFlightOpfsSaves.get(key);
        if (!timedOut || timedOut.timer !== timer) return;
        this.inFlightOpfsSaves.delete(key);
        const payload =
          timedOut.chunk && !timedOut.chunk.awaitingPersistedLoad
            ? timedOut.chunk.cells.slice()
            : timedOut.cells;
        void this.saveManager
          .saveChunkFallback(worldId, timedOut.cx, timedOut.cy, payload)
          .then((ok) => {
            if (!ok && timedOut.chunk && !timedOut.chunk.awaitingPersistedLoad) {
              timedOut.chunk.dirtySave = true;
            }
          });
      }, OPFS_SAVE_TIMEOUT_MS);
      const timerCandidate: unknown = timer;
      if (
        typeof timerCandidate === 'object' &&
        timerCandidate !== null &&
        'unref' in timerCandidate &&
        typeof timerCandidate.unref === 'function'
      ) {
        timerCandidate.unref();
      }
      this.inFlightOpfsSaves.set(key, {
        worldId,
        cx: chunk.cx,
        cy: chunk.cy,
        cells: rescueCopy,
        chunk,
        timer,
        saveSeq,
      });
      const worldEpoch = bridge.getWorldEpoch?.();
      bridge.postWorker(
        {
          type: 'SAVE_CHUNK',
          cx: chunk.cx,
          cy: chunk.cy,
          buffer: workerCopy.buffer as ArrayBuffer,
          saveSeq,
          ...(typeof worldEpoch === 'number' ? { worldEpoch } : {}),
        },
        [workerCopy.buffer as ArrayBuffer],
      );
      chunk.dirtySave = false;
      return Promise.resolve(true);
    }
    const idbCopy = chunk.cells.slice();
    return this.saveManager.saveChunkFallback(worldId, chunk.cx, chunk.cy, idbCopy).then((ok) => {
      chunk.dirtySave = !ok;
      return ok;
    });
  }

  public async saveSnapshot(
    worldId: string,
    meta: SavedWorldMeta,
    chunks: Iterable<ChunkData>,
    bridge: WorkerPersistenceBridge,
  ): Promise<SaveSnapshotResult> {
    // [H-2] Dispatch dirty chunk writes BEFORE awaiting saveWorldMeta so pagehide flushes
    // deliver worker SAVE_CHUNK messages immediately instead of stalling behind IDB meta I/O.
    const chunkPromises: Promise<boolean>[] = [];
    for (const chunk of chunks) {
      if (!chunk.dirtySave || chunk.awaitingPersistedLoad) continue;
      chunkPromises.push(this.saveSingleChunk(worldId, chunk, bridge));
    }

    const metaSaved = await this.saveManager.saveWorldMeta(meta);
    const chunkResults = await Promise.all(chunkPromises);
    let chunkSaveFailures = 0;
    for (const saved of chunkResults) {
      if (!saved) {
        chunkSaveFailures++;
      }
    }

    const storageUsedKb = await this.saveManager.getStorageUsageKb();
    return { metaSaved, chunkSaveFailures, storageUsedKb };
  }

  /**
   * Builds a complete `.abyssal.gzip` bundle by merging OPFS worker chunks,
   * IndexedDB fallback chunks, and freshest in-memory chunks (highest priority).
   */
  public async exportGzipBundle(
    worldId: string,
    seed: number,
    inMemoryChunks: Iterable<ChunkData>,
    bridge: WorkerPersistenceBridge,
  ): Promise<{ blob: Blob; filename: string } | null> {
    const meta = await this.saveManager.loadWorldMeta(worldId);
    if (!meta) return null;

    const merged = new Map<string, { cx: number; cy: number; buffer: ArrayBuffer }>();

    if (bridge.isOpfsWorkerReady()) {
      try {
        const res = await bridge.sendWorkerRequest(
          { type: 'EXPORT_ALL_CHUNKS', requestId: bridge.nextRequestId() },
          undefined,
          8000,
        );
        if (res && res.type === 'ALL_CHUNKS_EXPORTED') {
          for (const c of res.chunks) {
            merged.set(chunkKey(c.cx, c.cy), c);
          }
        }
      } catch {
        // Fall through to IDB + in-memory chunks
      }
    }

    const storedChunks = await this.saveManager.listAllFallbackChunks(worldId);
    for (const c of storedChunks) {
      const k = chunkKey(c.cx, c.cy);
      if (!merged.has(k)) {
        merged.set(k, c);
      }
    }

    for (const c of inMemoryChunks) {
      if (c.awaitingPersistedLoad) continue;
      merged.set(c.key, {
        cx: c.cx,
        cy: c.cy,
        buffer: c.cells.slice().buffer as ArrayBuffer,
      });
    }

    const blob = await serializeSaveBundleToGzip(meta, Array.from(merged.values()));
    return { blob, filename: `abyssal-core-${seed}.abyssal.gzip` };
  }

  public parseImportFile(
    file: File,
  ): Promise<{ meta: SavedWorldMeta; chunks: { cx: number; cy: number; buffer: ArrayBuffer }[] }> {
    return parseImportedSaveFile(file);
  }

  public async replaceWorldSafely(
    worldId: string,
    meta: SavedWorldMeta,
    chunks: { cx: number; cy: number; buffer: ArrayBuffer }[],
    _bridge: WorkerPersistenceBridge,
  ): Promise<{ ok: boolean; error?: string }> {
    const prevMeta = await this.saveManager.loadWorldMeta(worldId);
    const prevChunks = await this.saveManager.listAllFallbackChunks(worldId);

    const rollback = async (): Promise<{ ok: boolean; error: string }> => {
      await this.clearWorld(worldId);
      if (prevMeta) {
        await this.saveManager.saveWorldMeta(prevMeta);
      }
      for (const prev of prevChunks) {
        await this.saveManager.saveChunkFallback(
          worldId,
          prev.cx,
          prev.cy,
          new Uint32Array(prev.buffer.slice(0)),
        );
      }
      return {
        ok: false,
        error: 'ストレージ容量不足などによりセーブデータの保存に失敗しました（既存のワールドを維持しました）',
      };
    };

    await this.clearWorld(worldId);
    const metaOk = await this.saveManager.saveWorldMeta(meta);
    if (!metaOk) {
      return rollback();
    }

    for (const entry of chunks) {
      const cells = new Uint32Array(entry.buffer.slice(0));
      const chunkOk = await this.saveManager.saveChunkFallback(worldId, entry.cx, entry.cy, cells);
      if (!chunkOk) {
        return rollback();
      }
    }

    return { ok: true };
  }

  public async persistImportedChunks(
    worldId: string,
    chunks: { cx: number; cy: number; buffer: ArrayBuffer }[],
    bridge: WorkerPersistenceBridge,
    onInstallChunk: (cx: number, cy: number, cells: Uint32Array) => void,
  ): Promise<void> {
    const workerImportChunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
    const workerTransfers: Transferable[] = [];
    for (const entry of chunks) {
      const cells = new Uint32Array(entry.buffer);
      await this.saveManager.saveChunkFallback(worldId, entry.cx, entry.cy, cells.slice());
      const workerBuf = cells.slice().buffer as ArrayBuffer;
      workerImportChunks.push({ cx: entry.cx, cy: entry.cy, buffer: workerBuf });
      workerTransfers.push(workerBuf);
      onInstallChunk(entry.cx, entry.cy, cells);
    }

    if (bridge.hasWorker() && workerImportChunks.length > 0) {
      try {
        await bridge.sendWorkerRequest(
          {
            type: 'IMPORT_CHUNKS',
            requestId: bridge.nextRequestId(),
            chunks: workerImportChunks,
          },
          workerTransfers,
        );
      } catch {
        // IndexedDB fallback already persisted every imported chunk
      }
    }
  }
}
