import { DEFAULT_WORLD_CONFIG, generateChunkCells } from '../simulation/WorldGenerator';
import { CHUNK_TILE_COUNT, WorldConfig } from '../types/world';
import { WorkerRequest, WorkerResponse } from './workerProtocol';

export const CHUNK_BYTE_LENGTH = CHUNK_TILE_COUNT * 4;

export interface OpfsSyncAccessHandleLike {
  getSize: () => number;
  read: (buf: ArrayBufferView, opts?: { at?: number }) => number;
  truncate: (size: number) => void;
  write: (buf: ArrayBufferView, opts?: { at?: number }) => number;
  flush: () => void;
  close: () => void;
}

export interface OpfsWritableLike {
  write: (data: BufferSource) => Promise<void>;
  close: () => Promise<void>;
  abort?: (reason?: unknown) => Promise<void>;
}

export interface OpfsFileHandleLike {
  kind?: 'file';
  createSyncAccessHandle?: () => Promise<OpfsSyncAccessHandleLike>;
  createWritable?: () => Promise<OpfsWritableLike>;
  getFile: () => Promise<{ size: number; arrayBuffer: () => Promise<ArrayBuffer> }>;
}

export interface OpfsDirectoryHandleLike extends AsyncIterable<[string, { kind: string }]> {
  getDirectoryHandle: (name: string, opts?: { create?: boolean }) => Promise<OpfsDirectoryHandleLike>;
  getFileHandle: (name: string, opts?: { create?: boolean }) => Promise<OpfsFileHandleLike>;
  removeEntry: (name: string) => Promise<void>;
}

export interface WorldWorkerDeps {
  getRootDirectory: () => Promise<OpfsDirectoryHandleLike | null>;
  postResponse: (res: WorkerResponse, transfer?: Transferable[]) => void;
  now?: () => number;
}

export function chunkFilename(cx: number, cy: number): string {
  return `chunk_${cx}_${cy}.bin`;
}

/**
 * Serialized, OPFS-safe world worker runtime.
 * - All requests run strictly in FIFO order via opQueue so createSyncAccessHandle() never collides.
 * - memoryChunks is strictly a fallback cache when OPFS is unavailable or a write fails:
 *   successful OPFS writes evict the memoryChunks entry so RAM does not grow unboundedly.
 * - readChunk and exportAllChunks share the same priority: fallback memoryChunks first, then OPFS.
 */
export class WorldWorkerRuntime {
  private currentWorldId = 'default';
  private currentConfig: WorldConfig = { ...DEFAULT_WORLD_CONFIG };
  private opfsDir: OpfsDirectoryHandleLike | null = null;
  private opfsAvailable = false;
  private readonly memoryChunks = new Map<string, Uint8Array>();
  private opQueue: Promise<void> = Promise.resolve();
  private readonly deps: WorldWorkerDeps;

  constructor(deps: WorldWorkerDeps) {
    this.deps = deps;
  }

  public getFallbackCacheSize(): number {
    return this.memoryChunks.size;
  }

  public enqueue(msg: WorkerRequest): Promise<void> {
    const task = this.opQueue.then(() => this.processMessage(msg));
    // Keep the queue alive even if an unexpected error occurs
    this.opQueue = task.catch(() => {});
    return task;
  }

  private async initOpfs(worldId: string): Promise<boolean> {
    try {
      const root = await this.deps.getRootDirectory();
      if (!root) {
        this.opfsDir = null;
        return false;
      }
      const worldsDir = await root.getDirectoryHandle('abyssal_worlds', { create: true });
      this.opfsDir = await worldsDir.getDirectoryHandle(worldId, { create: true });
      return true;
    } catch {
      this.opfsDir = null;
      return false;
    }
  }

  private async readChunk(cx: number, cy: number): Promise<Uint32Array | null> {
    const fileName = chunkFilename(cx, cy);
    // Fallback memoryChunks holds only entries that could not be persisted to OPFS,
    // so if present it is guaranteed fresher than any stale OPFS copy.
    const mem = this.memoryChunks.get(fileName);
    if (mem && mem.byteLength === CHUNK_BYTE_LENGTH) {
      return new Uint32Array(mem.slice().buffer);
    }

    if (this.opfsDir) {
      try {
        const fileHandle = await this.opfsDir.getFileHandle(fileName);
        if (typeof fileHandle.createSyncAccessHandle === 'function') {
          const access = await fileHandle.createSyncAccessHandle();
          try {
            if (access.getSize() === CHUNK_BYTE_LENGTH) {
              const bytes = new Uint8Array(CHUNK_BYTE_LENGTH);
              access.read(bytes, { at: 0 });
              return new Uint32Array(bytes.buffer);
            }
          } finally {
            access.close();
          }
        } else {
          const file = await fileHandle.getFile();
          if (file.size === CHUNK_BYTE_LENGTH) {
            const ab = await file.arrayBuffer();
            return new Uint32Array(ab);
          }
        }
      } catch {
        // File does not exist yet or unreadable
      }
    }
    return null;
  }

  private async writeChunk(cx: number, cy: number, buffer: ArrayBuffer): Promise<boolean> {
    const fileName = chunkFilename(cx, cy);
    if (this.opfsDir) {
      try {
        const fileHandle = await this.opfsDir.getFileHandle(fileName, { create: true });
        if (typeof fileHandle.createSyncAccessHandle === 'function') {
          const access = await fileHandle.createSyncAccessHandle();
          try {
            access.truncate(CHUNK_BYTE_LENGTH);
            access.write(new Uint8Array(buffer), { at: 0 });
            access.flush();
          } catch (writeErr) {
            try {
              access.truncate(0);
            } catch {
              // Ignore cleanup truncate error
            }
            throw writeErr;
          } finally {
            access.close();
          }
          this.memoryChunks.delete(fileName);
          return true;
        }
        if (typeof fileHandle.createWritable === 'function') {
          const writable = await fileHandle.createWritable();
          try {
            await writable.write(buffer);
            await writable.close();
          } catch (writeErr) {
            await writable.abort?.().catch(() => {});
            throw writeErr;
          }
          this.memoryChunks.delete(fileName);
          return true;
        }
      } catch {
        // Degrade to fallback in-memory cache when OPFS write fails
      }
      try {
        await this.opfsDir.removeEntry(fileName);
      } catch {
        // Ignore stale/corrupted OPFS file removal failure
      }
    }
    this.memoryChunks.set(fileName, new Uint8Array(buffer.slice(0)));
    return false;
  }

  private async exportAllChunks(): Promise<{ cx: number; cy: number; buffer: ArrayBuffer }[]> {
    const results = new Map<string, { cx: number; cy: number; buffer: ArrayBuffer }>();

    // Same priority as readChunk: fallback entries take precedence over stale OPFS files
    for (const [name, bytes] of this.memoryChunks.entries()) {
      const match = /^chunk_(-?\d+)_(-?\d+)\.bin$/.exec(name);
      if (match && bytes.byteLength === CHUNK_BYTE_LENGTH) {
        results.set(name, {
          cx: Number(match[1]),
          cy: Number(match[2]),
          buffer: bytes.slice().buffer,
        });
      }
    }

    if (this.opfsDir) {
      try {
        for await (const [name, handle] of this.opfsDir) {
          if (handle.kind !== 'file' || results.has(name)) continue;
          const match = /^chunk_(-?\d+)_(-?\d+)\.bin$/.exec(name);
          if (!match) continue;
          try {
            const fileHandle = handle as unknown as OpfsFileHandleLike;
            if (typeof fileHandle.createSyncAccessHandle === 'function') {
              const access = await fileHandle.createSyncAccessHandle();
              try {
                if (access.getSize() === CHUNK_BYTE_LENGTH) {
                  const bytes = new Uint8Array(CHUNK_BYTE_LENGTH);
                  access.read(bytes, { at: 0 });
                  results.set(name, {
                    cx: Number(match[1]),
                    cy: Number(match[2]),
                    buffer: bytes.buffer,
                  });
                }
              } finally {
                access.close();
              }
            } else {
              const file = await fileHandle.getFile();
              if (file.size === CHUNK_BYTE_LENGTH) {
                results.set(name, {
                  cx: Number(match[1]),
                  cy: Number(match[2]),
                  buffer: await file.arrayBuffer(),
                });
              }
            }
          } catch {
            // Skip single unreadable OPFS chunk file without aborting remaining chunks
          }
        }
      } catch {
        // Ignore directory iteration failure
      }
    }

    return Array.from(results.values());
  }

  private async clearWorld(): Promise<void> {
    this.memoryChunks.clear();
    if (!this.opfsDir) return;
    try {
      const names: string[] = [];
      for await (const [name] of this.opfsDir) {
        names.push(name);
      }
      for (const name of names) {
        try {
          await this.opfsDir.removeEntry(name);
        } catch {
          // Continue removing remaining OPFS files
        }
      }
    } catch {
      // Ignore clear error
    }
  }

  private async processMessage(msg: WorkerRequest): Promise<void> {
    const nowFn = this.deps.now ?? (() => performance.now());
    try {
      if (msg.type === 'INIT_WORLD') {
        this.currentWorldId = msg.worldId;
        this.currentConfig = msg.config;
        this.memoryChunks.clear();
        this.opfsAvailable = await this.initOpfs(this.currentWorldId);
        this.deps.postResponse({ type: 'READY', opfsAvailable: this.opfsAvailable });
        return;
      }

      if (msg.type === 'LOAD_OR_GENERATE_CHUNK') {
        const t0 = nowFn();
        let cells = await this.readChunk(msg.cx, msg.cy);
        let fromStorage = true;
        if (!cells) {
          cells = generateChunkCells(msg.cx, msg.cy, this.currentConfig);
          fromStorage = false;
        }
        const elapsedMs = nowFn() - t0;
        const buffer = cells.buffer as ArrayBuffer;
        this.deps.postResponse(
          {
            type: 'CHUNK_DATA',
            requestId: msg.requestId,
            cx: msg.cx,
            cy: msg.cy,
            buffer,
            fromStorage,
            elapsedMs,
            ...(msg.worldEpoch !== undefined ? { worldEpoch: msg.worldEpoch } : {}),
          },
          [buffer],
        );
        return;
      }

      if (msg.type === 'SAVE_CHUNK') {
        const persistedToOpfs = await this.writeChunk(msg.cx, msg.cy, msg.buffer);
        this.deps.postResponse({
          type: 'CHUNK_SAVED',
          cx: msg.cx,
          cy: msg.cy,
          persistedToOpfs,
          ...(msg.saveSeq !== undefined ? { saveSeq: msg.saveSeq } : {}),
          ...(msg.worldEpoch !== undefined ? { worldEpoch: msg.worldEpoch } : {}),
        });
        return;
      }

      if (msg.type === 'EXPORT_ALL_CHUNKS') {
        const chunks = await this.exportAllChunks();
        const transfers = chunks.map((c) => c.buffer);
        this.deps.postResponse(
          {
            type: 'ALL_CHUNKS_EXPORTED',
            requestId: msg.requestId,
            chunks,
          },
          transfers,
        );
        return;
      }

      if (msg.type === 'IMPORT_CHUNKS') {
        await this.clearWorld();
        for (const entry of msg.chunks) {
          await this.writeChunk(entry.cx, entry.cy, entry.buffer);
        }
        this.deps.postResponse({ type: 'IMPORT_DONE', requestId: msg.requestId });
        return;
      }

      if (msg.type === 'CLEAR_WORLD') {
        await this.clearWorld();
        this.deps.postResponse({ type: 'CLEARED', requestId: msg.requestId });
      }
    } catch (err) {
      const requestId = 'requestId' in msg ? msg.requestId : undefined;
      this.deps.postResponse({
        type: 'ERROR',
        requestId,
        message: err instanceof Error ? err.message : String(err),
      });
    }
  }
}
