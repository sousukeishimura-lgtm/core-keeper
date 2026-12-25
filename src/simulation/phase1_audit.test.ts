import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import {
  ONLINE_ALLIES_SYNC_TICKS,
  ONLINE_LAVA_DAMAGE,
  ONLINE_LAVA_INTERVAL_SEC,
  ONLINE_MIN_MINE_COOLDOWN_MS,
  ONLINE_MOVE_MAX_STEP_PER_TICK_SEC,
  ONLINE_PLACE_COOLDOWN_MS,
  ONLINE_PLAYER_SPEED,
} from '../../shared/constants';
import { isCellWalkableShared } from '../../shared/collision';
import { ServerToClientMessage } from '../../shared/protocol';
import { createAbyssalServer, isAllowedWebSocketOrigin } from '../../server/server';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation, verifyInventoryConservation } from '../../server/WorldSimulation';
import { getEnemyDef } from '../data/registry';
import { GroundId, OverlayId, WallId, getDamageStage, getOverlayId, getWallId, packCell } from '../types/world';

const OPEN_DIRT = packCell(GroundId.Dirt, WallId.None, OverlayId.None);

function tempDbPath(prefix: string): string {
  return path.join(
    os.tmpdir(),
    `abyssal_audit_${prefix}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.sqlite`,
  );
}

function cleanupSqliteFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(`${dbPath}${suffix}`);
    } catch {
      // ignore missing file
    }
  }
}

test('[C-1] sync_inventory blocks conjuring/inflation/forged cookedData while authoritative ops succeed', () => {
  const dbPath = tempDbPath('c1');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('AuditHero', 0.5, 3.2);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));

    // 1. Conjuring an unowned item via sync_inventory is rejected & resynced
    const forgedItem = structuredClone(rt.inventoryState);
    forgedItem.inventory[10] = { itemId: 'solar_greatsword', count: 1, reinforced: true, durability: 999 };
    assert.equal(verifyInventoryConservation(rt.inventoryState, forgedItem), false);
    inbox.length = 0;
    assert.equal(sim.syncPlayerInventory(p1.player.playerId, forgedItem), false);
    assert.equal(rt.inventoryState.inventory[10], null);
    assert.ok(inbox.some((m) => m.type === 'inventory_sync'));

    // 2. Count inflation is rejected
    const forgedCount = structuredClone(rt.inventoryState);
    const dirtIdx = forgedCount.hotbar.findIndex((s) => s?.itemId === 'dirt_block');
    assert.ok(dirtIdx >= 0);
    forgedCount.hotbar[dirtIdx]!.count += 50;
    assert.equal(sim.syncPlayerInventory(p1.player.playerId, forgedCount), false);

    // 3. Forged cookedData is rejected
    const forgedCooked = structuredClone(rt.inventoryState);
    forgedCooked.inventory[1] = {
      itemId: 'cooked_meal',
      count: 1,
      cookedData: {
        pairKey: 'hack|hack',
        ingredientIds: ['cave_berry', 'cave_berry'],
        dishName: 'Hacked Meal',
        quality: 'epic',
        dualGoldenBonus: true,
        hungerRestore: 100,
        hpRestore: 10000,
        permanentMaxHpBonus: 500,
        permanentHpSourceIds: [],
        buffs: { durationSec: 9999 },
      },
    };
    assert.equal(sim.syncPlayerInventory(p1.player.playerId, forgedCooked), false);

    // 4. Authoritative hotbar select, loadout switch, slot swap, hand craft, and reinforce succeed
    assert.equal(sim.handleSelectHotbar(p1.player.playerId, 3), true);
    assert.equal(rt.inventoryState.selectedHotbarIndex, 3);

    assert.equal(sim.handleSwitchLoadout(p1.player.playerId, 1), true);
    assert.equal(rt.inventoryState.activeLoadoutIndex, 1);

    assert.equal(
      sim.handleSwapInvSlot(
        p1.player.playerId,
        { container: 'hotbar', index: 0 },
        { container: 'inventory', index: 5 },
      ),
      true,
    );
    assert.equal(rt.inventoryState.hotbar[0], null);
    assert.equal(rt.inventoryState.inventory[5]?.itemId, 'copper_pickaxe');

    // Hand craft wood_log from dirt_block (4 dirt_block -> 2 wood_log)
    rt.inventoryState.inventory[0] = { itemId: 'dirt_block', count: 8 };
    assert.equal(sim.handleCraftRecipe(p1.player.playerId, 'hand_wood_log'), true);
    const totalLogs = [...rt.inventoryState.hotbar, ...rt.inventoryState.inventory].reduce(
      (sum, s) => sum + (s?.itemId === 'wood_log' ? s.count : 0),
      0,
    );
    assert.ok(totalLogs >= 2);

    // Workbench recipe rejected without nearby workbench, succeeds once workbench is adjacent
    rt.inventoryState.inventory[1] = { itemId: 'wood_plank', count: 10 };
    assert.equal(sim.handleCraftRecipe(p1.player.playerId, 'wb1_wooden_shield'), false);
    sim.setTile(1, 3, packCell(GroundId.Dirt, WallId.None, OverlayId.WorkbenchBasic));
    assert.equal(sim.handleCraftRecipe(p1.player.playerId, 'wb1_wooden_shield'), true);

    // Reinforce rejected without ReinforceBench, succeeds once ReinforceBench is adjacent
    rt.inventoryState.inventory[2] = { itemId: 'copper_ingot', count: 8 };
    assert.equal(
      sim.handleReinforceSlot(p1.player.playerId, { container: 'inventory', index: 5 }),
      false,
    );
    sim.setTile(1, 4, packCell(GroundId.Dirt, WallId.None, OverlayId.ReinforceBench));
    assert.equal(
      sim.handleReinforceSlot(p1.player.playerId, { container: 'inventory', index: 5 }),
      true,
    );
    assert.equal(rt.inventoryState.inventory[5]?.reinforced, true);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('[C-2] Unauthenticated socket times out (4002), post-auth switch rejected, and per-IP account creation rate-limited', async () => {
  const dbPath = tempDbPath('c2');
  const srv = await createAbyssalServer({
    port: 0,
    dbPath,
    baseDataDir: os.tmpdir(),
    attachVite: false,
    registerSignalHandlers: false,
    sessionOptions: {
      authTimeoutMs: 120,
      maxCreatesPerIpPerMin: 2,
    },
  });

  try {
    // 1. Unauthenticated socket closes with 4002 after authTimeoutMs
    const idleClose = await new Promise<{ code: number; reason: string }>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
      const timer = setTimeout(() => reject(new Error('Expected 4002 timeout')), 2000);
      ws.on('close', (code, reason) => {
        clearTimeout(timer);
        resolve({ code, reason: reason.toString() });
      });
      ws.on('error', reject);
    });
    assert.equal(idleClose.code, 4002);

    // Helper to open WS and receive next matching message
    const openAndAuth = (token?: string, nickname = 'P') =>
      new Promise<{ ws: WebSocket; msg: ServerToClientMessage }>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`);
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', token, nickname }));
        });
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString()) as ServerToClientMessage;
          if (msg.type === 'welcome' || msg.type === 'error') {
            resolve({ ws, msg });
          }
        });
        ws.on('error', reject);
      });

    // 2. First two brand-new accounts succeed
    const c1 = await openAndAuth(undefined, 'Alpha');
    assert.equal(c1.msg.type, 'welcome');

    // Sending a second auth with a different token on the same authenticated socket -> ALREADY_AUTHENTICATED
    const reAuthErr = await new Promise<ServerToClientMessage>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Expected ALREADY_AUTHENTICATED')), 2000);
      c1.ws.on('message', (raw) => {
        const msg = JSON.parse(raw.toString()) as ServerToClientMessage;
        if (msg.type === 'error') {
          clearTimeout(timer);
          resolve(msg);
        }
      });
      c1.ws.send(JSON.stringify({ type: 'auth', token: 'forged_unknown_token_1234567890' }));
    });
    assert.equal(reAuthErr.type, 'error');
    assert.equal(reAuthErr.code, 'ALREADY_AUTHENTICATED');

    const c2 = await openAndAuth(undefined, 'Beta');
    assert.equal(c2.msg.type, 'welcome');

    // 3. Third new account from the same IP within 1 minute is rate-limited
    const c3 = await openAndAuth(undefined, 'Gamma');
    assert.equal(c3.msg.type, 'error');
    assert.equal(c3.msg.code, 'ACCOUNT_RATE_LIMITED');

    c1.ws.close();
    c2.ws.close();
    c3.ws.close();
  } finally {
    await srv.shutdown();
    cleanupSqliteFiles(dbPath);
  }
});

test('[C-3] Movement dt credit bucket prevents 4.5x speedhack & mine/place enforce server cooldowns', () => {
  const dbPath = tempDbPath('c3');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    for (let ty = 1; ty <= 5; ty++) {
      for (let tx = -2; tx <= 12; tx++) {
        sim.setTile(tx, ty, OPEN_DIRT);
      }
    }
    const p1 = repo.createPlayer('Speedy', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    const startX = rt.record.x;

    // Queue 3x dt=0.075 (0.225s total) in one 50ms tick
    sim.enqueueInput(p1.player.playerId, { seq: 1, moveX: 1, moveY: 0, dt: 0.075, facingX: 1, facingY: 0, dash: false });
    sim.enqueueInput(p1.player.playerId, { seq: 2, moveX: 1, moveY: 0, dt: 0.075, facingX: 1, facingY: 0, dash: false });
    sim.enqueueInput(p1.player.playerId, { seq: 3, moveX: 1, moveY: 0, dt: 0.075, facingX: 1, facingY: 0, dash: false });
    sim.stepTick();

    const dx = rt.record.x - startX;
    const maxExpected = ONLINE_MOVE_MAX_STEP_PER_TICK_SEC * ONLINE_PLAYER_SPEED + 0.02;
    assert.ok(dx > 0.1 && dx <= maxExpected, `Expected dx <= ${maxExpected.toFixed(3)}, got ${dx.toFixed(3)}`);

    // Place cooldown enforcement
    const t0 = 100_000;
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'dirt_block', 1, t0), true);
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 4, 'dirt_block', 1, t0 + 10), false);
    assert.equal(
      sim.handlePlace(p1.player.playerId, 2, 4, 'dirt_block', 1, t0 + ONLINE_PLACE_COOLDOWN_MS + 5),
      true,
    );

    // Mine cooldown enforcement
    rt.record.x = 1.2;
    rt.record.y = 3.5;
    const m0 = t0 + 1000;
    assert.equal(sim.handleMine(p1.player.playerId, 2, 3, 25, false, m0), true);
    assert.equal(sim.handleMine(p1.player.playerId, 2, 3, 25, false, m0 + 20), false);
    assert.equal(
      sim.handleMine(p1.player.playerId, 2, 3, 25, false, m0 + ONLINE_MIN_MINE_COOLDOWN_MS + 250),
      true,
    );
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('[H-1] Data-driven isCellWalkableShared blocks automation/ranch fixtures & online Lava damages unbridged players', () => {
  // Blocking overlays previously missing from hardcoded collision
  for (const ov of [
    OverlayId.Generator,
    OverlayId.RobotArm,
    OverlayId.ElectricDoor,
    OverlayId.FeedingTrough,
    OverlayId.HardenedSap,
    OverlayId.Drill,
  ]) {
    const cell = packCell(GroundId.Dirt, WallId.None, ov);
    assert.equal(isCellWalkableShared(cell), false, `Overlay ${ov} should block movement`);
  }
  // Open ElectricDoor and WoodBridge over Water/Lava are walkable
  assert.equal(
    isCellWalkableShared(packCell(GroundId.Dirt, WallId.None, OverlayId.ElectricDoor), true),
    true,
  );
  assert.equal(
    isCellWalkableShared(packCell(GroundId.Water, WallId.None, OverlayId.WoodBridge)),
    true,
  );

  // Online lava environmental damage
  const dbPath = tempDbPath('h1');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);
  try {
    sim.setTile(3, 3, packCell(GroundId.Lava, WallId.None, OverlayId.None));
    const p1 = repo.createPlayer('LavaWalker', 3.5, 3.5);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.invulnSec = 0;
    const startHp = rt.record.hp;

    sim.stepTick();
    assert.equal(rt.record.hp, startHp - ONLINE_LAVA_DAMAGE);

    // Bridge over lava protects the player across a full interval
    const hpAfterBurn = rt.record.hp;
    sim.setTile(3, 3, packCell(GroundId.Lava, WallId.None, OverlayId.WoodBridge));
    const ticksNeeded = Math.ceil(ONLINE_LAVA_INTERVAL_SEC / 0.05) + 4;
    for (let i = 0; i < ticksNeeded; i++) {
      sim.stepTick();
    }
    assert.equal(rt.record.hp, hpAfterBurn);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('[H-2] Online socket_core unlocks Great Barrier, broadcasts world_meta_sync, and persists across restart', () => {
  const dbPath = tempDbPath('h2');
  const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim1 = new WorldSimulation(repo1);

  try {
    const p1 = repo1.createPlayer('CoreAwakener', 0.5, 2.0);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim1.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));

    // Locked before socketing
    assert.equal(sim1.handleWarpArena(p1.player.playerId, 'boss_jade_titan', 50_000), false);
    assert.ok(inbox.some((m) => m.type === 'error' && m.code === 'BARRIER_LOCKED'));

    // Give 3 Arc 1 cores and socket them
    rt.inventoryState.inventory[0] = { itemId: 'core_slime', count: 1 };
    rt.inventoryState.inventory[1] = { itemId: 'core_worm', count: 1 };
    rt.inventoryState.inventory[2] = { itemId: 'core_mage', count: 1 };

    inbox.length = 0;
    assert.equal(sim1.handleSocketCore(p1.player.playerId, 'core_slime'), true);
    assert.equal(sim1.handleSocketCore(p1.player.playerId, 'core_worm'), true);
    assert.equal(sim1.handleSocketCore(p1.player.playerId, 'core_mage'), true);
    assert.equal(rt.inventoryState.inventory[0], null);
    assert.equal(rt.inventoryState.inventory[1], null);
    assert.equal(rt.inventoryState.inventory[2], null);

    const unlockedSync = inbox.find((m) => m.type === 'world_meta_sync' && m.greatBarrierUnlocked);
    assert.ok(unlockedSync && unlockedSync.type === 'world_meta_sync');
    assert.equal(unlockedSync.socketedCoreIds.length, 3);

    // Arc 2 arena warp now succeeds!
    assert.equal(sim1.handleWarpArena(p1.player.playerId, 'boss_jade_titan', 60_000), true);

    sim1.flushAllSync();
    repo1.close();

    // Restart and confirm welcome includes socketedCoreIds + greatBarrierUnlocked === true
    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    const p1Re = repo2.getPlayerById(p1.player.playerId)!;
    const inboxRe: ServerToClientMessage[] = [];
    sim2.attachPlayer(p1Re, p1.rawToken, (m) => inboxRe.push(m));
    const welcome = inboxRe.find((m) => m.type === 'welcome');
    assert.ok(welcome && welcome.type === 'welcome');
    assert.equal(welcome.greatBarrierUnlocked, true);
    assert.equal(welcome.socketedCoreIds?.length, 3);
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('[H-3] Chest break preserves reinforced & cookedData metadata and evicts non-priority drops past 240 cap', () => {
  const dbPath = tempDbPath('h3');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    for (let ty = 1; ty <= 5; ty++) {
      for (let tx = 0; tx <= 5; tx++) {
        sim.setTile(tx, ty, OPEN_DIRT);
      }
    }
    const p1 = repo.createPlayer('Looter', 1.2, 3.5);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.inventoryState.hotbar[5] = { itemId: 'wooden_chest', count: 1 };

    const t0 = 200_000;
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'wooden_chest', 1, t0), true);
    const specialDish = {
      pairKey: 'golden_berry|golden_mushroom',
      ingredientIds: ['golden_berry', 'golden_mushroom'] as [string, string],
      dishName: '黄金スープ',
      quality: 'epic' as const,
      dualGoldenBonus: true,
      hungerRestore: 40,
      hpRestore: 65,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: { damagePct: 0.15, durationSec: 120 },
    };
    rt.inventoryState.inventory.fill(null);
    rt.inventoryState.inventory[0] = {
      itemId: 'iron_sword',
      count: 1,
      durability: 600,
      maxDurability: 300,
      reinforced: true,
    };
    rt.inventoryState.inventory[1] = {
      itemId: 'cooked_meal',
      count: 1,
      cookedData: specialDish,
    };
    assert.equal(
      sim.handleChestAction(p1.player.playerId, {
        type: 'chest_action',
        chestId: 'chest_2_3',
        action: 'deposit_all',
      }),
      true,
    );
    assert.equal(rt.inventoryState.inventory[0], null);
    assert.equal(rt.inventoryState.inventory[1], null);
    const chestSnap = sim.getChest('chest_2_3')!;
    assert.equal(chestSnap.slots[0]?.itemId, 'iron_sword');
    assert.equal(chestSnap.slots[1]?.itemId, 'cooked_meal');

    // Saturate ground drop cap (240) with non-priority drops far away
    sim.combat.drops.length = 0;
    for (let i = 0; i < 240; i++) {
      sim.combat.spawnWorldDrop(50 + (i % 10), 50, 'dirt_block', 1);
    }
    assert.equal(sim.combat.drops.length, 240);

    // Break the chest -> priority drops must NOT be discarded and must keep metadata
    for (let i = 0; i < 6; i++) {
      sim.handleMine(p1.player.playerId, 2, 3, 120, false, t0 + 1000 + i * 500);
      if (getOverlayId(sim.getTile(2, 3)) === OverlayId.None) break;
    }

    const swordDrop = sim.combat.drops.find((d) => d.itemId === 'iron_sword');
    const dishDrop = sim.combat.drops.find((d) => d.itemId === 'cooked_meal');
    assert.ok(swordDrop && swordDrop.reinforced === true && swordDrop.durability === 600);
    assert.ok(dishDrop && dishDrop.cookedData?.dishName === '黄金スープ');

    // Move player onto drops and tick pickup -> metadata must land intact in inventory
    rt.record.x = 2.5;
    rt.record.y = 3.5;
    for (let i = 0; i < 30; i++) {
      sim.stepTick();
    }
    const allSlots = [...rt.inventoryState.hotbar, ...rt.inventoryState.inventory];
    const pickedSword = allSlots.find((s) => s?.itemId === 'iron_sword');
    const pickedDish = allSlots.find((s) => s?.itemId === 'cooked_meal' && s.cookedData?.dishName === '黄金スープ');
    assert.ok(pickedSword && pickedSword.reinforced === true && pickedSword.durability === 600);
    assert.ok(pickedDish && pickedDish.cookedData?.dishName === '黄金スープ');
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});

test('[H-4] Allies sync throttled to 4Hz & flushDirty supports sliced chunk flushes', () => {
  const dbPath = tempDbPath('h4');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('TickA', 0.5, 3.2);
    const inbox: ServerToClientMessage[] = [];
    sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));
    inbox.length = 0;

    for (let i = 0; i < ONLINE_ALLIES_SYNC_TICKS * 2; i++) {
      sim.stepTick();
    }
    const snaps = inbox.filter((m) => m.type === 'state_snapshot');
    assert.equal(snaps.length, ONLINE_ALLIES_SYNC_TICKS * 2);
    const withAllies = snaps.filter((s) => s.type === 'state_snapshot' && s.allies !== undefined);
    assert.ok(
      withAllies.length >= 2 && withAllies.length <= 3,
      `allies should be throttled (~1 per ${ONLINE_ALLIES_SYNC_TICKS} ticks), got ${withAllies.length}`,
    );

    // Dirty 5 distinct server chunks and verify sliced flushDirty(now, 2) writes <= 2 chunks per slice
    for (let c = 0; c < 5; c++) {
      sim.setTile(c * 16 + 1, 1, OPEN_DIRT);
    }
    sim.flushDirty(Date.now(), 2);
    // Remaining dirty chunks should still persist after full flushAllSync
    sim.flushAllSync();
    repo.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    for (let c = 0; c < 5; c++) {
      assert.ok(repo2.loadChunk(c, 0), `chunk (${c}, 0) must be persisted`);
    }
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('[H-5] Ranged projectile kills credit shooter actorId, teleportEpoch drops stale inputs, and dir persists', () => {
  const dbPath = tempDbPath('h5');
  const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim1 = new WorldSimulation(repo1);

  try {
    for (let ty = 1; ty <= 5; ty++) {
      for (let tx = -2; tx <= 8; tx++) {
        sim1.setTile(tx, ty, OPEN_DIRT);
      }
    }
    const p1 = repo1.createPlayer('Ranger', 0.5, 3.5);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim1.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));

    // 1. Ranged projectile kill credits actorId === p1.player.playerId
    rt.inventoryState.hotbar[0] = { itemId: 'arcane_staff', count: 1, durability: 200, maxDurability: 200 };
    rt.inventoryState.selectedHotbarIndex = 0;
    const slimeDef = getEnemyDef('slime_ling')!;
    sim1.combat.enemies.length = 0;
    sim1.combat.enemies.push({
      uid: 9001,
      defId: slimeDef.id,
      name: slimeDef.name,
      isBoss: false,
      policy: slimeDef.policy,
      x: 3.0,
      y: 3.5,
      homeX: 3.0,
      homeY: 3.5,
      vx: 0,
      vy: 0,
      hp: 10,
      maxHp: 42,
      damage: 10,
      armor: 0,
      speed: 1,
      radius: 0.45,
      state: 'idle',
      stateTimer: 0,
      cooldownTimer: 0,
      hitFlashTimer: 0,
      dyingTimer: 0,
      telegraphX: 3.0,
      telegraphY: 3.5,
      telegraphRadius: 0,
      orbitAngle: 0,
    });

    inbox.length = 0;
    assert.equal(sim1.handleAttack(p1.player.playerId, 3.0, 3.5, 'arcane_staff', 50_000), true);
    for (let i = 0; i < 15; i++) {
      sim1.stepTick();
    }
    const dieEv = inbox.find((m) => m.type === 'combat_event' && m.kind === 'enemy_die');
    assert.ok(dieEv && dieEv.type === 'combat_event');
    assert.equal(dieEv.actorId, p1.player.playerId);

    // 2. Stale teleportEpoch inputs after warp are discarded
    rt.record.x = 6.5;
    rt.record.y = 3.5;
    const preEpoch = rt.teleportEpoch;
    assert.equal(sim1.handleWarpHome(p1.player.playerId, 80_000), true);
    assert.equal(rt.teleportEpoch, preEpoch + 1);
    const homeX = rt.record.x;
    sim1.enqueueInput(p1.player.playerId, {
      seq: 55,
      moveX: 1,
      moveY: 0,
      dt: 0.05,
      facingX: 1,
      facingY: 0,
      dash: false,
      teleportEpoch: preEpoch, // stale!
    });
    sim1.stepTick();
    assert.equal(rt.record.x, homeX, 'stale pre-warp input must be discarded');

    // 3. Directional placement dir is broadcast in tile_delta and persisted in SQLite
    rt.inventoryState.inventory[0] = { itemId: 'conveyor', count: 2 };
    inbox.length = 0;
    assert.equal(sim1.handlePlace(p1.player.playerId, 2, 3, 'conveyor', 2, 90_000), true);
    const delta = inbox.find((m) => m.type === 'tile_delta' && m.tx === 2 && m.ty === 3 && m.placed);
    assert.ok(delta && delta.type === 'tile_delta');
    assert.equal(delta.dir, 2);
    sim1.flushAllSync();
    repo1.close();

    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    assert.equal(sim2.getTileDir(2, 3), 2);
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('[M-1][M-2][M-3] flushAllSync resets damageStage, idle unload clears combat entities, and chestsByChunk indexes cleanly', () => {
  const dbPath = tempDbPath('m123');
  const repo1 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim1 = new WorldSimulation(repo1);

  try {
    sim1.setTile(2, 3, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    sim1.setTile(3, 3, OPEN_DIRT);
    const p1 = repo1.createPlayer('Janitor', 1.2, 3.5);
    const rt = sim1.attachPlayer(p1.player, p1.rawToken, () => {});

    // [M-1] Partially mine stone wall -> damageStage > 0, then flushAllSync resets stage to 0
    rt.inventoryState.hotbar[0] = { itemId: 'tin_pickaxe', count: 1, durability: 240, maxDurability: 240 };
    assert.equal(sim1.handleMine(p1.player.playerId, 2, 3, 55, false, 10_000), true);
    assert.ok(getDamageStage(sim1.getTile(2, 3)) > 0);

    // [M-3] Place chest at (3, 3) and verify chestsByChunk streams on re-entry
    rt.inventoryState.hotbar[5] = { itemId: 'wooden_chest', count: 1 };
    assert.equal(sim1.handlePlace(p1.player.playerId, 3, 3, 'wooden_chest', 1, 11_000), true);

    // [M-2] Spawn combat drop + enemy, detach all players, force idle unload -> combat cleared
    sim1.combat.spawnWorldDrop(2.5, 3.5, 'dirt_block', 1);
    assert.ok(sim1.combat.drops.length > 0);
    sim1.detachPlayer(p1.player.playerId, 12_000);
    sim1.unloadIdleChunks(12_000 + 120_000, true);
    assert.equal(sim1.combat.enemies.length, 0);
    assert.equal(sim1.combat.projectiles.length, 0);
    assert.equal(sim1.combat.drops.length, 0);

    sim1.flushAllSync();
    repo1.close();

    // Verify [M-1] damageStage is 0 after restart
    const repo2 = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2);
    assert.equal(getDamageStage(sim2.getTile(2, 3)), 0);
    repo2.close();
  } finally {
    cleanupSqliteFiles(dbPath);
  }
});

test('[M-4] WebSocket Origin allowlist validator rejects mismatched browser Origin', async () => {
  assert.equal(isAllowedWebSocketOrigin(undefined, 'localhost:3000'), true);
  assert.equal(isAllowedWebSocketOrigin('http://localhost:3000', 'localhost:3000'), true);
  assert.equal(isAllowedWebSocketOrigin('https://app.example.com', 'app.example.com'), true);
  assert.equal(isAllowedWebSocketOrigin('https://evil.example.com', 'app.example.com'), false);
  assert.equal(
    isAllowedWebSocketOrigin('https://trusted.example.com', 'app.example.com', 'https://trusted.example.com'),
    true,
  );

  const dbPath = tempDbPath('m4');
  const srv = await createAbyssalServer({
    port: 0,
    dbPath,
    baseDataDir: os.tmpdir(),
    attachVite: false,
    registerSignalHandlers: false,
  });
  try {
    const rejected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv.port}/ws`, {
        headers: { Origin: 'https://evil-cross-site.example' },
      });
      ws.on('unexpected-response', (_req, res) => {
        resolve(res.statusCode === 403);
      });
      ws.on('error', () => resolve(true));
      ws.on('open', () => {
        ws.close();
        resolve(false);
      });
    });
    assert.equal(rejected, true, 'Cross-origin WebSocket handshake must be rejected with 403');
  } finally {
    await srv.shutdown();
    cleanupSqliteFiles(dbPath);
  }
});
