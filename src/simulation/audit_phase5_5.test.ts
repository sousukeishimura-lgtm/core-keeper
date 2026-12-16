import assert from 'node:assert/strict';
import test from 'node:test';
import bossesJson from '../data/bosses.json';
import itemsJson from '../data/items.json';
import { PersistenceCoordinator, SaveManagerLike } from '../engine/PersistenceCoordinator';
import { WorldMapManager } from '../engine/WorldMapManager';
import {
  CHUNK_SIZE,
  ChunkData,
  GroundId,
  OverlayId,
  WallId,
  chunkKey,
  isCellExplored,
  localIndex,
  packCell,
  setCellExplored,
} from '../types/world';
import { computePinchZoom } from './TouchControlMath';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';

function sectorBitForLocal(lx: number, ly: number): number {
  return 1 << ((ly >> 4) * 4 + (lx >> 4));
}

function createStubSaveManager(
  loadFallbackImpl: (worldId: string, cx: number, cy: number) => Promise<Uint32Array | null>,
): SaveManagerLike {
  return {
    requestPersistentStorage: async () => ({ persisted: false, usedKb: 0 }),
    getStorageUsageKb: async () => 0,
    loadSettings: () => ({ muted: false, lastSeed: 20260417 }),
    saveSettings: () => {},
    saveWorldMeta: async () => true,
    loadWorldMeta: async () => null,
    saveChunkFallback: async () => true,
    loadChunkFallback: loadFallbackImpl,
    listAllFallbackChunks: async () => [],
    clearWorld: async () => {},
  };
}

test('items.json iconTile indices are all within 0..255 and pickaxes 74/75 exist', () => {
  const items = itemsJson.items;
  assert.ok(items.length > 0, 'items.json should define items');
  for (const item of items) {
    assert.equal(Number.isInteger(item.iconTile), true, `${item.id} iconTile must be integer`);
    assert.ok(
      item.iconTile >= 0 && item.iconTile <= 255,
      `${item.id} iconTile ${item.iconTile} out of 0..255 range`,
    );
  }
  const azure = items.find((it) => it.id === 'azure_pickaxe');
  const stardust = items.find((it) => it.id === 'stardust_pickaxe');
  assert.ok(azure, 'azure_pickaxe must exist in items.json');
  assert.ok(stardust, 'stardust_pickaxe must exist in items.json');
  assert.equal(azure.iconTile, 74);
  assert.equal(stardust.iconTile, 75);
});

test('bosses.json defines boss_abyssal_eclipse for final arc', () => {
  const eclipse = bossesJson.enemies.find((b) => b.id === 'boss_abyssal_eclipse');
  assert.ok(eclipse, 'boss_abyssal_eclipse must exist in bosses.json');
  assert.equal(eclipse.isBoss, true);
  assert.equal(
    bossesJson.enemies.some((b) => b.id === 'boss_void_leviathan'),
    false,
    'obsolete boss_void_leviathan ID should not exist',
  );
});

test('computePinchZoom obeys (prevDist, nextDist, currentZoom, min, max) contract', () => {
  assert.equal(computePinchZoom(100, 150, 2.0, 0.25, 12), 3.0);
  assert.equal(computePinchZoom(150, 75, 2.0, 0.25, 12), 1.0);
  assert.equal(computePinchZoom(100, 2000, 4.0, 0.25, 12), 12);
  assert.equal(computePinchZoom(1000, 10, 1.0, 0.25, 12), 0.25);
});

test('sector dirty bitmask boundary calculation maps 64x64 chunk to bits 0..15', () => {
  assert.equal(sectorBitForLocal(0, 0), 1 << 0);
  assert.equal(sectorBitForLocal(15, 15), 1 << 0);
  assert.equal(sectorBitForLocal(16, 0), 1 << 1);
  assert.equal(sectorBitForLocal(0, 16), 1 << 4);
  assert.equal(sectorBitForLocal(48, 48), 1 << 15);
  assert.equal(sectorBitForLocal(63, 63), 1 << 15);
});

test('WorldMapManager tracks per-chunk revisions, markers, and serialization round-trip', () => {
  const map = new WorldMapManager();
  const initialRev = map.getRevision();

  const exploredTorch = setCellExplored(packCell(GroundId.Dirt, WallId.None, OverlayId.Torch));
  const exploredChest = setCellExplored(packCell(GroundId.Dirt, WallId.None, OverlayId.WoodenChest));
  map.updateTile(5, 7, exploredTorch, true);
  map.updateTile(6, 7, exploredChest, true, () => '拠点チェスト');

  assert.ok(map.getRevision() >= initialRev + 2);
  const markers = map.getMarkers();
  assert.equal(markers.length, 1);
  assert.equal(markers[0].kind, 'chest');
  assert.equal(markers[0].label, '拠点チェスト');

  const serialized = map.serializeExploredChunks();
  assert.equal(serialized.length, 1);

  const worldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 1, hardMode: false };
  const restored = new WorldMapManager();
  restored.restorePersisted(
    {
      version: 3,
      worldId: 'default',
      config: worldConfig,
      savedAt: 1,
      playTimeSec: 0,
      player: {} as never,
      chests: [],
      defeatedBossIds: [],
      socketedCoreIds: [],
      exploredMapChunks: serialized,
      mapMarkers: markers,
    },
    [],
    [],
    [],
  );
  const data = restored.getWorldMapData({
    playerX: 5,
    playerY: 7,
    bossSummaries: [],
    seed: 1,
    worldConfig,
  });
  assert.equal(data.exploredChunks.length, 1);
  assert.equal(data.exploredChunks[0].colors[localIndex(5, 7)], map.cellToPackedMapColor(exploredTorch));
  assert.equal(data.markers.length, 1);
});

test('PersistenceCoordinator deduplicates in-flight loadChunkFallback and cleans up in finally', async () => {
  let calls = 0;
  let resolveLoad!: (v: Uint32Array | null) => void;
  const stub = createStubSaveManager(() => {
    calls += 1;
    return new Promise<Uint32Array | null>((resolve) => {
      resolveLoad = resolve;
    });
  });

  const coord = new PersistenceCoordinator(stub);
  const p1 = coord.loadChunkFallback('default', 2, -1);
  const p2 = coord.loadChunkFallback('default', 2, -1);

  assert.equal(calls, 1, 'concurrent loads for same chunk should deduplicate to one DB call');
  assert.equal(coord.getInFlightFallbackCount(), 1);

  const payload = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
  payload[0] = 42;
  resolveLoad(payload);

  const [r1, r2] = await Promise.all([p1, p2]);
  assert.equal(r1?.[0], 42);
  assert.equal(r2?.[0], 42);
  assert.equal(coord.getInFlightFallbackCount(), 0, 'in-flight map must clean up after resolution');

  // Verify cleanup also occurs on rejection
  const failingCoord = new PersistenceCoordinator(
    createStubSaveManager(async () => {
      throw new Error('IDB read failed');
    }),
  );
  await assert.rejects(() => failingCoord.loadChunkFallback('default', 0, 0), /IDB read failed/);
  assert.equal(failingCoord.getInFlightFallbackCount(), 0, 'in-flight map must clean up after rejection');
});

test('PersistenceCoordinator.mergeFallbackChunkIntoActive respects dirtyTerrain and merges explored bits', () => {
  const activeCells = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
  activeCells[0] = setCellExplored(packCell(GroundId.Dirt, WallId.Dirt));
  activeCells[1] = packCell(GroundId.Dirt, WallId.Dirt);

  const savedCells = new Uint32Array(CHUNK_SIZE * CHUNK_SIZE);
  savedCells[0] = packCell(GroundId.Sanctuary, WallId.None, OverlayId.Torch);
  savedCells[1] = packCell(GroundId.Sanctuary, WallId.None, OverlayId.WoodenChest);

  const editedChunk: ChunkData = {
    cx: 0,
    cy: 0,
    key: chunkKey(0, 0),
    cells: activeCells.slice(),
    dirtyMesh: false,
    dirtySave: true,
    dirtyTerrain: true,
    dirtySectorMask: 0,
    generatedAt: 0,
  };
  assert.equal(PersistenceCoordinator.mergeFallbackChunkIntoActive(editedChunk, savedCells), false);
  assert.equal(editedChunk.cells[0], activeCells[0], 'dirtyTerrain chunk must not be overwritten');

  const untouchedChunk: ChunkData = {
    cx: 0,
    cy: 0,
    key: chunkKey(0, 0),
    cells: activeCells.slice(),
    dirtyMesh: false,
    dirtySave: true,
    dirtyTerrain: false,
    dirtySectorMask: 0,
    generatedAt: 0,
  };
  assert.equal(PersistenceCoordinator.mergeFallbackChunkIntoActive(untouchedChunk, savedCells), true);
  assert.equal(untouchedChunk.dirtyMesh, true);
  assert.equal(untouchedChunk.dirtySectorMask, 0xffff);
  assert.equal(isCellExplored(untouchedChunk.cells[0]), true, 'explored bit from active chunk must be OR-merged');
  assert.equal(isCellExplored(untouchedChunk.cells[1]), false);
});
