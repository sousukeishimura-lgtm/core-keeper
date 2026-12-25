import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import { WebSocket } from 'ws';
import {
  sanitizeCookedDishData,
  sanitizeFoodBuffSpec,
  type ServerToClientMessage,
} from '../../shared/protocol';
import { OnlineCombatSystem } from '../../server/OnlineCombatSystem';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import {
  ALL_RECIPES,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getEnemyDef,
} from '../data/registry';
import { PredictionBuffer } from '../net/PredictionBuffer';
import {
  craftRecipeBatch,
  createInitialPouches,
  createInventorySlot,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';
import type { PlayerState } from '../types/entity';
import type { CookedDishData, InventorySlot } from '../types/item';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

class FakeSocket extends EventEmitter {
  public readonly OPEN = WebSocket.OPEN;
  public readyState: number = WebSocket.OPEN;
  public bufferedAmount = 0;
  public sent: ServerToClientMessage[] = [];
  public closedWith: { code: number; reason?: string } | null = null;

  public send(data: string): void {
    this.sent.push(JSON.parse(data) as ServerToClientMessage);
  }

  public close(code = 1000, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = WebSocket.CLOSED;
  }

  public terminate(): void {
    this.readyState = WebSocket.CLOSED;
  }

  public ping(): void {}
}

function makeSlot(
  itemId: string,
  count = 1,
  extras?: Partial<Pick<InventorySlot, 'durability' | 'maxDurability' | 'reinforced' | 'cookedData'>>,
): InventorySlot {
  return { ...createInventorySlot(itemId, count), ...extras };
}

function makeLocalPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    maxHp: 100,
    hunger: 100,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    skills: createInitialSkillsState(),
    cookingCodex: [],
    invulnTimer: 0,
    blocking: false,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 100,
    meleeLevel: 1,
    meleeXp: 0,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    selectedHotbarIndex: 0,
    hotbar: createStarterHotbar(),
    inventory: createStarterInventory(),
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    activeLoadoutIndex: 0,
    swingTimer: 0,
    swingDuration: 0.25,
  };
}

test('[Audit] shared/protocol clamps food buffs and caps cooked dish arrays/strings', () => {
  const clamped = sanitizeFoodBuffSpec({
    damagePct: 99,
    miningPct: -5,
    armorFlat: 5000,
    moveSpeedPct: 4,
    critPct: 10,
    hpRegenPerSec: Number.POSITIVE_INFINITY,
    durationSec: -100,
  });
  assert.equal(clamped.damagePct, 2.0);
  assert.equal(clamped.miningPct, 0);
  assert.equal(clamped.armorFlat, 500);
  assert.equal(clamped.moveSpeedPct, 1.0);
  assert.equal(clamped.critPct, 0.85);
  assert.equal(clamped.hpRegenPerSec, undefined);
  assert.equal(clamped.durationSec, 0);

  // Empty ingredientIds must be rejected
  assert.equal(
    sanitizeCookedDishData({
      pairKey: 'a+b',
      dishName: 'Bad Dish',
      ingredientIds: ['', 'cave_berry'],
      quality: 'normal',
      dualGoldenBonus: false,
      hpRestore: 10,
      hungerRestore: 10,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: {},
    }),
    null,
  );

  // Oversized strings and permanentHpSourceIds are capped safely
  const sanitized = sanitizeCookedDishData({
    pairKey: 'x'.repeat(300),
    dishName: 'D'.repeat(200),
    ingredientIds: ['a'.repeat(150), 'b'.repeat(150)],
    quality: 'rare',
    dualGoldenBonus: false,
    hpRestore: 25,
    hungerRestore: 15,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: Array.from({ length: 40 }, (_, i) => `src_${i}_${'z'.repeat(100)}`),
    buffs: { moveSpeedPct: 2.5, armorFlat: 80 },
  });
  assert.ok(sanitized);
  assert.equal(sanitized.pairKey.length, 128);
  assert.equal(sanitized.dishName.length, 64);
  assert.equal(sanitized.ingredientIds[0].length, 64);
  assert.equal(sanitized.ingredientIds[1].length, 64);
  assert.equal(sanitized.permanentHpSourceIds.length, 16);
  assert.equal(sanitized.permanentHpSourceIds[0].length, 64);
  assert.equal(sanitized.buffs.moveSpeedPct, 1.0);
  assert.equal(sanitized.buffs.armorFlat, 80);
});

test('[Audit] PredictionBuffer forwards isDoorOpenAt in both recordAndPredict and reconcile', () => {
  const doorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.ElectricDoor);
  const floorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  const getTile = (tx: number, ty: number) => (tx === 1 && ty === 0 ? doorCell : floorCell);

  const bufClosed = new PredictionBuffer();
  const resClosed = bufClosed.recordAndPredict(0.65, 0.5, 1, 0, 0.05, 6, getTile, () => false);
  assert.ok(resClosed.x < 0.72, `Closed electric door must block movement, got x=${resClosed.x}`);

  const bufOpen = new PredictionBuffer();
  const resOpen = bufOpen.recordAndPredict(0.65, 0.5, 1, 0, 0.05, 6, getTile, () => true);
  assert.ok(resOpen.x > resClosed.x + 0.1, `Open electric door must allow movement, got x=${resOpen.x}`);

  // Reconcile must also honor isDoorOpenAt when replaying unacked inputs
  const recOpen = bufOpen.reconcile(0.65, 0.5, 0.65, 0.5, 0, getTile, 1.0, () => true);
  assert.ok(Math.abs(recOpen.x - resOpen.x) < 1e-6);
  const recClosed = bufClosed.reconcile(0.65, 0.5, 0.65, 0.5, 0, getTile, 1.0, () => false);
  assert.ok(Math.abs(recClosed.x - resClosed.x) < 1e-6);
});

test('[Audit] InventorySystem craftRecipeBatch guards unknown output and preserves cookedData on rollback', () => {
  const cooked: CookedDishData = {
    pairKey: 'cave_berry+mushroom',
    dishName: 'Berry Stew',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    quality: 'normal',
    dualGoldenBonus: false,
    hpRestore: 30,
    hungerRestore: 20,
    permanentMaxHpBonus: 10,
    permanentHpSourceIds: ['cave_berry'],
    buffs: { moveSpeedPct: 0.2, durationSec: 30 },
  };
  const p = makeLocalPlayer();
  p.hotbar.fill(null);
  p.inventory.fill(null);
  p.inventory[0] = createInventorySlot('wood_plank', 20);
  p.inventory[1] = makeSlot('cooked_meal', 1, { cookedData: cooked });

  const baseRecipe = ALL_RECIPES.find((r) => r.outputItemId === 'torch')!;
  const badRecipe = { ...baseRecipe, outputItemId: 'nonexistent_item_id_xyz' };
  const res = craftRecipeBatch(badRecipe, 5, p, [], createInitialPouches());
  assert.equal(res.ok, false);
  assert.equal(p.inventory[0]?.count, 20, 'Ingredients must not be consumed for unknown output items');
  assert.deepEqual(p.inventory[1]?.cookedData?.permanentHpSourceIds, ['cave_berry']);
});

test('[Audit] WorldSessionManager protects replacement socket from stale disconnect and bounds re-auth', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9910);
  const manager = new WorldSessionManager(repo, sim, { authTimeoutMs: 0, maxCreatesPerIpPerMin: 1 });
  try {
    const ws1 = new FakeSocket();
    manager.handleConnection(ws1 as unknown as WebSocket, '198.51.100.1');
    ws1.emit('message', JSON.stringify({ type: 'auth', nickname: 'Alice' }));

    const welcome1 = ws1.sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'welcome' }> => m.type === 'welcome',
    );
    assert.ok(welcome1?.token);

    // Redundant same-socket re-auth with unchanged nickname must NOT resend welcome
    const sentBeforeReauth = ws1.sent.length;
    ws1.emit(
      'message',
      JSON.stringify({ type: 'auth', nickname: 'Alice', token: welcome1.token }),
    );
    assert.equal(
      ws1.sent.slice(sentBeforeReauth).some((m) => m.type === 'welcome'),
      false,
      'Unchanged re-auth should not re-serialize welcome/AOI chunks',
    );

    // Oversized token on authenticated socket must be rejected cleanly
    ws1.emit(
      'message',
      JSON.stringify({ type: 'auth', nickname: 'Alice', token: 'a'.repeat(300) }),
    );
    const errOversize = ws1.sent.find((m) => m.type === 'error');
    assert.ok(errOversize, 'Oversized token on authenticated socket should return error');

    // Replacement socket authenticates with the same token
    const ws2 = new FakeSocket();
    manager.handleConnection(ws2 as unknown as WebSocket, '198.51.100.2');
    ws2.emit(
      'message',
      JSON.stringify({ type: 'auth', nickname: 'Alice', token: welcome1.token }),
    );
    const welcome2 = ws2.sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'welcome' }> => m.type === 'welcome',
    );
    assert.equal(welcome2?.playerId, welcome1.playerId);
    assert.equal(sim.getOnlinePlayerCount(), 1);

    // Stale ws1 closes after replacement -> must NOT detach live player
    ws1.emit('close');
    assert.equal(
      sim.getOnlinePlayerCount(),
      1,
      'Stale socket disconnect must not detach replacement socket player',
    );

    // New account creation from rate-limited IP closes with 4003
    const ws3 = new FakeSocket();
    manager.handleConnection(ws3 as unknown as WebSocket, '198.51.100.1');
    ws3.emit('message', JSON.stringify({ type: 'auth', nickname: 'Bob' }));
    assert.equal(ws3.closedWith?.code, 4003);
  } finally {
    repo.close();
  }
});

test('[Audit] WorldSimulation sanitizes NaN DB records, invalid loadout items, and handles authoritative food buffs', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9911);
  try {
    const p1 = repo.createPlayer('BuffTester', 0.5, 3.2);
    // Corrupt position, HP, and loadout with invalid item
    p1.player.x = Number.NaN;
    p1.player.y = Number.NaN;
    p1.player.hp = Number.NaN;
    p1.player.inventoryJson = JSON.stringify({
      hotbar: Array(10).fill(null),
      inventory: Array(30).fill(null),
      loadouts: [
        { helmet: { itemId: 'dirt_block', count: 5 } },
        {},
        {},
      ],
      activeLoadoutIndex: 0,
      selectedHotbarIndex: 0,
      tilesMined: 0,
      blocksPlaced: 0,
    });

    const msgs: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => msgs.push(m));
    assert.ok(Number.isFinite(rt.record.x));
    assert.ok(Number.isFinite(rt.record.y));
    assert.ok(Number.isFinite(rt.record.hp) && rt.record.hp > 0);
    assert.equal(
      rt.inventoryState.loadouts[0].helmet,
      null,
      'Non-equippable dirt_block must be stripped from helmet loadout slot',
    );

    // Give cooked dish with armor, speed, and regen buffs
    const buffDish: CookedDishData = {
      pairKey: 'cave_berry+glow_mushroom',
      dishName: 'Swift Stew',
      ingredientIds: ['cave_berry', 'glow_mushroom'],
      quality: 'rare',
      dualGoldenBonus: false,
      hpRestore: 0,
      hungerRestore: 10,
      permanentMaxHpBonus: 0,
      permanentHpSourceIds: [],
      buffs: {
        armorFlat: 15,
        moveSpeedPct: 0.25,
        hpRegenPerSec: 10,
        damagePct: 0.3,
        critPct: 0.2,
        durationSec: 2,
      },
    };
    rt.record.hp = 50;
    rt.inventoryState.inventory[0] = makeSlot('cooked_meal', 1, { cookedData: buffDish });
    assert.equal(sim.handleUseItem(p1.player.playerId, 'inventory', 0), true);
    assert.ok(rt.activeFoodBuff);
    assert.ok(rt.cachedCombatStats.armor >= 15);

    // Step ticks for 1 second -> HP should regenerate and snapshot should include moveSpeedMult
    msgs.length = 0;
    for (let i = 0; i < 20; i++) sim.stepTick(Date.now() + i * 50);
    assert.ok(rt.record.hp > 50, `Expected regen to increase HP above 50, got ${rt.record.hp}`);
    const snap = msgs.find(
      (m): m is Extract<ServerToClientMessage, { type: 'state_snapshot' }> =>
        m.type === 'state_snapshot',
    );
    assert.ok(snap && Math.abs((snap.self.moveSpeedMult ?? 1) - 1.25) < 1e-6);

    // Step another 1.5s -> buff should expire and armor reset
    for (let i = 0; i < 30; i++) sim.stepTick(Date.now() + 1000 + i * 50);
    assert.equal(rt.activeFoodBuff, null);
    assert.equal(rt.cachedCombatStats.armor, 0);

    // Re-apply buff then respawn -> buff must be cleared immediately
    rt.inventoryState.inventory[0] = makeSlot('cooked_meal', 1, { cookedData: buffDish });
    assert.equal(sim.handleUseItem(p1.player.playerId, 'inventory', 0), true);
    assert.ok(rt.activeFoodBuff);
    rt.record.hp = 0;
    assert.equal(sim.handleRespawn(p1.player.playerId, Date.now() + 5000), true);
    assert.equal(rt.activeFoodBuff, null);
  } finally {
    repo.close();
  }
});

test('[Audit] WorldSimulation handleMine emits inventory_sync on tool break and handlePlace clears stale dir', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9912);
  try {
    const msgs: ServerToClientMessage[] = [];
    const p1 = repo.createPlayer('Miner', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => msgs.push(m));
    const tx = Math.floor(p1.player.x) + 1;
    const ty = Math.floor(p1.player.y);

    // Place a directional conveyor, mine it, then place a non-directional torch (must clear dir)
    sim.setTile(tx, ty, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
    rt.inventoryState.hotbar[0] = createInventorySlot('conveyor', 2);
    assert.equal(sim.handlePlace(p1.player.playerId, tx, ty, 'conveyor', 2, Date.now()), true);
    assert.equal(sim.getTileDir(tx, ty), 2);
    assert.equal(sim.handleMine(p1.player.playerId, tx, ty, 50, false, Date.now() + 1000), true);
    rt.inventoryState.hotbar[0] = createInventorySlot('torch', 2);
    assert.equal(sim.handlePlace(p1.player.playerId, tx, ty, 'torch', 1, Date.now() + 2000), true);
    assert.equal(sim.getTileDir(tx, ty), undefined);

    // Equip a pickaxe with durability=1 and mine a wall -> must emit inventory_sync when broken
    sim.setTile(tx, ty, packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None));
    rt.inventoryState.hotbar[0] = makeSlot('copper_pickaxe', 1, {
      durability: 1,
      maxDurability: 100,
    });
    rt.inventoryState.selectedHotbarIndex = 0;
    msgs.length = 0;
    assert.equal(sim.handleMine(p1.player.playerId, tx, ty, 50, false, Date.now() + 3000), true);
    assert.equal(rt.inventoryState.hotbar[0]?.durability, 0);
    assert.ok(
      msgs.some((m) => m.type === 'inventory_sync'),
      'Breaking a tool while mining must emit inventory_sync',
    );
  } finally {
    repo.close();
  }
});

test('[Audit] OnlineCombatSystem prevents double-hit after lethal hit, ignores broken reinforcement, and clamps drop scatter', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9913);
  try {
    // 1. Drop scatter must not push dropped item inside a solid wall
    const wallX = 5;
    const wallY = 3;
    sim.setTile(wallX, wallY, packCell(GroundId.Dirt, WallId.Stone, OverlayId.None));
    sim.combat.spawnWorldDrop(4.92, 3.5, 'copper_ore', 1);
    const drop = sim.combat.drops[0];
    drop.vx = 20;
    drop.vy = 0;
    sim.combat.step(0.1);
    assert.ok(
      Math.floor(drop.x) !== wallX,
      `Drop scatter must not enter solid wall at x=${wallX}, got x=${drop.x}`,
    );

    // 2. Broken weapon with reinforced flag must not receive reinforcement damage bonus
    const p1 = repo.createPlayer('Fighter', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    const slimeDef = getEnemyDef('slime_ling')!;
    const e1 = sim.combat.spawnEnemy(slimeDef, 1.5, 3.2);
    e1.hp = 500;
    rt.inventoryState.hotbar[0] = makeSlot('copper_sword', 1, {
      durability: 0,
      maxDurability: 100,
      reinforced: true,
    });
    sim.handleAttack(p1.player.playerId, 1.5, 3.2, 'copper_sword', Date.now());
    const dmgBroken = 500 - e1.hp;
    assert.ok(dmgBroken <= 10, `Broken weapon should fall back to unarmed damage, got ${dmgBroken}`);

    // 3. Same-tick lethal hits must not trigger double damage callback on a corpse
    const hurtCounts: number[] = [];
    const playerView = {
      playerId: 'p-double-hit',
      x: 10.5,
      y: 10.5,
      vx: 0,
      vy: 0,
      facingX: 1,
      facingY: 0,
      hp: 5,
      invulnSec: 0,
      blocking: false,
      dead: false,
      armor: 0,
      hasShield: false,
      blockReduction: 0,
      attackCooldownUntilMs: 0,
      swingUntilMs: 0,
    };
    const customCombat = new OnlineCombatSystem({
      getWorldConfig: () => ({ ...DEFAULT_WORLD_CONFIG, seed: 1, hardMode: false }),
      getSimTimeSec: () => 1,
      getPlayers: () => [playerView],
      getTile: () => packCell(GroundId.Dirt, WallId.None, OverlayId.None),
      getLoadedTileFast: () => packCell(GroundId.Dirt, WallId.None, OverlayId.None),
      onPlayerDamaged: (_id: string, dmg: number) => {
        hurtCounts.push(dmg);
        playerView.hp = Math.max(0, playerView.hp - dmg);
      },
      onPlayerPickupItem: () => 0,
      onDefeatedBossChanged: () => {},
      broadcastEventAt: () => {},
      sendEventToPlayer: () => {},
    });
    const internal = customCombat as unknown as {
      applyDamageToPlayer: (p: typeof playerView, dmg: number, armorIgnoring: boolean) => void;
    };
    internal.applyDamageToPlayer(playerView, 20, true);
    internal.applyDamageToPlayer(playerView, 20, true);
    assert.equal(hurtCounts.length, 1, 'Lethal hit must not double-trigger onPlayerDamaged');
    assert.equal(playerView.dead, true);
  } finally {
    repo.close();
  }
});
