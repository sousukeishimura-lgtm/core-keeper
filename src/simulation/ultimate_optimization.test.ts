import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  BIOMES,
  BIOME_BY_ID,
  GROUND_DEFS,
  GROUND_WALKABLE,
  OVERLAY_BLOCKS_MOVEMENT,
  OVERLAY_DEFS,
  OVERLAY_IS_BRIDGE,
  WALL_BLOCKS_LIGHT,
  WALL_DEFS,
  getBiomeDef,
  getGroundDef,
  getOverlayDef,
  getWallDef,
} from '../data/registry';
import { AutomationSystem } from './AutomationSystem';
import { isRayOccluded, solveDynamicLightMap } from './LightingSolver';
import { DEFAULT_WORLD_CONFIG, generateChunkCells } from './WorldGenerator';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import type { ServerToClientMessage } from '../../shared/protocol';

const GOLDEN_CHUNK_HASHES: ReadonlyArray<[number, number, string]> = [
  [0, 0, '1465f89d0223e6dd'],
  [1, 0, '4cc64928c6587c60'],
  [2, 2, '93a40da6ff58f7e1'],
  [3, 5, 'ee93340b547b59b8'],
  [8, -3, 'c30663a1aff527e4'],
  [-4, 7, '9b8eedcec9bf0bca'],
  [12, 12, '51dad9cb04fcdcb6'],
];

const GOLDEN_LIGHTMAP_HASH = '872e02dbf3d1eba0';

test('[Opt-1] WorldGenerator produces bit-exact golden chunk hashes and registry dense lookups match Maps', () => {
  for (const b of BIOMES) {
    assert.strictEqual(getBiomeDef(b.id), BIOME_BY_ID.get(b.id));
  }
  for (const [id, def] of GROUND_DEFS.entries()) {
    assert.strictEqual(getGroundDef(id), def);
    assert.strictEqual(GROUND_WALKABLE[id], def.walkable ? 1 : 0);
  }
  for (const [id, def] of WALL_DEFS.entries()) {
    assert.strictEqual(getWallDef(id), def);
    assert.strictEqual(WALL_BLOCKS_LIGHT[id], def.blocksLight ? 1 : 0);
  }
  for (const [id, def] of OVERLAY_DEFS.entries()) {
    assert.strictEqual(getOverlayDef(id), def);
    assert.strictEqual(OVERLAY_BLOCKS_MOVEMENT[id], def.blocksMovement ? 1 : 0);
    assert.strictEqual(OVERLAY_IS_BRIDGE[id], def.isBridge ? 1 : 0);
  }

  for (const [cx, cy, expectedHash] of GOLDEN_CHUNK_HASHES) {
    const cells = generateChunkCells(cx, cy, DEFAULT_WORLD_CONFIG);
    const actualHash = crypto
      .createHash('sha256')
      .update(Buffer.from(cells.buffer, cells.byteOffset, cells.byteLength))
      .digest('hex')
      .slice(0, 16);
    assert.strictEqual(actualHash, expectedHash, `chunk(${cx},${cy}) hash diverged`);
  }
});

test('[Opt-2] LightingSolver matches golden hash with and without fillOpacityGrid and preserves diagonal corner seal', () => {
  const cells0 = generateChunkCells(0, 0, DEFAULT_WORLD_CONFIG);
  const isOpaque = (tx: number, ty: number): boolean => {
    const lx = ((tx % 64) + 64) % 64;
    const ly = ((ty % 64) + 64) % 64;
    return WALL_BLOCKS_LIGHT[(cells0[ly * 64 + lx] >>> 8) & 0xff] === 1;
  };
  const fillOpacityGrid = (
    originX: number,
    originY: number,
    size: number,
    outOpaque: Uint8Array,
  ): void => {
    for (let gy = 0; gy < size; gy++) {
      const rowOff = gy * size;
      for (let gx = 0; gx < size; gx++) {
        outOpaque[rowOff + gx] = isOpaque(originX + gx, originY + gy) ? 1 : 0;
      }
    }
  };
  const lights = [
    { x: 0.5, y: 0.5, radius: 14, intensity: 1.5, color: [1, 0.72, 0.38] as [number, number, number], flicker: 1 },
    { x: 10.5, y: -6.5, radius: 11, intensity: 1.2, color: [0.3, 0.85, 1] as [number, number, number], flicker: 0 },
    { x: -26.5, y: 2.5, radius: 12, intensity: 1.3, color: [1, 0.5, 0.2] as [number, number, number], flicker: 0 },
  ];

  const lmCallback = solveDynamicLightMap(0.5, 0.5, 48, [0.06, 0.07, 0.11], lights, isOpaque);
  const hashCallback = crypto.createHash('sha256').update(lmCallback.data).digest('hex').slice(0, 16);
  assert.strictEqual(hashCallback, GOLDEN_LIGHTMAP_HASH);

  const lmBatched = solveDynamicLightMap(
    0.5,
    0.5,
    48,
    [0.06, 0.07, 0.11],
    lights,
    isOpaque,
    new Uint8Array(48 * 48 * 4),
    fillOpacityGrid,
  );
  const hashBatched = crypto.createHash('sha256').update(lmBatched.data).digest('hex').slice(0, 16);
  assert.strictEqual(hashBatched, GOLDEN_LIGHTMAP_HASH);

  // Diagonal corner seal remains occluded in both standalone isRayOccluded and local-grid fast path
  const cornerOpaque = (tx: number, ty: number): boolean => (tx === 1 && ty === 0) || (tx === 0 && ty === 1);
  assert.strictEqual(isRayOccluded(0.5, 0.5, 1.5, 1.5, cornerOpaque), true);
  const cornerLm = solveDynamicLightMap(
    0.5,
    0.5,
    16,
    [0, 0, 0],
    [{ x: 0.5, y: 0.5, radius: 8, intensity: 1.5, color: [1, 1, 1], flicker: 0 }],
    cornerOpaque,
  );
  const tx = 1 - cornerLm.originX;
  const ty = 1 - cornerLm.originY;
  const off = (ty * 16 + tx) * 4;
  assert.strictEqual(cornerLm.data[off], 0);
  assert.strictEqual(cornerLm.data[off + 1], 0);
  assert.strictEqual(cornerLm.data[off + 2], 0);
});

test('[Opt-3] AutomationSystem tracks closedDoorCount, guards empty maps, and increments visualVersion', () => {
  const auto = new AutomationSystem();
  assert.strictEqual(auto.getDevice(0, 0), undefined);
  assert.strictEqual(auto.getBoulder(0, 0), undefined);
  assert.strictEqual(auto.hasClosedDoors(), false);
  assert.strictEqual(auto.isDoorBlocking(5, 5), false);

  const v0 = auto.visualVersion;
  auto.addDevice(5, 5, 'electric_door', 0, true);
  assert.ok(auto.visualVersion > v0);
  assert.strictEqual(auto.hasClosedDoors(), true);
  assert.strictEqual(auto.isDoorBlocking(5, 5), true);

  // Powering the door should clear closedDoorCount
  const v1 = auto.visualVersion;
  auto.addDevice(4, 5, 'generator', 1, false);
  assert.ok(auto.visualVersion > v1);
  assert.strictEqual(auto.hasClosedDoors(), false);
  assert.strictEqual(auto.isDoorBlocking(5, 5), false);

  // Removing generator closes the door again
  const v2 = auto.visualVersion;
  auto.removeDevice(4, 5, false);
  assert.ok(auto.visualVersion > v2);
  assert.strictEqual(auto.hasClosedDoors(), true);
  assert.strictEqual(auto.isDoorBlocking(5, 5), true);

  // Clearing resets everything cleanly
  const v3 = auto.visualVersion;
  auto.clear();
  assert.ok(auto.visualVersion > v3);
  assert.strictEqual(auto.hasClosedDoors(), false);
  assert.strictEqual(auto.isDoorBlocking(5, 5), false);
});

test('[Opt-4] Server WorldSimulation invalidates hot chunk cache on unload and skips remote bucketing for solo player', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-opt4-'));
  const dbPath = path.join(tmpDir, 'world.sqlite');
  const repo = new WorldRepository({ dbPath, baseDataDir: tmpDir, enableCloudSync: false });
  try {
    const sim = new WorldSimulation(repo);
    const farTileX = 160;
    const farTileY = 160;
    const markerCell = packCell(GroundId.Clay, WallId.Clay, OverlayId.None);
    sim.setTile(farTileX, farTileY, markerCell);
    assert.strictEqual(sim.getLoadedTileFast(farTileX, farTileY), markerCell);

    // Force-unload idle chunks and ensure hot chunk cache does not return stale cell
    const unloaded = sim.unloadIdleChunks(Date.now() + 60 * 60 * 1000, true);
    assert.ok(unloaded >= 1);
    assert.strictEqual(sim.getLoadedTileFast(farTileX, farTileY), 0);

    // Single-player stepTick broadcasts empty players array without error
    const received: ServerToClientMessage[] = [];
    const created = repo.createPlayer('SoloOpt', 0.5, 3.2);
    sim.attachPlayer(created.player, created.rawToken, (msg) => {
      received.push(msg);
    });
    sim.stepTick(Date.now());
    const snap = received.find((m) => m.type === 'state_snapshot');
    assert.ok(snap, 'expected state_snapshot for solo player');
    assert.deepStrictEqual(snap.players, []);
  } finally {
    repo.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[Opt-5] Renderer, Atlas, App, and Vite optimization structural invariants hold', () => {
  const chunkMeshSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/ChunkMeshManager.ts'),
    'utf8',
  );
  assert.match(chunkMeshSrc, /isWall \? 'attribute vec4 aUvFront;/);
  assert.match(chunkMeshSrc, /if \(glowWeight > 0\.001\)/);
  assert.match(chunkMeshSrc, /freezeStaticProp\(/);
  assert.match(chunkMeshSrc, /initIdentityInstanceMatrices\(/);
  assert.doesNotMatch(chunkMeshSrc, /gUvFront|gUvOverlay/);

  const sceneSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/SceneRenderer.ts'),
    'utf8',
  );
  for (const poolName of ['projectilePool', 'slashBurstPool', 'ringBurstPool', 'dashGhostPool']) {
    assert.match(sceneSrc, new RegExp(`private ${poolName}:`), `missing ${poolName}`);
  }
  assert.match(sceneSrc, /const CORE_RELIC_KEYS =/);
  assert.match(sceneSrc, /this\.chunkMeshes\.animateProps\(elapsedSec, focusX, focusZ\)/);

  const cattleSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/CattleRenderer.ts'),
    'utf8',
  );
  assert.match(cattleSrc, /private matPool = new Map</);

  const atlasSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/ProceduralAtlas.ts'),
    'utf8',
  );
  assert.match(atlasSrc, /uvRectCache/);
  assert.match(atlasSrc, /tileIconDataUrls/);

  const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
  assert.match(appSrc, /Suspense/);
  assert.match(appSrc, /lazy\(\(\) =>/);
  assert.match(appSrc, /import\('\.\/ui\/InventoryModal'\)/);
  assert.match(appSrc, /import\('\.\/ui\/WorldMapModal'\)/);

  const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  assert.match(viteSrc, /codeSplitting/);
  assert.match(viteSrc, /vendor-three/);
  assert.match(viteSrc, /vendor-react/);
  assert.match(viteSrc, /game-data/);
});

test('[Opt-6] Microbenchmark sanity for optimized WorldGenerator and LightingSolver', () => {
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) {
    const cells = generateChunkCells(i + 2, i - 1, DEFAULT_WORLD_CONFIG);
    assert.strictEqual(cells.length, 64 * 64);
  }
  const genMs = performance.now() - t0;
  assert.ok(genMs < 2000, `WorldGenerator x5 took unexpectedly long: ${genMs.toFixed(1)}ms`);

  const lights = Array.from({ length: 16 }, (_, i) => ({
    x: (i % 4) * 10 - 15 + 0.5,
    y: Math.floor(i / 4) * 10 - 15 + 0.5,
    radius: 14,
    intensity: 1.4,
    color: [1, 0.72, 0.38] as [number, number, number],
    flicker: 1,
  }));
  const out = new Uint8Array(48 * 48 * 4);
  const t1 = performance.now();
  for (let i = 0; i < 20; i++) {
    solveDynamicLightMap(0.5, 0.5, 48, [0.06, 0.07, 0.11], lights, () => false, out);
  }
  const lightMs = performance.now() - t1;
  assert.ok(lightMs < 2000, `LightingSolver x20 took unexpectedly long: ${lightMs.toFixed(1)}ms`);
});
