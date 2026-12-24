import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PersistenceCoordinator,
  SaveManagerLike,
  WorkerPersistenceBridge,
} from '../engine/PersistenceCoordinator';
import { SaveManager } from '../storage/SaveManager';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT, ChunkData, chunkKey } from '../types/world';
import { WorkerRequest, WorkerResponse } from '../workers/workerProtocol';
import {
  CHUNK_BYTE_LENGTH,
  OpfsDirectoryHandleLike,
  OpfsFileHandleLike,
  OpfsSyncAccessHandleLike,
  WorldWorkerRuntime,
  chunkFilename,
} from '../workers/worldWorkerCore';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';

interface MockOpfsState {
  files: Map<string, Uint8Array>;
  failWriteAfterTruncate: boolean;
  failWriteBeforeTruncate: boolean;
  failRemoveEntry: boolean;
  truncateCalls: number[];
  removeCalls: string[];
}

function createMockOpfsRoot(state: MockOpfsState): OpfsDirectoryHandleLike {
  const makeDir = (): OpfsDirectoryHandleLike => ({
    async getDirectoryHandle() {
      return makeDir();
    },
    async getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandleLike> {
      if (!state.files.has(name)) {
        if (!opts?.create) {
          throw new Error(`File not found: ${name}`);
        }
        state.files.set(name, new Uint8Array(0));
      }
      return {
        kind: 'file',
        async createSyncAccessHandle(): Promise<OpfsSyncAccessHandleLike> {
          let closed = false;
          return {
            getSize() {
              return (state.files.get(name) ?? new Uint8Array(0)).byteLength;
            },
            read(buf: ArrayBufferView, readOpts?: { at?: number }) {
              const data = state.files.get(name) ?? new Uint8Array(0);
              const at = readOpts?.at ?? 0;
              const target = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
              const slice = data.subarray(at, at + target.byteLength);
              target.set(slice);
              return slice.byteLength;
            },
            truncate(size: number) {
              if (closed) throw new Error('Handle already closed');
              state.truncateCalls.push(size);
              if (state.failWriteBeforeTruncate && size > 0) {
                throw new Error('QuotaExceededError');
              }
              const prev = state.files.get(name) ?? new Uint8Array(0);
              const next = new Uint8Array(size);
              next.set(prev.subarray(0, Math.min(prev.byteLength, size)));
              state.files.set(name, next);
            },
            write(buf: ArrayBufferView, writeOpts?: { at?: number }) {
              if (closed) throw new Error('Handle already closed');
              if (state.failWriteAfterTruncate) {
                throw new Error('QuotaExceededError during write');
              }
              const at = writeOpts?.at ?? 0;
              const src = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
              const prev = state.files.get(name) ?? new Uint8Array(0);
              const needed = Math.max(prev.byteLength, at + src.byteLength);
              const next = new Uint8Array(needed);
              next.set(prev);
              next.set(src, at);
              state.files.set(name, next);
              return src.byteLength;
            },
            flush() {
              if (closed) throw new Error('Handle already closed');
            },
            close() {
              closed = true;
            },
          };
        },
        async getFile() {
          const data = state.files.get(name) ?? new Uint8Array(0);
          return {
            size: data.byteLength,
            async arrayBuffer() {
              return data.slice().buffer;
            },
          };
        },
      };
    },
    async removeEntry(name: string) {
      state.removeCalls.push(name);
      if (state.failRemoveEntry) {
        throw new Error('removeEntry failed');
      }
      state.files.delete(name);
    },
    async *[Symbol.asyncIterator](): AsyncIterator<[string, { kind: string }]> {
      for (const name of state.files.keys()) {
        yield [name, { kind: 'file' }];
      }
    },
  });
  return makeDir();
}

function createInMemorySaveManager(): {
  manager: SaveManagerLike;
  chunks: Map<string, Uint32Array>;
} {
  const chunks = new Map<string, Uint32Array>();
  let savedMeta: SavedWorldMeta | null = null;
  const manager: SaveManagerLike = {
    requestPersistentStorage: async () => ({ persisted: true, usedKb: 0 }),
    getStorageUsageKb: async () => 0,
    loadSettings: () => ({ muted: false, lastSeed: 20260417 }),
    saveSettings: () => {},
    saveWorldMeta: async (meta) => {
      savedMeta = meta;
      return true;
    },
    loadWorldMeta: async () => savedMeta,
    saveChunkFallback: async (worldId, cx, cy, cells) => {
      chunks.set(`${worldId}:${cx},${cy}`, cells.slice());
      return true;
    },
    loadChunkFallback: async (worldId, cx, cy) => {
      const hit = chunks.get(`${worldId}:${cx},${cy}`);
      return hit ? hit.slice() : null;
    },
    listAllFallbackChunks: async (worldId) => {
      const prefix = `${worldId}:`;
      const out: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
      for (const [k, cells] of chunks.entries()) {
        if (!k.startsWith(prefix)) continue;
        const [cx, cy] = k.slice(prefix.length).split(',').map(Number);
        out.push({ cx, cy, buffer: cells.slice().buffer as ArrayBuffer });
      }
      return out;
    },
    clearWorld: async () => {
      chunks.clear();
    },
  };
  return { manager, chunks };
}

function makeChunkData(cx: number, cy: number, fillValue: number): ChunkData {
  const cells = new Uint32Array(CHUNK_TILE_COUNT);
  cells.fill(fillValue >>> 0);
  return {
    cx,
    cy,
    key: chunkKey(cx, cy),
    cells,
    dirtyMesh: false,
    dirtySectorMask: 0,
    dirtySave: true,
    dirtyTerrain: false,
    awaitingPersistedLoad: false,
    generatedAt: 0,
  };
}

function makeSampleWorldMeta(worldId = 'default'): SavedWorldMeta {
  return {
    version: 1,
    worldId,
    config: { ...DEFAULT_WORLD_CONFIG, seed: 20260417, hardMode: false },
    savedAt: Date.now(),
    playTimeSec: 12,
    player: {
      x: 0.5,
      y: 0.5,
      hp: 100,
      maxHp: 100,
      hunger: 100,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 100,
      selectedHotbarIndex: 0,
      hotbar: new Array(10).fill(null),
      inventory: new Array(30).fill(null),
      tilesMined: 0,
      blocksPlaced: 0,
    },
  };
}

interface MockIdbDb {
  objectStoreNames: { contains: (name: string) => boolean };
  onversionchange: ((ev: Event) => void) | null;
  onclose: ((ev: Event) => void) | null;
  closed: boolean;
  close: () => void;
  transaction: (storeNames: string | string[], mode?: string) => unknown;
}

function createMockIndexedDb(options: {
  stores?: {
    world_meta: Map<string, unknown>;
    chunk_fallback: Map<string, unknown>;
  };
  failTransactionWithErrorNameOnOpenIndex?: Map<number, string>;
}) {
  const stores = options.stores ?? {
    world_meta: new Map<string, unknown>(),
    chunk_fallback: new Map<string, unknown>(),
  };
  const openedDbs: MockIdbDb[] = [];

  const mockIndexedDB = {
    open() {
      const openIndex = openedDbs.length;
      const req: {
        result?: MockIdbDb;
        error?: Error;
        onupgradeneeded?: () => void;
        onsuccess?: () => void;
        onerror?: () => void;
        onblocked?: () => void;
      } = {};

      const db: MockIdbDb = {
        objectStoreNames: {
          contains: (name: string) => name === 'world_meta' || name === 'chunk_fallback',
        },
        onversionchange: null,
        onclose: null,
        closed: false,
        close() {
          db.closed = true;
        },
        transaction(storeNames: string | string[]) {
          const failName = options.failTransactionWithErrorNameOnOpenIndex?.get(openIndex);
          if (failName) {
            const err = new Error(`Simulated ${failName}`);
            err.name = failName;
            throw err;
          }
          const tx: {
            oncomplete?: () => void;
            onerror?: () => void;
            onabort?: () => void;
            error?: Error;
            objectStore: (storeName: string) => unknown;
          } = {
            objectStore(storeName: string) {
              const target =
                storeName === 'world_meta' ? stores.world_meta : stores.chunk_fallback;
              return {
                put(value: unknown, key?: string) {
                  const k =
                    key ??
                    (value && typeof value === 'object' && 'worldId' in value
                      ? String((value as { worldId: string }).worldId)
                      : 'default');
                  target.set(k, value);
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                },
                get(key: string) {
                  const getReq: {
                    result?: unknown;
                    error?: Error;
                    onsuccess?: () => void;
                    onerror?: () => void;
                  } = {};
                  queueMicrotask(() => {
                    getReq.result = target.get(key);
                    getReq.onsuccess?.();
                  });
                  return getReq;
                },
                delete(key: string) {
                  target.delete(key);
                  queueMicrotask(() => {
                    tx.oncomplete?.();
                  });
                },
                openCursor() {
                  const entries = Array.from(target.entries());
                  let idx = 0;
                  const cursorReq: {
                    result?: {
                      key: string;
                      value: unknown;
                      continue: () => void;
                      delete: () => void;
                    } | null;
                    error?: Error;
                    onsuccess?: () => void;
                    onerror?: () => void;
                  } = {};
                  const emitNext = () => {
                    queueMicrotask(() => {
                      if (idx >= entries.length) {
                        cursorReq.result = null;
                        cursorReq.onsuccess?.();
                        return;
                      }
                      const [k, v] = entries[idx++];
                      cursorReq.result = {
                        key: k,
                        value: v,
                        continue: () => emitNext(),
                        delete: () => {
                          target.delete(k);
                        },
                      };
                      cursorReq.onsuccess?.();
                    });
                  };
                  emitNext();
                  return cursorReq;
                },
              };
            },
          };
          void storeNames;
          return tx;
        },
      };

      openedDbs.push(db);
      queueMicrotask(() => {
        req.result = db;
        req.onsuccess?.();
      });
      return req;
    },
  };

  return { mockIndexedDB, openedDbs, stores };
}

test('[P4-01] OPFS v2 write failure removes stale v1 file so reload falls back to IDB v2 rescue data', async () => {
  const opfsState: MockOpfsState = {
    files: new Map(),
    failWriteAfterTruncate: false,
    failWriteBeforeTruncate: false,
    failRemoveEntry: false,
    truncateCalls: [],
    removeCalls: [],
  };
  const root = createMockOpfsRoot(opfsState);

  const responses1: WorkerResponse[] = [];
  const worker1 = new WorldWorkerRuntime({
    getRootDirectory: async () => root,
    postResponse: (res) => responses1.push(res),
  });

  await worker1.enqueue({
    type: 'INIT_WORLD',
    worldId: 'w1',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 101 },
  });

  // Save v1 to OPFS -> succeeds
  const v1 = new Uint32Array(CHUNK_TILE_COUNT).fill(0x11111111);
  await worker1.enqueue({
    type: 'SAVE_CHUNK',
    cx: 1,
    cy: 2,
    buffer: v1.slice().buffer as ArrayBuffer,
    saveSeq: 1,
  });
  const savedV1 = responses1.find((r) => r.type === 'CHUNK_SAVED' && r.saveSeq === 1);
  assert.ok(savedV1 && savedV1.type === 'CHUNK_SAVED' && savedV1.persistedToOpfs === true);
  assert.equal(opfsState.files.has(chunkFilename(1, 2)), true);

  // Save v2 to OPFS -> fails; stale v1 OPFS file must be removed
  opfsState.failWriteAfterTruncate = true;
  const v2 = new Uint32Array(CHUNK_TILE_COUNT).fill(0x22222222);
  await worker1.enqueue({
    type: 'SAVE_CHUNK',
    cx: 1,
    cy: 2,
    buffer: v2.slice().buffer as ArrayBuffer,
    saveSeq: 2,
  });
  const savedV2 = responses1.find((r) => r.type === 'CHUNK_SAVED' && r.saveSeq === 2);
  assert.ok(savedV2 && savedV2.type === 'CHUNK_SAVED' && savedV2.persistedToOpfs === false);
  assert.equal(opfsState.files.has(chunkFilename(1, 2)), false);

  // Rescue v2 into IDB (simulating PersistenceCoordinator rescue on persistedToOpfs === false)
  const { manager } = createInMemorySaveManager();
  await manager.saveChunkFallback('w1', 1, 2, v2);
  const coordinator = new PersistenceCoordinator(manager);

  // Simulate tab reload with a brand-new WorldWorkerRuntime sharing the same OPFS root
  const responses2: WorkerResponse[] = [];
  const worker2 = new WorldWorkerRuntime({
    getRootDirectory: async () => root,
    postResponse: (res) => responses2.push(res),
  });
  await worker2.enqueue({
    type: 'INIT_WORLD',
    worldId: 'w1',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 101 },
  });

  let nextReqId = 1;
  let lastWorkerChunkRes: WorkerResponse | null = null;
  const bridge: WorkerPersistenceBridge = {
    isOpfsWorkerReady: () => true,
    hasWorker: () => true,
    nextRequestId: () => nextReqId++,
    postWorker: () => {},
    sendWorkerRequest: async (req) => {
      const before = responses2.length;
      await worker2.enqueue(req);
      const res = responses2[before] ?? null;
      lastWorkerChunkRes = res;
      return res;
    },
  };

  const loaded = await coordinator.loadPersistedChunk('w1', 1, 2, bridge);
  assert.ok(lastWorkerChunkRes !== null);
  const workerChunkRes = lastWorkerChunkRes as WorkerResponse;
  assert.equal(workerChunkRes.type, 'CHUNK_DATA');
  if (workerChunkRes.type === 'CHUNK_DATA') {
    assert.equal(workerChunkRes.fromStorage, false);
  }
  assert.ok(loaded !== null);
  assert.equal(loaded[0], 0x22222222);
});

test('[P4-01] syncAccessHandle write failure after truncate(16384) leaves no 16KB zero-filled file in OPFS', async () => {
  const opfsState: MockOpfsState = {
    files: new Map(),
    failWriteAfterTruncate: true,
    failWriteBeforeTruncate: false,
    failRemoveEntry: true, // Even if removeEntry fails, truncate(0) must prevent a 16KB zero file
    truncateCalls: [],
    removeCalls: [],
  };
  const root = createMockOpfsRoot(opfsState);

  const responses1: WorkerResponse[] = [];
  const worker1 = new WorldWorkerRuntime({
    getRootDirectory: async () => root,
    postResponse: (res) => responses1.push(res),
  });
  await worker1.enqueue({
    type: 'INIT_WORLD',
    worldId: 'w2',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 202 },
  });

  const cells = new Uint32Array(CHUNK_TILE_COUNT).fill(0x33333333);
  await worker1.enqueue({
    type: 'SAVE_CHUNK',
    cx: 3,
    cy: 4,
    buffer: cells.slice().buffer as ArrayBuffer,
  });

  const saved = responses1.find((r) => r.type === 'CHUNK_SAVED');
  assert.ok(saved && saved.type === 'CHUNK_SAVED' && saved.persistedToOpfs === false);
  assert.deepEqual(opfsState.truncateCalls, [CHUNK_BYTE_LENGTH, 0]);
  assert.ok(opfsState.removeCalls.includes(chunkFilename(3, 4)));
  const lingering = opfsState.files.get(chunkFilename(3, 4));
  assert.equal(lingering?.byteLength ?? 0, 0);

  // Fresh runtime reload must NOT accept a 16KB all-zero chunk from storage
  const responses2: WorkerResponse[] = [];
  const worker2 = new WorldWorkerRuntime({
    getRootDirectory: async () => root,
    postResponse: (res) => responses2.push(res),
  });
  await worker2.enqueue({
    type: 'INIT_WORLD',
    worldId: 'w2',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 202 },
  });
  await worker2.enqueue({
    type: 'LOAD_OR_GENERATE_CHUNK',
    requestId: 99,
    cx: 3,
    cy: 4,
  });

  const loaded = responses2.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 99);
  assert.ok(loaded && loaded.type === 'CHUNK_DATA');
  assert.equal(loaded.fromStorage, false);
  const loadedCells = new Uint32Array(loaded.buffer);
  assert.ok(loadedCells.some((c) => c !== 0), 'Generated fallback chunk must not be all-zero void');
});

test('[P4-07] consecutive v1->v2 saves preserve v2 rescue buffer when v1 ack arrives and dispose() clears timers', async () => {
  const { manager, chunks } = createInMemorySaveManager();
  const coordinator = new PersistenceCoordinator(manager);
  const posted: WorkerRequest[] = [];
  let reqId = 1;
  const bridge: WorkerPersistenceBridge = {
    isOpfsWorkerReady: () => true,
    hasWorker: () => true,
    nextRequestId: () => reqId++,
    postWorker: (req) => posted.push(req),
    sendWorkerRequest: async () => null,
  };

  const chunk = makeChunkData(0, 0, 0xaaaa0001);
  await coordinator.saveSingleChunk('w3', chunk, bridge);

  chunk.cells.fill(0xbbbb0002);
  chunk.dirtySave = true;
  await coordinator.saveSingleChunk('w3', chunk, bridge);

  assert.equal(posted.length, 2);
  const req1 = posted[0];
  const req2 = posted[1];
  assert.equal(req1.type, 'SAVE_CHUNK');
  assert.equal(req2.type, 'SAVE_CHUNK');
  assert.equal(req1.saveSeq, 1);
  assert.equal(req2.saveSeq, 2);
  assert.equal(coordinator.getInFlightOpfsSaveCount(), 1);

  // Stale v1 success ack must NOT clear v2 rescue buffer or timer
  const ackV1 = await coordinator.handleOpfsChunkSaved('w3', 0, 0, true, undefined, req1.saveSeq);
  assert.equal(ackV1, true);
  assert.equal(coordinator.getInFlightOpfsSaveCount(), 1);
  assert.equal(chunks.has('w3:0,0'), false);

  // v2 fails after chunk was already unloaded (activeChunk: undefined) -> v2 rescued to IDB
  const ackV2 = await coordinator.handleOpfsChunkSaved('w3', 0, 0, false, undefined, req2.saveSeq);
  assert.equal(ackV2, true);
  assert.equal(coordinator.getInFlightOpfsSaveCount(), 0);
  const rescued = chunks.get('w3:0,0');
  assert.ok(rescued !== undefined);
  assert.equal(rescued[0], 0xbbbb0002);

  // Verify dispose() clears all pending OPFS timeout timers
  chunk.dirtySave = true;
  await coordinator.saveSingleChunk('w3', chunk, bridge);
  assert.equal(coordinator.getInFlightOpfsSaveCount(), 1);

  const origClearTimeout = globalThis.clearTimeout;
  let clearedCount = 0;
  globalThis.clearTimeout = ((id: ReturnType<typeof setTimeout>) => {
    clearedCount += 1;
    return origClearTimeout(id);
  }) as typeof clearTimeout;
  try {
    coordinator.dispose();
  } finally {
    globalThis.clearTimeout = origClearTimeout;
  }
  assert.equal(coordinator.getInFlightOpfsSaveCount(), 0);
  assert.equal(clearedCount, 1);
});

test('[P5-05] SaveManager resets dbPromise on InvalidStateError and onversionchange so subsequent saves reconnect', async () => {
  const origIndexedDB = globalThis.indexedDB;
  const origWarn = console.warn;
  console.warn = () => {};

  const { mockIndexedDB, openedDbs } = createMockIndexedDb({
    failTransactionWithErrorNameOnOpenIndex: new Map([[0, 'InvalidStateError']]),
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: mockIndexedDB,
    configurable: true,
    writable: true,
  });

  try {
    const saveManager = new SaveManager();
    const meta = makeSampleWorldMeta('w_recover');

    // First attempt opens DB #0 whose transaction() throws InvalidStateError
    const firstOk = await saveManager.saveWorldMeta(meta);
    assert.equal(firstOk, false);
    assert.equal(openedDbs.length, 1);

    // Second attempt must reopen DB #1 and succeed
    const secondOk = await saveManager.saveWorldMeta(meta);
    assert.equal(secondOk, true);
    assert.equal(openedDbs.length, 2);

    // Triggering onversionchange on DB #1 must close DB #1 and reset cached dbPromise
    const db1 = openedDbs[1];
    assert.ok(typeof db1.onversionchange === 'function');
    db1.onversionchange!(new Event('versionchange'));
    assert.equal(db1.closed, true);

    // Third attempt must reopen DB #2 and succeed
    const thirdOk = await saveManager.saveWorldMeta(meta);
    assert.equal(thirdOk, true);
    assert.equal(openedDbs.length, 3);
  } finally {
    console.warn = origWarn;
    Object.defineProperty(globalThis, 'indexedDB', {
      value: origIndexedDB,
      configurable: true,
      writable: true,
    });
  }
});

test('[P5-05] SaveManager.loadSettings falls back to 20260417 for NaN, negative, and non-integer lastSeed', () => {
  const origLocalStorage = globalThis.localStorage;
  const backing = new Map<string, string>();
  const mockLocalStorage = {
    getItem: (k: string) => backing.get(k) ?? null,
    setItem: (k: string, v: string) => {
      backing.set(k, v);
    },
    removeItem: (k: string) => {
      backing.delete(k);
    },
    clear: () => {
      backing.clear();
    },
  };
  Object.defineProperty(globalThis, 'localStorage', {
    value: mockLocalStorage,
    configurable: true,
    writable: true,
  });

  try {
    const saveManager = new SaveManager();

    // Negative seed -> fallback
    backing.set('abyssal_core_settings_v1', JSON.stringify({ muted: true, lastSeed: -5 }));
    assert.deepEqual(saveManager.loadSettings(), { muted: true, lastSeed: 20260417 });

    // Non-integer seed -> fallback
    backing.set('abyssal_core_settings_v1', JSON.stringify({ muted: false, lastSeed: 1.5 }));
    assert.deepEqual(saveManager.loadSettings(), { muted: false, lastSeed: 20260417 });

    // Literal NaN via JSON.parse -> fallback
    const origParse = JSON.parse;
    JSON.parse = (() => ({ muted: true, lastSeed: Number.NaN })) as typeof JSON.parse;
    try {
      assert.deepEqual(saveManager.loadSettings(), { muted: true, lastSeed: 20260417 });
    } finally {
      JSON.parse = origParse;
    }

    // Valid positive integer seed -> preserved
    backing.set('abyssal_core_settings_v1', JSON.stringify({ muted: false, lastSeed: 987654 }));
    assert.deepEqual(saveManager.loadSettings(), { muted: false, lastSeed: 987654 });
  } finally {
    Object.defineProperty(globalThis, 'localStorage', {
      value: origLocalStorage,
      configurable: true,
      writable: true,
    });
  }
});

test('[P5-05] SaveManager.loadChunkFallback rejects invalid byteLength and listAllFallbackChunks skips corrupted records', async () => {
  const origIndexedDB = globalThis.indexedDB;
  const validCellsA = new Uint32Array(CHUNK_TILE_COUNT).fill(0x01020304);
  const validCellsB = new Uint32Array(CHUNK_TILE_COUNT).fill(0x05060708);
  const chunkStore = new Map<string, unknown>([
    ['w_val:0,0', new Uint8Array(validCellsA.buffer.slice(0))],
    ['w_val:1,0', new Uint8Array(100)], // corrupted short byteLength
    ['w_val:2,0', 'not-a-uint8array'], // corrupted wrong type
    ['w_val:bad,coord', new Uint8Array(validCellsA.buffer.slice(0))], // corrupted key
    ['w_val:3,4', new Uint8Array(validCellsB.buffer.slice(0))],
  ]);

  const { mockIndexedDB } = createMockIndexedDb({
    stores: {
      world_meta: new Map(),
      chunk_fallback: chunkStore,
    },
  });
  Object.defineProperty(globalThis, 'indexedDB', {
    value: mockIndexedDB,
    configurable: true,
    writable: true,
  });

  try {
    const saveManager = new SaveManager();

    // 100B corrupted chunk rejected as null
    const badChunk = await saveManager.loadChunkFallback('w_val', 1, 0);
    assert.equal(badChunk, null);

    // Non-Uint8Array corrupted chunk rejected as null
    const badTypeChunk = await saveManager.loadChunkFallback('w_val', 2, 0);
    assert.equal(badTypeChunk, null);

    // Valid 16,384B chunk loads intact
    const goodChunk = await saveManager.loadChunkFallback('w_val', 0, 0);
    assert.ok(goodChunk !== null);
    assert.equal(goodChunk[0], 0x01020304);

    // listAllFallbackChunks skips all corrupted entries and returns the 2 valid chunks
    const listed = await saveManager.listAllFallbackChunks('w_val');
    assert.equal(listed.length, 2);
    const byCoord = new Map(listed.map((c) => [`${c.cx},${c.cy}`, new Uint32Array(c.buffer)[0]]));
    assert.equal(byCoord.get('0,0'), 0x01020304);
    assert.equal(byCoord.get('3,4'), 0x05060708);
  } finally {
    Object.defineProperty(globalThis, 'indexedDB', {
      value: origIndexedDB,
      configurable: true,
      writable: true,
    });
  }
});
