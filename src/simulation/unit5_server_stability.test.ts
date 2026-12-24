import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import WebSocket from 'ws';
import { OnlineCombatPlayerView, OnlineCombatSystem } from '../../server/OnlineCombatSystem';
import { ServerWorldGenerator } from '../../server/WorldGenerator';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { StoredPlayerRecord, WorldRepository } from '../../server/storage/WorldRepository';
import {
  AUTOSAVE_INTERVAL_MS,
  ONLINE_REGULAR_MOB_CAP,
  ONLINE_REGULAR_MOB_SPAWN_RADIUS,
} from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';
import { DEFAULT_WORLD_CONFIG, getBiomeIdAt } from './WorldGenerator';

class MockSocket extends EventEmitter {
  public readyState = 1;
  public OPEN = 1;
  public bufferedAmount = 0;
  public sent: ServerToClientMessage[] = [];
  public closedCode: number | null = null;
  public closedReason: string | null = null;
  public closeCount = 0;

  public send(payload: string): void {
    this.sent.push(JSON.parse(payload) as ServerToClientMessage);
  }

  public close(code?: number, reason?: string): void {
    this.closeCount += 1;
    this.closedCode = code ?? 1000;
    this.closedReason = reason ?? '';
    this.readyState = 3;
  }

  public terminate(): void {
    this.close(1006, 'terminated');
  }

  public ping(): void {
    // no-op
  }
}

function makePlayerRecord(
  playerId: string,
  nickname: string,
  x: number,
  y: number,
  inventoryJson = '{}',
): StoredPlayerRecord {
  const now = Date.now();
  return {
    playerId,
    tokenHash: `hash_${playerId}`,
    nickname,
    x,
    y,
    hp: 100,
    inventoryJson,
    lastSeenAt: now,
  };
}

test('[P2-10] sendJson defers slow-consumer disconnect via microtask and suppresses duplicate sends while closing', async () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9501);
  const sessions = new WorldSessionManager(repo, sim, { authTimeoutMs: 0 });
  try {
    const ws = new MockSocket();
    sessions.handleConnection(ws as unknown as WebSocket, '198.51.100.50');
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'SlowClient' }));

    assert.equal(sessions.getConnectionCount(), 1);
    assert.equal(sim.getOnlinePlayerCount(), 1);
    const sentBefore = ws.sent.length;

    // Trigger >4MB slow-consumer path
    ws.bufferedAmount = 5 * 1024 * 1024;
    sessions.sendJson(ws as unknown as WebSocket, {
      type: 'pong',
      clientTime: 1,
      serverTime: 1,
    });

    // Must close socket immediately, yet NOT synchronously disconnect/detach player
    assert.equal(ws.closedCode, 1008);
    assert.equal(ws.closeCount, 1);
    assert.equal(ws.sent.length, sentBefore);
    assert.equal(sessions.getConnectionCount(), 1);
    assert.equal(sim.getOnlinePlayerCount(), 1);

    // Even if readyState were still OPEN, closing flag blocks duplicate closes or sends
    ws.readyState = ws.OPEN;
    sessions.sendJson(ws as unknown as WebSocket, {
      type: 'pong',
      clientTime: 2,
      serverTime: 2,
    });
    assert.equal(ws.closeCount, 1);
    assert.equal(ws.sent.length, sentBefore);

    // After microtask flush, handleDisconnect runs and detaches cleanly
    await Promise.resolve();
    assert.equal(sessions.getConnectionCount(), 0);
    assert.equal(sim.getOnlinePlayerCount(), 0);
  } finally {
    sessions.shutdown();
    repo.close();
  }
});

test('[P2-11] stepTickSafe catches injected tick exception without crashing and recovers on subsequent ticks', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9502);
  const origError = console.error;
  const origFlush = repo.flushDirtyBatch.bind(repo);
  let loggedError = false;
  console.error = () => {
    loggedError = true;
  };
  try {
    const record = makePlayerRecord('p_safe', 'SafeRunner', 4.5, 4.5);
    sim.attachPlayer(record, 'tok_safe', () => {});
    sim.setTile(4, 4, packCell(GroundId.Dirt, WallId.None, OverlayId.None));

    // Inject transient SQLITE_BUSY failure during autosave inside stepTick
    let threwOnce = false;
    repo.flushDirtyBatch = (batch) => {
      if (!threwOnce) {
        threwOnce = true;
        throw new Error('SQLITE_BUSY: database is locked');
      }
      return origFlush(batch);
    };

    const tickBefore = sim.getWorldTick();
    const failNow = Date.now() + AUTOSAVE_INTERVAL_MS + 5_000;
    const okFirst = sim.stepTickSafe(failNow);
    assert.equal(okFirst, false);
    assert.equal(threwOnce, true);
    assert.equal(loggedError, true);

    // Next tick recovers cleanly without process crash
    const okSecond = sim.stepTickSafe(failNow + 50);
    assert.equal(okSecond, true);
    assert.ok(sim.getWorldTick() > tickBefore + 1);
  } finally {
    repo.flushDirtyBatch = origFlush;
    console.error = origError;
    repo.close();
  }
});

test('[P2-12] OnlineCombatSystem distributes regular mob spawns across distant players via round-robin', () => {
  let simTimeSec = 0;
  const worldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 9503, hardMode: false };
  const walkableFloor = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  const p1: OnlineCombatPlayerView = {
    playerId: 'p1',
    x: 45.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    invulnSec: 0,
    blocking: false,
    dead: false,
    armor: 0,
    hasShield: false,
    blockReduction: 0,
    attackCooldownUntilMs: 0,
    swingUntilMs: 0,
  };
  const p2: OnlineCombatPlayerView = {
    playerId: 'p2',
    x: 245.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    invulnSec: 0,
    blocking: false,
    dead: false,
    armor: 0,
    hasShield: false,
    blockReduction: 0,
    attackCooldownUntilMs: 0,
    swingUntilMs: 0,
  };

  const combat = new OnlineCombatSystem({
    getWorldConfig: () => worldConfig,
    getSimTimeSec: () => simTimeSec,
    getPlayers: () => [p1, p2],
    getTile: () => walkableFloor,
    getLoadedTileFast: () => walkableFloor,
    getDefeatedBossCount: () => 0,
    getOnlinePlayerCount: () => 2,
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => 0,
    onDefeatedBossChanged: () => {},
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  // Run multiple spawn evaluation cycles (>1.8s apart)
  for (let i = 1; i <= 6; i++) {
    simTimeSec = i * 2.5;
    combat.step(0.05);
  }

  const regularMobs = combat.enemies.filter((e) => !e.isBoss && e.state !== 'dying');
  assert.ok(regularMobs.length > 0, 'Expected regular mobs to spawn');
  assert.ok(
    regularMobs.length <= ONLINE_REGULAR_MOB_CAP,
    `Expected <= ${ONLINE_REGULAR_MOB_CAP} regular mobs, got ${regularMobs.length}`,
  );

  const nearRadius = ONLINE_REGULAR_MOB_SPAWN_RADIUS + 12;
  const nearP1 = regularMobs.filter((e) => Math.hypot(e.x - p1.x, e.y - p1.y) <= nearRadius).length;
  const nearP2 = regularMobs.filter((e) => Math.hypot(e.x - p2.x, e.y - p2.y) <= nearRadius).length;

  assert.ok(nearP1 >= 2, `Expected regular mobs near p1, got ${nearP1}`);
  assert.ok(nearP2 >= 2, `Expected regular mobs near p2 (no starvation), got ${nearP2}`);
  assert.ok(
    nearP1 < ONLINE_REGULAR_MOB_CAP,
    `Expected p1 not to monopolize all ${ONLINE_REGULAR_MOB_CAP} regular mobs`,
  );
});

test('[P2-13] flushDirty defers dirty containers and deletions on chunks outside maxChunks slice until those chunks flush', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9504);
  try {
    const floor = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
    const invJson = JSON.stringify({
      hotbar: [{ itemId: 'wooden_chest', count: 5 }, null, null, null, null, null, null, null, null, null],
      inventory: new Array(30).fill(null),
      loadouts: [{}, {}, {}],
      activeLoadoutIndex: 0,
      selectedHotbarIndex: 0,
      tilesMined: 0,
      blocksPlaced: 0,
      permanentMaxHpBonus: 0,
      consumedPermanentHpIds: [],
    });

    // Pre-persist a chest on chunk (33, 0) so we can also test deferred container deletion
    const delTx = 33 * 16 + 4;
    const delTy = 4;
    const preChestId = `chest_${delTx}_${delTy}`;
    const preCells = new Uint32Array(256).fill(floor);
    preCells[delTy * 16 + (delTx - 33 * 16)] = packCell(GroundId.Dirt, WallId.None, OverlayId.WoodenChest);
    repo.flushDirtyBatch({
      chunks: [{ cx: 33, cy: 0, cells: preCells }],
      players: [],
      containers: [
        {
          id: preChestId,
          cx: 33,
          cy: 0,
          x: delTx,
          y: delTy,
          type: 'chest',
          dataJson: JSON.stringify({ label: 'OldChest', slots: new Array(18).fill(null) }),
        },
      ],
    });

    // Place player 1 near chunk (0, 0) and player 2 near chunk (34, 0)
    sim.attachPlayer(makePlayerRecord('p_c0', 'Builder0', 4.5, 5.5, invJson), 'tok_c0', () => {});
    sim.attachPlayer(
      makePlayerRecord('p_c34', 'Builder34', 34 * 16 + 4.5, 5.5, invJson),
      'tok_c34',
      () => {},
    );

    // Dirty 35 distinct chunks (cx = 0..34, cy = 0) in order
    for (let cx = 0; cx < 35; cx++) {
      sim.setTile(cx * 16 + 2, 2, floor);
    }
    sim.setTile(4, 4, floor);
    sim.setTile(34 * 16 + 4, 4, floor);

    const now = Date.now();
    // Place chest on chunk 0 (included in first 32 slice) and chunk 34 (deferred 35th chunk)
    assert.equal(sim.handlePlace('p_c0', 4, 4, 'wooden_chest', 1, now), true);
    assert.equal(sim.handlePlace('p_c34', 34 * 16 + 4, 4, 'wooden_chest', 1, now), true);

    // Delete pre-existing chest on deferred chunk 33 via mining with a player positioned nearby
    const minerInvJson = JSON.stringify({
      hotbar: [
        { itemId: 'copper_pickaxe', count: 1, durability: 180, maxDurability: 180 },
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
        null,
      ],
      inventory: new Array(30).fill(null),
      loadouts: [{}, {}, {}],
      activeLoadoutIndex: 0,
      selectedHotbarIndex: 0,
      tilesMined: 0,
      blocksPlaced: 0,
      permanentMaxHpBonus: 0,
      consumedPermanentHpIds: [],
    });
    sim.attachPlayer(
      makePlayerRecord('p_c33', 'Miner33', delTx + 0.5, delTy + 1.5, minerInvJson),
      'tok_c33',
      () => {},
    );
    sim.handleMine('p_c33', delTx, delTy, undefined, undefined, now);

    // First sliced flush (32 chunks): chunks 0..31 saved, chunks 32..34 deferred
    sim.flushDirty(now + 1000, 32);

    assert.equal(sim.getDirtyChunkCount(), 3);
    assert.ok(repo.loadChunk(0, 0) !== null, 'Chunk 0 should be saved in first slice');
    assert.equal(repo.loadContainersInChunk(0, 0).length, 1, 'Chest on saved chunk 0 should be persisted');

    assert.equal(repo.loadChunk(34, 0), null, 'Chunk 34 must remain deferred');
    assert.equal(
      repo.loadContainersInChunk(34, 0).length,
      0,
      'Chest on deferred chunk 34 must NOT be persisted before chunk 34',
    );
    assert.equal(
      repo.loadContainersInChunk(33, 0).length,
      1,
      'Deleted chest on deferred chunk 33 must NOT be deleted before chunk 33 flushes',
    );

    // Second flush persists deferred chunks 32..34 together with their container writes/deletions
    sim.flushDirty(now + 3000, 32);

    assert.equal(sim.getDirtyChunkCount(), 0);
    assert.ok(repo.loadChunk(34, 0) !== null, 'Chunk 34 should now be saved');
    assert.equal(
      repo.loadContainersInChunk(34, 0).length,
      1,
      'Chest on chunk 34 should be persisted atomically with chunk 34',
    );
    assert.equal(
      repo.loadContainersInChunk(33, 0).length,
      0,
      'Deleted chest on chunk 33 should be removed atomically when chunk 33 flushes',
    );
  } finally {
    repo.close();
  }
});

test('[P2-16] handleWarpAlly enforces biome-accurate wavy great_barrier check under radius 450 and ServerWorldGenerator handles >30 macro chunks', () => {
  const seed = 9505;
  const worldConfig = { ...DEFAULT_WORLD_CONFIG, seed, hardMode: false };

  // Find a deterministic tile with Math.hypot(tx, ty) < 450 inside wavy great_barrier
  let barrierTile: { tx: number; ty: number } | null = null;
  for (let deg = 0; deg < 360 && !barrierTile; deg++) {
    const rad = (deg * Math.PI) / 180;
    for (let r = 432; r <= 448; r++) {
      const tx = Math.round(Math.cos(rad) * r);
      const ty = Math.round(Math.sin(rad) * r);
      if (Math.hypot(tx, ty) >= 450) continue;
      if (getBiomeIdAt(tx, ty, worldConfig) === 'great_barrier') {
        barrierTile = { tx, ty };
        break;
      }
    }
  }
  assert.ok(barrierTile !== null, 'Expected to locate a great_barrier tile with radius < 450 due to boundary wave');

  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, seed);
  try {
    const p1Msgs: ServerToClientMessage[] = [];
    sim.attachPlayer(makePlayerRecord('p1', 'CorePlayer', 0.5, 0.5), 'tok_p1', (m) => p1Msgs.push(m));
    sim.attachPlayer(
      makePlayerRecord('p2', 'BarrierAlly', barrierTile.tx + 0.5, barrierTile.ty + 0.5),
      'tok_p2',
      () => {},
    );

    const now = Date.now() + 30_000;
    const blocked = sim.handleWarpAlly('p1', 'p2', now);
    assert.equal(blocked, false);
    assert.ok(
      p1Msgs.some((m) => m.type === 'error' && m.code === 'BARRIER_LOCKED'),
      'Expected BARRIER_LOCKED error for ally inside wavy great_barrier at radius < 450',
    );
  } finally {
    repo.close();
  }

  // Once great_barrier_unlocked = 1, warping to that same ally succeeds
  const repoUnlocked = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  repoUnlocked.setMeta('great_barrier_unlocked', '1');
  const simUnlocked = new WorldSimulation(repoUnlocked, seed);
  try {
    simUnlocked.attachPlayer(makePlayerRecord('p1', 'CorePlayer', 0.5, 0.5), 'tok_p1u', () => {});
    simUnlocked.attachPlayer(
      makePlayerRecord('p2', 'BarrierAlly', barrierTile.tx + 0.5, barrierTile.ty + 0.5),
      'tok_p2u',
      () => {},
    );
    const allowed = simUnlocked.handleWarpAlly('p1', 'p2', Date.now() + 30_000);
    assert.equal(allowed, true);
  } finally {
    repoUnlocked.close();
  }

  // Verify ServerWorldGenerator handles >30 distinct macro chunks cleanly and deterministically
  const gen = new ServerWorldGenerator(seed);
  const firstChunk = gen.generateChunk16(0, 0);
  assert.equal(firstChunk.length, 256);
  for (let m = 0; m < 40; m++) {
    const sub = gen.generateChunk16(m * 4, 0);
    assert.equal(sub.length, 256);
  }
  const firstChunkAgain = gen.generateChunk16(0, 0);
  assert.deepEqual(Array.from(firstChunkAgain), Array.from(firstChunk));
});
