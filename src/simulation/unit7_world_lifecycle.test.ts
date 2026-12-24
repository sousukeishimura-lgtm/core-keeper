import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PersistenceCoordinator,
  SaveManagerLike,
  WorkerPersistenceBridge,
} from '../engine/PersistenceCoordinator';
import { normalizeSavedWorldMeta } from '../storage/ExportImport';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT, ChunkData, chunkKey } from '../types/world';
import { WorkerRequest, WorkerResponse } from '../workers/workerProtocol';
import { WorldWorkerRuntime } from '../workers/worldWorkerCore';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';

function makeSampleMeta(worldId: string, seed: number): SavedWorldMeta {
  return {
    version: 3,
    worldId,
    config: { ...DEFAULT_WORLD_CONFIG, seed, hardMode: false },
    savedAt: 1700000000000,
    playTimeSec: 42,
    player: {
      x: 1.5,
      y: 2.5,
      hp: 100,
      maxHp: 100,
      hunger: 90,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 60,
      selectedHotbarIndex: 0,
      hotbar: new Array(10).fill(null),
      inventory: new Array(30).fill(null),
      tilesMined: 5,
      blocksPlaced: 2,
    },
  };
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

function makeChunkEntry(cx: number, cy: number, fillValue: number) {
  const cells = new Uint32Array(CHUNK_TILE_COUNT);
  cells.fill(fillValue >>> 0);
  return { cx, cy, buffer: cells.buffer as ArrayBuffer };
}

function createControllableSaveManager(opts?: {
  shouldFailMeta?: (meta: SavedWorldMeta) => boolean;
  shouldFailChunk?: (worldId: string, cx: number, cy: number) => boolean;
}): {
  manager: SaveManagerLike;
  metaStore: Map<string, SavedWorldMeta>;
  chunkStore: Map<string, Uint32Array>;
} {
  const metaStore = new Map<string, SavedWorldMeta>();
  const chunkStore = new Map<string, Uint32Array>();

  const manager: SaveManagerLike = {
    requestPersistentStorage: async () => ({ persisted: true, usedKb: 0 }),
    getStorageUsageKb: async () => 0,
    loadSettings: () => ({ muted: false, lastSeed: 20260417 }),
    saveSettings: () => {},
    saveWorldMeta: async (meta) => {
      if (opts?.shouldFailMeta?.(meta)) return false;
      metaStore.set(meta.worldId, structuredClone(meta));
      return true;
    },
    loadWorldMeta: async (worldId = 'default') => {
      const hit = metaStore.get(worldId);
      return hit ? structuredClone(hit) : null;
    },
    saveChunkFallback: async (worldId, cx, cy, cells) => {
      if (opts?.shouldFailChunk?.(worldId, cx, cy)) return false;
      chunkStore.set(`${worldId}:${cx},${cy}`, cells.slice());
      return true;
    },
    loadChunkFallback: async (worldId, cx, cy) => {
      const hit = chunkStore.get(`${worldId}:${cx},${cy}`);
      return hit ? hit.slice() : null;
    },
    listAllFallbackChunks: async (worldId) => {
      const prefix = `${worldId}:`;
      const out: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
      for (const [k, cells] of chunkStore.entries()) {
        if (!k.startsWith(prefix)) continue;
        const [cx, cy] = k.slice(prefix.length).split(',').map(Number);
        out.push({ cx, cy, buffer: cells.slice().buffer as ArrayBuffer });
      }
      return out;
    },
    clearWorld: async (worldId = 'default') => {
      metaStore.delete(worldId);
      const prefix = `${worldId}:`;
      for (const k of Array.from(chunkStore.keys())) {
        if (k.startsWith(prefix)) chunkStore.delete(k);
      }
    },
  };

  return { manager, metaStore, chunkStore };
}

function makeNoopBridge(worldEpoch?: number): {
  bridge: WorkerPersistenceBridge;
  posted: WorkerRequest[];
  requested: WorkerRequest[];
} {
  const posted: WorkerRequest[] = [];
  const requested: WorkerRequest[] = [];
  let nextId = 1;
  const bridge: WorkerPersistenceBridge = {
    isOpfsWorkerReady: () => true,
    hasWorker: () => true,
    nextRequestId: () => nextId++,
    ...(worldEpoch !== undefined ? { getWorldEpoch: () => worldEpoch } : {}),
    postWorker: (req) => posted.push(req),
    sendWorkerRequest: async (req) => {
      requested.push(req);
      return null;
    },
  };
  return { bridge, posted, requested };
}

test('[P4-03] WorldWorkerRuntime echoes worldEpoch on CHUNK_DATA and CHUNK_SAVED and omits when unspecified', async () => {
  const responses: WorkerResponse[] = [];
  const runtime = new WorldWorkerRuntime({
    getRootDirectory: async () => null,
    postResponse: (res) => responses.push(res),
  });

  await runtime.enqueue({
    type: 'INIT_WORLD',
    worldId: 'default',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 7001 },
  });

  // With worldEpoch
  await runtime.enqueue({
    type: 'LOAD_OR_GENERATE_CHUNK',
    requestId: 1,
    cx: 0,
    cy: 0,
    worldEpoch: 7,
  });
  const loadWithEpoch = responses.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 1);
  assert.ok(loadWithEpoch && loadWithEpoch.type === 'CHUNK_DATA');
  assert.equal(loadWithEpoch.worldEpoch, 7);

  const buf1 = new Uint32Array(CHUNK_TILE_COUNT).fill(1).buffer as ArrayBuffer;
  await runtime.enqueue({
    type: 'SAVE_CHUNK',
    cx: 0,
    cy: 0,
    buffer: buf1,
    saveSeq: 10,
    worldEpoch: 7,
  });
  const saveWithEpoch = responses.find((r) => r.type === 'CHUNK_SAVED' && r.saveSeq === 10);
  assert.ok(saveWithEpoch && saveWithEpoch.type === 'CHUNK_SAVED');
  assert.equal(saveWithEpoch.worldEpoch, 7);

  // Without worldEpoch (legacy compatibility)
  await runtime.enqueue({
    type: 'LOAD_OR_GENERATE_CHUNK',
    requestId: 2,
    cx: 1,
    cy: 0,
  });
  const loadNoEpoch = responses.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 2);
  assert.ok(loadNoEpoch && loadNoEpoch.type === 'CHUNK_DATA');
  assert.equal(loadNoEpoch.worldEpoch, undefined);

  const buf2 = new Uint32Array(CHUNK_TILE_COUNT).fill(2).buffer as ArrayBuffer;
  await runtime.enqueue({
    type: 'SAVE_CHUNK',
    cx: 1,
    cy: 0,
    buffer: buf2,
    saveSeq: 11,
  });
  const saveNoEpoch = responses.find((r) => r.type === 'CHUNK_SAVED' && r.saveSeq === 11);
  assert.ok(saveNoEpoch && saveNoEpoch.type === 'CHUNK_SAVED');
  assert.equal(saveNoEpoch.worldEpoch, undefined);
});

test('[P4-03] PersistenceCoordinator.isWorkerMessageCurrent rejects online mode and stale epochs', () => {
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(5, 5, 'local'), true);
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(undefined, 5, 'local'), true);
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(4, 5, 'local'), false);
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(6, 5, 'local'), false);
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(5, 5, 'online'), false);
  assert.equal(PersistenceCoordinator.isWorkerMessageCurrent(undefined, 5, 'online'), false);
});

test('[P4-03] PersistenceCoordinator.saveSingleChunk and loadPersistedChunk attach bridge.getWorldEpoch()', async () => {
  const { manager } = createControllableSaveManager();
  const coordinator = new PersistenceCoordinator(manager);
  const { bridge, posted, requested } = makeNoopBridge(42);

  try {
    const chunk = makeChunkData(2, -1, 0x12345678);
    await coordinator.saveSingleChunk('default', chunk, bridge);
    assert.equal(posted.length, 1);
    assert.equal(posted[0].type, 'SAVE_CHUNK');
    if (posted[0].type === 'SAVE_CHUNK') {
      assert.equal(posted[0].worldEpoch, 42);
    }

    await coordinator.loadPersistedChunk('default', 2, -1, bridge);
    assert.equal(requested.length, 1);
    assert.equal(requested[0].type, 'LOAD_OR_GENERATE_CHUNK');
    if (requested[0].type === 'LOAD_OR_GENERATE_CHUNK') {
      assert.equal(requested[0].worldEpoch, 42);
    }
  } finally {
    coordinator.dispose();
  }
});

test('[P5-02] normalizeSavedWorldMeta forces foreign or empty worldId to default', () => {
  const foreign = normalizeSavedWorldMeta(makeSampleMeta('foreign_world', 5555));
  assert.equal(foreign.worldId, 'default');

  const empty = normalizeSavedWorldMeta(makeSampleMeta('', 5555));
  assert.equal(empty.worldId, 'default');
});

test('[P5-02] PersistenceCoordinator.replaceWorldSafely rolls back prevMeta and prevChunks when saveWorldMeta fails', async () => {
  let failNewMeta = true;
  const { manager } = createControllableSaveManager({
    shouldFailMeta: (meta) => failNewMeta && meta.config.seed === 2222,
  });
  const coordinator = new PersistenceCoordinator(manager);
  const { bridge } = makeNoopBridge(1);

  const prevMeta = makeSampleMeta('default', 1111);
  await manager.saveWorldMeta(prevMeta);
  await manager.saveChunkFallback('default', 0, 0, new Uint32Array(CHUNK_TILE_COUNT).fill(0xaaaa1111));
  await manager.saveChunkFallback('default', 1, 0, new Uint32Array(CHUNK_TILE_COUNT).fill(0xaaaa2222));

  const newMeta = makeSampleMeta('default', 2222);
  const newChunks = [makeChunkEntry(9, 9, 0xbbbb9999)];

  const res = await coordinator.replaceWorldSafely('default', newMeta, newChunks, bridge);
  assert.equal(res.ok, false);
  assert.ok(typeof res.error === 'string' && res.error.length > 0);

  // Previous metadata and chunks must be intact after rollback
  const restoredMeta = await manager.loadWorldMeta('default');
  assert.ok(restoredMeta !== null);
  assert.equal(restoredMeta.config.seed, 1111);

  const restoredChunks = await manager.listAllFallbackChunks('default');
  assert.equal(restoredChunks.length, 2);
  const byCoord = new Map(
    restoredChunks.map((c) => [`${c.cx},${c.cy}`, new Uint32Array(c.buffer)[0]]),
  );
  assert.equal(byCoord.get('0,0'), 0xaaaa1111);
  assert.equal(byCoord.get('1,0'), 0xaaaa2222);
  assert.equal(byCoord.has('9,9'), false);
  failNewMeta = false;
});

test('[P5-02] PersistenceCoordinator.replaceWorldSafely rolls back partial chunk writes on failure and commits on full success', async () => {
  let failSecondChunk = true;
  const { manager } = createControllableSaveManager({
    shouldFailChunk: (_worldId, cx, cy) => failSecondChunk && cx === 6 && cy === 6,
  });
  const coordinator = new PersistenceCoordinator(manager);
  const { bridge } = makeNoopBridge(1);

  const prevMeta = makeSampleMeta('default', 1111);
  await manager.saveWorldMeta(prevMeta);
  await manager.saveChunkFallback('default', 0, 0, new Uint32Array(CHUNK_TILE_COUNT).fill(0x11111111));

  const newMeta = makeSampleMeta('default', 3333);
  const newChunks = [makeChunkEntry(5, 5, 0x55555555), makeChunkEntry(6, 6, 0x66666666)];

  // Chunk #1 (5,5) succeeds, chunk #2 (6,6) fails -> full rollback
  const failedRes = await coordinator.replaceWorldSafely('default', newMeta, newChunks, bridge);
  assert.equal(failedRes.ok, false);
  assert.ok(typeof failedRes.error === 'string' && failedRes.error.length > 0);

  const afterFailMeta = await manager.loadWorldMeta('default');
  assert.equal(afterFailMeta?.config.seed, 1111);
  const afterFailChunks = await manager.listAllFallbackChunks('default');
  assert.equal(afterFailChunks.length, 1);
  assert.equal(afterFailChunks[0].cx, 0);
  assert.equal(afterFailChunks[0].cy, 0);
  assert.equal(new Uint32Array(afterFailChunks[0].buffer)[0], 0x11111111);

  // Full success replaces world cleanly
  failSecondChunk = false;
  const okRes = await coordinator.replaceWorldSafely('default', newMeta, newChunks, bridge);
  assert.equal(okRes.ok, true);

  const afterOkMeta = await manager.loadWorldMeta('default');
  assert.equal(afterOkMeta?.config.seed, 3333);
  const afterOkChunks = await manager.listAllFallbackChunks('default');
  assert.equal(afterOkChunks.length, 2);
  const okByCoord = new Map(
    afterOkChunks.map((c) => [`${c.cx},${c.cy}`, new Uint32Array(c.buffer)[0]]),
  );
  assert.equal(okByCoord.get('5,5'), 0x55555555);
  assert.equal(okByCoord.get('6,6'), 0x66666666);
  assert.equal(okByCoord.has('0,0'), false);
});
