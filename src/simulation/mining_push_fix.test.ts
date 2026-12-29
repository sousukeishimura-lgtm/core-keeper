import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import {
  canOccupyShared,
  clampWalkableVisualOffset,
  stepPlayerPositionShared,
} from '../../shared/collision';
import {
  ONLINE_MIN_MINE_COOLDOWN_MS,
  ONLINE_PLAYER_RADIUS,
  ONLINE_PLAYER_SPEED,
  SERVER_TICK_DT,
} from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';
import { OnlineMoveAccumulator } from '../net/OnlineMoveAccumulator';
import { PredictionBuffer } from '../net/PredictionBuffer';
import { GroundId, OverlayId, WallId, getWallId, packCell } from '../types/world';
import { stepLocalPositionWithCornerSlide } from './CharacterMotion';
import {
  hasClearLineOfSight,
  resolveDirectionalMiningWall,
  shouldInterceptMiningForEnemy,
} from './MiningAim';

const OPEN_DIRT = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
const DIRT_WALL = packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None);

function makeSim(tag: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `abyssal-minepush-${tag}-`));
  const dbPath = path.join(dir, 'world.db');
  const repo = new WorldRepository({ dbPath, baseDataDir: dir, enableCloudSync: false });
  const sim = new WorldSimulation(repo, 20261228);
  return { dir, repo, sim };
}

test('Pushing into a wall at 60Hz has zero 20Hz preview/commit oscillation', () => {
  const map = (tx: number, _ty: number) => (tx >= 10 ? DIRT_WALL : OPEN_DIRT);
  const accum = new OnlineMoveAccumulator(SERVER_TICK_DT);
  const pred = new PredictionBuffer();

  // Start close to the wall so sub-tick step (0.097) and 50ms substep (0.145) would previously oscillate
  let logicX = 9.62;
  let logicY = 0.5;
  const frameDt = 1 / 60;
  const xs: number[] = [];

  for (let frame = 0; frame < 36; frame++) {
    const pkts = accum.stepFrame({
      frameDt,
      moveX: 1,
      moveY: 0,
      speed: ONLINE_PLAYER_SPEED,
      facingX: 1,
      facingY: 0,
      dashStart: false,
      forceFlushAfterStep: false,
    });
    for (const pkt of pkts) {
      const r = pred.recordAndPredict(logicX, logicY, pkt.moveX, pkt.moveY, pkt.dt, pkt.speed, map, () => true);
      logicX = r.x;
      logicY = r.y;
    }
    const preview = accum.previewPosition(logicX, logicY, map, () => true);
    xs.push(preview.x);
    assert.equal(canOccupyShared(preview.x, preview.y, map, ONLINE_PLAYER_RADIUS, () => true), true);
  }

  // After reaching the wall on frame 1, x must remain monotonically non-decreasing (zero backward bounce!)
  for (let i = 1; i < xs.length; i++) {
    assert.ok(
      xs[i] >= xs[i - 1] - 1e-6,
      `Detected wall-push oscillation on frame ${i}: ${xs[i - 1].toFixed(5)} -> ${xs[i].toFixed(5)}`,
    );
  }
  // Must settle flush right up against wall x=10 (within 0.001 of 10 - radius)
  const settledX = xs[xs.length - 1];
  assert.ok(
    Math.abs(settledX - (10 - ONLINE_PLAYER_RADIUS)) < 0.001,
    `Expected flush contact near ${(10 - ONLINE_PLAYER_RADIUS).toFixed(4)}, got ${settledX.toFixed(5)}`,
  );
});

test('clampWalkableVisualOffset prevents reconciliation error from pushing rendered player into solid wall', () => {
  const map = (tx: number, _ty: number) => (tx >= 11 ? DIRT_WALL : OPEN_DIRT);
  const baseX = 10.7199;
  const baseY = 0.5;
  const clamped = clampWalkableVisualOffset(baseX, baseY, 0.35, 0, map, ONLINE_PLAYER_RADIUS, () => true);
  assert.equal(clamped.clampedX, true);
  assert.equal(canOccupyShared(clamped.x, clamped.y, map, ONLINE_PLAYER_RADIUS, () => true), true);
  assert.ok(clamped.x < 11 - ONLINE_PLAYER_RADIUS);
});

test('Closed-loop pushing + continuous mining through 8 dirt walls with RTT/jitter never stalls or clips walls', () => {
  const { dir, repo, sim } = makeSim('tunnel');
  try {
    // 1-tile-wide corridor at y=3: open from x=0..4, solid dirt walls from x=5..14, solid side walls at y=2 and y=4
    const clientTiles = new Map<string, number>();
    const setBoth = (tx: number, ty: number, cell: number) => {
      sim.setTile(tx, ty, cell);
      clientTiles.set(`${tx},${ty}`, cell);
    };
    for (let tx = -2; tx <= 18; tx++) {
      setBoth(tx, 2, DIRT_WALL);
      setBoth(tx, 4, DIRT_WALL);
      setBoth(tx, 3, tx >= 5 && tx <= 14 ? DIRT_WALL : OPEN_DIRT);
    }
    const clientMap = (tx: number, ty: number) => clientTiles.get(`${tx},${ty}`) ?? OPEN_DIRT;

    const serverOutbox: Array<{ deliverAtMs: number; msg: ServerToClientMessage }> = [];
    const clientInputs: Array<{
      deliverAtMs: number;
      kind: 'input' | 'mine';
      seq?: number;
      moveX?: number;
      moveY?: number;
      dt?: number;
      tx?: number;
      ty?: number;
    }> = [];

    const created = repo.createPlayer('TunnelMiner', 3.5, 3.5);
    let simNowMs = 100_000;
    const rt = sim.attachPlayer(created.player, created.rawToken, (msg) => {
      if (msg.type === 'state_snapshot' || msg.type === 'tile_delta' || msg.type === 'error') {
        serverOutbox.push({ deliverAtMs: simNowMs + 25, msg });
      }
    });
    const pid = rt.record.playerId;

    const pred = new PredictionBuffer();
    const accum = new OnlineMoveAccumulator(SERVER_TICK_DT);
    let logicX = rt.record.x;
    let logicY = rt.record.y;
    let visualErrX = 0;
    let visualErrY = 0;
    let renderX = logicX;
    let renderY = logicY;
    let worldVersion = 0;
    let actionCooldownSec = 0;
    let brokenCount = 0;
    let maxWallClipViolations = 0;
    let maxBackwardJumpAfterBreak = 0;
    let prevRenderX = renderX;

    const frameMs = 1000 / 60;
    let nextClientFrameMs = 100_000;
    let nextServerTickMs = 100_050;
    let mineAttemptIdx = 0;

    // 7.5 seconds of holding D (push right) + Left Click (continuous copper pickaxe mining)
    for (let t = 100_000; t <= 107_500; t += 1) {
      simNowMs = t;

      // Deliver client -> server messages
      for (let i = clientInputs.length - 1; i >= 0; i--) {
        if (clientInputs[i].deliverAtMs <= t) {
          const item = clientInputs.splice(i, 1)[0];
          if (item.kind === 'input') {
            sim.enqueueInput(pid, {
              seq: item.seq!,
              moveX: item.moveX!,
              moveY: item.moveY!,
              dt: item.dt!,
              facingX: 1,
              facingY: 0,
              dash: false,
            });
          } else {
            sim.handleMine(pid, item.tx!, item.ty!, 24, false, t, mineAttemptIdx++);
          }
        }
      }

      if (t >= nextServerTickMs) {
        sim.stepTick(t);
        nextServerTickMs += 50;
      }

      // Deliver server -> client messages
      for (let i = serverOutbox.length - 1; i >= 0; i--) {
        if (serverOutbox[i].deliverAtMs <= t) {
          const { msg } = serverOutbox.splice(i, 1)[0];
          if (msg.type === 'tile_delta') {
            clientTiles.set(`${msg.tx},${msg.ty}`, msg.cell);
            worldVersion++;
            if (msg.destroyed) brokenCount++;
          } else if (msg.type === 'error' && msg.code === 'MINE_REJECTED') {
            actionCooldownSec = Math.min(actionCooldownSec, 0.06);
          } else if (msg.type === 'state_snapshot') {
            const rec = pred.reconcile(
              logicX,
              logicY,
              msg.self.x,
              msg.self.y,
              msg.self.lastProcessedSeq,
              clientMap,
              1.0,
              () => true,
              worldVersion,
            );
            const dx = rec.x - logicX;
            const dy = rec.y - logicY;
            logicX = rec.x;
            logicY = rec.y;
            visualErrX -= dx;
            visualErrY -= dy;
          }
        }
      }

      if (t >= nextClientFrameMs) {
        const dt = frameMs / 1000;
        nextClientFrameMs += frameMs;
        if (actionCooldownSec > 0) actionCooldownSec = Math.max(0, actionCooldownSec - dt);

        const pkts = accum.stepFrame({
          frameDt: dt,
          moveX: 1,
          moveY: 0,
          speed: ONLINE_PLAYER_SPEED,
          facingX: 1,
          facingY: 0,
          dashStart: false,
          forceFlushAfterStep: false,
        });
        for (const pkt of pkts) {
          const res = pred.recordAndPredict(
            logicX,
            logicY,
            pkt.moveX,
            pkt.moveY,
            pkt.dt,
            pkt.speed,
            clientMap,
            () => true,
            worldVersion,
          );
          logicX = res.x;
          logicY = res.y;
          clientInputs.push({
            deliverAtMs: t + 25,
            kind: 'input',
            seq: res.seq,
            moveX: pkt.moveX,
            moveY: pkt.moveY,
            dt: pkt.dt,
          });
        }

        const decay = Math.exp(-28 * dt);
        visualErrX *= decay;
        visualErrY *= decay;
        const preview = accum.previewPosition(logicX, logicY, clientMap, () => true);
        const clamped = clampWalkableVisualOffset(
          preview.x,
          preview.y,
          visualErrX,
          visualErrY,
          clientMap,
          ONLINE_PLAYER_RADIUS,
          () => true,
        );
        if (clamped.clampedX) visualErrX = clamped.x - preview.x;
        if (clamped.clampedY) visualErrY = clamped.y - preview.y;
        renderX = clamped.x;
        renderY = clamped.y;

        if (!canOccupyShared(renderX, renderY, clientMap, ONLINE_PLAYER_RADIUS, () => true)) {
          maxWallClipViolations++;
        }
        if (renderX < prevRenderX - 0.05) {
          maxBackwardJumpAfterBreak = Math.max(maxBackwardJumpAfterBreak, prevRenderX - renderX);
        }
        prevRenderX = renderX;

        // Continuously aim forward along +X and mine with copper pickaxe (320ms cooldown)
        if (actionCooldownSec <= 0) {
          const target = resolveDirectionalMiningWall({
            playerX: renderX,
            playerY: renderY,
            dirX: 1,
            dirY: 0,
            miningReach: 3.0,
            isMineableWallAt: (tx, ty) => getWallId(clientMap(tx, ty)) !== WallId.None,
          });
          if (target) {
            actionCooldownSec = 0.32;
            // Alternate 12ms network arrival jitter (25ms -> 13ms -> 25ms)
            const jitterDelay = mineAttemptIdx % 2 === 0 ? 25 : 13;
            clientInputs.push({
              deliverAtMs: t + jitterDelay,
              kind: 'mine',
              tx: target.tx,
              ty: target.ty,
            });
          }
        }
      }
    }

    assert.equal(maxWallClipViolations, 0, 'Rendered player must never clip into a solid wall');
    assert.ok(
      maxBackwardJumpAfterBreak < 0.08,
      `Must not snap backward while pushing through mined blocks (max backward=${maxBackwardJumpAfterBreak.toFixed(3)})`,
    );
    assert.ok(
      brokenCount >= 8,
      `Expected at least 8 dirt walls mined continuously despite jitter, broke ${brokenCount}`,
    );
    assert.ok(rt.record.x > 11.5, `Expected player to advance deep into tunnel, got x=${rt.record.x.toFixed(2)}`);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Enemy hidden behind a solid wall never hijacks pickaxe mining, while unoccluded close enemy does', () => {
  // Solid wall at (6, 3), player at (5.5, 3.5), enemy on the OTHER side at (7.1, 3.5)
  const isWall = (tx: number, ty: number) => tx === 6 && ty === 3;

  assert.equal(hasClearLineOfSight(5.5, 3.5, 7.1, 3.5, isWall), false);
  assert.equal(hasClearLineOfSight(5.5, 3.5, 4.5, 3.5, isWall), true);

  // Enemy behind wall (distance 1.6) must NOT block mining the wall at (6, 3)
  assert.equal(
    shouldInterceptMiningForEnemy({
      playerX: 5.5,
      playerY: 3.5,
      aimX: 6.5,
      aimY: 3.5,
      isHoldingWeapon: false,
      isHoldingBomb: false,
      isHoldingMiningTool: true,
      hasMineableTargetInReach: true,
      targetTileX: 6,
      targetTileY: 3,
      enemies: [{ x: 7.1, y: 3.5, radius: 0.4, state: 'idle' }],
      isTileBlockingSight: isWall,
    }),
    false,
  );

  // Enemy behind player (open floor behind, farther than wall ahead) must NOT block mining wall ahead with pickaxe
  assert.equal(
    shouldInterceptMiningForEnemy({
      playerX: 5.5,
      playerY: 3.5,
      aimX: 6.5,
      aimY: 3.5,
      isHoldingWeapon: false,
      isHoldingBomb: false,
      isHoldingMiningTool: true,
      hasMineableTargetInReach: true,
      targetTileX: 6,
      targetTileY: 3,
      enemies: [{ x: 3.8, y: 3.5, radius: 0.4, state: 'chase' }],
      isTileBlockingSight: isWall,
    }),
    false,
  );

  // Unoccluded enemy right in player's face (closer than wall) DOES trigger self-defense attack
  assert.equal(
    shouldInterceptMiningForEnemy({
      playerX: 5.5,
      playerY: 3.5,
      aimX: 6.5,
      aimY: 3.5,
      isHoldingWeapon: false,
      isHoldingBomb: false,
      isHoldingMiningTool: true,
      hasMineableTargetInReach: true,
      targetTileX: 6,
      targetTileY: 3,
      enemies: [{ x: 6.0, y: 3.5, radius: 0.35, state: 'chase' }],
      isTileBlockingSight: isWall,
    }),
    true,
  );
});

test('resolveDirectionalMiningWall targets the block straight ahead in a 1-tile tunnel instead of closer side walls', () => {
  // 1-tile tunnel at y=0: walls at (6, -1), (6, 1), and ahead at (7, 0)
  // Player just stepped into (6, 0) slightly off-center at (6.08, 0.65) pushing right (+X)
  const isWall = (tx: number, ty: number) =>
    (tx === 6 && ty === -1) || (tx === 6 && ty === 1) || (tx === 7 && ty === 0);

  const picked = resolveDirectionalMiningWall({
    playerX: 6.08,
    playerY: 0.65,
    dirX: 1,
    dirY: 0,
    miningReach: 3.0,
    isMineableWallAt: isWall,
  });
  assert.ok(picked);
  assert.equal(picked.tx, 7, `Must mine forward tunnel wall (7, 0), not side wall (${picked.tx}, ${picked.ty})`);
  assert.equal(picked.ty, 0);
});

test('Local movement stops flush without sliding sideways when actively mining a block', () => {
  // Single block at (2, 2); open at (2, 3). Player approaches east near corner while actively mining.
  const canOccupy = (wx: number, wy: number) => {
    const r = 0.28;
    for (let ty = Math.floor(wy - r); ty <= Math.floor(wy + r); ty++) {
      for (let tx = Math.floor(wx - r); tx <= Math.floor(wx + r); tx++) {
        if (tx === 2 && ty === 2) return false;
      }
    }
    return true;
  };

  const miningStep = stepLocalPositionWithCornerSlide(1.68, 2.95, 0.12, 0, 0.28, canOccupy, {
    allowCornerSlide: false,
    flushToWall: true,
  });
  assert.equal(miningStep.cornerSlid, false, 'Must not slide sideways off block while actively mining');
  assert.equal(miningStep.y, 2.95);
  assert.ok(Math.abs(miningStep.x - (2 - 0.28)) < 0.001, `Expected flush X, got ${miningStep.x}`);
});

test('Server mining cooldown absorbs 20ms network jitter while strictly rejecting sub-floor spam', () => {
  const { dir, repo, sim } = makeSim('jitter-cd');
  try {
    sim.setTile(2, 3, DIRT_WALL);
    const created = repo.createPlayer('JitterMiner', 1.2, 3.5);
    sim.attachPlayer(created.player, created.rawToken, () => {});
    const pid = created.player.playerId;

    // Copper pickaxe attackCooldownMs = 320ms
    const t0 = 50_000;
    assert.equal(sim.handleMine(pid, 2, 3, 24, false, t0), true);
    // Spam at +100ms (< ONLINE_MIN_MINE_COOLDOWN_MS = 160ms) is strictly rejected
    assert.equal(sim.handleMine(pid, 2, 3, 24, false, t0 + ONLINE_MIN_MINE_COOLDOWN_MS - 60), false);
    // Legitimate second hit arriving 20ms early due to WS jitter (300ms after 320ms swing) succeeds!
    assert.equal(sim.handleMine(pid, 2, 3, 24, false, t0 + 300), true);
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('stepPlayerPositionShared flush clamping matches across 16ms and 50ms dt at wall boundary', () => {
  const map = (tx: number, _ty: number) => (tx >= 4 ? DIRT_WALL : OPEN_DIRT);
  const a = stepPlayerPositionShared(3.6, 0.5, { moveX: 1, moveY: 0, dt: 0.05, speed: ONLINE_PLAYER_SPEED }, map);
  const b = stepPlayerPositionShared(a.x, 0.5, { moveX: 1, moveY: 0, dt: 1 / 60, speed: ONLINE_PLAYER_SPEED }, map);
  const c = stepPlayerPositionShared(a.x, 0.5, { moveX: 1, moveY: 0, dt: 2 / 60, speed: ONLINE_PLAYER_SPEED }, map);
  assert.equal(a.collidedX, true);
  assert.equal(b.x, a.x);
  assert.equal(c.x, a.x);
});
