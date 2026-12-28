import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import {
  ONLINE_MOVE_MAX_STEP_PER_TICK_SEC,
  ONLINE_PLAYER_SPEED,
  SERVER_TICK_DT,
} from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';
import { OnlineMoveAccumulator } from '../net/OnlineMoveAccumulator';
import { PredictionBuffer } from '../net/PredictionBuffer';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

const OPEN_DIRT = packCell(GroundId.Dirt, WallId.None, OverlayId.None);

function makeSim(tag: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `abyssal-movesync-${tag}-`));
  const dbPath = path.join(dir, 'world.db');
  const repo = new WorldRepository({ dbPath, baseDataDir: dir, enableCloudSync: false });
  const sim = new WorldSimulation(repo, 20261226);
  // Open a wide walkable corridor around spawn
  for (let ty = -4; ty <= 12; ty++) {
    for (let tx = -16; tx <= 32; tx++) {
      sim.setTile(tx, ty, OPEN_DIRT);
    }
  }
  return { dir, repo, sim };
}

test('Server drains jitter bursts without truncating or prematurely acking queued inputs', () => {
  const { dir, repo, sim } = makeSim('jitter-burst');
  try {
    const sent: ServerToClientMessage[] = [];
    const created = repo.createPlayer('Walker', 0.5, 3.2);
    const rt = sim.attachPlayer(created.player, created.rawToken, (m) => sent.push(m));
    const pid = rt.record.playerId;
    const startX = rt.record.x;

    // Simulate a 3-packet jitter burst arriving in a single tick (each dt = 0.05s)
    // First idle tick builds credit up to 0.10s
    sim.stepTick(10_000);
    sim.enqueueInput(pid, { seq: 1, moveX: 1, moveY: 0, dt: SERVER_TICK_DT, facingX: 1, facingY: 0, dash: false });
    sim.enqueueInput(pid, { seq: 2, moveX: 1, moveY: 0, dt: SERVER_TICK_DT, facingX: 1, facingY: 0, dash: false });
    sim.enqueueInput(pid, { seq: 3, moveX: 1, moveY: 0, dt: SERVER_TICK_DT, facingX: 1, facingY: 0, dash: false });

    // Tick 1: processes seq 1 & seq 2 in full (0.10s), leaves seq 3 queued & UN-ACKED
    sim.stepTick(10_050);
    assert.equal(rt.lastProcessedSeq, 2, 'seq 3 must NOT be prematurely acked before processing');
    assert.equal(rt.inputQueue.length, 1, 'seq 3 must remain queued for next tick');
    const dxTick1 = rt.record.x - startX;
    assert.ok(
      Math.abs(dxTick1 - 2 * SERVER_TICK_DT * ONLINE_PLAYER_SPEED) < 1e-5,
      `tick 1 should move exact 2*dt, got ${dxTick1}`,
    );
    assert.ok(dxTick1 <= ONLINE_MOVE_MAX_STEP_PER_TICK_SEC * ONLINE_PLAYER_SPEED + 1e-5);

    // Tick 2: processes seq 3 in full -> exact total distance for all 3 packets
    sim.stepTick(10_100);
    assert.equal(rt.lastProcessedSeq, 3);
    assert.equal(rt.inputQueue.length, 0);
    const dxTotal = rt.record.x - startX;
    const expectedTotal = 3 * SERVER_TICK_DT * ONLINE_PLAYER_SPEED;
    assert.ok(
      Math.abs(dxTotal - expectedTotal) < 1e-5,
      `expected exact ${expectedTotal.toFixed(4)} tiles, got ${dxTotal.toFixed(4)}`,
    );
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Server elapsed-time credit refill prevents drift lag when ticks fire slightly late (53ms)', () => {
  const { dir, repo, sim } = makeSim('clock-drift');
  try {
    const created = repo.createPlayer('Runner', 0.5, 3.2);
    const rt = sim.attachPlayer(created.player, created.rawToken, () => {});
    const pid = rt.record.playerId;
    const startX = rt.record.x;

    let seq = 0;
    let clientClockMs = 20_000;
    let serverClockMs = 20_000;
    let nextClientSendMs = 20_050;
    let nextServerTickMs = 20_053;

    // Simulate 2.0 seconds of continuous walking where client sends every 50ms
    // while server ticks slightly slow at 53ms intervals
    for (let t = 20_000; t <= 22_000; t += 1) {
      if (t >= nextClientSendMs) {
        seq++;
        sim.enqueueInput(pid, {
          seq,
          moveX: 1,
          moveY: 0,
          dt: SERVER_TICK_DT,
          facingX: 1,
          facingY: 0,
          dash: false,
        });
        nextClientSendMs += 50;
        clientClockMs = t;
      }
      if (t >= nextServerTickMs) {
        sim.stepTick(t);
        serverClockMs = t;
        nextServerTickMs += 53;
      }
    }
    // Drain one final server tick after player stops
    sim.stepTick(Math.max(clientClockMs, serverClockMs) + 53);

    assert.equal(rt.lastProcessedSeq, seq, 'all client inputs must be processed');
    const expectedDist = seq * SERVER_TICK_DT * ONLINE_PLAYER_SPEED;
    const actualDist = rt.record.x - startX;
    assert.ok(
      Math.abs(actualDist - expectedDist) < 1e-4,
      `expected zero drift loss (${expectedDist.toFixed(4)}), got ${actualDist.toFixed(4)}`,
    );
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('OnlineMoveAccumulator gives 0ms frame-1 response, 20Hz steady sends, and exact stop flush', () => {
  const accum = new OnlineMoveAccumulator(SERVER_TICK_DT);
  const openMap = () => OPEN_DIRT;
  const frameDt = 1 / 60;
  let logicX = 0.5;
  let logicY = 3.2;

  // Frame 1 (16.67ms): pressing right IMMEDIATELY moves previewPosition (no 50ms delay)
  const pkts1 = accum.stepFrame({
    frameDt,
    moveX: 1,
    moveY: 0,
    speed: ONLINE_PLAYER_SPEED,
    facingX: 1,
    facingY: 0,
    dashStart: false,
    forceFlushAfterStep: false,
  });
  assert.equal(pkts1.length, 0, 'sub-50ms frame should buffer network packet');
  const prev1 = accum.previewPosition(logicX, logicY, openMap);
  assert.ok(
    Math.abs(prev1.x - (0.5 + frameDt * ONLINE_PLAYER_SPEED)) < 1e-5,
    `frame 1 should immediately project motion, got x=${prev1.x}`,
  );

  // Frame 2 (33.33ms): still moving right
  const pkts2 = accum.stepFrame({
    frameDt,
    moveX: 1,
    moveY: 0,
    speed: ONLINE_PLAYER_SPEED,
    facingX: 1,
    facingY: 0,
    dashStart: false,
    forceFlushAfterStep: false,
  });
  assert.equal(pkts2.length, 0);

  // Frame 3: player RELEASES key -> immediately flushes exact 2*frameDt packet and stops dead
  const pkts3 = accum.stepFrame({
    frameDt,
    moveX: 0,
    moveY: 0,
    speed: ONLINE_PLAYER_SPEED,
    facingX: 1,
    facingY: 0,
    dashStart: false,
    forceFlushAfterStep: false,
  });
  assert.equal(pkts3.length, 1, 'stopping must flush the pending partial segment immediately');
  assert.ok(Math.abs(pkts3[0].dt - 2 * frameDt) < 1e-6);
  logicX += pkts3[0].moveX * pkts3[0].speed * pkts3[0].dt;
  const prevStop = accum.previewPosition(logicX, logicY, openMap);
  assert.ok(Math.abs(prevStop.x - (0.5 + 2 * frameDt * ONLINE_PLAYER_SPEED)) < 1e-5);
});

test('Closed-loop 60Hz client + 20Hz server with RTT & jitter has zero rubber-banding after stop', () => {
  const { dir, repo, sim } = makeSim('closed-loop');
  try {
    const openMap = () => OPEN_DIRT;
    const serverOutbox: Array<{ deliverAtMs: number; msg: ServerToClientMessage }> = [];
    const clientToServerQueue: Array<{
      deliverAtMs: number;
      seq: number;
      moveX: number;
      moveY: number;
      dt: number;
      facingX: number;
      facingY: number;
      dash: boolean;
    }> = [];

    const created = repo.createPlayer('SyncHero', 0.5, 3.2);
    let simNowMs = 50_000;
    const rt = sim.attachPlayer(created.player, created.rawToken, (msg) => {
      if (msg.type === 'state_snapshot') {
        // 30ms one-way server->client latency + deterministic jitter (0..18ms)
        const jitter = ((simNowMs / 50) % 3) * 9;
        serverOutbox.push({ deliverAtMs: simNowMs + 30 + jitter, msg });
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

    // Schedule:
    // 0..800ms: walk right
    // 800..1400ms: STOP (verify zero backward snap-back!)
    // 1400..2100ms: walk up-left
    // 2100..2800ms: STOP (verify zero snap-back!)
    const frameMs = 1000 / 60;
    let nextClientFrameMs = 50_000;
    let nextServerTickMs = 50_052; // slightly drifted server ticks

    let stop1RenderX: number | null = null;
    let maxSnapBackStop1 = 0;
    let stop2RenderX: number | null = null;
    let stop2RenderY: number | null = null;
    let maxSnapBackStop2 = 0;

    for (let t = 50_000; t <= 52_800; t += 1) {
      simNowMs = t;

      // Deliver client->server packets due now
      for (let i = clientToServerQueue.length - 1; i >= 0; i--) {
        if (clientToServerQueue[i].deliverAtMs <= t) {
          const p = clientToServerQueue.splice(i, 1)[0];
          sim.enqueueInput(pid, {
            seq: p.seq,
            moveX: p.moveX,
            moveY: p.moveY,
            dt: p.dt,
            facingX: p.facingX,
            facingY: p.facingY,
            dash: p.dash,
          });
        }
      }

      // Run server tick (~52ms cadence to test drift resilience)
      if (t >= nextServerTickMs) {
        sim.stepTick(t);
        nextServerTickMs += 52;
      }

      // Deliver server->client snapshots due now
      for (let i = serverOutbox.length - 1; i >= 0; i--) {
        if (serverOutbox[i].deliverAtMs <= t) {
          const { msg } = serverOutbox.splice(i, 1)[0];
          if (msg.type === 'state_snapshot') {
            const rec = pred.reconcile(
              logicX,
              logicY,
              msg.self.x,
              msg.self.y,
              msg.self.lastProcessedSeq,
              openMap,
              1.0,
              () => true,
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

      // Run 60Hz client frame
      if (t >= nextClientFrameMs) {
        const dt = frameMs / 1000;
        nextClientFrameMs += frameMs;
        const elapsed = t - 50_000;

        let moveX = 0;
        let moveY = 0;
        if (elapsed < 800) {
          moveX = 1;
          moveY = 0;
        } else if (elapsed >= 1400 && elapsed < 2100) {
          moveX = -Math.SQRT1_2;
          moveY = -Math.SQRT1_2;
        }

        const packets = accum.stepFrame({
          frameDt: dt,
          moveX,
          moveY,
          speed: ONLINE_PLAYER_SPEED,
          facingX: moveX || 1,
          facingY: moveY,
          dashStart: false,
          forceFlushAfterStep: false,
        });

        for (const pkt of packets) {
          const res = pred.recordAndPredict(
            logicX,
            logicY,
            pkt.moveX,
            pkt.moveY,
            pkt.dt,
            pkt.speed,
            openMap,
            () => true,
          );
          logicX = res.x;
          logicY = res.y;
          // 30ms client->server latency + deterministic jitter (0..24ms)
          const jitter = (res.seq % 4) * 8;
          clientToServerQueue.push({
            deliverAtMs: t + 30 + jitter,
            seq: res.seq,
            moveX: pkt.moveX,
            moveY: pkt.moveY,
            dt: pkt.dt,
            facingX: pkt.facingX,
            facingY: pkt.facingY,
            dash: pkt.dash,
          });
        }

        const decay = Math.exp(-18 * dt);
        visualErrX *= decay;
        visualErrY *= decay;
        const preview = accum.previewPosition(logicX, logicY, openMap, () => true);
        renderX = preview.x + visualErrX;
        renderY = preview.y + visualErrY;

        if (elapsed >= 820 && elapsed < 1400) {
          if (stop1RenderX === null) {
            stop1RenderX = renderX;
          } else {
            maxSnapBackStop1 = Math.max(maxSnapBackStop1, Math.abs(renderX - stop1RenderX));
          }
        }
        if (elapsed >= 2120 && elapsed <= 2800) {
          if (stop2RenderX === null || stop2RenderY === null) {
            stop2RenderX = renderX;
            stop2RenderY = renderY;
          } else {
            maxSnapBackStop2 = Math.max(
              maxSnapBackStop2,
              Math.hypot(renderX - stop2RenderX, renderY - stop2RenderY),
            );
          }
        }
      }
    }

    assert.ok(
      maxSnapBackStop1 < 0.002,
      `Stop #1 must have zero rubber-banding, observed drift=${maxSnapBackStop1.toFixed(5)} tiles`,
    );
    assert.ok(
      maxSnapBackStop2 < 0.002,
      `Stop #2 must have zero rubber-banding, observed drift=${maxSnapBackStop2.toFixed(5)} tiles`,
    );
    assert.ok(
      Math.hypot(renderX - rt.record.x, renderY - rt.record.y) < 0.002,
      `Final client (${renderX.toFixed(4)}, ${renderY.toFixed(4)}) and server (${rt.record.x.toFixed(4)}, ${rt.record.y.toFixed(4)}) positions must match`,
    );
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
