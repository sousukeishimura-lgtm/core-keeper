import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { rmSync } from 'node:fs';

import {
  DASH_CONFIG,
  createEmptyLoadout,
  getEnemyDef,
  getItemDef,
} from '../data/registry';
import {
  LAVA_DAMAGE_INTERVAL_SEC,
  LAVA_DAMAGE_PER_TICK,
  ONLINE_DASH_COOLDOWN_SEC,
  ONLINE_DASH_DURATION_SEC,
  ONLINE_DASH_INVULN_SEC,
  ONLINE_DASH_SPEED_MULTIPLIER,
  ONLINE_LAVA_DAMAGE,
  ONLINE_LAVA_INTERVAL_SEC,
} from '../../shared/constants';
import { stepPlayerPositionShared } from '../../shared/collision';
import { ServerToClientMessage } from '../../shared/protocol';
import { isLavaHazardCell, tryPlaceItemAt } from './MiningSystem';
import { getWeaponProjectileSpeed } from './CombatSystem';
import {
  addCookedDishToSlots,
  canMergeSlots,
  computePlayerStats,
  createInventorySlot,
} from './InventorySystem';
import { addSkillXp, createInitialSkillsState } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';
import { CombatController, CombatHostBridge } from '../engine/CombatController';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';
import { DroppedItem, PlayerState } from '../types/entity';
import { CookedDishData, InventorySlot } from '../types/item';

function makeTempDb(tag: string): string {
  return path.join(
    os.tmpdir(),
    `abyssal_unit11_${tag}_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.sqlite`,
  );
}

function cleanupDb(dbPath: string): void {
  rmSync(dbPath, { force: true });
  rmSync(`${dbPath}-wal`, { force: true });
  rmSync(`${dbPath}-shm`, { force: true });
}

function makeMockLocalPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    maxHp: 100,
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    hunger: 100,
    maxHunger: 100,
    activeFoodBuff: null,
    invulnTimer: 0,
    blocking: false,
    swingTimer: 0,
    swingDuration: 0.25,
    selectedHotbarIndex: 0,
    hotbar: Array.from({ length: 10 }, () => null),
    inventory: Array.from({ length: 30 }, () => null),
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    activeLoadoutIndex: 0,
    skills: createInitialSkillsState(),
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 100,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  } as unknown as PlayerState;
}

test('[P3-05] ONLINE_DASH_* matches DASH_CONFIG, online dash grants invulnSec, and 1.3s re-dash is accepted', () => {
  assert.equal(ONLINE_DASH_SPEED_MULTIPLIER, DASH_CONFIG.speedMultiplier);
  assert.equal(ONLINE_DASH_DURATION_SEC, DASH_CONFIG.durationSec);
  assert.equal(ONLINE_DASH_COOLDOWN_SEC, DASH_CONFIG.cooldownSec);
  assert.equal(ONLINE_DASH_INVULN_SEC, DASH_CONFIG.invulnSec);

  const dbPath = makeTempDb('p305');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir() });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('DashTester', 0.5, 3.2);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));
    const startHp = rt.record.hp;

    // Trigger dash on tick 1
    sim.enqueueInput(p1.player.playerId, {
      seq: 1,
      moveX: 1,
      moveY: 0,
      dt: 0.05,
      facingX: 1,
      facingY: 0,
      dash: true,
      teleportEpoch: rt.teleportEpoch,
    });
    sim.stepTick(10_000);

    assert.ok(rt.invulnSec > 0, 'Online dash must grant invulnSec on server');
    assert.ok(rt.dashCooldownSec > 0, 'Online dash must enter cooldown');

    // Enemy spawned right on top of dashing player must deal 0 damage during invuln window
    const slimeDef = getEnemyDef('slime_ling')!;
    sim.combat.spawnEnemy(slimeDef, rt.record.x, rt.record.y);
    sim.stepTick(10_050);
    assert.equal(rt.record.hp, startHp, 'Dashing player must be invulnerable to contact damage');

    // Remove enemy and advance 1.30s (26 ticks at 0.05s) — must clear 1.25s cooldown (would fail old 1.6s)
    sim.combat.enemies.length = 0;
    for (let i = 0; i < 26; i++) {
      sim.stepTick(10_100 + i * 50);
    }
    assert.equal(rt.dashCooldownSec, 0, 'Cooldown must finish within 1.3s');

    sim.enqueueInput(p1.player.playerId, {
      seq: 2,
      moveX: 0,
      moveY: 1,
      dt: 0.05,
      facingX: 0,
      facingY: 1,
      dash: true,
      teleportEpoch: rt.teleportEpoch,
    });
    sim.stepTick(12_000);
    assert.ok(rt.dashActiveSec > 0, 'Second dash at 1.3s interval must be accepted');
    assert.ok(rt.invulnSec > 0, 'Second dash must also grant invulnSec');
  } finally {
    repo.close();
    cleanupDb(dbPath);
  }
});

test('[P3-09] wood_bridge can be placed on lava (walls cannot) and lava hazard damage is unified across local and online', () => {
  assert.equal(LAVA_DAMAGE_PER_TICK, 12);
  assert.equal(ONLINE_LAVA_DAMAGE, LAVA_DAMAGE_PER_TICK);
  assert.equal(ONLINE_LAVA_INTERVAL_SEC, LAVA_DAMAGE_INTERVAL_SEC);

  const lavaCell = packCell(GroundId.Lava, WallId.None, OverlayId.None, 0, 0);
  const bridgeRes = tryPlaceItemAt(lavaCell, 'wood_bridge', false);
  assert.equal(bridgeRes.placed, true);
  assert.equal(bridgeRes.kind, 'bridge');
  assert.equal(isLavaHazardCell(lavaCell), true);
  assert.equal(isLavaHazardCell(bridgeRes.newCell), false);

  const wallRes = tryPlaceItemAt(lavaCell, 'dirt_block', false);
  assert.equal(wallRes.placed, false, 'Block walls must not be placeable on lava');

  const dbPath = makeTempDb('p309');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir() });
  const sim = new WorldSimulation(repo);

  try {
    const p1 = repo.createPlayer('LavaWalker', 4.5, 4.5);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.record.x = 4.5;
    rt.record.y = 4.5;
    rt.invulnSec = 0;
    rt.lavaDamageCooldownSec = 0;

    // 1. Bridged lava deals 0 damage
    sim.setTile(4, 4, bridgeRes.newCell);
    const hpBeforeBridge = rt.record.hp;
    sim.stepTick(20_000);
    assert.equal(rt.record.hp, hpBeforeBridge, 'Standing on bridged lava must deal 0 damage');

    // 2. Unbridged lava deals LAVA_DAMAGE_PER_TICK (12)
    sim.setTile(4, 4, lavaCell);
    sim.stepTick(20_050);
    assert.equal(rt.record.hp, hpBeforeBridge - LAVA_DAMAGE_PER_TICK);
  } finally {
    repo.close();
    cleanupDb(dbPath);
  }
});

test('[P3-13] void_arc_staff fires at projectileSpeed 16.5 in local & online combat, and death guards prevent same-tick overkill/double-death', () => {
  const staffDef = getItemDef('void_arc_staff')!;
  assert.equal(getWeaponProjectileSpeed(staffDef), 16.5);

  // Local CombatController test
  const player = makeMockLocalPlayer();
  player.hotbar[0] = createInventorySlot('void_arc_staff', 1);
  const drops: DroppedItem[] = [];
  let deathCount = 0;
  const openFloor = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);

  const bridge: CombatHostBridge = {
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 10,
    getGreatBarrierUnlocked: () => true,
    getDefeatedBossIds: () => new Set(),
    getSocketedCoreIds: () => new Set(),
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => new Map(),
    getTile: () => openFloor,
    getLoadedTileFast: () => openFloor,
    setTile: () => {},
    markMinimapDirty: () => {},
    flushPendingChunksSync: () => {},
    canEntityOccupy: () => true,
    spawnDrop: (d) => {
      drops.push({ ...d, id: drops.length + 1 });
    },
    grantSkillXp: () => {},
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    showToast: () => {},
    emitHud: () => {},
    onStateMutated: () => {},
    onPlayerDeath: () => {
      deathCount++;
    },
    audio: {
      playSwordSwing: () => {},
      playEnemyHit: () => {},
      playPlayerHurt: () => {},
      playShieldBlock: () => {},
      playBossRoar: () => {},
      playCoreAwaken: () => {},
      playPlaceBlock: () => {},
      playWallBreak: () => {},
    },
    renderer: {
      spawnSlashArc: () => {},
      spawnParticles: () => {},
      addCameraTrauma: () => {},
    },
    rng: () => 0.5,
  };

  const combat = new CombatController(bridge);
  assert.equal(combat.tryPerformCombatAttack(10.5, 0.5), true);
  assert.equal(combat.projectiles.length, 1);
  const localSpeed = Math.hypot(combat.projectiles[0].vx, combat.projectiles[0].vy);
  assert.ok(Math.abs(localSpeed - 16.5) < 1e-6, `Expected local projectile speed 16.5, got ${localSpeed}`);

  // Enemy death guard: two lethal hits in same tick must only award 1 kill & 1 drop set
  const slimeDef = getEnemyDef('slime_ling')!;
  const enemy = combat.spawnEnemy(slimeDef, 3.5, 0.5);
  combat.damageEnemy(enemy, 9999, false, 1, 0);
  const dropsAfterFirstKill = drops.length;
  combat.damageEnemy(enemy, 9999, false, 1, 0);
  assert.equal(player.enemiesDefeated, 1);
  assert.equal(drops.length, dropsAfterFirstKill);

  // Player death guard: two lethal hits in same tick must invoke onPlayerDeath only once
  combat.applyDamageToPlayer(9999, true, false);
  combat.applyDamageToPlayer(9999, true, false);
  assert.equal(player.hp, 0);
  assert.equal(deathCount, 1);

  // Online projectile speed check
  const dbPath = makeTempDb('p313');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir() });
  const sim = new WorldSimulation(repo);
  try {
    const p1 = repo.createPlayer('VoidMage', 0.5, 3.2);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.inventoryState.hotbar[0] = createInventorySlot('void_arc_staff', 1);
    rt.inventoryState.selectedHotbarIndex = 0;
    assert.equal(sim.handleAttack(p1.player.playerId, 10.5, 3.2, 'void_arc_staff', 50_000), true);
    assert.equal(sim.combat.projectiles.length, 1);
    const onlineSpeed = Math.hypot(sim.combat.projectiles[0].vx, sim.combat.projectiles[0].vy);
    assert.ok(Math.abs(onlineSpeed - 16.5) < 1e-6, `Expected online projectile speed 16.5, got ${onlineSpeed}`);
  } finally {
    repo.close();
    cleanupDb(dbPath);
  }
});

test('[P3-17] stepPlayerPositionShared substeps large displacements and never tunnels through a 1-tile wall', () => {
  const floorCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);
  const wallCell = packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None, 0, 0);
  // 1-tile vertical wall at tx === 3
  const getTile = (tx: number, _ty: number) => (tx === 3 ? wallCell : floorCell);

  // Displacement = 30 * 0.1 = 3.0 tiles (from x=1.5 toward x=4.5, crossing wall at tx=3)
  const res = stepPlayerPositionShared(
    1.5,
    0.5,
    { moveX: 1, moveY: 0, dt: 0.1, speed: 30 },
    getTile,
  );
  assert.equal(res.collidedX, true, 'Must collide with 1-tile wall at tx=3');
  assert.ok(res.x < 3, `Player tunneled through wall: x=${res.x}`);
});

test('[P3-18] cooked meals with different buffs do not merge and addSkillXp ignores NaN/Infinity/negative', () => {
  const dishA: CookedDishData = {
    pairKey: 'cave_berry+glow_mushroom',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    dishName: 'キノコベリー炒め',
    quality: 'rare',
    dualGoldenBonus: false,
    hungerRestore: 30,
    hpRestore: 20,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: { damagePct: 0.1, durationSec: 60 },
  };
  const dishDiffDuration: CookedDishData = {
    ...dishA,
    buffs: { damagePct: 0.1, durationSec: 90 },
  };
  const dishDiffDamage: CookedDishData = {
    ...dishA,
    buffs: { damagePct: 0.2, durationSec: 60 },
  };

  const slotA: InventorySlot = { itemId: 'cooked_meal', count: 1, cookedData: dishA };
  const slotB: InventorySlot = { itemId: 'cooked_meal', count: 1, cookedData: dishDiffDuration };
  const slotC: InventorySlot = { itemId: 'cooked_meal', count: 1, cookedData: dishDiffDamage };

  assert.equal(canMergeSlots(slotA, slotB), false, 'Different buffs.durationSec must not merge');
  assert.equal(canMergeSlots(slotA, slotC), false, 'Different buffs.damagePct must not merge');
  assert.equal(canMergeSlots(slotA, { ...slotA, cookedData: { ...dishA, buffs: { ...dishA.buffs } } }), true);

  const slots: (InventorySlot | null)[] = [null, null, null];
  addCookedDishToSlots(slots, dishA, 1);
  addCookedDishToSlots(slots, dishDiffDuration, 1);
  assert.equal(slots[0]?.count, 1);
  assert.equal(slots[1]?.count, 1);

  const skills = createInitialSkillsState();
  addSkillXp(skills, 'mining', 15);
  const before = { ...skills.mining };

  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -10, 0]) {
    const res = addSkillXp(skills, 'mining', bad);
    assert.equal(res.leveledUp, false);
    assert.equal(skills.mining.xp, before.xp);
    assert.equal(skills.mining.totalXp, before.totalXp);
    assert.equal(skills.mining.level, before.level);
    assert.ok(Number.isFinite(skills.mining.xp));
    assert.ok(Number.isFinite(skills.mining.totalXp));
  }
});

test('[P3-18] cooldowns recover safely from clock rollback and WorldSimulation monotonic clocks are per-instance isolated', () => {
  const dbPath1 = makeTempDb('p318_a');
  const dbPath2 = makeTempDb('p318_b');
  const repo1 = new WorldRepository({ dbPath: dbPath1, baseDataDir: os.tmpdir() });
  const repo2 = new WorldRepository({ dbPath: dbPath2, baseDataDir: os.tmpdir() });
  const sim1 = new WorldSimulation(repo1);
  const sim2 = new WorldSimulation(repo2);

  try {
    const p1 = repo1.createPlayer('ClockTester', 0.5, 3.2);
    const rt = sim1.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.inventoryState.hotbar[0] = createInventorySlot('copper_sword', 1);
    rt.inventoryState.hotbar[1] = createInventorySlot('torch', 10);
    rt.inventoryState.selectedHotbarIndex = 0;

    // 1. Chat & warp cooldown rollback safety
    const t0 = 100_000;
    assert.equal(sim1.handleChat(p1.player.playerId, 'hello', t0), true);
    assert.equal(sim1.handleChat(p1.player.playerId, 'spam', t0 + 100), false);
    // Clock rolls backwards by 10 seconds -> must NOT permanently lock chat
    assert.equal(sim1.handleChat(p1.player.playerId, 'after rollback', t0 - 10_000), true);

    assert.equal(sim1.handleWarpHome(p1.player.playerId, t0), true);
    assert.equal(sim1.handleWarpHome(p1.player.playerId, t0 + 500), false);
    assert.equal(sim1.handleWarpHome(p1.player.playerId, t0 - 10_000), true);

    // 2. Attack cooldown rollback safety
    assert.equal(sim1.handleAttack(p1.player.playerId, 1.5, 3.2, 'copper_sword', t0), true);
    assert.equal(sim1.handleAttack(p1.player.playerId, 1.5, 3.2, 'copper_sword', t0 + 50), false);
    assert.equal(sim1.handleAttack(p1.player.playerId, 1.5, 3.2, 'copper_sword', t0 - 10_000), true);

    // 3. Place cooldown rollback safety
    sim1.setTile(2, 3, packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0));
    sim1.setTile(2, 4, packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0));
    assert.equal(sim1.handlePlace(p1.player.playerId, 2, 3, 'torch', 1, t0), true);
    assert.equal(sim1.handlePlace(p1.player.playerId, 2, 4, 'torch', 1, t0 + 20), false);
    assert.equal(sim1.handlePlace(p1.player.playerId, 2, 4, 'torch', 1, t0 - 10_000), true);

    // 4. Per-instance monotonic clock isolation
    const m1a = sim1.getMonotonicNowMs();
    const m1b = sim1.getMonotonicNowMs();
    const m2a = sim2.getMonotonicNowMs();
    assert.ok(m1b >= m1a, 'sim1 monotonic clock must never move backwards');
    assert.ok(Number.isFinite(m2a) && m2a > 0, 'sim2 has independent valid monotonic clock');
  } finally {
    repo1.close();
    repo2.close();
    cleanupDb(dbPath1);
    cleanupDb(dbPath2);
  }
});
