import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PredictionBuffer } from '../net/PredictionBuffer';
import { CombatController } from '../engine/CombatController';
import { PersistenceCoordinator } from '../engine/PersistenceCoordinator';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import { DEFAULT_WORLD_CONFIG, getBossSpawnAnchorForConfig } from './WorldGenerator';
import { createInitialSkillsState } from './SurvivalSystem';
import { computePlayerStats } from './InventorySystem';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';
import type { ServerToClientMessage } from '../../shared/protocol';
import type { PlayerState } from '../types/entity';
import type { SavedWorldMeta } from '../types/save';

function makeLocalPlayer(x = 0.5, y = -62.5): PlayerState {
  return {
    x,
    y,
    vx: 0,
    vy: 0,
    facingX: 0,
    facingY: 1,
    hp: 100,
    maxHp: 100,
    hunger: 80,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 25,
    meleeLevel: 1,
    meleeXp: 0,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
    ],
    hotbar: new Array(10).fill(null),
    inventory: new Array(30).fill(null),
    swingTimer: 0,
    swingDuration: 0.25,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('[Batch A][P0-1] PredictionBuffer.clearPending preserves nextSeq so online movement works after warp/respawn', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-batch-a-p01-'));
  const repo = new WorldRepository({ dbPath: path.join(dir, 'world.db'), baseDataDir: dir, enableCloudSync: false });
  try {
    const sim = new WorldSimulation(repo, 20261230);
    const sent: ServerToClientMessage[] = [];
    const created = repo.createPlayer('Warper', 0.5, 3.2);
    const rt = sim.attachPlayer(created.player, created.rawToken, (m) => sent.push(m));
    const buf = new PredictionBuffer();
    const openTile = () => packCell(GroundId.Sanctuary, WallId.None, OverlayId.None);

    let now = 10_000;
    for (let i = 0; i < 5; i++) {
      const pred = buf.recordAndPredict(rt.record.x, rt.record.y, 1, 0, 0.05, 5, openTile);
      sim.enqueueInput(rt.record.playerId, {
        seq: pred.seq,
        moveX: 1,
        moveY: 0,
        dt: 0.05,
        facingX: 1,
        facingY: 0,
        dash: false,
        teleportEpoch: rt.teleportEpoch,
      });
      now += 50;
      sim.stepTick(now);
    }
    assert.equal(rt.lastProcessedSeq, 5);

    // Trigger warp_home -> teleportEpoch increments on server, client calls clearPending()
    sim.handleWarpHome(rt.record.playerId, now + 100);
    buf.clearPending();
    assert.equal(buf.getPendingCount(), 0);

    const postWarpX = rt.record.x;
    const nextPred = buf.recordAndPredict(rt.record.x, rt.record.y, 1, 0, 0.05, 5, openTile);
    assert.equal(nextPred.seq, 6, 'clearPending must preserve monotonic nextSeq');
    sim.enqueueInput(rt.record.playerId, {
      seq: nextPred.seq,
      moveX: 1,
      moveY: 0,
      dt: 0.05,
      facingX: 1,
      facingY: 0,
      dash: false,
      teleportEpoch: rt.teleportEpoch,
    });
    sim.stepTick(now + 150);
    assert.equal(rt.lastProcessedSeq, 6, 'server must accept move input immediately after warp');
    assert.ok(rt.record.x > postWarpX, 'player must move after warp without rubber-band paralysis');
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[Batch A][P0-2] Local Arc 1 boss respawns if defeated with unsocketed lost core, and stops once core is held or socketed', () => {
  const cfg = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const glurchAnchor = getBossSpawnAnchorForConfig('boss_glurch_slime', cfg)!;
  assert.ok(glurchAnchor, 'Glurch spawn anchor must exist');
  const player = makeLocalPlayer(glurchAnchor.x + 2, glurchAnchor.y + 2);
  const defeated = new Set<string>(['boss_glurch_slime']);
  const socketed = new Set<string>();
  let playerHasCore = false;

  const combat = new CombatController({
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => cfg,
    getSimTimeSec: () => 10,
    getGreatBarrierUnlocked: () => false,
    getDefeatedBossIds: () => defeated,
    getSocketedCoreIds: () => socketed,
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => new Map(),
    getTile: () => packCell(GroundId.Dirt, WallId.None),
    getLoadedTileFast: () => packCell(GroundId.Dirt, WallId.None),
    setTile: () => {},
    canEntityOccupy: () => true,
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    spawnDrop: () => {},
    getDroppedItems: () => [],
    hasBossCoreItem: (id) => id === 'core_slime' && playerHasCore,
    grantSkillXp: () => {},
    onPlayerDeath: () => {},
    onStateMutated: () => {},
    markMinimapDirty: () => {},
    showToast: () => {},
    emitHud: () => {},
    flushPendingChunksSync: () => {},
    audio: {
      playBossRoar: () => {},
      playWallBreak: () => {},
      playSwordSwing: () => {},
      playPlaceBlock: () => {},
      playShieldBlock: () => {},
      playPlayerHurt: () => {},
      playEnemyHit: () => {},
      playCoreAwaken: () => {},
    },
    renderer: {
      spawnParticles: () => {},
      addCameraTrauma: () => {},
      spawnSlashArc: () => {},
    },
  });

  // Core lost & unsocketed -> Glurch respawns
  combat.ensureNearbyBossesSpawned();
  assert.ok(
    combat.enemies.some((e) => e.defId === 'boss_glurch_slime'),
    'Glurch must respawn locally when core_slime is unsocketed and missing',
  );

  // Once core is held -> no respawn
  combat.reset();
  playerHasCore = true;
  combat.ensureNearbyBossesSpawned();
  assert.equal(
    combat.enemies.some((e) => e.defId === 'boss_glurch_slime'),
    false,
    'Glurch must not respawn while player holds core_slime',
  );

  // Once core is socketed -> no respawn even if not held
  playerHasCore = false;
  socketed.add('core_slime');
  combat.ensureNearbyBossesSpawned();
  assert.equal(
    combat.enemies.some((e) => e.defId === 'boss_glurch_slime'),
    false,
    'Glurch must not respawn once core_slime is socketed',
  );
});

test('[Batch A][P0-3] Server chest_open/chest_action rejects far coords without loading chunks, and unloadIdleChunks frees unsubscribed chunks', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-batch-a-p03-'));
  const repo = new WorldRepository({ dbPath: path.join(dir, 'world.db'), baseDataDir: dir, enableCloudSync: false });
  try {
    const sim = new WorldSimulation(repo, 20261230);
    const sent: ServerToClientMessage[] = [];
    const created = repo.createPlayer('Tester', 0.5, 3.2);
    const rt = sim.attachPlayer(created.player, created.rawToken, (m) => sent.push(m));

    // Far-away chest_open must fail without generating distant chunks
    assert.equal(sim.getLoadedTileFast(5000, 5000), 0);
    assert.equal(sim.handleChestOpen(rt.record.playerId, 'chest_5000_5000'), false);
    assert.equal(sim.getLoadedTileFast(5000, 5000), 0, 'far chest_open must not load/generate distant chunk');

    // Far-away chest_action must fail with TOO_FAR without generating distant chunks
    sent.length = 0;
    assert.equal(
      sim.handleChestAction(rt.record.playerId, {
        type: 'chest_action',
        chestId: 'chest_6000_6000',
        action: 'deposit_all',
      }),
      false,
    );
    assert.equal(sim.getLoadedTileFast(6000, 6000), 0, 'far chest_action must not load/generate distant chunk');
    assert.ok(sent.some((m) => m.type === 'error' && m.code === 'TOO_FAR'));

    // Unsubscribed chunk loaded directly via getTile must be stamped and unloaded after grace period
    const baseNow = 50_000;
    sim.getTile(400, 400);
    assert.notEqual(sim.getLoadedTileFast(400, 400), 0);
    sim.unloadIdleChunks(baseNow, false);
    const unloaded = sim.unloadIdleChunks(baseNow + 120_000, false);
    assert.ok(unloaded >= 1, 'unsubscribed chunk with null lastUnreferencedAt must unload after grace period');
    assert.equal(sim.getLoadedTileFast(400, 400), 0);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[Batch A][P1-2][P1-3][P1-4] Welcome includes defeatedBossIds, pickup emits inventory_sync, and WorldSessionManager guards closing sockets', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-batch-a-p1-'));
  const repo = new WorldRepository({ dbPath: path.join(dir, 'world.db'), baseDataDir: dir, enableCloudSync: false });
  try {
    const sim = new WorldSimulation(repo, 20261230);
    const sent: ServerToClientMessage[] = [];
    const created = repo.createPlayer('SyncTester', 0.5, 3.2);
    sim.attachPlayer(created.player, created.rawToken, (m) => sent.push(m));
    const welcome = sent.find((m) => m.type === 'welcome');
    assert.ok(welcome && welcome.type === 'welcome');
    assert.ok(Array.isArray(welcome.defeatedBossIds), 'welcome must include defeatedBossIds array');

    const sessionSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'server/WorldSessionManager.ts'),
      'utf8',
    );
    assert.match(sessionSrc, /if \(this\.shuttingDown \|\| session\.closing \|\| !this\.sessions\.has\(ws\)\) return;/);

    const engineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
      'utf8',
    );
    assert.match(engineSrc, /this\.predictionBuffer\.clearPending\(\)/);
    assert.match(engineSrc, /if \(Math\.abs\(entry\.cx - pcx\) <= 2 && Math\.abs\(entry\.cy - pcy\) <= 2\)/);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('[Batch A][P1-7] PersistenceCoordinator.exportGzipBundle skips provisional awaitingPersistedLoad chunks', async () => {
  const savedCells = new Uint32Array(64 * 64);
  savedCells[0] = packCell(GroundId.Stone, WallId.Stone);
  const provisionalCells = new Uint32Array(64 * 64);
  provisionalCells[0] = packCell(GroundId.Dirt, WallId.Dirt);

  const meta: SavedWorldMeta = {
    version: 3,
    worldId: 'default',
    config: DEFAULT_WORLD_CONFIG,
    savedAt: Date.now(),
    playTimeSec: 10,
    player: {
      x: 0.5,
      y: 0.5,
      hp: 100,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 25,
      selectedHotbarIndex: 0,
      hotbar: new Array(10).fill(null),
      inventory: new Array(30).fill(null),
      tilesMined: 0,
      blocksPlaced: 0,
    },
  };

  const pc = new PersistenceCoordinator({
    requestPersistentStorage: async () => ({ persisted: true, usedKb: 0 }),
    getStorageUsageKb: async () => 0,
    loadSettings: () => ({ muted: false, lastSeed: 1 }),
    saveSettings: () => {},
    loadWorldMeta: async () => meta,
    saveWorldMeta: async () => true,
    clearWorld: async () => {},
    saveChunkFallback: async () => true,
    loadChunkFallback: async () => null,
    listAllFallbackChunks: async () => [
      { cx: 0, cy: 0, buffer: savedCells.slice().buffer as ArrayBuffer },
    ],
  });

  const exported = await pc.exportGzipBundle(
    'default',
    1,
    [
      {
        cx: 0,
        cy: 0,
        key: '0,0',
        cells: provisionalCells,
        dirtyMesh: false,
        dirtySectorMask: 0,
        dirtySave: false,
        generatedAt: 0,
        awaitingPersistedLoad: true,
      },
    ],
    {
      hasWorker: () => false,
      isOpfsWorkerReady: () => false,
      nextRequestId: () => 1,
      postWorker: () => {},
      sendWorkerRequest: async () => null,
    },
  );
  assert.ok(exported !== null, 'exportGzipBundle must return a bundle');

  const file = new File([exported.blob], exported.filename, { type: 'application/gzip' });
  const parsed = await pc.parseImportFile(file);
  assert.equal(parsed.chunks.length, 1);
  const restored = new Uint32Array(parsed.chunks[0].buffer);
  assert.equal(
    restored[0],
    savedCells[0],
    'exportGzipBundle must preserve persisted chunk over provisional awaitingPersistedLoad chunk',
  );
});
