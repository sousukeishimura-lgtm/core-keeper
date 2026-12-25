import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { SCHEMA_VERSION, serverChunkCoord, serverChunkKey } from '../../shared/constants';
import {
  sanitizeChatText,
  sanitizeChestLabel,
  sanitizeCookedDishData,
  sanitizeNickname,
  sanitizeStringArray,
  stripControlAndBidi,
} from '../../shared/protocol';
import {
  ONLINE_SPATIAL_CELL_SIZE,
  buildSpatialGrid,
  forEachSpatialNeighbor,
} from '../../server/OnlineCombatSystem';
import {
  WorldSimulation,
  buildChunkSpatialBuckets,
  collectSubscribedFromChunkBuckets,
} from '../../server/WorldSimulation';
import { createAbyssalServer } from '../../server/server';
import { WorldRepository, validateSchemaVersion } from '../../server/storage/WorldRepository';
import { getSkillDef } from '../data/registry';
import { AutomationSystem } from './AutomationSystem';
import { isRayOccluded, solveDynamicLightMap } from './LightingSolver';
import { MobSpawnSystem } from './MobSpawnSystem';
import {
  allocateTalentPoint,
  computeHungerStatus,
  createInitialSkillsState,
  getSkillXpToNextLevel,
  getTotalTalentPoints,
  normalizeSkillsState,
  resetSkillTalents,
  stepWalkingHungerDrain,
} from './SurvivalSystem';
import { DroppedItem } from '../types/entity';
import { ChestEntity } from '../types/item';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

function cleanupSqliteFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    fs.rmSync(`${dbPath}${suffix}`, { force: true });
  }
}

test('[P2-18] spatial chunk buckets and combat grid match brute-force neighbor results exactly', () => {
  const players: Array<{ playerId: string; x: number; y: number }> = [];
  for (let i = 0; i < 64; i++) {
    players.push({
      playerId: `p_${i}`,
      x: ((i * 19) % 128) - 64 + 0.5,
      y: ((i * 29) % 128) - 64 + 0.5,
    });
  }
  // Include explicit negative and chunk-boundary points
  players.push(
    { playerId: 'neg_edge', x: -0.01, y: -0.01 },
    { playerId: 'pos_edge', x: 15.99, y: 16.01 },
    { playerId: 'origin', x: 0, y: 0 },
  );

  const buckets = buildChunkSpatialBuckets(players);
  for (const viewer of players) {
    const vcx = serverChunkCoord(Math.floor(viewer.x));
    const vcy = serverChunkCoord(Math.floor(viewer.y));
    const subscribedKeys = new Set<string>();
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        subscribedKeys.add(serverChunkKey(vcx + dx, vcy + dy));
      }
    }

    const bucketedIds = collectSubscribedFromChunkBuckets(
      buckets,
      subscribedKeys,
      (p) => p.playerId === viewer.playerId,
    )
      .map((p) => p.playerId)
      .sort();

    const bruteIds = players
      .filter((other) => {
        if (other.playerId === viewer.playerId) return false;
        const cKey = serverChunkKey(
          serverChunkCoord(Math.floor(other.x)),
          serverChunkCoord(Math.floor(other.y)),
        );
        return subscribedKeys.has(cKey);
      })
      .map((p) => p.playerId)
      .sort();

    assert.deepEqual(bucketedIds, bruteIds);
  }

  // Fixed-grid combat neighbor check across 64+ entities including negative & cell-boundary coordinates
  const entities: Array<{ uid: number; x: number; y: number }> = [];
  for (let i = 0; i < 70; i++) {
    entities.push({
      uid: i + 1,
      x: ((i * 7.3) % 48) - 24,
      y: ((i * 5.7) % 48) - 24,
    });
  }
  entities.push(
    { uid: 9001, x: -ONLINE_SPATIAL_CELL_SIZE - 0.1, y: ONLINE_SPATIAL_CELL_SIZE - 0.1 },
    { uid: 9002, x: -ONLINE_SPATIAL_CELL_SIZE + 0.1, y: ONLINE_SPATIAL_CELL_SIZE + 0.1 },
  );

  const grid = buildSpatialGrid(entities);
  const queryRadius = 4.2;
  for (const probe of entities) {
    const gridHits: number[] = [];
    forEachSpatialNeighbor(grid, probe.x, probe.y, (other) => {
      if (other.uid === probe.uid) return;
      if (Math.hypot(other.x - probe.x, other.y - probe.y) <= queryRadius) {
        gridHits.push(other.uid);
      }
    });
    gridHits.sort((a, b) => a - b);

    const bruteHits = entities
      .filter(
        (other) =>
          other.uid !== probe.uid && Math.hypot(other.x - probe.x, other.y - probe.y) <= queryRadius,
      )
      .map((e) => e.uid)
      .sort((a, b) => a - b);

    assert.deepEqual(gridHits, bruteHits);
  }
});

test('[P2-20] BiDi control chars are stripped and /api/health returns minimal response with iframe-safe headers', async () => {
  const bidiSamples = '\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069\u200e\u200f\u061c';
  assert.equal(stripControlAndBidi(`Hero${bidiSamples}Name`), 'HeroName');
  assert.equal(sanitizeNickname(`Ab\u202e${bidiSamples}cd`), 'Abcd');
  assert.equal(sanitizeChatText(`Hello\u2067World\u200f!`), 'HelloWorld!');
  assert.equal(sanitizeChestLabel(`\u202b宝箱\u202c`), '宝箱');
  assert.deepEqual(sanitizeStringArray([`${bidiSamples}`, `ok\u202e1`]), ['ok1']);

  const dish = sanitizeCookedDishData({
    pairKey: 'cave_berry+glow_mushroom',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    dishName: `\u202e特製\u2066シチュー\u2069`,
    quality: 'rare',
    dualGoldenBonus: false,
    hungerRestore: 20,
    hpRestore: 10,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [`\u202ecave_berry`],
    buffs: { durationSec: 30 },
  });
  assert.ok(dish);
  assert.equal(dish.dishName, '特製シチュー');
  assert.deepEqual(dish.permanentHpSourceIds, ['cave_berry']);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit15a-http-'));
  const dbPath = path.join(tmpDir, 'world.sqlite');
  let srv: Awaited<ReturnType<typeof createAbyssalServer>> | null = null;
  const prevDisable = process.env.DISABLE_FIRESTORE_SYNC;
  process.env.DISABLE_FIRESTORE_SYNC = 'true';
  try {
    srv = await createAbyssalServer({
      port: 0,
      dbPath,
      baseDataDir: tmpDir,
      attachVite: false,
      registerSignalHandlers: false,
    });
    const res = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.seed, undefined);
    assert.equal(body.journalMode, undefined);
    assert.equal(body.onlinePlayers, undefined);
    assert.equal(body.loadedChunks, undefined);
    assert.equal(body.dirtyChunks, undefined);
    assert.equal(body.worldTick, undefined);
    assert.deepEqual(body, { ok: true, status: 'ok' });

    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'strict-origin-when-cross-origin');
    assert.ok(res.headers.get('permissions-policy'));
    assert.equal(res.headers.get('x-frame-options'), null);
    const csp = res.headers.get('content-security-policy') ?? '';
    assert.ok(!csp.includes("frame-ancestors 'none'"));
  } finally {
    if (srv) await srv.shutdown();
    if (prevDisable === undefined) delete process.env.DISABLE_FIRESTORE_SYNC;
    else process.env.DISABLE_FIRESTORE_SYNC = prevDisable;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[P2-21] WorldRepository rejects unknown/future schema_version and WorldSimulation flushes only dirty meta keys', () => {
  assert.equal(validateSchemaVersion(String(SCHEMA_VERSION)), SCHEMA_VERSION);
  assert.throws(() => validateSchemaVersion(String(SCHEMA_VERSION + 1)), /schema_version/);
  assert.throws(() => validateSchemaVersion('0'), /schema_version/);
  assert.throws(() => validateSchemaVersion('abc'), /schema_version/);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit15a-meta-'));
  const futureDb = path.join(tmpDir, 'future.sqlite');
  const invalidDb = path.join(tmpDir, 'invalid.sqlite');
  const liveDb = path.join(tmpDir, 'live.sqlite');
  let repo: WorldRepository | null = null;
  try {
    // Seed future schema_version directly
    const rawFuture = new DatabaseSync(futureDb);
    rawFuture.exec('CREATE TABLE world_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    rawFuture.prepare('INSERT INTO world_meta (key, value) VALUES (?, ?)').run('schema_version', '999');
    rawFuture.close();
    assert.throws(
      () => new WorldRepository({ dbPath: futureDb, baseDataDir: tmpDir, enableCloudSync: false }),
      /Unsupported database schema_version: 999/,
    );

    const rawInvalid = new DatabaseSync(invalidDb);
    rawInvalid.exec('CREATE TABLE world_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);');
    rawInvalid.prepare('INSERT INTO world_meta (key, value) VALUES (?, ?)').run('schema_version', 'abc');
    rawInvalid.close();
    assert.throws(
      () => new WorldRepository({ dbPath: invalidDb, baseDataDir: tmpDir, enableCloudSync: false }),
      /Unsupported database schema_version: abc/,
    );

    repo = new WorldRepository({ dbPath: liveDb, baseDataDir: tmpDir, enableCloudSync: false });
    const sim = new WorldSimulation(repo);
    const flushedPayloads: Array<Record<string, string> | undefined> = [];
    const origFlushBatch = repo.flushDirtyBatch.bind(repo);
    repo.flushDirtyBatch = (payload) => {
      flushedPayloads.push(payload.meta ? { ...payload.meta } : undefined);
      return origFlushBatch(payload);
    };

    const p = repo.createPlayer('MetaTester', 0.5, 3.2);
    const rt = sim.attachPlayer(p.player, p.rawToken, () => {});
    assert.equal(sim.getDirtyMetaKeys().size, 0);

    sim.stepTick(10_000);
    assert.deepEqual(Array.from(sim.getDirtyMetaKeys()), ['world_tick']);
    sim.flushDirty(10_000);
    assert.deepEqual(Object.keys(flushedPayloads.at(-1) ?? {}), ['world_tick']);
    assert.equal(sim.getDirtyMetaKeys().size, 0);

    // Socketing a core marks only socketed_cores dirty (not defeated_bosses or world_tick)
    sim.setTile(0, 0, packCell(GroundId.Sanctuary, WallId.None, OverlayId.CorePedestal));
    rt.inventoryState.hotbar[0] = { itemId: 'core_slime', count: 1 };
    assert.equal(sim.handleSocketCore(p.player.playerId, 'core_slime', 10_100), true);
    assert.deepEqual(Array.from(sim.getDirtyMetaKeys()), ['socketed_cores']);
    sim.flushDirty(10_100);
    assert.deepEqual(Object.keys(flushedPayloads.at(-1) ?? {}), ['socketed_cores']);
  } finally {
    repo?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[P3-19] optimized AutomationSystem power network and MobSpawnSystem stay deterministic and exact', () => {
  const autoNoLogic = new AutomationSystem();
  autoNoLogic.addDevice(0, 0, 'generator', 1, true);
  autoNoLogic.addDevice(1, 0, 'wire', 1, true);
  autoNoLogic.addDevice(2, 0, 'cross_circuit', 1, true);
  autoNoLogic.addDevice(3, 0, 'wire', 1, true);
  autoNoLogic.addDevice(2, 1, 'wire', 1, true);
  autoNoLogic.evaluatePowerNetwork();
  assert.equal(autoNoLogic.getDevice(0, 0)?.power, 23);
  assert.equal(autoNoLogic.getDevice(1, 0)?.power, 22);
  assert.equal(autoNoLogic.getDevice(2, 0)?.powerEW, 21);
  assert.equal(autoNoLogic.getDevice(2, 0)?.powerNS, 0);
  assert.equal(autoNoLogic.getDevice(3, 0)?.power, 20);
  assert.equal(autoNoLogic.getDevice(2, 1)?.power, 0);

  // With logic circuit (requires exactly 2 powered inputs from sides other than dir=1 output)
  const autoLogic = new AutomationSystem();
  autoLogic.addDevice(0, 0, 'generator', 1, true);
  autoLogic.addDevice(0, 1, 'wire', 1, true);
  autoLogic.addDevice(1, 1, 'logic_circuit', 1, true); // outputs East (dir=1)
  autoLogic.addDevice(1, 0, 'wire', 1, true);
  autoLogic.addDevice(2, 1, 'electric_lamp', 1, true);
  autoLogic.evaluatePowerNetwork();
  // West (0,1)=22 and North (1,0)=22 -> logic outputs 21 to East lamp
  assert.equal(autoLogic.getDevice(1, 1)?.power, 21);
  assert.equal(autoLogic.getDevice(2, 1)?.power, 21);

  // stepInternal works cleanly with no powered robot arms and updates fish_trap without exceeding cap
  autoLogic.addDevice(5, 5, 'fish_trap', 1, true);
  const dropped: DroppedItem[] = [];
  const chests = new Map<string, ChestEntity>();
  autoLogic.tick(25.0, {
    droppedItems: dropped,
    chests,
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: (_c, _id, count) => count,
  });
  const trap = autoLogic.getDevice(5, 5)!;
  const totalCaught = Object.values(trap.trapStorage ?? {}).reduce((a, b) => a + b, 0);
  assert.equal(totalCaught, 1);

  // Deterministic MobSpawnSystem run with squared-distance early exit
  const makeRng = (seed: number) => {
    let s = seed >>> 0;
    return () => {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      return s / 4294967296;
    };
  };
  const spawnerA = new MobSpawnSystem();
  const spawnerB = new MobSpawnSystem();
  const resA = spawnerA.evaluateSpawns({
    playerX: 40,
    playerY: 40,
    simTimeSec: 2000,
    activeRegularMobCount: 0,
    maxRegularMobs: 6,
    maxRadiusTiles: 48,
    getBiomeId: () => 'primordial_dirt',
    isWalkable: () => true,
    rng: makeRng(42),
  });
  const resB = spawnerB.evaluateSpawns({
    playerX: 40,
    playerY: 40,
    simTimeSec: 2000,
    activeRegularMobCount: 0,
    maxRegularMobs: 6,
    maxRadiusTiles: 48,
    getBiomeId: () => 'primordial_dirt',
    isWalkable: () => true,
    rng: makeRng(42),
  });
  assert.ok(resA.length > 0 && resA.length <= 6);
  assert.deepEqual(resA, resB);
  for (const c of resA) {
    const pd = Math.hypot(c.tx - 40, c.ty - 40);
    assert.ok(pd >= 11 && pd <= 48, `Expected spawn dist in [11, 48], got ${pd}`);
    assert.ok(Math.hypot(c.tx, c.ty) > 12, 'Spawn must stay outside core safe radius');
  }
});

test('[P6-04] SQLite test helpers stay under os.tmpdir() and leave no workspace artifacts', () => {
  const testDir = path.resolve(process.cwd(), 'src/simulation');
  const testFiles = fs.readdirSync(testDir).filter((f) => f.endsWith('.test.ts'));
  for (const file of testFiles) {
    if (file === 'unit15a_perf_security_tests.test.ts') continue;
    const src = fs.readFileSync(path.join(testDir, file), 'utf8');
    assert.ok(!src.includes('data/test-tmp'), `${file} must not reference data/test-tmp`);
    assert.ok(
      !/path\.resolve\(\s*process\.cwd\(\)\s*,\s*['"]data['"]/.test(src),
      `${file} must not write temp SQLite files inside workspace data/`,
    );
  }
  assert.equal(fs.existsSync(path.resolve(process.cwd(), 'data/test-tmp')), false);

  const dbPath = path.join(
    os.tmpdir(),
    `abyssal_unit15a_hygiene_${process.pid}_${Date.now()}.sqlite`,
  );
  let repo: WorldRepository | null = null;
  try {
    repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    repo.setMeta('world_tick', '7');
  } finally {
    repo?.close();
    cleanupSqliteFiles(dbPath);
  }
  for (const suffix of ['', '-wal', '-shm']) {
    assert.equal(fs.existsSync(`${dbPath}${suffix}`), false);
  }
});

test('[P6-05] LightingSolver handles same-tile, diagonal corner seal, wall lighting, and outBuffer reuse', () => {
  // Same tile never occluded
  assert.equal(isRayOccluded(2.5, 2.5, 2.8, 2.2, () => true), false);

  // Diagonal corner sealed by two opaque flanking walls blocks light
  const sealedWalls = new Set(['3,2', '2,3']);
  assert.equal(
    isRayOccluded(2.5, 2.5, 3.5, 3.5, (tx, ty) => sealedWalls.has(`${tx},${ty}`)),
    true,
  );
  // Single flanking wall does NOT seal diagonal ray
  const singleWall = new Set(['3,2']);
  assert.equal(
    isRayOccluded(2.5, 2.5, 3.5, 3.5, (tx, ty) => singleWall.has(`${tx},${ty}`)),
    false,
  );
  // Destination wall tile itself is still lit (returns false)
  assert.equal(
    isRayOccluded(0.5, 0.5, 2.5, 0.5, (tx, ty) => tx === 2 && ty === 0),
    false,
  );

  // solveDynamicLightMap reuses provided outBuffer, skips tiny/zero lights, and dims wall rims to 0.88x
  const size = 9;
  const reusable = new Uint8Array(size * size * 4);
  const outFloor = solveDynamicLightMap(
    4.5,
    4.5,
    size,
    [0, 0, 0],
    [
      { x: 4.5, y: 4.5, radius: 6, intensity: 1, color: [1, 1, 1] },
      { x: 4.5, y: 4.5, radius: 0.05, intensity: 10, color: [1, 0, 0] },
      { x: 4.5, y: 4.5, radius: 6, intensity: 0.005, color: [0, 1, 0] },
    ],
    () => false,
    reusable,
  );
  assert.strictEqual(outFloor.data, reusable);
  const centerOff = (4 * size + 4) * 4;
  assert.ok(outFloor.data[centerOff] > 180);
  // Red/green/blue must stay equal (zero-radius red and tiny-intensity green skipped)
  assert.equal(outFloor.data[centerOff], outFloor.data[centerOff + 1]);
  assert.equal(outFloor.data[centerOff + 1], outFloor.data[centerOff + 2]);

  const floorLum = outFloor.data[(4 * size + 5) * 4];
  const outWall = solveDynamicLightMap(
    4.5,
    4.5,
    size,
    [0, 0, 0],
    [{ x: 4.5, y: 4.5, radius: 6, intensity: 1, color: [1, 1, 1] }],
    (tx, ty) => tx === 5 && ty === 4,
  );
  const wallLum = outWall.data[(4 * size + 5) * 4];
  assert.ok(wallLum < floorLum, `Expected wall rim ${wallLum} < open floor ${floorLum}`);
});

test('[P6-05] SurvivalSystem enforces cooking 5000 XP sum, normalization clamps, hunger boundaries, and talent reset guards', () => {
  let cookingTotal = 0;
  for (let lvl = 1; lvl <= 99; lvl++) {
    cookingTotal += getSkillXpToNextLevel('cooking', lvl);
  }
  assert.equal(cookingTotal, 5000);
  assert.equal(getSkillXpToNextLevel('cooking', 100), 0);

  // normalizeSkillsState clamps corrupt levels/XP, strips unknown talents, and caps spent points to level budget
  const miningDef = getSkillDef('mining');
  const firstTalent = miningDef.talents[0];
  const normalized = normalizeSkillsState({
    mining: {
      level: 10, // budget = 2 points
      xp: Number.NaN,
      totalXp: -50,
      xpNext: 99999,
      talents: {
        [firstTalent.id]: 99,
        nonexistent_talent: 5,
      },
    },
    cooking: {
      level: 500, // clamped to 100
      xp: 12,
      totalXp: 5000,
      xpNext: 10,
      talents: {},
    },
  });
  assert.equal(normalized.mining.level, 10);
  assert.equal(normalized.mining.xp, 0);
  assert.equal(normalized.mining.totalXp, 0);
  assert.equal(normalized.mining.talents[firstTalent.id], getTotalTalentPoints(10));
  assert.equal(normalized.mining.talents.nonexistent_talent, undefined);
  assert.equal(normalized.cooking.level, 100);
  assert.equal(normalized.cooking.xpNext, 0);

  // Hunger boundaries
  assert.equal(computeHungerStatus(75).state, 'well_fed');
  assert.equal(computeHungerStatus(74).state, 'normal');
  assert.equal(computeHungerStatus(25).state, 'normal');
  assert.equal(computeHungerStatus(24).state, 'starving');
  assert.equal(computeHungerStatus(0).damageMultiplier, 0.75);
  assert.equal(computeHungerStatus(50, 99).wellFedThreshold, 50);
  assert.equal(computeHungerStatus(50, 99).state, 'well_fed');

  // Walking hunger drain boundaries
  assert.deepEqual(stepWalkingHungerDrain(19, 5, { isMounted: true }), {
    hungerLost: 0,
    nextWalkAccum: 19,
  });
  assert.deepEqual(stepWalkingHungerDrain(5, -3), { hungerLost: 0, nextWalkAccum: 5 });
  assert.deepEqual(stepWalkingHungerDrain(15, 10, { casualMode: false }), {
    hungerLost: 1,
    nextWalkAccum: 5,
  });
  assert.deepEqual(stepWalkingHungerDrain(15, 10, { casualMode: true }), {
    hungerLost: 0,
    nextWalkAccum: 25,
  });

  // Talent reset guards
  const skills = createInitialSkillsState();
  skills.mining.level = 10;
  assert.equal(resetSkillTalents(skills, 'mining', 500).ok, false); // zero spent
  assert.equal(allocateTalentPoint(skills, 'mining', firstTalent.id).ok, true);
  assert.equal(resetSkillTalents(skills, 'mining', 199).ok, false); // insufficient coins
  const okReset = resetSkillTalents(skills, 'mining', 200);
  assert.equal(okReset.ok, true);
  assert.equal(okReset.coinsSpent, 200);
  assert.equal(okReset.refundedPoints, 1);
  assert.deepEqual(skills.mining.talents, {});
});
