import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import type { WebSocket } from 'ws';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { SERVER_TICK_DT } from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';
import { MINING_CONFIG, getWallDef } from '../data/registry';
import type { CookedDishData } from '../types/item';
import { GroundId, OverlayId, WallId, getDamageStage, getWallId, packCell } from '../types/world';

const OPEN_DIRT = packCell(GroundId.Dirt, WallId.None, OverlayId.None);

class MockSocket extends EventEmitter {
  public readyState = 1;
  public OPEN = 1;
  public bufferedAmount = 0;
  public sent: ServerToClientMessage[] = [];
  public closed = false;

  public send(payload: string): void {
    this.sent.push(JSON.parse(payload) as ServerToClientMessage);
  }

  public close(): void {
    this.closed = true;
    this.readyState = 3;
  }

  public terminate(): void {
    this.close();
  }

  public ping(): void {
    // no-op
  }
}

test('[P2-04] copper_pickaxe with spoofed power 9999 resists WallId.Stone', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9301);
  try {
    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    const p = repo.createPlayer('MinerSpoof', 1.2, 3.5);
    const sent: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p.player, p.rawToken, (m) => sent.push(m));
    const initialDurability = rt.inventoryState.hotbar[0]?.durability;

    assert.equal(sim.handleMine(p.player.playerId, 2, 3, 9999, false, 10_000), true);

    const delta = sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'tile_delta' }> => m.type === 'tile_delta',
    );
    assert.ok(delta);
    assert.equal(delta.resisted, true);
    assert.equal(getWallId(sim.getTile(2, 3)), WallId.Stone);
    assert.equal(getDamageStage(sim.getTile(2, 3)), 0);
    assert.equal(rt.inventoryState.hotbar[0]?.durability, initialDurability);
  } finally {
    repo.close();
  }
});

test('[P2-04] spoofed bareHand is ignored when holding tool and empty slot deals exact bareHandDamage (4)', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9302);
  try {
    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    sim.setTile(2, 2, packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None));
    const p = repo.createPlayer('BareHandCheck', 1.2, 3.0);
    const sent: ServerToClientMessage[] = [];
    sim.attachPlayer(p.player, p.rawToken, (m) => sent.push(m));

    // Holding copper_pickaxe (hotbar[0]) and claiming bareHand=true, power=12 must still evaluate as tool -> resisted on Stone
    assert.equal(sim.handleMine(p.player.playerId, 2, 3, 12, true, 10_000), true);
    const stoneDelta = sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'tile_delta' }> =>
        m.type === 'tile_delta' && m.tx === 2 && m.ty === 3,
    );
    assert.ok(stoneDelta);
    assert.equal(stoneDelta.resisted, true);
    assert.equal(getDamageStage(sim.getTile(2, 3)), 0);

    // Switch to empty slot (hotbar[9]) and mine WallId.Dirt with spoofed power=12
    assert.equal(sim.handleSelectHotbar(p.player.playerId, 9), true);
    const dirtDef = getWallDef(WallId.Dirt);
    assert.ok(dirtDef);
    const hitsNeededAt4 = Math.ceil(dirtDef.maxHp / MINING_CONFIG.bareHandDamage);
    assert.ok(hitsNeededAt4 >= 3, 'Expected WallId.Dirt to require at least 3 bare-hand hits');

    let nowMs = 20_000;
    for (let i = 0; i < hitsNeededAt4 - 1; i++) {
      assert.equal(sim.handleMine(p.player.playerId, 2, 2, 12, true, nowMs), true);
      nowMs += 500;
    }
    // Must still be intact before the final 4-damage hit (spoofed power=12 would have destroyed it much earlier)
    assert.equal(getWallId(sim.getTile(2, 2)), WallId.Dirt);

    assert.equal(sim.handleMine(p.player.playerId, 2, 2, 12, true, nowMs), true);
    assert.equal(getWallId(sim.getTile(2, 2)), WallId.None);
  } finally {
    repo.close();
  }
});

test('[P2-04] intact mining_ring flatBonus and food miningPct are applied authoritatively on server', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9303);
  try {
    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    const p = repo.createPlayer('BuffMiner', 1.2, 3.5);
    const sent: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p.player, p.rawToken, (m) => sent.push(m));

    // Broken mining_ring (durability 0) + 25% food buff => floor(24 * 1.25) = 30 <= 34 (resisted)
    rt.inventoryState.loadouts[0].ring1 = {
      itemId: 'mining_ring',
      count: 1,
      durability: 0,
      maxDurability: 260,
    };
    const miningDish: CookedDishData = {
      pairKey: 'cave_berry+slime_meat',
      ingredientIds: ['cave_berry', 'slime_meat'],
      dishName: '採掘シチュー',
      quality: 'rare',
      dualGoldenBonus: false,
      hungerRestore: 20,
      hpRestore: 10,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: {
        miningPct: 0.25,
        durationSec: 60,
      },
    };
    rt.inventoryState.inventory[0] = {
      itemId: 'cooked_meal',
      count: 1,
      cookedData: miningDish,
    };
    assert.equal(sim.handleUseItem(p.player.playerId, 'inventory', 0), true);

    assert.equal(sim.handleMine(p.player.playerId, 2, 3, 1, false, 10_000), true);
    assert.equal(getDamageStage(sim.getTile(2, 3)), 0);

    // Intact mining_ring (+10) + 25% food buff => floor((24 + 10) * 1.25) = 42 > 34 (breaks resistance even if client sends power=1)
    rt.inventoryState.loadouts[0].ring1 = {
      itemId: 'mining_ring',
      count: 1,
      durability: 260,
      maxDurability: 260,
    };
    assert.equal(sim.handleMine(p.player.playerId, 2, 3, 1, false, 11_000), true);
    assert.ok(getDamageStage(sim.getTile(2, 3)) > 0);

    // Reinforced mining_ring (+12) without food buff => 24 + 12 = 36 > 34 (breaks resistance)
    sim.setTile(2, 2, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    rt.activeFoodBuff = null;
    rt.inventoryState.loadouts[0].ring1 = {
      itemId: 'mining_ring',
      count: 1,
      durability: 312,
      maxDurability: 260,
      reinforced: true,
    };
    assert.equal(sim.handleMine(p.player.playerId, 2, 2, 1, false, 12_000), true);
    assert.ok(getDamageStage(sim.getTile(2, 2)) > 0);
  } finally {
    repo.close();
  }
});

test('[P2-19] input.seq rejects unsafe integers and >1000 forward jumps while preserving valid seq=1', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9304);
  try {
    sim.setTile(1, 3, OPEN_DIRT);
    sim.setTile(2, 3, OPEN_DIRT);
    const p = repo.createPlayer('SeqGuard', 1.2, 3.5);
    const rt = sim.attachPlayer(p.player, p.rawToken, () => {});
    const startX = rt.record.x;

    // Unsafe integer and >1000 forward jump must both be ignored
    sim.enqueueInput(p.player.playerId, {
      seq: Number.MAX_SAFE_INTEGER + 1,
      moveX: 1,
      moveY: 0,
      dt: SERVER_TICK_DT,
      facingX: 1,
      facingY: 0,
      dash: false,
    });
    sim.enqueueInput(p.player.playerId, {
      seq: 1001,
      moveX: 1,
      moveY: 0,
      dt: SERVER_TICK_DT,
      facingX: 1,
      facingY: 0,
      dash: false,
    });
    sim.stepTick(Date.now());
    assert.equal(rt.lastProcessedSeq, 0);
    assert.equal(rt.record.x, startX);

    // Subsequent valid seq=1 must be processed cleanly
    sim.enqueueInput(p.player.playerId, {
      seq: 1,
      moveX: 1,
      moveY: 0,
      dt: SERVER_TICK_DT,
      facingX: 1,
      facingY: 0,
      dash: false,
    });
    sim.stepTick(Date.now() + 50);
    assert.equal(rt.lastProcessedSeq, 1);
    assert.ok(rt.record.x > startX);
  } finally {
    repo.close();
  }
});

test('[P2-19] dead loadout switch is rejected, >128-char chest rename is dropped, and handleUseItem has no permanentMaxHpBonus fallback', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9305);
  const sessions = new WorldSessionManager(repo, sim, { authTimeoutMs: 0 });
  try {
    sim.setTile(2, 3, OPEN_DIRT);
    const ws = new MockSocket();
    sessions.handleConnection(ws as unknown as WebSocket, '127.0.0.1');
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'BoundsTester' }));

    const welcome = ws.sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'welcome' }> => m.type === 'welcome',
    );
    assert.ok(welcome);
    const playerId = welcome.playerId;

    // Place a chest at (2, 3)
    const rt = sim.attachPlayer(repo.getPlayerById(playerId)!, welcome.token, (m) => ws.sent.push(m));
    rt.record.x = 1.5;
    rt.record.y = 3.5;
    rt.inventoryState.hotbar[5] = { itemId: 'wooden_chest', count: 1 };
    assert.equal(sim.handlePlace(playerId, 2, 3, 'wooden_chest', 1, 10_000), true);

    // 1. >128-char chest rename must be rejected at WorldSessionManager entry
    const prevChestSyncCount = ws.sent.filter((m) => m.type === 'chest_sync').length;
    ws.emit(
      'message',
      JSON.stringify({
        type: 'chest_action',
        chestId: 'chest_2_3',
        action: 'rename',
        label: 'A'.repeat(129),
      }),
    );
    assert.equal(ws.sent.filter((m) => m.type === 'chest_sync').length, prevChestSyncCount);

    // Valid <=128-char rename succeeds
    ws.emit(
      'message',
      JSON.stringify({
        type: 'chest_action',
        chestId: 'chest_2_3',
        action: 'rename',
        label: 'OreVault',
      }),
    );
    const latestChestSync = [...ws.sent]
      .reverse()
      .find((m): m is Extract<ServerToClientMessage, { type: 'chest_sync' }> => m.type === 'chest_sync');
    assert.ok(latestChestSync);
    assert.equal(latestChestSync.chest.label, 'OreVault');

    // 2. handleUseItem must NOT fall back to cooked.permanentMaxHpBonus when source IDs lack permanentMaxHpOnce
    rt.inventoryState.inventory[0] = {
      itemId: 'cooked_meal',
      count: 1,
      cookedData: {
        pairKey: 'dirt_block+stone_block',
        ingredientIds: ['dirt_block', 'stone_block'],
        dishName: '偽造シチュー',
        quality: 'epic',
        dualGoldenBonus: false,
        hungerRestore: 10,
        hpRestore: 5,
        permanentMaxHpBonus: 50,
        permanentHpSourceIds: ['dirt_block', 'nonexistent_ingredient'],
        buffs: {},
      },
    };
    assert.equal(sim.handleUseItem(playerId, 'inventory', 0), true);
    assert.equal(rt.inventoryState.permanentMaxHpBonus, 0);

    // 3. Dead player cannot switch loadouts
    rt.record.hp = 0;
    assert.equal(sim.handleSwitchLoadout(playerId, 1), false);
    assert.equal(rt.inventoryState.activeLoadoutIndex, 0);
  } finally {
    sessions.shutdown();
    repo.close();
  }
});

test('[P2-19] WorldRepository rejects dbPath pointing to baseDataDir itself', () => {
  const baseDir = path.join(os.tmpdir(), 'abyssal-unit3-basedir-guard');
  assert.throws(
    () => new WorldRepository({ dbPath: baseDir, baseDataDir: baseDir, enableCloudSync: false }),
    /Database path must remain confined inside the data directory/,
  );
  assert.throws(
    () =>
      new WorldRepository({
        dbPath: `${baseDir}_escape/world.sqlite`,
        baseDataDir: baseDir,
        enableCloudSync: false,
      }),
    /Database path must remain confined inside the data directory/,
  );
});
