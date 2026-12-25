import assert from 'node:assert/strict';
import test from 'node:test';
import { WebSocket } from 'ws';
import { ONLINE_DROP_MAX_COUNT, serverChunkCoord, serverChunkKey } from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';
import { resolveClientIp } from '../../server/server';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import {
  ALL_RECIPES,
  CATTLE_CONFIG,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getEnemyDef,
} from '../data/registry';
import { CombatController } from '../engine/CombatController';
import { AutomationSystem } from './AutomationSystem';
import { createDemoRanchState, stepCattleSimulation } from './CattleSystem';
import {
  computePlayerStats,
  craftRecipeBatch,
  createInitialPouches,
  createInventorySlot,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { selectSmartMobileTarget } from './TouchControlMath';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';
import type { EnemyInstance, PlayerState } from '../types/entity';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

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

test('[H-1] OnlineCombatSystem protects priority chest-spill drops when enemy death drops hit cap', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9901);
  try {
    // Fill drop pool with 1 priority chest-spill item + (cap - 1) non-priority items
    assert.equal(
      sim.combat.spawnWorldDrop(2.5, 2.5, 'core_slime', 1, { priority: true }),
      true,
    );
    for (let i = 0; i < ONLINE_DROP_MAX_COUNT - 1; i++) {
      sim.combat.spawnWorldDrop(3.5, 3.5, 'dirt_block', 1);
    }
    assert.equal(sim.combat.drops.length, ONLINE_DROP_MAX_COUNT);

    // Spawn an enemy and kill it via player attack -> enemy death drops must NOT evict priority item
    const slimeDef = getEnemyDef('slime_ling');
    assert.ok(slimeDef);
    const enemy = sim.combat.spawnEnemy(slimeDef, 1.5, 3.2);
    enemy.hp = 1;

    const p1 = repo.createPlayer('DropGuard', 0.5, 3.2);
    sim.attachPlayer(p1.player, p1.rawToken, () => {});
    sim.handleAttack(p1.player.playerId, 1.5, 3.2, undefined, Date.now());

    const priorityDrop = sim.combat.drops.find((d) => d.itemId === 'core_slime' && d.priority);
    assert.ok(priorityDrop, 'Priority chest-spill drop must remain intact after enemy loot drop');
  } finally {
    repo.close();
  }
});

test('[H-3] WorldSimulation syncs directional overlay orientations in chunk_data and clears on mine', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9902);
  try {
    const p1Msgs: ServerToClientMessage[] = [];
    const p1 = repo.createPlayer('Builder', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m: ServerToClientMessage) => p1Msgs.push(m));

    // Give player a conveyor belt and place it facing dir = 3 (West)
    const tx = Math.floor(p1.player.x) + 2;
    const ty = Math.floor(p1.player.y);
    sim.setTile(tx, ty, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
    rt.inventoryState.hotbar[0] = createInventorySlot('conveyor', 4);

    assert.equal(sim.handlePlace(p1.player.playerId, tx, ty, 'conveyor', 3, Date.now()), true);
    assert.equal(sim.getTileDir(tx, ty), 3);

    // A second player joining nearby must receive the dir inside chunk_data
    const p2Msgs: ServerToClientMessage[] = [];
    const p2 = repo.createPlayer('Joiner', 0.5, 3.2);
    sim.attachPlayer(p2.player, p2.rawToken, (m: ServerToClientMessage) => p2Msgs.push(m));
    const chunkMsgs = p2Msgs.filter(
      (m): m is Extract<ServerToClientMessage, { type: 'chunk_data' }> => m.type === 'chunk_data',
    );
    const matchingDir = chunkMsgs
      .flatMap((m) => m.dirs ?? [])
      .find((d) => d.tx === tx && d.ty === ty);
    assert.ok(matchingDir, 'Joining player should receive directional metadata in chunk_data');
    assert.equal(matchingDir.dir, 3);

    // Mining the conveyor removes its stored direction
    assert.equal(sim.handleMine(p1.player.playerId, tx, ty, 50, false, Date.now() + 1000), true);
    assert.equal(sim.getTileDir(tx, ty), undefined);
  } finally {
    repo.close();
  }
});

test('[H-4][M-2] WorldSimulation emits action_feedback on confirmed craft, ingot batch, reinforce, and use_item', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9903);
  try {
    const msgs: ServerToClientMessage[] = [];
    const p1 = repo.createPlayer('Crafter', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m: ServerToClientMessage) => msgs.push(m));
    const bx = Math.floor(p1.player.x);
    const by = Math.floor(p1.player.y);
    sim.setTile(bx + 2, by, packCell(GroundId.Dirt, WallId.None, OverlayId.Furnace));
    sim.setTile(bx - 2, by, packCell(GroundId.Dirt, WallId.None, OverlayId.ReinforceBench));

    rt.inventoryState.hotbar[0] = createInventorySlot('copper_pickaxe', 1);
    rt.inventoryState.inventory[0] = createInventorySlot('copper_ore', 10);
    rt.inventoryState.inventory[1] = createInventorySlot('copper_ingot', 10);
    rt.inventoryState.inventory[2] = createInventorySlot('cave_berry', 3);

    // 1. Craft all ingots
    msgs.length = 0;
    assert.equal(sim.handleCraftAllIngots(p1.player.playerId), true);
    const ingotFb = msgs.find(
      (m): m is Extract<ServerToClientMessage, { type: 'action_feedback' }> =>
        m.type === 'action_feedback' && m.action === 'craft_all_ingots',
    );
    assert.ok(ingotFb && (ingotFb.count ?? 0) > 0);

    // 2. Reinforce copper pickaxe
    msgs.length = 0;
    assert.equal(
      sim.handleReinforceSlot(p1.player.playerId, { container: 'hotbar', index: 0 }),
      true,
    );
    const reinfFb = msgs.find(
      (m): m is Extract<ServerToClientMessage, { type: 'action_feedback' }> =>
        m.type === 'action_feedback' && m.action === 'reinforce',
    );
    assert.ok(reinfFb && reinfFb.itemId === 'copper_pickaxe');

    // 3. Use food item -> confirmed feedback with hungerGain
    msgs.length = 0;
    assert.equal(sim.handleUseItem(p1.player.playerId, 'inventory', 2), true);
    const useFb = msgs.find(
      (m): m is Extract<ServerToClientMessage, { type: 'action_feedback' }> =>
        m.type === 'action_feedback' && m.action === 'use_item',
    );
    assert.ok(useFb && useFb.itemId === 'cave_berry' && (useFb.hungerGain ?? 0) > 0);

    // 4. Failed craft must NOT emit action_feedback
    msgs.length = 0;
    assert.equal(sim.handleCraftRecipe(p1.player.playerId, 'nonexistent_recipe', 1), false);
    assert.equal(
      msgs.some((m) => m.type === 'action_feedback'),
      false,
    );
  } finally {
    repo.close();
  }
});

test('[H-5] resolveClientIp ignores x-forwarded-for unless TRUST_PROXY is explicitly enabled', () => {
  const req = {
    headers: { 'x-forwarded-for': '203.0.113.42, 10.0.0.1' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Parameters<typeof resolveClientIp>[0];

  assert.equal(resolveClientIp(req, false), '127.0.0.1');
  assert.equal(resolveClientIp(req, undefined, ''), '127.0.0.1');
  assert.equal(resolveClientIp(req, true), '10.0.0.1');
  assert.equal(resolveClientIp(req, undefined, '1'), '10.0.0.1');
  assert.equal(resolveClientIp(req, undefined, 'true'), '10.0.0.1');

  const malformedReq = {
    headers: { 'x-forwarded-for': 'bad ip with spaces' },
    socket: { remoteAddress: '10.1.2.3' },
  } as unknown as Parameters<typeof resolveClientIp>[0];
  assert.equal(resolveClientIp(malformedReq, true), '10.1.2.3');
});

test('[M-1] Closed ElectricDoor blocks projectiles in CombatController and OnlineCombatSystem', () => {
  // 1. Local CombatController with isProjectileBlockedAt
  const player = makeLocalPlayer();
  const doorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.ElectricDoor);
  const floorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  let doorClosed = true;
  const combat = new CombatController({
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 1,
    getGreatBarrierUnlocked: () => false,
    getDefeatedBossIds: () => new Set(),
    getSocketedCoreIds: () => new Set(),
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => new Map(),
    getTile: (tx, ty) => (tx === 3 && ty === 0 ? doorCell : floorCell),
    getLoadedTileFast: (tx, ty) => (tx === 3 && ty === 0 ? doorCell : floorCell),
    setTile: () => {},
    canEntityOccupy: () => true,
    isProjectileBlockedAt: (tx, ty) => doorClosed && tx === 3 && ty === 0,
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    spawnDrop: () => {},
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

  combat.projectiles.push({
    uid: 1,
    fromPlayer: true,
    x: 2.8,
    y: 0.5,
    vx: 6,
    vy: 0,
    damage: 10,
    radius: 0.2,
    life: 2,
    colorHex: '#fff',
  });
  combat.stepProjectiles(0.1);
  assert.equal(combat.projectiles.length, 0, 'Closed ElectricDoor must stop local projectiles');

  // When door is open, projectile passes through
  doorClosed = false;
  combat.projectiles.push({
    uid: 2,
    fromPlayer: true,
    x: 2.8,
    y: 0.5,
    vx: 6,
    vy: 0,
    damage: 10,
    radius: 0.2,
    life: 2,
    colorHex: '#fff',
  });
  combat.stepProjectiles(0.1);
  assert.equal(combat.projectiles.length, 1, 'Open ElectricDoor must let projectiles pass');

  // 2. OnlineCombatSystem treats legacy ElectricDoor as always open (Unit 12a P2-14)
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9904);
  try {
    sim.setTile(3, 0, doorCell);
    sim.combat.projectiles.push({
      uid: 99,
      fromPlayer: true,
      x: 2.8,
      y: 0.5,
      vx: 6,
      vy: 0,
      damage: 10,
      radius: 0.2,
      life: 2,
      colorHex: '#fff',
    });
    sim.combat.step(0.1);
    assert.equal(
      sim.combat.projectiles.length,
      1,
      'Online legacy ElectricDoor is treated as always open and lets projectiles pass (Unit 12a P2-14)',
    );
  } finally {
    repo.close();
  }
});

test('[M-4][M-5] WorldSessionManager ignores deprecated sync_inventory and rejects malformed warp payloads', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9905);
  const manager = new WorldSessionManager(repo, sim);
  try {
    const handlers = new Map<string, (...args: unknown[]) => void>();
    const sent: string[] = [];
    const fakeWs = {
      OPEN: WebSocket.OPEN,
      readyState: WebSocket.OPEN,
      bufferedAmount: 0,
      on(event: string, fn: (...args: unknown[]) => void) {
        handlers.set(event, fn);
      },
      send(data: string) {
        sent.push(data);
      },
      ping() {},
      close() {},
      terminate() {},
    } as unknown as WebSocket;

    manager.handleConnection(fakeWs, '127.0.0.1');
    const onMessage = handlers.get('message')!;
    onMessage(Buffer.from(JSON.stringify({ type: 'auth', nickname: 'Tester' })));

    const welcome = sent.map((s) => JSON.parse(s)).find((m) => m.type === 'welcome');
    assert.ok(welcome, 'Player should authenticate');

    // Deprecated sync_inventory over WS should be silently ignored (no inventory_sync or error)
    sent.length = 0;
    onMessage(
      Buffer.from(
        JSON.stringify({
          type: 'sync_inventory',
          inventoryState: { hotbar: [createInventorySlot('solar_greatsword', 1)] },
        }),
      ),
    );
    assert.equal(sent.length, 0);

    // Oversized warp_arena / warp_ally / non-string payloads rejected at entry point
    onMessage(Buffer.from(JSON.stringify({ type: 'warp_arena', bossId: 'x'.repeat(120) })));
    onMessage(Buffer.from(JSON.stringify({ type: 'warp_ally', targetPlayerId: 12345 })));
    onMessage(Buffer.from(JSON.stringify({ type: 'chat', text: 'a'.repeat(600) })));
    assert.equal(sent.length, 0);
  } finally {
    manager.shutdown();
    repo.close();
  }
});

test('[Opt-2] selectSmartMobileTarget accepts EnemyInstance[] directly and skips dying enemies', () => {
  const enemies: EnemyInstance[] = [
    {
      uid: 1,
      defId: 'slime_ling',
      name: 'Slime',
      isBoss: false,
      policy: 'charger',
      x: 1.5,
      y: 0.5,
      homeX: 1.5,
      homeY: 0.5,
      vx: 0,
      vy: 0,
      hp: 0,
      maxHp: 30,
      damage: 5,
      armor: 0,
      speed: 2,
      radius: 0.4,
      state: 'dying',
      stateTimer: 0,
      cooldownTimer: 0,
      hitFlashTimer: 0,
      dyingTimer: 0.2,
      telegraphX: 0,
      telegraphY: 0,
      telegraphRadius: 0,
      orbitAngle: 0,
    },
    {
      uid: 2,
      defId: 'slime_ling',
      name: 'Slime',
      isBoss: false,
      policy: 'charger',
      x: 2.5,
      y: 0.5,
      homeX: 2.5,
      homeY: 0.5,
      vx: 0,
      vy: 0,
      hp: 30,
      maxHp: 30,
      damage: 5,
      armor: 0,
      speed: 2,
      radius: 0.4,
      state: 'move',
      stateTimer: 0,
      cooldownTimer: 0,
      hitFlashTimer: 0,
      dyingTimer: 0,
      telegraphX: 0,
      telegraphY: 0,
      telegraphRadius: 0,
      orbitAngle: 0,
    },
  ];

  const target = selectSmartMobileTarget({
    playerX: 0.5,
    playerY: 0.5,
    facingX: 1,
    facingY: 0,
    aimRange: 4,
    miningReach: 3,
    preferCombat: true,
    enemies,
    isMineableWallAt: () => false,
  });

  assert.equal(target.kind, 'enemy');
  assert.equal(target.wx, 2.5);
});

test('[Opt-5] OnlineCombatSystem.buildAoiSnapshotBuckets matches project*ForViewer across chunks', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9906);
  try {
    const slimeDef = getEnemyDef('slime_ling')!;
    sim.combat.spawnEnemy(slimeDef, 3.2, 4.1);
    sim.combat.spawnEnemy(slimeDef, 35.4, -20.2);
    sim.combat.spawnWorldDrop(2.1, 2.1, 'copper_ore', 5);
    sim.combat.spawnWorldDrop(-40.5, 12.2, 'iron_ore', 3);

    const allowedKeys = new Set([
      serverChunkKey(serverChunkCoord(3), serverChunkCoord(4)),
    ]);
    const isVisible = (x: number, y: number) =>
      allowedKeys.has(serverChunkKey(serverChunkCoord(Math.floor(x)), serverChunkCoord(Math.floor(y))));

    const expectedEnemies = sim.combat.projectEnemiesForViewer(isVisible);
    const expectedDrops = sim.combat.projectDropsForViewer(isVisible);

    const buckets = sim.combat.buildAoiSnapshotBuckets();
    const bucketEnemies = Array.from(allowedKeys).flatMap((k) => buckets.enemiesByChunk.get(k) ?? []);
    const bucketDrops = Array.from(allowedKeys).flatMap((k) => buckets.dropsByChunk.get(k) ?? []);

    assert.deepEqual(bucketEnemies, expectedEnemies);
    assert.deepEqual(bucketDrops, expectedDrops);
  } finally {
    repo.close();
  }
});

test('[Opt-6] craftRecipeBatch fast path and near-full fallback handle capacity and rollback cleanly', () => {
  const torchRecipe = ALL_RECIPES.find((r) => r.outputItemId === 'torch');
  assert.ok(torchRecipe);

  // 1. Direct capacity fast path (plenty of empty slots)
  const p1 = makeLocalPlayer();
  p1.hotbar.fill(null);
  p1.inventory.fill(null);
  p1.inventory[0] = createInventorySlot('wood_plank', 50);
  const res1 = craftRecipeBatch(torchRecipe, 10, p1, [], createInitialPouches());
  assert.equal(res1.ok, true);
  assert.equal(res1.craftedTimes, 10);

  // 2. Full inventory fallback where consuming the exact wood stack frees 1 slot for output
  const p2 = makeLocalPlayer();
  for (let i = 0; i < p2.hotbar.length; i++) p2.hotbar[i] = createInventorySlot('dirt_block', 99);
  for (let i = 0; i < p2.inventory.length; i++) p2.inventory[i] = createInventorySlot('dirt_block', 99);
  const ingCost = torchRecipe.ingredients[0].count;
  p2.inventory[0] = createInventorySlot(torchRecipe.ingredients[0].itemId, ingCost);
  const res2 = craftRecipeBatch(torchRecipe, 1, p2, []);
  assert.equal(res2.ok, true);
  assert.equal(res2.craftedTimes, 1);

  // 3. Full inventory where ingredient isn't fully consumed -> clean failure with no item loss
  const p3 = makeLocalPlayer();
  for (let i = 0; i < p3.hotbar.length; i++) p3.hotbar[i] = createInventorySlot('dirt_block', 99);
  for (let i = 0; i < p3.inventory.length; i++) p3.inventory[i] = createInventorySlot('dirt_block', 99);
  p3.inventory[0] = createInventorySlot(torchRecipe.ingredients[0].itemId, ingCost + 5);
  const res3 = craftRecipeBatch(torchRecipe, 1, p3, []);
  assert.equal(res3.ok, false);
  assert.equal(p3.inventory[0]?.count, ingCost + 5, 'Ingredients must not be lost on failed craft');
});

test('[Stage 3] AutomationSystem.deserialize rejects corrupt entries and CattleSystem uses deterministic RNG & cap', () => {
  const auto = new AutomationSystem();
  auto.deserialize({
    devices: [
      { key: '1,2', tx: 1, ty: 2, kind: 'conveyor', dir: 2, power: 0 },
      { key: 'bad', tx: Number.NaN, ty: 0, kind: 'conveyor', dir: 1, power: 0 },
      { key: '3,4', tx: 3, ty: 4, kind: 'invalid_kind' as never, dir: 1, power: 0 },
    ],
    boulders: [
      { key: '5,6', tx: 5, ty: 6, oreItemId: 'copper_ore', remaining: 10, maxReserve: 10 },
      { key: '7,8', tx: 7, ty: 8, oreItemId: '', remaining: -5, maxReserve: 0 },
    ],
    furnaces: [],
  });
  assert.equal(auto.devices.size, 1);
  assert.equal(auto.getDevice(1, 2)?.dir, 2);
  assert.equal(auto.boulders.size, 1);

  // CattleSystem deterministic RNG & maxCattleCount cap
  let seed = 1234;
  const rng = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed - 1) / 2147483646;
  };
  const ranchA = createDemoRanchState(0, 0, rng);
  seed = 1234;
  const ranchB = createDemoRanchState(0, 0, rng);
  const stripId = (list: typeof ranchA.cattle) => list.map(({ id: _id, ...rest }) => rest);
  assert.deepEqual(stripId(ranchA.cattle), stripId(ranchB.cattle));

  // Fill to cap and verify breeding does not exceed CATTLE_CONFIG.maxCattleCount
  const cap = CATTLE_CONFIG.maxCattleCount ?? 40;
  while (ranchA.cattle.length < cap) {
    ranchA.cattle.push({ ...ranchA.cattle[0], id: `cap_${ranchA.cattle.length}` });
  }
  for (const c of ranchA.cattle) {
    c.hungerMeals = 5;
    c.breedingCooldownSec = 0;
  }
  stepCattleSimulation(ranchA, 1.0, {}, rng);
  assert.equal(ranchA.cattle.length, cap);
});
