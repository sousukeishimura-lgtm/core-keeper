import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  PersistenceCoordinator,
  SaveManagerLike,
  WorkerPersistenceBridge,
} from '../engine/PersistenceCoordinator';
import { WorldMapManager } from '../engine/WorldMapManager';
import { parseImportedSaveFile } from '../storage/ExportImport';
import { computeSwCacheVersion, injectSwPrecache } from '../../scripts/swPrecache';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';
import {
  CHUNK_SIZE,
  CHUNK_TILE_COUNT,
  GroundId,
  OverlayId,
  WallId,
  localIndex,
  packCell,
} from '../types/world';

function encodeBytesToBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

function makeValidBundleObject(chunkBytes = CHUNK_TILE_COUNT * 4) {
  const buf = new Uint8Array(chunkBytes);
  return {
    format: 'abyssal-core-save-v1',
    meta: {
      version: 3,
      worldId: 'default',
      config: { ...DEFAULT_WORLD_CONFIG, seed: 12345 },
      savedAt: Date.now(),
      playTimeSec: 120,
      player: {
        x: 0.5,
        y: 3.2,
        hp: 100,
        maxHp: 100,
        hunger: 80,
        maxHunger: 100,
        miningLevel: 1,
        miningXp: 0,
        miningXpNext: 100,
        meleeLevel: 1,
        meleeXp: 0,
        selectedHotbarIndex: 0,
        activeLoadoutIndex: 0,
        loadouts: [{}, {}, {}],
        hotbar: [null, null, null, null, null, null, null, null, null, null],
        inventory: [],
        tilesMined: 0,
        blocksPlaced: 0,
      },
      chests: [],
    },
    chunks: [
      {
        cx: 0,
        cy: 0,
        base64: encodeBytesToBase64(buf),
      },
    ],
  };
}

test('parseImportedSaveFile rejects corrupted chunk byte length (< 16384B)', async () => {
  const broken = makeValidBundleObject(1024); // way smaller than 16,384B
  const blob = new Blob([JSON.stringify(broken)], { type: 'application/json' });
  await assert.rejects(() => parseImportedSaveFile(blob), /サイズが不正/);
});

test('parseImportedSaveFile rejects missing player data or invalid hotbar/inventory', async () => {
  const missingPlayer = makeValidBundleObject();
  delete (missingPlayer.meta as Record<string, unknown>).player;
  const blob1 = new Blob([JSON.stringify(missingPlayer)], { type: 'application/json' });
  await assert.rejects(() => parseImportedSaveFile(blob1), /プレイヤーデータ/);

  const badSeed = makeValidBundleObject();
  (badSeed.meta.config as unknown as Record<string, unknown>).seed = 'not-a-number';
  const blob2 = new Blob([JSON.stringify(badSeed)], { type: 'application/json' });
  await assert.rejects(() => parseImportedSaveFile(blob2), /シード/);

  const badCoord = makeValidBundleObject();
  badCoord.chunks[0].cx = 1.5;
  const blob3 = new Blob([JSON.stringify(badCoord)], { type: 'application/json' });
  await assert.rejects(() => parseImportedSaveFile(blob3), /チャンク座標/);
});

test('parseImportedSaveFile accepts valid bundle with exact 16384B chunk buffer', async () => {
  const valid = makeValidBundleObject(CHUNK_TILE_COUNT * 4);
  const blob = new Blob([JSON.stringify(valid)], { type: 'application/json' });
  const parsed = await parseImportedSaveFile(blob);
  assert.equal(parsed.meta.config.seed, 12345);
  assert.equal(parsed.chunks.length, 1);
  assert.equal(parsed.chunks[0].buffer.byteLength, CHUNK_TILE_COUNT * 4);
});

test('PersistenceCoordinator.loadPersistedChunk prefers OPFS worker storage and falls back to IDB on miss', async () => {
  const idbCells = new Uint32Array(CHUNK_TILE_COUNT).fill(0x11111111);
  const opfsCells = new Uint32Array(CHUNK_TILE_COUNT).fill(0x22222222);
  let idbLoadCalls = 0;
  let workerCalls = 0;

  const mockSaveManager: SaveManagerLike = {
    requestPersistentStorage: async () => ({ persisted: true, usedKb: 0 }),
    getStorageUsageKb: async () => 0,
    loadSettings: () => ({ muted: false, lastSeed: 1 }),
    saveSettings: () => {},
    saveWorldMeta: async () => true,
    loadWorldMeta: async () => null,
    saveChunkFallback: async () => true,
    loadChunkFallback: async () => {
      idbLoadCalls++;
      return idbCells;
    },
    listAllFallbackChunks: async () => [],
    clearWorld: async () => {},
  };

  let workerFromStorage = true;
  let reqSeq = 0;
  const bridge: WorkerPersistenceBridge = {
    isOpfsWorkerReady: () => true,
    hasWorker: () => true,
    nextRequestId: () => ++reqSeq,
    postWorker: () => {},
    sendWorkerRequest: async (req) => {
      workerCalls++;
      if (req.type === 'LOAD_OR_GENERATE_CHUNK') {
        return {
          type: 'CHUNK_DATA',
          requestId: req.requestId,
          cx: req.cx,
          cy: req.cy,
          buffer: opfsCells.slice().buffer as ArrayBuffer,
          fromStorage: workerFromStorage,
          elapsedMs: 1,
        };
      }
      return null;
    },
  };

  const coord = new PersistenceCoordinator(mockSaveManager);

  // Case 1: OPFS has stored chunk (fromStorage === true) -> returns OPFS cells without IDB read
  const [resA, resB] = await Promise.all([
    coord.loadPersistedChunk('default', 3, -2, bridge),
    coord.loadPersistedChunk('default', 3, -2, bridge),
  ]);
  assert.equal(workerCalls, 1, 'concurrent calls for same chunk must deduplicate');
  assert.equal(idbLoadCalls, 0, 'must not query IDB when OPFS returned stored chunk');
  assert.equal(resA?.[0], 0x22222222);
  assert.equal(resB?.[0], 0x22222222);

  // Case 2: OPFS reports fromStorage === false -> falls back to IDB
  workerFromStorage = false;
  const fallbackRes = await coord.loadPersistedChunk('default', 4, -2, bridge);
  assert.equal(workerCalls, 2);
  assert.equal(idbLoadCalls, 1, 'must fall back to IDB when OPFS has no saved chunk');
  assert.equal(fallbackRes?.[0], 0x11111111);
});

test('WorldMapManager distinguishes HardenedSap, Generator, and OreBoulderCopper from ground color', () => {
  const manager = new WorldMapManager();
  const exploredFlag = 1; // bit 28 set via flags=1 in packCell

  const groundOnlyCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, exploredFlag);
  const sapCell = packCell(GroundId.Dirt, WallId.None, OverlayId.HardenedSap, 0, exploredFlag);
  const generatorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.Generator, 0, exploredFlag);
  const boulderCell = packCell(
    GroundId.Dirt,
    WallId.None,
    OverlayId.OreBoulderCopper,
    0,
    exploredFlag,
  );

  manager.updateTile(0, 0, groundOnlyCell, false);
  manager.updateTile(1, 0, sapCell, false);
  manager.updateTile(2, 0, generatorCell, false);
  manager.updateTile(3, 0, boulderCell, false);

  const payload = manager.getWorldMapData({
    playerX: 0,
    playerY: 0,
    bossSummaries: [],
    seed: DEFAULT_WORLD_CONFIG.seed,
    worldConfig: DEFAULT_WORLD_CONFIG,
  });

  const chunk0 = payload.exploredChunks.find((c) => c.cx === 0 && c.cy === 0);
  assert.ok(chunk0, 'expected explored chunk (0,0)');
  assert.equal(chunk0.colors.length, CHUNK_SIZE * CHUNK_SIZE);

  const groundColor = chunk0.colors[localIndex(0, 0)];
  const sapColor = chunk0.colors[localIndex(1, 0)];
  const genColor = chunk0.colors[localIndex(2, 0)];
  const boulderColor = chunk0.colors[localIndex(3, 0)];

  assert.notEqual(groundColor, 0, 'explored ground tile must have non-zero color');
  assert.notEqual(sapColor, groundColor, 'HardenedSap must be distinguishable from ground');
  assert.notEqual(genColor, groundColor, 'Generator must be distinguishable from ground');
  assert.notEqual(
    boulderColor,
    groundColor,
    'OreBoulderCopper must be distinguishable from ground',
  );
  assert.notEqual(sapColor, genColor, 'HardenedSap and Generator must have distinct colors');
});

test('SW precache injector injects build asset URLs and version hash cleanly into public/sw.js', () => {
  const swTemplatePath = path.resolve(process.cwd(), 'public/sw.js');
  const template = fs.readFileSync(swTemplatePath, 'utf8');
  const sampleAssets = ['./assets/index-abc123.js', './assets/index-def456.css', './assets/world.worker-789.js'];
  const version = computeSwCacheVersion(sampleAssets);
  const injected = injectSwPrecache(template, sampleAssets, version);

  assert.match(injected, new RegExp(`const CACHE_NAME = 'abyssal-core-${version}';`));
  assert.ok(injected.includes('./assets/index-abc123.js'), 'must include injected JS asset');
  assert.ok(injected.includes('./assets/index-def456.css'), 'must include injected CSS asset');
  assert.ok(
    injected.includes('./assets/world.worker-789.js'),
    'must include injected Worker asset',
  );
  assert.ok(
    !injected.includes('__PRECACHE_ASSETS__'),
    'placeholder marker must be replaced cleanly',
  );
  assert.ok(
    template.includes("url.pathname.endsWith('/icon.svg')") &&
      template.includes("url.pathname.endsWith('/manifest.webmanifest')"),
    'sw.js must apply Stale-While-Revalidate to non-hashed icon and manifest assets',
  );

  // If dist/sw.js already exists from a production build, verify its real precache entries too
  const distSwPath = path.resolve(process.cwd(), 'dist/sw.js');
  if (fs.existsSync(distSwPath)) {
    const distSw = fs.readFileSync(distSwPath, 'utf8');
    assert.ok(
      !distSw.includes('__PRECACHE_ASSETS__'),
      'dist/sw.js must not contain raw placeholder marker',
    );
    assert.match(distSw, /const PRECACHE_ASSETS = \[\"\.\/assets\//);
  }
});
