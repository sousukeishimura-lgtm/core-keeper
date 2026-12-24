import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorldRepository } from '../../server/storage/WorldRepository.ts';
import { WorldSimulation, type OnlinePlayerRuntime } from '../../server/WorldSimulation.ts';
import {
  computeOnlineDisplayAttack,
  isUnsupportedOnlinePlaceable,
  type ServerToClientMessage,
} from '../../shared/protocol.ts';
import {
  computeReconnectDelayMs,
  isPermanentCloseCode,
  NetClient,
} from '../net/NetClient.ts';
import {
  ONLINE_MINE_TOOL_TTL_MS,
  pruneExpiredMineTools,
  resolveMineToolEntry,
  type PendingOnlineMineTool,
} from '../engine/GameEngine.ts';
import {
  GroundId,
  OverlayId,
  WallId,
  packCell,
} from '../types/world.ts';
import { SERVER_TICK_DT } from '../../shared/constants.ts';
import { getItemDef } from '../data/registry.ts';
import type { CookedDishData } from '../types/item.ts';

function createTempSim(seed = 20261224): {
  dir: string;
  dbPath: string;
  repo: WorldRepository;
  sim: WorldSimulation;
} {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit12a-'));
  const dbPath = path.join(dir, 'world.db');
  const repo = new WorldRepository({ dbPath, baseDataDir: dir, enableCloudSync: false });
  const sim = new WorldSimulation(repo, seed);
  return { dir, dbPath, repo, sim };
}

function attachTestPlayer(
  repo: WorldRepository,
  sim: WorldSimulation,
  name: string,
  sent: ServerToClientMessage[],
): { rt: OnlinePlayerRuntime; rawToken: string } {
  const created = repo.createPlayer(name, 0.5, 3.2);
  const rt = sim.attachPlayer(created.player, created.rawToken, (msg) => {
    sent.push(msg);
  });
  return { rt, rawToken: created.rawToken };
}

// ============================================================================
// [P2-08] inventory_sync single source of truth (no double-add with tile_delta)
// ============================================================================
test('[Unit 12a][P2-08] server emits authoritative inventory_sync on break/tool-wear and client tile_delta does not mutate slots', () => {
  const { dir, repo, sim } = createTempSim(901201);
  try {
    const sent: ServerToClientMessage[] = [];
    const { rt } = attachTestPlayer(repo, sim, 'Miner', sent);
    const pid = rt.record.playerId;

    // Place a dirt wall right next to player
    const tx = Math.floor(rt.record.x) + 1;
    const ty = Math.floor(rt.record.y);
    sim.setTile(tx, ty, packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None));

    // Give a copper pickaxe in slot 0 and fill all other hotbar & inventory slots with torches
    const pickDef = getItemDef('copper_pickaxe')!;
    rt.inventoryState.hotbar = Array.from({ length: 10 }, (_, i) =>
      i === 0
        ? { itemId: 'copper_pickaxe', count: 1, durability: 2, maxDurability: pickDef.maxDurability }
        : { itemId: 'torch', count: 99 },
    );
    rt.inventoryState.inventory = Array.from({ length: 30 }, () => ({ itemId: 'torch', count: 99 }));
    rt.inventoryState.selectedHotbarIndex = 0;

    sent.length = 0;
    sim.handleMine(pid, tx, ty, 999, false, Date.now(), 42);

    const tileDeltas = sent.filter((m) => m.type === 'tile_delta');
    const invSyncs = sent.filter((m) => m.type === 'inventory_sync');
    assert.ok(tileDeltas.length >= 1, 'tile_delta should be emitted');
    assert.ok(invSyncs.length >= 1, 'inventory_sync must be emitted authoritatively on mine');
    const lastDelta = tileDeltas[tileDeltas.length - 1];
    if (lastDelta.type === 'tile_delta') {
      assert.equal(lastDelta.actionSeq, 42);
    }

    // Verify full inventory stays capped (no overflow item added into slots; excess spilled to world drops)
    const lastSync = invSyncs[invSyncs.length - 1];
    if (lastSync.type === 'inventory_sync') {
      const dirtInSlots = [
        ...lastSync.inventoryState.hotbar,
        ...lastSync.inventoryState.inventory,
      ]
        .filter((s) => s?.itemId === 'dirt_block')
        .reduce((acc, s) => acc + (s?.count ?? 0), 0);
      assert.equal(dirtInSlots, 0, 'full inventory must not receive dirt_block in slots');
      assert.equal(lastSync.inventoryState.hotbar[0]?.durability, 1, 'tool durability synced');
    }

    // Verify GameEngine tile_delta handler no longer mutates slots directly
    const gameEngineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
      'utf8',
    );
    const tileDeltaIdx = gameEngineSrc.indexOf("case 'tile_delta':");
    const nextCaseIdx = gameEngineSrc.indexOf("case 'state_snapshot':", tileDeltaIdx);
    assert.ok(tileDeltaIdx > 0 && nextCaseIdx > tileDeltaIdx);
    const tileDeltaBlock = gameEngineSrc.slice(tileDeltaIdx, nextCaseIdx);
    assert.equal(
      tileDeltaBlock.includes('addItemToSlots('),
      false,
      'tile_delta handler must not call addItemToSlots (inventory_sync is single source of truth)',
    );
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// [P2-09] NetClient reconnect backoff: welcome reset, 4003 stop, jittered backoff
// ============================================================================
test('[Unit 12a][P2-09] NetClient resets attempt only on welcome, stops on 4003, and applies jittered exponential backoff', () => {
  // Backoff delay monotonicity & ±25% jitter bounds (base cap 8000ms)
  for (let attempt = 1; attempt <= 6; attempt++) {
    const base = Math.min(8_000, 1000 * 2 ** (attempt - 1));
    const minDelay = computeReconnectDelayMs(attempt, () => 0);
    const midDelay = computeReconnectDelayMs(attempt, () => 0.5);
    const maxDelay = computeReconnectDelayMs(attempt, () => 1);
    assert.equal(midDelay, base);
    assert.ok(minDelay >= Math.round(base * 0.75) - 1 && minDelay <= base);
    assert.ok(maxDelay >= base && maxDelay <= Math.round(base * 1.25) + 1);
  }
  assert.equal(isPermanentCloseCode(4003), true);
  assert.equal(isPermanentCloseCode(4001), true);
  assert.equal(isPermanentCloseCode(1013), false);

  // Mock WebSocket & timers to verify onopen does NOT reset reconnectAttempt, welcome DOES, and 4003 stops
  interface MockWs {
    readyState: number;
    onopen: (() => void) | null;
    onmessage: ((ev: { data: unknown }) => void) | null;
    onclose: ((ev: { code?: number; reason?: string }) => void) | null;
    onerror: (() => void) | null;
    send: (data: string) => void;
    close: (code?: number, reason?: string) => void;
  }

  const sockets: MockWs[] = [];
  const scheduledDelays: number[] = [];
  const scheduledCallbacks: Array<() => void> = [];
  let nextTimerId = 1;

  const client = new NetClient(
    {
      onStatusChange: () => {},
      onMessage: () => {},
    },
    {
      url: 'ws://localhost:9999/ws',
      createWebSocket: () => {
        const ws: MockWs = {
          readyState: 1,
          onopen: null,
          onmessage: null,
          onclose: null,
          onerror: null,
          send: () => {},
          close: () => {},
        };
        sockets.push(ws);
        return ws as unknown as WebSocket;
      },
      setTimeoutFn: (fn, ms) => {
        scheduledDelays.push(ms);
        scheduledCallbacks.push(fn);
        return nextTimerId++;
      },
      clearTimeoutFn: () => {},
      setIntervalFn: () => nextTimerId++,
      clearIntervalFn: () => {},
      rng: () => 0.5,
    },
  );

  client.connect('Tester');
  assert.equal(sockets.length, 1);

  // Open then close with 1013 WITHOUT welcome -> attempt increments (1 -> delay 1000ms)
  sockets[0].onopen?.();
  sockets[0].onclose?.({ code: 1013, reason: 'try again later' });
  assert.equal(client.getReconnectAttempt(), 1);
  assert.equal(scheduledDelays[0], 1000);

  // Fire reconnect timer -> open again -> close with 1013 WITHOUT welcome -> attempt MUST be 2 (2000ms), NOT reset by onopen
  scheduledCallbacks.shift()?.();
  assert.equal(sockets.length, 2);
  sockets[1].onopen?.();
  assert.equal(client.getReconnectAttempt(), 1, 'onopen must not reset reconnectAttempt');
  sockets[1].onclose?.({ code: 1013, reason: 'still busy' });
  assert.equal(client.getReconnectAttempt(), 2);
  assert.equal(scheduledDelays[1], 2000);

  // Fire reconnect timer -> receive welcome -> reconnectAttempt resets to 0
  scheduledCallbacks.shift()?.();
  assert.equal(sockets.length, 3);
  sockets[2].onopen?.();
  sockets[2].onmessage?.({
    data: JSON.stringify({
      type: 'welcome',
      playerId: 'p1',
      token: 'tok-1',
      name: 'Tester',
      color: '#38bdf8',
      seed: 1,
      serverTick: 1,
      spawnX: 0.5,
      spawnY: 3.5,
      hp: 100,
      maxHp: 100,
      onlineCount: 1,
      maxPlayers: 8,
    }),
  });
  assert.equal(client.getReconnectAttempt(), 0, 'welcome must reset reconnectAttempt to 0');

  // Close with 4003 -> permanent rejection, NO reconnect scheduled
  const prevScheduled = scheduledDelays.length;
  sockets[2].onclose?.({ code: 4003, reason: 'server full / rejected' });
  assert.equal(
    scheduledDelays.length,
    prevScheduled,
    'close code 4003 must stop automatic reconnect',
  );
  client.disconnect();
});

// ============================================================================
// [P2-14] Online unsupported device rejection (conveyor allowed) & ElectricDoor passability
// ============================================================================
test('[Unit 12a][P2-14] online rejects unsupported devices (allowing conveyor) and existing ElectricDoor never traps players', () => {
  // Helper checks
  assert.equal(isUnsupportedOnlinePlaceable('electric_door').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('drill').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('robot_arm').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('fish_trap').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('cooking_pot').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('feeding_trough').unsupported, true);
  assert.equal(isUnsupportedOnlinePlaceable('conveyor').unsupported, false, 'conveyor remains allowed online (Plan B)');
  assert.equal(isUnsupportedOnlinePlaceable('wood_chest').unsupported, false);

  const { dir, repo, sim } = createTempSim(901202);
  try {
    const sent: ServerToClientMessage[] = [];
    const { rt } = attachTestPlayer(repo, sim, 'Builder', sent);
    const pid = rt.record.playerId;
    const baseTx = Math.floor(rt.record.x);
    const baseTy = Math.floor(rt.record.y);

    // Clear target tile (2 tiles away to avoid spawn protection)
    const targetTx = baseTx + 2;
    const targetTy = baseTy;
    sim.setTile(targetTx, targetTy, packCell(GroundId.Dirt, WallId.None, OverlayId.None));

    // Give electric_door, cooking_pot, and conveyor
    rt.inventoryState.hotbar[0] = { itemId: 'electric_door', count: 3 };
    rt.inventoryState.hotbar[1] = { itemId: 'cooking_pot', count: 2 };
    rt.inventoryState.hotbar[2] = { itemId: 'conveyor', count: 2 };

    sent.length = 0;
    const doorOk = sim.handlePlace(pid, targetTx, targetTy, 'electric_door', undefined, Date.now());
    assert.equal(doorOk, false, 'electric_door placement must be rejected online');
    assert.ok(
      sent.some((m) => m.type === 'error' && m.code === 'UNSUPPORTED_ONLINE_DEVICE'),
      'server should return UNSUPPORTED_ONLINE_DEVICE feedback',
    );
    assert.equal(rt.inventoryState.hotbar[0]?.count, 3, 'rejected placement must not consume item');

    const potOk = sim.handlePlace(pid, targetTx, targetTy, 'cooking_pot', undefined, Date.now());
    assert.equal(potOk, false, 'cooking_pot placement must be rejected online');

    // Conveyor remains allowed (Plan B)
    const convOk = sim.handlePlace(pid, targetTx, targetTy, 'conveyor', 1, Date.now());
    assert.equal(convOk, true, 'conveyor placement must remain allowed online');

    // Legacy ElectricDoor already in the world must be passable online (no permanent trap)
    const doorTx = baseTx + 1;
    const doorTy = baseTy;
    sim.setTile(baseTx, baseTy, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
    sim.setTile(doorTx, doorTy, packCell(GroundId.Dirt, WallId.None, OverlayId.ElectricDoor));
    sim.setTile(doorTx + 1, doorTy, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
    rt.record.x = baseTx + 0.5;
    rt.record.y = baseTy + 0.5;

    for (let i = 1; i <= 15; i++) {
      sim.enqueueInput(pid, {
        seq: i,
        moveX: 1,
        moveY: 0,
        facingX: 1,
        facingY: 0,
        dt: SERVER_TICK_DT,
        dash: false,
      });
      sim.stepTick(Date.now() + i * 50);
    }
    assert.ok(
      rt.record.x > doorTx + 0.2,
      `player must pass through legacy ElectricDoor online (x=${rt.record.x.toFixed(2)}, doorTx=${doorTx})`,
    );
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// [P2-15] Online HUD attack matches server formula (no hunger bonus) & activeFoodBuff persists across restart
// ============================================================================
test('[Unit 12a][P2-15] online display attack excludes unmanaged hunger bonus and activeFoodBuff persists across restart', () => {
  const { dir, dbPath, repo, sim } = createTempSim(901203);
  try {
    const sent: ServerToClientMessage[] = [];
    const { rt, rawToken } = attachTestPlayer(repo, sim, 'Chef', sent);
    const pid = rt.record.playerId;

    const cookedData: CookedDishData = {
      pairKey: 'glow_mushroom+cave_fish',
      ingredientIds: ['glow_mushroom', 'cave_fish'],
      dishName: 'テスト料理',
      quality: 'rare',
      dualGoldenBonus: false,
      hpRestore: 25,
      hungerRestore: 30,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: {
        damagePct: 0.2,
        miningPct: 0.1,
        armorFlat: 5,
        moveSpeedPct: 0.08,
        critPct: 0.05,
        hpRegenPerSec: 1.5,
        durationSec: 120,
      },
    };

    const swordDef = getItemDef('copper_sword')!;
    rt.inventoryState.hotbar[0] = {
      itemId: 'copper_sword',
      count: 1,
      durability: swordDef.maxDurability,
      maxDurability: swordDef.maxDurability,
    };
    rt.inventoryState.hotbar[1] = {
      itemId: 'cooked_dish',
      count: 1,
      cookedData,
    };
    rt.inventoryState.selectedHotbarIndex = 0;

    // Consume cooked dish online
    const used = sim.handleUseItem(pid, 'hotbar', 1);
    assert.equal(used, true);
    assert.ok(rt.activeFoodBuff, 'activeFoodBuff should be set on server');

    // Display attack formula matches server combat stats (excludes hunger bonus)
    const hudAttack = computeOnlineDisplayAttack(
      rt.inventoryState.hotbar,
      0,
      rt.activeFoodBuff,
    );
    const expectedAttack = Math.max(1, Math.round((swordDef.attackDamage ?? 6) * 1.2));
    assert.equal(hudAttack, expectedAttack);
    // Without food buff, attack equals base weapon damage (no hunger +10% bonus)
    assert.equal(
      computeOnlineDisplayAttack(rt.inventoryState.hotbar, 0, null),
      swordDef.attackDamage,
    );

    // Flush & restart server with same SQLite DB
    sim.flushAllSync(Date.now());
    repo.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: dir, enableCloudSync: false });
    try {
      const sim2 = new WorldSimulation(repo2, 901203);
      const sent2: ServerToClientMessage[] = [];
      const saved = repo2.getPlayerByToken(rawToken);
      assert.ok(saved, 'saved player must be found by token after restart');
      const rt2 = sim2.attachPlayer(saved, rawToken, (m) => sent2.push(m));
      assert.ok(rt2.activeFoodBuff, 'activeFoodBuff must survive server restart');
      assert.equal(rt2.activeFoodBuff?.dishName, 'テスト料理');
      assert.equal(rt2.activeFoodBuff?.buffs.damagePct, 0.2);
      assert.ok((rt2.activeFoodBuff?.remainingSec ?? 0) > 100);
      const welcome = sent2.find((m) => m.type === 'welcome');
      assert.ok(welcome && welcome.type === 'welcome');
      assert.equal(welcome.inventoryState?.activeFoodBuff?.dishName, 'テスト料理');
    } finally {
      repo2.close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ============================================================================
// [P4-09] pendingOnlineMineTools actionSeq matching & TTL pruning on rejection
// ============================================================================
test('[Unit 12a][P4-09] rejected mine returns actionSeq and TTL pruning prevents wrong-tool durability consumption', () => {
  // 1. Unit test of resolveMineToolEntry & pruneExpiredMineTools
  const queue: PendingOnlineMineTool[] = [
    { actionSeq: 1, tx: 5, ty: 5, itemId: 'wood_pickaxe', hotbarIndex: 0, sentAtMs: 1000 },
    { actionSeq: 2, tx: 6, ty: 5, itemId: 'copper_pickaxe', hotbarIndex: 1, sentAtMs: 1100 },
  ];

  // Rejection of seq 1 removes only seq 1, leaving seq 2 intact
  const rejected = resolveMineToolEntry(queue, { actionSeq: 1 }, 1200);
  assert.equal(rejected?.itemId, 'wood_pickaxe');
  assert.equal(queue.length, 1);
  assert.equal(queue[0].actionSeq, 2);

  // Expired entry is pruned after TTL
  pruneExpiredMineTools(queue, 1100 + ONLINE_MINE_TOOL_TTL_MS + 10);
  assert.equal(queue.length, 0, 'expired pending mine tool entry must be pruned');

  // 2. Integration test with WorldSimulation: out-of-range mine sends MINE_REJECTED with matching actionSeq
  const { dir, repo, sim } = createTempSim(901204);
  try {
    const sent: ServerToClientMessage[] = [];
    const { rt } = attachTestPlayer(repo, sim, 'SeqTester', sent);
    const pid = rt.record.playerId;

    const pickDef = getItemDef('copper_pickaxe')!;
    rt.inventoryState.hotbar[0] = {
      itemId: 'copper_pickaxe',
      count: 1,
      durability: 10,
      maxDurability: pickDef.maxDurability,
    };
    rt.inventoryState.selectedHotbarIndex = 0;

    sent.length = 0;
    // Out-of-range mine (100 tiles away) with actionSeq=77
    sim.handleMine(pid, Math.floor(rt.record.x) + 100, Math.floor(rt.record.y), 20, false, Date.now(), 77);
    const err = sent.find((m) => m.type === 'error' && m.code === 'MINE_REJECTED');
    assert.ok(err && err.type === 'error', 'out-of-range mine must emit MINE_REJECTED error');
    assert.equal(err.actionSeq, 77, 'MINE_REJECTED must echo actionSeq');
    assert.equal(rt.inventoryState.hotbar[0]?.durability, 10, 'rejected mine must not consume durability');
  } finally {
    repo.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
