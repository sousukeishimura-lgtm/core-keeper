import { DEFAULT_WORLD_CONFIG, generateChunkCells } from '../simulation/WorldGenerator';
import { CHUNK_TILE_COUNT, WorldConfig } from '../types/world';
import { WorkerRequest, WorkerResponse } from './workerProtocol';

const CHUNK_BYTE_LENGTH = CHUNK_TILE_COUNT * 4;

let currentWorldId = 'default';
let currentConfig: WorldConfig = { ...DEFAULT_WORLD_CONFIG };
let opfsDir: FileSystemDirectoryHandle | null = null;
let opfsAvailable = false;

// Fallback in-memory chunk store if OPFS is unavailable in restricted contexts
const memoryChunks = new Map<string, Uint8Array>();

function chunkFilename(cx: number, cy: number): string {
  return `chunk_${cx}_${cy}.bin`;
}

async function initOpfs(worldId: string): Promise<boolean> {
  try {
    if (!self.navigator?.storage?.getDirectory) return false;
    const root = await self.navigator.storage.getDirectory();
    const worldsDir = await root.getDirectoryHandle('abyssal_worlds', { create: true });
    opfsDir = await worldsDir.getDirectoryHandle(worldId, { create: true });
    return true;
  } catch {
    opfsDir = null;
    return false;
  }
}

async function readChunkOpfs(cx: number, cy: number): Promise<Uint32Array | null> {
  const fileName = chunkFilename(cx, cy);
  if (opfsDir) {
    try {
      const fileHandle = await opfsDir.getFileHandle(fileName);
      // Prefer synchronous access handle inside worker for max performance
      const syncCapable = fileHandle as FileSystemFileHandle & {
        createSyncAccessHandle?: () => Promise<{
          getSize: () => number;
          read: (buf: ArrayBufferView, opts?: { at?: number }) => number;
          close: () => void;
        }>;
      };
      if (typeof syncCapable.createSyncAccessHandle === 'function') {
        const access = await syncCapable.createSyncAccessHandle();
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
      // File does not exist yet
    }
  }
  const mem = memoryChunks.get(fileName);
  if (mem && mem.byteLength === CHUNK_BYTE_LENGTH) {
    return new Uint32Array(mem.slice().buffer);
  }
  return null;
}

async function writeChunkOpfs(cx: number, cy: number, buffer: ArrayBuffer): Promise<void> {
  const fileName = chunkFilename(cx, cy);
  memoryChunks.set(fileName, new Uint8Array(buffer.slice(0)));
  if (!opfsDir) return;
  try {
    const fileHandle = await opfsDir.getFileHandle(fileName, { create: true });
    const syncCapable = fileHandle as FileSystemFileHandle & {
      createSyncAccessHandle?: () => Promise<{
        truncate: (size: number) => void;
        write: (buf: ArrayBufferView, opts?: { at?: number }) => number;
        flush: () => void;
        close: () => void;
      }>;
    };
    if (typeof syncCapable.createSyncAccessHandle === 'function') {
      const access = await syncCapable.createSyncAccessHandle();
      try {
        access.truncate(CHUNK_BYTE_LENGTH);
        access.write(new Uint8Array(buffer), { at: 0 });
        access.flush();
      } finally {
        access.close();
      }
    } else if (typeof fileHandle.createWritable === 'function') {
      const writable = await fileHandle.createWritable();
      await writable.write(buffer);
      await writable.close();
    }
  } catch {
    // Graceful degradation to in-memory/IndexedDB mirror
  }
}

async function exportAllChunks(): Promise<{ cx: number; cy: number; buffer: ArrayBuffer }[]> {
  const results = new Map<string, { cx: number; cy: number; buffer: ArrayBuffer }>();

  for (const [name, bytes] of memoryChunks.entries()) {
    const match = /^chunk_(-?\d+)_(-?\d+)\.bin$/.exec(name);
    if (match) {
      results.set(name, {
        cx: Number(match[1]),
        cy: Number(match[2]),
        buffer: bytes.slice().buffer,
      });
    }
  }

  if (opfsDir) {
    try {
      const dirIter = opfsDir as unknown as AsyncIterable<[string, FileSystemHandle]>;
      for await (const [name, handle] of dirIter) {
        if (handle.kind !== 'file' || results.has(name)) continue;
        const match = /^chunk_(-?\d+)_(-?\d+)\.bin$/.exec(name);
        if (!match) continue;
        const file = await (handle as FileSystemFileHandle).getFile();
        if (file.size === CHUNK_BYTE_LENGTH) {
          results.set(name, {
            cx: Number(match[1]),
            cy: Number(match[2]),
            buffer: await file.arrayBuffer(),
          });
        }
      }
    } catch {
      // Ignore iteration failure
    }
  }

  return Array.from(results.values());
}

async function clearWorldOpfs(): Promise<void> {
  memoryChunks.clear();
  if (!opfsDir) return;
  try {
    const names: string[] = [];
    const dirIter = opfsDir as unknown as AsyncIterable<[string, FileSystemHandle]>;
    for await (const [name] of dirIter) {
      names.push(name);
    }
    for (const name of names) {
      await opfsDir.removeEntry(name);
    }
  } catch {
    // Ignore clear error
  }
}

function postWorkerResponse(res: WorkerResponse, transfer?: Transferable[]): void {
  const scope = self as unknown as {
    postMessage: (message: WorkerResponse, transfer?: Transferable[]) => void;
  };
  if (transfer && transfer.length > 0) {
    scope.postMessage(res, transfer);
  } else {
    scope.postMessage(res);
  }
}

self.onmessage = async (event: MessageEvent<WorkerRequest>) => {
  const msg = event.data;
  try {
    if (msg.type === 'INIT_WORLD') {
      currentWorldId = msg.worldId;
      currentConfig = msg.config;
      memoryChunks.clear();
      opfsAvailable = await initOpfs(currentWorldId);
      postWorkerResponse({ type: 'READY', opfsAvailable });
      return;
    }

    if (msg.type === 'LOAD_OR_GENERATE_CHUNK') {
      const t0 = performance.now();
      let cells = await readChunkOpfs(msg.cx, msg.cy);
      let fromStorage = true;
      if (!cells) {
        cells = generateChunkCells(msg.cx, msg.cy, currentConfig);
        fromStorage = false;
      }
      const elapsedMs = performance.now() - t0;
      const buffer = cells.buffer as ArrayBuffer;
      postWorkerResponse(
        {
          type: 'CHUNK_DATA',
          requestId: msg.requestId,
          cx: msg.cx,
          cy: msg.cy,
          buffer,
          fromStorage,
          elapsedMs,
        },
        [buffer],
      );
      return;
    }

    if (msg.type === 'SAVE_CHUNK') {
      await writeChunkOpfs(msg.cx, msg.cy, msg.buffer);
      postWorkerResponse({ type: 'CHUNK_SAVED', cx: msg.cx, cy: msg.cy });
      return;
    }

    if (msg.type === 'EXPORT_ALL_CHUNKS') {
      const chunks = await exportAllChunks();
      const transfers = chunks.map((c) => c.buffer);
      postWorkerResponse(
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
      await clearWorldOpfs();
      for (const entry of msg.chunks) {
        await writeChunkOpfs(entry.cx, entry.cy, entry.buffer);
      }
      postWorkerResponse({ type: 'IMPORT_DONE', requestId: msg.requestId });
      return;
    }

    if (msg.type === 'CLEAR_WORLD') {
      await clearWorldOpfs();
      postWorkerResponse({ type: 'CLEARED', requestId: msg.requestId });
    }
  } catch (err) {
    postWorkerResponse({
      type: 'ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  }
};
