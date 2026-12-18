import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import WebSocket from 'ws';
import {
  canOccupyShared,
  isCellWalkableShared,
  stepPlayerPositionShared,
} from '../../shared/collision';
import {
  AOI_RADIUS_CHUNKS,
  CHUNK_UNLOAD_GRACE_MS,
  ONLINE_PLAYER_SPEED,
  SERVER_CHUNK_SIZE,
  SERVER_TICK_DT,
  serverChunkCoord,
  serverChunkKey,
} from '../../shared/constants';
import { ServerToClientMessage, sanitizeNickname } from '../../shared/protocol';
import { PredictionBuffer } from '../net/PredictionBuffer';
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
  const unique = `${prefix}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`;
  return path.resolve(process.cwd(), 'data', unique);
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
    const repo = new WorldRepository({ dbPath });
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
    const reopened = new WorldRepository({ dbPath });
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
    const repo1 = new WorldRepository({ dbPath });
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
    for (let i = 0; i < 6; i++) {
      sim1.handleMine(created.player.playerId, wallTx, wallTy, 90, false);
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
    const repo2 = new WorldRepository({ dbPath });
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
    const repo = new WorldRepository({ dbPath });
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
