import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {
  canOccupyShared,
  isBlockingPlaceableItem,
  isCellWalkableShared,
  isSpawnProtectedTile,
  stepPlayerPositionShared,
} from '../../shared/collision';
import {
  AOI_RADIUS_CHUNKS,
  CHUNK_UNLOAD_GRACE_MS,
  ONLINE_BLOCK_SPEED_MULTIPLIER,
  ONLINE_CHAT_COOLDOWN_MS,
  ONLINE_CHAT_MAX_LENGTH,
  ONLINE_MAX_ATTACK_TOKENS,
  ONLINE_PLAYER_MAX_HP,
  ONLINE_PLAYER_SPEED,
  ONLINE_WARP_HOME_COOLDOWN_MS,
  SERVER_CHUNK_SIZE,
  SERVER_TICK_DT,
  serverChunkCoord,
  serverChunkKey,
} from '../../shared/constants';
import { ServerToClientMessage, sanitizeChatText, sanitizeNickname } from '../../shared/protocol';
import { getEnemyDef } from '../data/registry';
import { PredictionBuffer } from '../net/PredictionBuffer';
import { computeStagedEnemyMultipliers, getScaledEnemyStats } from './CombatSystem';
import { DEFAULT_WORLD_CONFIG, getBossSpawnAnchorForConfig } from './WorldGenerator';
import {
  GroundId,
  OverlayId,
  WallId,
  getWallId,
  packCell,
} from '../types/world';
import { ChunkProjector } from '../../server/ChunkProjector';
import { ServerWorldGenerator } from '../../server/WorldGenerator';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import { SlidingRateLimiter } from '../../server/WorldSessionManager';
import { createAbyssalServer } from '../../server/server';

const OPEN_DIRT = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);
const SOLID_WALL = packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None, 0, 0);
const WATER_TILE = packCell(GroundId.Water, WallId.None, OverlayId.None, 0, 0);
const BRIDGE_WATER = packCell(GroundId.Water, WallId.None, OverlayId.WoodBridge, 0, 0);

function tempDbPath(prefix: string): string {
  const unique = `${prefix}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`;
  return path.join(os.tmpdir(), unique);
}

function cleanupSqliteFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    try {
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } catch {
      // Ignore best-effort cleanup errors
    }
  }
}

test('shared/collision: walkability, wall blocking, bridge crossing, and axis sliding', () => {
  assert.equal(isCellWalkableShared(OPEN_DIRT), true);
  assert.equal(isCellWalkableShared(SOLID_WALL), false);
  assert.equal(isCellWalkableShared(WATER_TILE), false);
  assert.equal(isCellWalkableShared(BRIDGE_WATER), true);
  assert.equal(isCellWalkableShared(0), false);

  const map = (tx: number) => (tx >= 2 ? SOLID_WALL : OPEN_DIRT);
  assert.equal(canOccupyShared(1.5, 1.5, map, 0.28), true);
  assert.equal(canOccupyShared(2.1, 1.5, map, 0.28), false);

  // Moving diagonally into a vertical wall at x=2 should slide along Y without penetrating x=2
  const res = stepPlayerPositionShared(
    1.65,
    1.5,
    { moveX: 1, moveY: 1, dt: 0.05, speed: ONLINE_PLAYER_SPEED },
    map,
    0.28,
  );
  assert.equal(res.collidedX, true);
  assert.equal(res.collidedY, false);
  assert.ok(res.x <= 1.72, `expected x <= 1.72, got ${res.x}`);
  assert.ok(res.y > 1.5, `expected y > 1.5, got ${res.y}`);
});

test('PredictionBuffer: replays unacked inputs and snaps only beyond threshold', () => {
  const openMap = () => OPEN_DIRT;
  const buf = new PredictionBuffer();

  const p1 = buf.recordAndPredict(0.5, 3.2, 1, 0, SERVER_TICK_DT, ONLINE_PLAYER_SPEED, openMap);
  const p2 = buf.recordAndPredict(p1.x, p1.y, 1, 0, SERVER_TICK_DT, ONLINE_PLAYER_SPEED, openMap);
  assert.equal(buf.getPendingCount(), 2);

  // Server acks seq=1 at p1's exact position -> replaying seq=2 yields p2 with ~0 error
  const rec = buf.reconcile(p2.x, p2.y, p1.x, p1.y, p1.seq, openMap);
  assert.equal(buf.getPendingCount(), 1);
  assert.equal(rec.snapped, false);
  assert.ok(rec.errorDist < 0.001);

  // Large authoritative teleport (>1.5 tiles) triggers immediate snap
  const snapped = buf.reconcile(p2.x, p2.y, 12.5, 12.5, p2.seq, openMap);
  assert.equal(snapped.snapped, true);
  assert.equal(snapped.x, 12.5);
  assert.equal(snapped.y, 12.5);
});

test('WorldRepository: WAL mode, hashed reconnect tokens (no plaintext), and reopen persistence', () => {
  const dbPath = tempDbPath('repo_test');
  try {
    const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    assert.equal(repo.getJournalMode().toLowerCase(), 'wal');

    const created = repo.createPlayer('Alice', 1.5, 2.5);
    assert.ok(created.rawToken.length >= 32);
    assert.notEqual(created.player.tokenHash, created.rawToken);
    assert.equal(created.player.tokenHash.length, 64);

    // Token verification succeeds for exact token and rejects wrong token
    const found = repo.getPlayerByToken(created.rawToken);
    assert.ok(found);
    assert.equal(found.playerId, created.player.playerId);
    assert.equal(repo.getPlayerByToken('wrong-token-value-123456'), null);

    // Save chunk & updated player atomically
    const cells = new Uint32Array(SERVER_CHUNK_SIZE * SERVER_CHUNK_SIZE);
    cells[17] = SOLID_WALL;
    repo.flushDirtyBatch({
      meta: { seed: '998877', world_tick: '42' },
      chunks: [{ cx: 1, cy: -2, cells }],
      players: [{ ...created.player, x: 7.25, y: -4.5, hp: 88 }],
    });
    repo.close();

    // Reopen DB and verify everything survived
    const reopened = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    assert.equal(reopened.getMeta('seed'), '998877');
    assert.equal(reopened.getMeta('world_tick'), '42');
    const loadedChunk = reopened.loadChunk(1, -2);
    assert.ok(loadedChunk);
    assert.equal(loadedChunk[17], SOLID_WALL);
    const reloadedPlayer = reopened.getPlayerByToken(created.rawToken);
    assert.ok(reloadedPlayer);
    assert.equal(reloadedPlayer.x, 7.25);
    assert.equal(reloadedPlayer.y, -4.5);
    assert.equal(reloadedPlayer.hp, 88);
    reopened.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('ChunkProjector: computes exact 5x5 AOI enter/exit diffs and subscriber counts', () => {
  const diameter = AOI_RADIUS_CHUNKS * 2 + 1;
  const projector = new ChunkProjector();
  const initial = projector.updatePlayerAoi('p1', 0.5, 3.2);
  assert.equal(initial.entered.length, diameter * diameter);
  assert.equal(initial.exited.length, 0);
  assert.equal(projector.getSubscribersForChunkKey(serverChunkKey(0, 0)).length, 1);

  // Move right by 16 tiles (1 server chunk) -> 5 chunks enter on east edge, 5 exit on west edge
  const shifted = projector.updatePlayerAoi('p1', 16.5, 3.2);
  assert.equal(shifted.entered.length, diameter);
  assert.equal(shifted.exited.length, diameter);
  assert.equal(projector.hasSubscribers(serverChunkKey(-2, 0)), false);
  assert.equal(projector.hasSubscribers(serverChunkKey(3, 0)), true);

  const removed = projector.removePlayer('p1');
  assert.equal(removed.length, 25);
  assert.equal(projector.hasSubscribers(serverChunkKey(3, 0)), false);
});

test('WorldSimulation: authoritative mining persists across DB restart & idle chunks unload', () => {
  const dbPath = tempDbPath('sim_test');
  try {
    const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim1 = new WorldSimulation(repo1);
    const created = repo1.createPlayer('Miner', 0.5, 3.2);
    const received: ServerToClientMessage[] = [];
    const runtime = sim1.attachPlayer(created.player, created.rawToken, (m) => received.push(m));

    // Find a mineable wall adjacent to sanctuary (sanctuary radius is ~8 tiles)
    let wallTx = 0;
    let wallTy = 0;
    for (let tx = 4; tx <= 14; tx++) {
      const w = getWallId(sim1.getTile(tx, 3));
      if (w !== WallId.None && w !== WallId.Obsidian) {
        wallTx = tx;
        wallTy = 3;
        break;
      }
    }
    assert.ok(wallTx > 0, 'expected a mineable wall near sanctuary');

    // Place player within reach of that wall and mine until destroyed
    runtime.record.x = wallTx - 0.8;
    runtime.record.y = wallTy + 0.5;
    const mineBaseNow = Date.now();
    for (let i = 0; i < 6; i++) {
      sim1.handleMine(created.player.playerId, wallTx, wallTy, 90, false, mineBaseNow + i * 500);
      if (getWallId(sim1.getTile(wallTx, wallTy)) === WallId.None) break;
    }
    assert.equal(getWallId(sim1.getTile(wallTx, wallTy)), WallId.None);

    // Detach player, advance clock past 60s grace, and confirm idle chunks flush & unload
    const detachAt = Date.now();
    sim1.detachPlayer(created.player.playerId, detachAt);
    assert.ok(sim1.getLoadedChunkCount() > 0);
    sim1.unloadIdleChunks(detachAt + CHUNK_UNLOAD_GRACE_MS + 1000);
    assert.equal(sim1.getLoadedChunkCount(), 0);
    sim1.flushAllSync();
    repo1.close();

    // Restart simulation on the same SQLite DB and verify the mined wall is still gone
    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    const cellAfterRestart = sim2.getTile(wallTx, wallTy);
    assert.equal(getWallId(cellAfterRestart), WallId.None);
    assert.equal(sim2.getSeed(), sim1.getSeed());
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('SlidingRateLimiter and sanitizeNickname enforce security boundaries', () => {
  const t0 = 10_000;
  const limiter = new SlidingRateLimiter(60, t0);
  for (let i = 0; i < 60; i++) {
    assert.equal(limiter.tryConsume(t0), true);
  }
  assert.equal(limiter.tryConsume(t0 + 10), false);
  assert.equal(limiter.tryConsume(t0 + 1000), true);

  assert.equal(sanitizeNickname('  Hero\u0007   Name  '), 'Hero Name');
  assert.equal(sanitizeNickname('A'.repeat(40)).length, 20);
});

test('End-to-end WebSocket server: 2-player sync, place broadcast, graceful shutdown & restart persistence', async () => {
  const dbPath = tempDbPath('e2e_ws');

  const connectClient = (port: number) =>
    new Promise<{
      ws: WebSocket;
      inbox: ServerToClientMessage[];
      waitFor: <T extends ServerToClientMessage['type']>(
        type: T,
        predicate?: (msg: Extract<ServerToClientMessage, { type: T }>) => boolean,
        timeoutMs?: number,
      ) => Promise<Extract<ServerToClientMessage, { type: T }>>;
    }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
      const inbox: ServerToClientMessage[] = [];
      const waiters: Array<(msg: ServerToClientMessage) => boolean> = [];

      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as ServerToClientMessage;
        inbox.push(msg);
        for (let i = waiters.length - 1; i >= 0; i--) {
          if (waiters[i](msg)) waiters.splice(i, 1);
        }
      });

      const waitFor = <T extends ServerToClientMessage['type']>(
        type: T,
        predicate?: (msg: Extract<ServerToClientMessage, { type: T }>) => boolean,
        timeoutMs = 4000,
      ) =>
        new Promise<Extract<ServerToClientMessage, { type: T }>>((res, rej) => {
          const existing = inbox.find(
            (m): m is Extract<ServerToClientMessage, { type: T }> =>
              m.type === type && (!predicate || predicate(m as Extract<ServerToClientMessage, { type: T }>)),
          );
          if (existing) {
            res(existing);
            return;
          }
          const timer = setTimeout(() => rej(new Error(`Timeout waiting for ${type}`)), timeoutMs);
          waiters.push((m) => {
            if (m.type === type && (!predicate || predicate(m as Extract<ServerToClientMessage, { type: T }>))) {
              clearTimeout(timer);
              res(m as Extract<ServerToClientMessage, { type: T }>);
              return true;
            }
            return false;
          });
        });

      ws.once('open', () => resolve({ ws, inbox, waitFor }));
      ws.once('error', reject);
    });

  try {
    // 1. Start first server instance on ephemeral port
    const srv1 = await createAbyssalServer({
      port: 0,
      dbPath,
      baseDataDir: os.tmpdir(),
      attachVite: false,
      registerSignalHandlers: false,
    });
    const addr1 = srv1.httpServer.address();
    assert.ok(addr1 && typeof addr1 !== 'string');
    const port1 = addr1.port;

    const c1 = await connectClient(port1);
    c1.ws.send(JSON.stringify({ type: 'auth', nickname: 'PlayerOne' }));
    const w1 = await c1.waitFor('welcome');
    assert.equal(w1.nickname, 'PlayerOne');
    assert.equal(w1.onlineCount, 1);

    // Wait until all 25 initial chunks arrive
    await new Promise<void>((resolve) => {
      const iv = setInterval(() => {
        if (c1.inbox.filter((m) => m.type === 'chunk_data').length >= 25) {
          clearInterval(iv);
          resolve();
        }
      }, 25);
    });

    // Connect second player
    const c2 = await connectClient(port1);
    c2.ws.send(JSON.stringify({ type: 'auth', nickname: 'PlayerTwo' }));
    const w2 = await c2.waitFor('welcome');
    assert.equal(w2.nickname, 'PlayerTwo');
    assert.equal(w2.onlineCount, 2);

    // Confirm PlayerOne sees PlayerTwo in state_snapshot
    const snap1 = await c1.waitFor('state_snapshot', (s) => s.players.some((p) => p.nickname === 'PlayerTwo'));
    assert.equal(snap1.onlineCount, 2);

    // Move PlayerOne slightly east and confirm server processes input
    c1.ws.send(
      JSON.stringify({
        type: 'input',
        seq: 1,
        moveX: 1,
        moveY: 0,
        dt: SERVER_TICK_DT,
        facingX: 1,
        facingY: 0,
      }),
    );
    const movedSnap = await c1.waitFor('state_snapshot', (s) => s.self.lastProcessedSeq >= 1);
    assert.ok(movedSnap.self.x > w1.x);

    // Place a dirt block at (2, 3) via PlayerOne -> both PlayerOne and PlayerTwo receive tile_delta
    c1.ws.send(JSON.stringify({ type: 'place', tx: 2, ty: 3, itemId: 'dirt_block', dir: 1 }));
    const delta1 = await c1.waitFor('tile_delta', (d) => d.tx === 2 && d.ty === 3 && Boolean(d.placed));
    const delta2 = await c2.waitFor('tile_delta', (d) => d.tx === 2 && d.ty === 3 && Boolean(d.placed));
    assert.equal(getWallId(delta1.cell), WallId.Dirt);
    assert.equal(getWallId(delta2.cell), WallId.Dirt);

    c1.ws.close();
    c2.ws.close();
    await srv1.shutdown();

    // 2. Restart a brand-new server instance on the SAME SQLite database
    const srv2 = await createAbyssalServer({
      port: 0,
      dbPath,
      baseDataDir: os.tmpdir(),
      attachVite: false,
      registerSignalHandlers: false,
    });
    const addr2 = srv2.httpServer.address();
    assert.ok(addr2 && typeof addr2 !== 'string');
    const port2 = addr2.port;

    // Reconnect PlayerOne using ONLY the saved reconnect token
    const c1Re = await connectClient(port2);
    c1Re.ws.send(JSON.stringify({ type: 'auth', token: w1.token }));
    const w1Re = await c1Re.waitFor('welcome');
    assert.equal(w1Re.playerId, w1.playerId);
    assert.equal(w1Re.nickname, 'PlayerOne');
    assert.ok(w1Re.x > w1.x, 'expected saved moved X position to persist across restart');

    // Verify the placed wall at (2, 3) persisted in chunks table
    const chunk00 = await c1Re.waitFor(
      'chunk_data',
      (c) => c.cx === serverChunkCoord(2) && c.cy === serverChunkCoord(3),
    );
    const rawBuf = Buffer.from(chunk00.cellsBase64, 'base64');
    const cells = new Uint32Array(rawBuf.buffer, rawBuf.byteOffset, SERVER_CHUNK_SIZE * SERVER_CHUNK_SIZE);
    assert.equal(getWallId(cells[3 * SERVER_CHUNK_SIZE + 2]), WallId.Dirt);

    c1Re.ws.close();
    await srv2.shutdown();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('ServerWorldGenerator: deterministically generates identical 16x16 chunks for same seed', () => {
  const genA = new ServerWorldGenerator(123456);
  const genB = new ServerWorldGenerator(123456);
  const a = genA.generateChunk16(0, 0);
  const b = genB.generateChunk16(0, 0);
  assert.equal(a.length, SERVER_CHUNK_SIZE * SERVER_CHUNK_SIZE);
  assert.deepEqual(a, b);
});

test('Communication fixes: seamless rebind preserves live position, resets seq, avoids ghost player_left, and closes old socket with 4001', async () => {
  const dbPath = tempDbPath('rebind_4001');
  try {
    const srv = await createAbyssalServer({
      port: 0,
      dbPath,
      baseDataDir: os.tmpdir(),
      attachVite: false,
      registerSignalHandlers: false,
    });
    const addr = srv.httpServer.address();
    assert.ok(addr && typeof addr !== 'string');
    const port = addr.port;

    const openClient = () =>
      new Promise<{
        ws: WebSocket;
        inbox: ServerToClientMessage[];
        closeCode: Promise<number>;
        waitFor: <T extends ServerToClientMessage['type']>(
          type: T,
          predicate?: (msg: Extract<ServerToClientMessage, { type: T }>) => boolean,
        ) => Promise<Extract<ServerToClientMessage, { type: T }>>;
      }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
        const inbox: ServerToClientMessage[] = [];
        const waiters: Array<(msg: ServerToClientMessage) => boolean> = [];
        const closeCode = new Promise<number>((res) => {
          ws.once('close', (code) => res(code));
        });
        ws.on('message', (raw) => {
          const msg = JSON.parse(String(raw)) as ServerToClientMessage;
          inbox.push(msg);
          for (let i = waiters.length - 1; i >= 0; i--) {
            if (waiters[i](msg)) waiters.splice(i, 1);
          }
        });
        const waitFor = <T extends ServerToClientMessage['type']>(
          type: T,
          predicate?: (msg: Extract<ServerToClientMessage, { type: T }>) => boolean,
        ) =>
          new Promise<Extract<ServerToClientMessage, { type: T }>>((res, rej) => {
            const existing = inbox.find(
              (m): m is Extract<ServerToClientMessage, { type: T }> =>
                m.type === type && (!predicate || predicate(m as Extract<ServerToClientMessage, { type: T }>)),
            );
            if (existing) {
              res(existing);
              return;
            }
            const timer = setTimeout(() => rej(new Error(`Timeout waiting for ${type}`)), 4000);
            waiters.push((m) => {
              if (m.type === type && (!predicate || predicate(m as Extract<ServerToClientMessage, { type: T }>))) {
                clearTimeout(timer);
                res(m as Extract<ServerToClientMessage, { type: T }>);
                return true;
              }
              return false;
            });
          });
        ws.once('open', () => resolve({ ws, inbox, closeCode, waitFor }));
        ws.once('error', reject);
      });

    // Connect watcher + primary player
    const watcher = await openClient();
    watcher.ws.send(JSON.stringify({ type: 'auth', nickname: 'Watcher' }));
    await watcher.waitFor('welcome');

    const c1 = await openClient();
    c1.ws.send(JSON.stringify({ type: 'auth', nickname: 'Runner' }));
    const w1 = await c1.waitFor('welcome');

    // Move Runner east across several seq numbers (NOT yet flushed to SQLite!)
    for (let seq = 1; seq <= 4; seq++) {
      c1.ws.send(
        JSON.stringify({
          type: 'input',
          seq,
          moveX: 1,
          moveY: 0,
          dt: SERVER_TICK_DT,
          facingX: 1,
          facingY: 0,
        }),
      );
    }
    const moved = await c1.waitFor('state_snapshot', (s) => s.self.lastProcessedSeq >= 4);
    assert.ok(moved.self.x > w1.x + 0.5);

    // Reconnect Runner on a SECOND socket while the first socket is still open
    const c2 = await openClient();
    c2.ws.send(JSON.stringify({ type: 'auth', token: w1.token }));
    const w2 = await c2.waitFor('welcome');
    assert.equal(await c1.closeCode, 4001);
    assert.equal(w2.playerId, w1.playerId);
    // Live in-memory position must be preserved (NO rollback to spawn!)
    assert.ok(
      Math.abs(w2.x - moved.self.x) < 0.001,
      `expected live x ${moved.self.x}, got ${w2.x}`,
    );

    // Reconnecting client resets seq back to 1; server MUST accept seq=1 immediately
    c2.ws.send(
      JSON.stringify({
        type: 'input',
        seq: 1,
        moveX: 1,
        moveY: 0,
        dt: SERVER_TICK_DT,
        facingX: 1,
        facingY: 0,
      }),
    );
    const postRebind = await c2.waitFor('state_snapshot', (s) => s.self.lastProcessedSeq >= 1);
    assert.ok(postRebind.self.x > w2.x);

    // Re-authenticating on same socket without token must NOT spawn a ghost player
    c2.ws.send(JSON.stringify({ type: 'auth', nickname: 'RunnerRenamed' }));
    const w3 = await c2.waitFor('welcome', (m) => m.nickname === 'RunnerRenamed');
    assert.equal(w3.playerId, w1.playerId);
    assert.equal(srv.simulation.getOnlinePlayerCount(), 2);

    // Watcher must NOT have received a spurious player_left during seamless rebind
    assert.equal(
      watcher.inbox.some((m) => m.type === 'player_left' && m.playerId === w1.playerId),
      false,
    );

    // Rate-limit notice throttling: burst 90 msgs and verify error frames are heavily throttled
    const beforeErrors = c2.inbox.filter((m) => m.type === 'error' && m.code === 'RATE_LIMITED').length;
    for (let i = 0; i < 90; i++) {
      c2.ws.send(JSON.stringify({ type: 'ping', clientTime: i }));
    }
    await new Promise((r) => setTimeout(r, 120));
    const afterErrors = c2.inbox.filter((m) => m.type === 'error' && m.code === 'RATE_LIMITED').length;
    assert.ok(afterErrors - beforeErrors <= 1, `expected <=1 throttled rate-limit notice, got ${afterErrors - beforeErrors}`);

    c2.ws.close();
    watcher.ws.close();
    await srv.shutdown();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('WorldSimulation: AABB player overlap prevents trapping, idle ticks skip dirtyMeta, and unload resets cracks', () => {
  const dbPath = tempDbPath('sim_comm_fixes');
  try {
    const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim = new WorldSimulation(repo);

    // Idle server tick (0 players, 0 wallDamage) must not bump worldTick or trigger SQLite flush
    const initialTick = sim.getWorldTick();
    sim.stepTick();
    assert.equal(sim.getWorldTick(), initialTick);
    assert.equal(sim.flushDirty(), 0);

    // Spawn two players: Player A at (1.5, 3.5), Player B right on edge of tile (2, 3) at (1.85, 3.5)
    // Player B's ONLINE_PLAYER_RADIUS (0.28) overlaps tile (2, 3) (1.85 + 0.28 = 2.13 >= 2)
    const pA = repo.createPlayer('Builder', 1.5, 3.5);
    const pB = repo.createPlayer('Neighbor', 1.85, 3.5);
    sim.attachPlayer(pA.player, pA.rawToken, () => {});
    sim.attachPlayer(pB.player, pB.rawToken, () => {});

    const placedOnNeighborEdge = sim.handlePlace(pA.player.playerId, 2, 3, 'dirt_block', 1);
    assert.equal(placedOnNeighborEdge, false, 'must block placing wall onto overlapping player radius box');

    // Find a mineable wall, chip it (not destroy), unload chunk, and confirm crack stage resets to 0
    let wallTx = 0;
    let wallTy = 0;
    for (let tx = 4; tx <= 14; tx++) {
      const w = getWallId(sim.getTile(tx, 3));
      if (w !== WallId.None && w !== WallId.Obsidian) {
        wallTx = tx;
        wallTy = 3;
        break;
      }
    }
    assert.ok(wallTx > 0);
    const rtA = sim.attachPlayer(pA.player, pA.rawToken, () => {});
    rtA.record.x = wallTx - 0.8;
    rtA.record.y = wallTy + 0.5;
    sim.handleMine(pA.player.playerId, wallTx, wallTy, 35, false);
    const chippedCell = sim.getTile(wallTx, wallTy);
    const crackedStage = (chippedCell >>> 24) & 0x0f;
    assert.ok(crackedStage > 0 || getWallId(chippedCell) === WallId.None);

    const detachAt = Date.now();
    sim.detachPlayer(pA.player.playerId, detachAt);
    sim.detachPlayer(pB.player.playerId, detachAt);
    sim.unloadIdleChunks(detachAt + CHUNK_UNLOAD_GRACE_MS + 1000);

    const reloadedCell = sim.getTile(wallTx, wallTy);
    if (getWallId(reloadedCell) !== WallId.None) {
      assert.equal((reloadedCell >>> 24) & 0x0f, 0, 'crack stage must reset to 0 when unloaded');
    }

    // ChunkProjector.isSubscribed O(1) check
    const projector = new ChunkProjector();
    projector.updatePlayerAoi('u1', 0.5, 3.2);
    assert.equal(projector.isSubscribed('u1', serverChunkKey(0, 0)), true);
    assert.equal(projector.isSubscribed('u1', serverChunkKey(99, 99)), false);

    repo.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('Audit Step 1-2: server inventory hydration, durability, actor-only drops/XP, NO_ITEM reject, sync sanitization, and great_barrier_unlocked', () => {
  const dbPath = tempDbPath('sim_audit_step12');
  try {
    const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    repo.flushDirtyBatch({ meta: { great_barrier_unlocked: '1' }, chunks: [], players: [] });
    const sim = new WorldSimulation(repo);

    const p1 = repo.createPlayer('Digger', 0.5, 3.2);
    const p2 = repo.createPlayer('Observer', 0.5, 3.2);
    const inbox1: ServerToClientMessage[] = [];
    const inbox2: ServerToClientMessage[] = [];

    const rt1 = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox1.push(m));
    sim.attachPlayer(p2.player, p2.rawToken, (m) => inbox2.push(m));

    // welcome.inventoryState hydrates starter pickaxe & dirt_block
    const welcome1 = inbox1.find((m) => m.type === 'welcome');
    assert.ok(welcome1 && welcome1.type === 'welcome' && welcome1.inventoryState);
    assert.equal(welcome1.inventoryState.hotbar[0]?.itemId, 'copper_pickaxe');
    const startDur = welcome1.inventoryState.hotbar[0]?.durability ?? 0;
    assert.ok(startDur > 0);
    const dirtSlotIdx = welcome1.inventoryState.hotbar.findIndex((s) => s?.itemId === 'dirt_block');
    assert.ok(dirtSlotIdx >= 0);
    const startDirt = welcome1.inventoryState.hotbar[dirtSlotIdx]?.count ?? 0;
    assert.ok(startDirt > 0);

    // handlePlace consumes dirt_block and includes itemId in tile_delta
    const tPlaceBase = Date.now();
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'dirt_block', 1, tPlaceBase), true);
    assert.equal(rt1.inventoryState.hotbar[dirtSlotIdx]?.count, startDirt - 1);
    assert.equal(rt1.inventoryState.blocksPlaced, 1);
    const placeDelta = inbox1.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.placed);
    assert.ok(placeDelta && placeDelta.type === 'tile_delta');
    assert.equal(placeDelta.itemId, 'dirt_block');

    // handlePlace rejects unowned items with NO_ITEM error
    assert.equal(sim.handlePlace(p1.player.playerId, 3, 3, 'torch_nonexistent_check', 1, tPlaceBase + 200), false);
    assert.equal(sim.handlePlace(p1.player.playerId, 3, 3, 'stone_block', 1, tPlaceBase + 400), false);
    const noItemErr = inbox1.find((m) => m.type === 'error' && m.code === 'NO_ITEM');
    assert.ok(noItemErr, 'expected NO_ITEM error for unowned placeable');

    // Reset (2, 3) to a natural dirt wall so mining XP verification checks natural wall mining
    // (player-placed walls intentionally suppress mining XP to prevent XP farming)
    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.Dirt));

    // handleMine decrements tool durability, sends remainingHp/maxHp to all, and sends drops/xpGained ONLY to actor
    rt1.record.x = 1.2;
    rt1.record.y = 3.5;
    inbox1.length = 0;
    inbox2.length = 0;
    const tMineBase = tPlaceBase + 1000;
    assert.equal(sim.handleMine(p1.player.playerId, 2, 3, 25, false, tMineBase), true);
    assert.equal(rt1.inventoryState.hotbar[0]?.durability, startDur - 1);
    const dmg1 = inbox1.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.damaged);
    const dmg2 = inbox2.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.damaged);
    assert.ok(dmg1 && dmg1.type === 'tile_delta' && typeof dmg1.remainingHp === 'number' && typeof dmg1.maxHp === 'number');
    assert.ok(dmg2 && dmg2.type === 'tile_delta' && typeof dmg2.remainingHp === 'number' && typeof dmg2.maxHp === 'number');

    inbox1.length = 0;
    inbox2.length = 0;
    for (let i = 0; i < 6; i++) {
      sim.handleMine(p1.player.playerId, 2, 3, 90, false, tMineBase + (i + 1) * 500);
      if (getWallId(sim.getTile(2, 3)) === WallId.None) break;
    }
    const brk1 = inbox1.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.destroyed);
    const brk2 = inbox2.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.destroyed);
    assert.ok(brk1 && brk1.type === 'tile_delta' && (brk1.drops?.length ?? 0) > 0 && (brk1.xpGained ?? 0) > 0);
    assert.ok(brk2 && brk2.type === 'tile_delta' && brk2.drops === undefined && brk2.xpGained === undefined);
    assert.equal(rt1.inventoryState.tilesMined, 1);

    // syncPlayerInventory sanitizes invalid items/counts & preserves server counters
    const forged = structuredClone(rt1.inventoryState);
    forged.selectedHotbarIndex = 4;
    forged.tilesMined = 99999;
    forged.blocksPlaced = 88888;
    forged.hotbar[5] = { itemId: 'definitely_invalid_item', count: 5 };
    sim.syncPlayerInventory(p1.player.playerId, forged);
    assert.equal(rt1.inventoryState.selectedHotbarIndex, 4);
    assert.equal(rt1.inventoryState.hotbar[5], null);
    assert.equal(rt1.inventoryState.tilesMined, 1, 'server counter must not be overwritten by client');
    assert.equal(rt1.inventoryState.blocksPlaced, 1, 'server counter must not be overwritten by client');

    // Persists across restart
    sim.detachPlayer(p1.player.playerId);
    repo.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    const reloaded = repo2.getPlayerByToken(p1.rawToken);
    assert.ok(reloaded);
    const inboxRe: ServerToClientMessage[] = [];
    const rtRe = sim2.attachPlayer(reloaded, p1.rawToken, (m) => inboxRe.push(m));
    assert.equal(rtRe.inventoryState.selectedHotbarIndex, 4);
    assert.equal(rtRe.inventoryState.tilesMined, 1);
    assert.ok((rtRe.inventoryState.hotbar[0]?.durability ?? startDur) < startDur);

    // great_barrier_unlocked === '1' in world_meta allows mining GreatBarrier
    sim2.setTile(2, 3, packCell(GroundId.Dirt, WallId.GreatBarrier, OverlayId.None, 0, 0));
    rtRe.record.x = 1.2;
    rtRe.record.y = 3.5;
    inboxRe.length = 0;
    assert.equal(sim2.handleMine(reloaded.playerId, 2, 3, 250, false), true);
    const barrierDelta = inboxRe.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3);
    assert.ok(barrierDelta && barrierDelta.type === 'tile_delta' && !barrierDelta.resisted);

    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('Online Expansion: chat sanitization/cooldown, warp-home, off-AOI allies, combat drop->pickup->place, block speed, and respawn', () => {
  const dbPath = tempDbPath('sim_online_expansion');
  try {
    const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim = new WorldSimulation(repo);

    // Clear a small open test floor near sanctuary so combat & movement don't collide with walls
    for (let ty = 1; ty <= 6; ty++) {
      for (let tx = -2; tx <= 6; tx++) {
        sim.setTile(tx, ty, OPEN_DIRT);
      }
    }

    const p1 = repo.createPlayer('Knight', 0.5, 3.2);
    const p2 = repo.createPlayer('Scout', 120.5, 3.2); // Well outside 5x5 server AOI
    const inbox1: ServerToClientMessage[] = [];
    const inbox2: ServerToClientMessage[] = [];
    const rt1 = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox1.push(m));
    const rt2 = sim.attachPlayer(p2.player, p2.rawToken, (m) => inbox2.push(m));

    // 1. Chat sanitization + cooldown
    const cleaned = sanitizeChatText('  Hello\u0000\u0007 World  ', ONLINE_CHAT_MAX_LENGTH);
    assert.equal(cleaned, 'Hello World');
    assert.equal(sanitizeChatText('X'.repeat(300), ONLINE_CHAT_MAX_LENGTH).length, ONLINE_CHAT_MAX_LENGTH);

    const t0 = Date.now();
    assert.equal(sim.handleChat(p1.player.playerId, 'Hi\u0007 team!', t0), true);
    assert.equal(sim.handleChat(p1.player.playerId, 'Spam', t0 + 100), false);
    assert.equal(sim.handleChat(p1.player.playerId, 'Again', t0 + ONLINE_CHAT_COOLDOWN_MS + 10), true);
    const chatFromP1 = inbox2.filter((m) => m.type === 'chat_message' && !m.entry.isSystem);
    assert.equal(chatFromP1.length, 2);
    assert.equal(chatFromP1[0].type === 'chat_message' && chatFromP1[0].entry.text, 'Hi team!');

    // 2. Warp home moves player to (0.5, 3.2), broadcasts system msg, and enforces cooldown
    rt1.record.x = 15.5;
    rt1.record.y = 12.5;
    inbox2.length = 0;
    assert.equal(sim.handleWarpHome(p1.player.playerId, t0), true);
    assert.ok(Math.abs(rt1.record.x - 0.5) < 0.01 && Math.abs(rt1.record.y - 3.2) < 0.01);
    const sysWarp = inbox2.find((m) => m.type === 'chat_message' && m.entry.isSystem);
    assert.ok(sysWarp, 'expected system chat announcement on warp_home');
    assert.equal(sim.handleWarpHome(p1.player.playerId, t0 + 500), false);
    const warpCdErr = inbox1.find((m) => m.type === 'error' && m.code === 'WARP_COOLDOWN');
    assert.ok(warpCdErr, 'expected WARP_COOLDOWN error when spamming warp_home');
    assert.equal(sim.handleWarpHome(p1.player.playerId, t0 + ONLINE_WARP_HOME_COOLDOWN_MS + 100), true);

    // 3. state_snapshot.allies includes Scout even though Scout is outside Knight's 5x5 AOI
    inbox1.length = 0;
    sim.stepTick(t0 + ONLINE_WARP_HOME_COOLDOWN_MS + 200);
    const snap1 = inbox1.find((m) => m.type === 'state_snapshot');
    assert.ok(snap1 && snap1.type === 'state_snapshot');
    assert.equal(snap1.players.some((p) => p.playerId === p2.player.playerId), false, 'Scout should be outside AOI players');
    assert.equal(snap1.allies?.some((a) => a.playerId === p2.player.playerId), true, 'Scout must still appear in allies');

    // 4. Online combat: attack damages spawned enemy, kill drops item, pickup syncs into server inventoryState
    const slimeDef = getEnemyDef('slime_ling');
    assert.ok(slimeDef, 'expected slime_ling enemy def');
    const enemy = sim.combat.spawnEnemy(slimeDef, 1.8, 3.2);
    enemy.hp = 1; // Kill in one hit so guaranteed/drop handling runs immediately
    rt1.record.x = 0.5;
    rt1.record.y = 3.2;
    rt1.inventoryState.selectedHotbarIndex = 0;
    rt1.inventoryState.hotbar[0] = { itemId: 'copper_sword', count: 1, durability: 50, maxDurability: 50 };
    inbox1.length = 0;
    assert.equal(sim.handleAttack(p1.player.playerId, 1.8, 3.2, 'copper_sword', t0 + 10_000), true);
    assert.ok(
      inbox1.some((m) => m.type === 'combat_event' && m.kind === 'enemy_hit'),
      'expected enemy_hit combat_event',
    );
    assert.ok(
      inbox1.some((m) => m.type === 'combat_event' && m.kind === 'enemy_die'),
      'expected enemy_die combat_event',
    );

    // Manually spawn a placeable stone_block drop right at Knight's feet and step ticks to trigger pickup
    const stoneBefore = rt1.inventoryState.hotbar
      .concat(rt1.inventoryState.inventory)
      .filter((s) => s?.itemId === 'stone_block')
      .reduce((acc, s) => acc + (s?.count ?? 0), 0);
    sim.combat.drops.push({
      id: 99999,
      itemId: 'stone_block',
      count: 1,
      x: rt1.record.x,
      y: rt1.record.y,
      vx: 0,
      vy: 0,
      age: 0,
    });
    for (let i = 0; i < 5; i++) {
      sim.stepTick(t0 + 10_100 + i * 50);
    }
    const stoneAfter = rt1.inventoryState.hotbar
      .concat(rt1.inventoryState.inventory)
      .filter((s) => s?.itemId === 'stone_block')
      .reduce((acc, s) => acc + (s?.count ?? 0), 0);
    assert.equal(stoneAfter, stoneBefore + 1, 'picked up drop must persist into server inventoryState');
    // Server handlePlace must now succeed using the picked-up stone_block
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'stone_block', 1), true);

    // 5. Block slows movement speed by ONLINE_BLOCK_SPEED_MULTIPLIER
    rt1.record.x = 0.5;
    rt1.record.y = 3.2;
    sim.handleBlock(p1.player.playerId, true);
    assert.equal(rt1.blocking, true);
    sim.enqueueInput(p1.player.playerId, {
      seq: 500,
      moveX: 1,
      moveY: 0,
      dt: SERVER_TICK_DT,
      facingX: 1,
      facingY: 0,
      dash: false,
    });
    sim.stepTick(t0 + 10_200);
    const movedBlocking = rt1.record.x - 0.5;
    const expectedNormal = ONLINE_PLAYER_SPEED * SERVER_TICK_DT;
    assert.ok(
      Math.abs(movedBlocking - expectedNormal * ONLINE_BLOCK_SPEED_MULTIPLIER) < 0.02,
      `expected blocked step ~${(expectedNormal * ONLINE_BLOCK_SPEED_MULTIPLIER).toFixed(3)}, got ${movedBlocking.toFixed(3)}`,
    );
    sim.handleBlock(p1.player.playerId, false);

    // 6. Respawn restores full HP and sanctuary coordinates
    rt1.record.hp = 0;
    rt1.record.x = 8.5;
    rt1.record.y = 9.5;
    assert.equal(sim.handleRespawn(p1.player.playerId, t0 + 10_300), true);
    assert.equal(rt1.record.hp, ONLINE_PLAYER_MAX_HP);
    assert.ok(Math.abs(rt1.record.x - 0.5) < 0.01 && Math.abs(rt1.record.y - 3.2) < 0.01);
    assert.equal(rt2.record.x, 120.5);

    repo.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('Online Chest Sync: place, rename, swap, quick_transfer, deposit_all, anti-dupe race, SQLite persistence, and break spill/delete', () => {
  const dbPath = tempDbPath('sim_chest_sync');
  try {
    const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim1 = new WorldSimulation(repo1);

    // Clear sanctuary floor tiles
    for (let ty = 1; ty <= 5; ty++) {
      for (let tx = 0; tx <= 5; tx++) {
        sim1.setTile(tx, ty, OPEN_DIRT);
      }
    }

    const p1 = repo1.createPlayer('Alice', 0.5, 3.2);
    const p2 = repo1.createPlayer('Bob', 0.5, 3.2);
    const inbox1: ServerToClientMessage[] = [];
    const inbox2: ServerToClientMessage[] = [];
    const rt1 = sim1.attachPlayer(p1.player, p1.rawToken, (m) => inbox1.push(m));
    const rt2 = sim1.attachPlayer(p2.player, p2.rawToken, (m) => inbox2.push(m));

    // Give Alice a wooden_chest + deterministic items to store
    rt1.inventoryState.hotbar[5] = { itemId: 'wooden_chest', count: 1 };
    rt1.inventoryState.inventory.fill(null);
    rt1.inventoryState.inventory[0] = { itemId: 'dirt_block', count: 10 };
    rt1.inventoryState.inventory[1] = { itemId: 'stone_block', count: 5 };
    rt1.inventoryState.inventory[2] = { itemId: 'core_slime', count: 1 }; // boss_core should stay on deposit_all
    rt2.inventoryState.inventory.fill(null);

    // 1. Place wooden chest at (2, 3) -> both Alice and Bob receive chest_sync
    inbox1.length = 0;
    inbox2.length = 0;
    assert.equal(sim1.handlePlace(p1.player.playerId, 2, 3, 'wooden_chest', 1), true);
    const chestId = 'chest_2_3';
    assert.ok(inbox1.some((m) => m.type === 'chest_sync' && m.chest.id === chestId));
    assert.ok(inbox2.some((m) => m.type === 'chest_sync' && m.chest.id === chestId));

    // 2. Rename with control chars -> sanitized & broadcast to Bob
    inbox2.length = 0;
    assert.equal(
      sim1.handleChestAction(p1.player.playerId, {
        type: 'chest_action',
        action: 'rename',
        chestId,
        label: '  拠点\u0007倉庫  ',
      }),
      true,
    );
    const renameSync = inbox2.find((m) => m.type === 'chest_sync' && m.chest.id === chestId);
    assert.ok(renameSync && renameSync.type === 'chest_sync');
    assert.equal(renameSync.chest.label, '拠点倉庫');

    // 3. deposit_all moves dirt_block & stone_block, leaves boss_core in Alice's bag
    inbox2.length = 0;
    assert.equal(
      sim1.handleChestAction(p1.player.playerId, {
        type: 'chest_action',
        action: 'deposit_all',
        chestId,
      }),
      true,
    );
    assert.equal(rt1.inventoryState.inventory[0], null);
    assert.equal(rt1.inventoryState.inventory[1], null);
    assert.equal(rt1.inventoryState.inventory[2]?.itemId, 'core_slime');
    const depSync = inbox2.find((m) => m.type === 'chest_sync' && m.chest.id === chestId);
    assert.ok(depSync && depSync.type === 'chest_sync');
    assert.equal(depSync.chest.slots[0]?.itemId, 'dirt_block');
    assert.equal(depSync.chest.slots[0]?.count, 10);
    assert.equal(depSync.chest.slots[1]?.itemId, 'stone_block');
    assert.equal(depSync.chest.slots[1]?.count, 5);

    // 4. Contested anti-duplication race: Bob and Alice both quick_transfer chest slot 1 (stone_block x5)
    const bobTakes = sim1.handleChestAction(p2.player.playerId, {
      type: 'chest_action',
      action: 'quick_transfer',
      chestId,
      from: 'chest',
      index: 1,
    });
    const aliceTakes = sim1.handleChestAction(p1.player.playerId, {
      type: 'chest_action',
      action: 'quick_transfer',
      chestId,
      from: 'chest',
      index: 1,
    });
    assert.equal(bobTakes, true);
    assert.equal(aliceTakes, false);
    assert.equal(rt2.inventoryState.inventory[0]?.itemId, 'stone_block');
    assert.equal(rt2.inventoryState.inventory[0]?.count, 5);
    assert.equal(sim1.getChest(chestId)?.slots[1], null);

    // 5. Bob swaps stone_block from his bag back into chest slot 2
    assert.equal(
      sim1.handleChestAction(p2.player.playerId, {
        type: 'chest_action',
        action: 'swap',
        chestId,
        a: { container: 'inventory', index: 0 },
        b: { container: 'chest', index: 2 },
      }),
      true,
    );
    assert.equal(rt2.inventoryState.inventory[0], null);
    assert.equal(sim1.getChest(chestId)?.slots[2]?.itemId, 'stone_block');
    assert.equal(sim1.getChest(chestId)?.slots[2]?.count, 5);

    // 6. Out-of-range player is rejected with TOO_FAR
    rt2.record.x = 40.5;
    inbox2.length = 0;
    assert.equal(
      sim1.handleChestAction(p2.player.playerId, {
        type: 'chest_action',
        action: 'rename',
        chestId,
        label: 'Hacked',
      }),
      false,
    );
    assert.ok(inbox2.some((m) => m.type === 'error' && m.code === 'TOO_FAR'));

    // 7. Persistence across SQLite close & restart
    sim1.flushAllSync();
    repo1.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    const p1Re = repo2.getPlayerById(p1.player.playerId)!;
    const inboxRe: ServerToClientMessage[] = [];
    const rt1Re = sim2.attachPlayer(p1Re, p1.rawToken, (m) => inboxRe.push(m));
    const reSync = inboxRe.find((m) => m.type === 'chest_sync' && m.chest.id === chestId);
    assert.ok(reSync && reSync.type === 'chest_sync', 'chest must be streamed on chunk load after restart');
    assert.equal(reSync.chest.label, '拠点倉庫');
    assert.equal(reSync.chest.slots[0]?.itemId, 'dirt_block');
    assert.equal(reSync.chest.slots[0]?.count, 10);
    assert.equal(reSync.chest.slots[2]?.itemId, 'stone_block');
    assert.equal(reSync.chest.slots[2]?.count, 5);

    // 8. Breaking chest spills contents as world drops, broadcasts chest_remove, and deletes from SQLite
    rt1Re.record.x = 1.2;
    rt1Re.record.y = 3.2;
    inboxRe.length = 0;
    sim2.combat.drops.length = 0;
    const chestMineBase = Date.now();
    for (let i = 0; i < 6; i++) {
      sim2.handleMine(p1Re.playerId, 2, 3, 120, false, chestMineBase + i * 500);
      if (getWallId(sim2.getTile(2, 3)) === WallId.None) break;
    }
    assert.ok(inboxRe.some((m) => m.type === 'chest_remove' && m.chestId === chestId));
    assert.ok(sim2.combat.drops.some((d) => d.itemId === 'dirt_block' && d.count === 10));
    assert.ok(sim2.combat.drops.some((d) => d.itemId === 'stone_block' && d.count === 5));
    sim2.flushAllSync();
    repo2.close();

    // Confirm deleted container does NOT resurrect after another restart
    const repo3 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    assert.equal(repo3.loadContainersInChunk(0, 0).length, 0);
    repo3.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('Fix Batch 1: spawn protection blocks walls at (0,3)/(1,3) while allowing torch at (0,3)', () => {
  const dbPath = tempDbPath('spawn-protect');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    assert.equal(isSpawnProtectedTile(0, 0), true);
    assert.equal(isSpawnProtectedTile(0, 3), true);
    assert.equal(isSpawnProtectedTile(1, 3), true);
    assert.equal(isSpawnProtectedTile(2, 3), false);
    assert.equal(isBlockingPlaceableItem('dirt_block', OPEN_DIRT), true);
    assert.equal(isBlockingPlaceableItem('dirt_block', WATER_TILE), false);
    assert.equal(isBlockingPlaceableItem('torch', OPEN_DIRT), false);

    const p1 = repo.createPlayer('GuardTester', 0.5, 4.5);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));
    sim.setTile(0, 3, OPEN_DIRT);
    sim.setTile(1, 3, OPEN_DIRT);
    rt.inventoryState.inventory[0] = { itemId: 'dirt_block', count: 5 };
    rt.inventoryState.inventory[1] = { itemId: 'torch', count: 5 };

    // Wall placement at (0,3) and (1,3) must fail with SPAWN_PROTECTED
    inbox.length = 0;
    assert.equal(sim.handlePlace(p1.player.playerId, 0, 3, 'dirt_block', 1), false);
    assert.ok(inbox.some((m) => m.type === 'error' && m.code === 'SPAWN_PROTECTED'));

    inbox.length = 0;
    assert.equal(sim.handlePlace(p1.player.playerId, 1, 3, 'dirt_block', 1), false);
    assert.ok(inbox.some((m) => m.type === 'error' && m.code === 'SPAWN_PROTECTED'));

    // Non-blocking torch placement at (0,3) must succeed
    rt.inventoryState.hotbar.fill(null);
    assert.equal(sim.handlePlace(p1.player.playerId, 0, 3, 'torch', 1), true);
    assert.equal(rt.inventoryState.inventory[1]?.count, 4);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('Fix Batch 1: gear maxHpBonus/armor, cookedData persistence, and use_item healing & once-only bonus', () => {
  const dbPath = tempDbPath('stats-cooked-use');
  const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim1 = new WorldSimulation(repo1);

  try {
    const p1 = repo1.createPlayer('ChefHero', 0.5, 3.2);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim1.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));

    // Seed server-owned items & equip copper_helm (+15 maxHp, +10 armor) and copper_chest (+25 maxHp, +16 armor)
    const cookedDish = {
      pairKey: 'cave_berry|slime_meat',
      ingredientIds: ['cave_berry', 'slime_meat'] as [string, string],
      dishName: '特製スライムベリー煮',
      quality: 'rare' as const,
      dualGoldenBonus: false,
      hungerRestore: 30,
      hpRestore: 45,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: { damagePct: 0.1, durationSec: 90 },
    };
    rt.inventoryState.inventory[0] = { itemId: 'cooked_meal', count: 2, cookedData: cookedDish };
    rt.inventoryState.inventory[1] = { itemId: 'amber_larva', count: 2 };
    rt.inventoryState.inventory[2] = { itemId: 'copper_helm', count: 1, durability: 120, maxDurability: 120 };
    rt.inventoryState.inventory[3] = { itemId: 'copper_chest', count: 1, durability: 140, maxDurability: 140 };
    assert.equal(sim1.handleQuickEquip(p1.player.playerId, { container: 'inventory', index: 2 }), true);
    assert.equal(sim1.handleQuickEquip(p1.player.playerId, { container: 'inventory', index: 3 }), true);
    assert.equal(sim1.handleQuickEquip(p1.player.playerId, { container: 'equip', slotKey: 'offhand' }), true);

    // State snapshot reflects maxHp > 100 and armor > 0
    inbox.length = 0;
    sim1.stepTick();
    const snap = inbox.find((m) => m.type === 'state_snapshot');
    assert.ok(snap && snap.type === 'state_snapshot');
    assert.equal(snap.self.maxHp, 100 + 15 + 25);
    assert.equal(snap.self.armor, 10 + 16);

    // use_item heals with cooked dish and consumes 1
    rt.record.hp = 50;
    assert.equal(sim1.handleUseItem(p1.player.playerId, 'inventory', 0), true);
    assert.equal(rt.record.hp, 95);
    assert.equal(rt.inventoryState.inventory[0]?.count, 1);

    // use_item with amber_larva grants permanentMaxHpOnce (+25) ONLY once
    rt.record.hp = 40;
    assert.equal(sim1.handleUseItem(p1.player.playerId, 'inventory', 1), true);
    assert.equal(rt.inventoryState.permanentMaxHpBonus, 25);
    assert.equal(rt.record.hp, 40 + 30 + 25);
    assert.equal(rt.inventoryState.inventory[1]?.count, 1);

    assert.equal(sim1.handleUseItem(p1.player.playerId, 'inventory', 1), true);
    assert.equal(rt.inventoryState.permanentMaxHpBonus, 25, 'once-only bonus must not stack');
    assert.equal(rt.inventoryState.inventory[1], null);

    // cookedData & permanentMaxHpBonus survive SQLite close & reopen
    sim1.flushAllSync();
    repo1.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    const p1Re = repo2.getPlayerById(p1.player.playerId)!;
    const rtRe = sim2.attachPlayer(p1Re, p1.rawToken, () => {});
    assert.deepEqual(rtRe.inventoryState.inventory[0]?.cookedData, cookedDish);
    assert.equal(rtRe.inventoryState.permanentMaxHpBonus, 25);
    assert.ok(rtRe.inventoryState.consumedPermanentHpIds?.includes('amber_larva'));
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('Fix Batch 1: shieldless block, alive respawn, dead action guards, and staged enemy scaling', () => {
  const dbPath = tempDbPath('guards-scaling');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('GuardCheck', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});

    // Shieldless block must remain false
    rt.inventoryState.loadouts[0].offhand = null;
    sim.handleBlock(p1.player.playerId, true);
    assert.equal(rt.blocking, false);

    // Respawn while alive must return false
    assert.equal(sim.handleRespawn(p1.player.playerId), false);

    // Place a chest first at (2, 3), then kill player and verify dead guards
    sim.setTile(2, 3, OPEN_DIRT);
    rt.inventoryState.inventory[0] = { itemId: 'wooden_chest', count: 1 };
    rt.inventoryState.inventory[1] = { itemId: 'dirt_block', count: 2 };
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'wooden_chest', 1), true);

    rt.record.hp = 0;
    assert.equal(sim.handleMine(p1.player.playerId, 2, 3, 42, false), false);
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 4, 'dirt_block', 1), false);
    assert.equal(sim.handleChestOpen(p1.player.playerId, 'chest_2_3'), false);
    assert.equal(
      sim.handleChestAction(p1.player.playerId, {
        type: 'chest_action',
        action: 'rename',
        chestId: 'chest_2_3',
        label: 'DeadHack',
      }),
      false,
    );
    // Respawn once dead succeeds
    assert.equal(sim.handleRespawn(p1.player.playerId), true);
    assert.equal(rt.record.hp, ONLINE_PLAYER_MAX_HP);

    // Stage 0 enemy multipliers must be nerfed vs default (1.0x, 6 tokens)
    const slimeDef = getEnemyDef('slime_ling');
    assert.ok(slimeDef);
    const stage0 = computeStagedEnemyMultipliers({
      distFromCore: 20,
      defeatedBossCount: 0,
      hardMode: false,
      onlinePlayerCount: 1,
    });
    const baseStats = getScaledEnemyStats(slimeDef, false);
    const stage0Stats = getScaledEnemyStats(slimeDef, false, stage0);
    assert.equal(stage0.stage, 0);
    assert.ok(stage0Stats.maxHp < baseStats.maxHp);
    assert.ok(stage0Stats.damage < baseStats.damage);
    assert.ok(stage0.attackTokens < ONLINE_MAX_ATTACK_TOKENS);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('Warp Arena & Warp Ally: barrier lock, unknown target, cooldown, dead guard, and safe landing', () => {
  const dbPath = tempDbPath('warp-arena-ally');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('Warper', 0.5, 3.2);
    const p2 = repo.createPlayer('Ally', 12.5, 14.5);
    const inbox1: ServerToClientMessage[] = [];
    const inbox2: ServerToClientMessage[] = [];
    const rt1 = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox1.push(m));
    const rt2 = sim.attachPlayer(p2.player, p2.rawToken, (m) => inbox2.push(m));

    const seed = repo.getOrInitSeed();
    const cfg = { ...DEFAULT_WORLD_CONFIG, seed, hardMode: false };
    const slimeAnchor = getBossSpawnAnchorForConfig('boss_glurch_slime', cfg)!;
    assert.ok(slimeAnchor);

    const t0 = 50_000;

    // 1. Unknown arena rejected
    inbox1.length = 0;
    assert.equal(sim.handleWarpArena(p1.player.playerId, 'boss_nonexistent', t0), false);
    assert.ok(inbox1.some((m) => m.type === 'error' && m.code === 'ARENA_NOT_FOUND'));

    // 2. Arc 2 arena rejected while Great Barrier is sealed
    inbox1.length = 0;
    assert.equal(sim.handleWarpArena(p1.player.playerId, 'boss_jade_titan', t0), false);
    assert.ok(inbox1.some((m) => m.type === 'error' && m.code === 'BARRIER_LOCKED'));

    // 3. Arc 1 arena warp succeeds and announces system message
    inbox1.length = 0;
    assert.equal(sim.handleWarpArena(p1.player.playerId, 'boss_glurch_slime', t0), true);
    assert.ok(Math.hypot(rt1.record.x - (slimeAnchor.x + 0.5), rt1.record.y - (slimeAnchor.y + 8.5)) <= 4.0);
    assert.ok(
      inbox1.some(
        (m) => m.type === 'chat_message' && m.entry.isSystem && m.entry.text.includes('アリーナへ移動'),
      ),
    );

    // 4. Shared cooldown blocks immediate warp_ally
    inbox1.length = 0;
    assert.equal(sim.handleWarpAlly(p1.player.playerId, p2.player.playerId, t0 + 1000), false);
    assert.ok(inbox1.some((m) => m.type === 'error' && m.code === 'WARP_COOLDOWN'));

    // 5. Self or missing ally rejected after cooldown
    const t1 = t0 + ONLINE_WARP_HOME_COOLDOWN_MS + 100;
    assert.equal(sim.handleWarpAlly(p1.player.playerId, p1.player.playerId, t1), false);
    inbox1.length = 0;
    assert.equal(sim.handleWarpAlly(p1.player.playerId, 'missing-player-id', t1), false);
    assert.ok(inbox1.some((m) => m.type === 'error' && m.code === 'ALLY_NOT_FOUND'));

    // 6. Ally beyond Great Barrier rejected while sealed
    rt2.record.x = 520.5;
    rt2.record.y = 0.5;
    inbox1.length = 0;
    assert.equal(sim.handleWarpAlly(p1.player.playerId, p2.player.playerId, t1), false);
    assert.ok(inbox1.some((m) => m.type === 'error' && m.code === 'BARRIER_LOCKED'));

    // 7. Ally inside barrier succeeds and broadcasts system message
    sim.setTile(12, 14, OPEN_DIRT);
    rt2.record.x = 12.5;
    rt2.record.y = 14.5;
    inbox1.length = 0;
    assert.equal(sim.handleWarpAlly(p1.player.playerId, p2.player.playerId, t1), true);
    assert.ok(Math.hypot(rt1.record.x - rt2.record.x, rt1.record.y - rt2.record.y) <= 4.0);
    assert.ok(
      inbox1.some(
        (m) => m.type === 'chat_message' && m.entry.isSystem && m.entry.text.includes('ワープ'),
      ),
    );

    // 8. Dead player cannot warp to arena or ally
    rt1.record.hp = 0;
    const t2 = t1 + ONLINE_WARP_HOME_COOLDOWN_MS + 100;
    assert.equal(sim.handleWarpArena(p1.player.playerId, 'boss_glurch_slime', t2), false);
    assert.equal(sim.handleWarpAlly(p1.player.playerId, p2.player.playerId, t2), false);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});


