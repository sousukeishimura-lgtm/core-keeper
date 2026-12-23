import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  OnlineCombatSystem,
  type OnlineCombatPlayerView,
  type OnlineDropEntry,
} from '../../server/OnlineCombatSystem';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import {
  ARC1_BOSS_RESPAWN_COOLDOWN_SEC,
  ONLINE_DROP_LIFETIME_SEC,
  ONLINE_IMPORTANT_DROP_MAX_COUNT,
} from '../../shared/constants';
import { ALL_BOSSES, getEnemyDef } from '../data/registry';
import type { CookedDishData } from '../types/item';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';
import { DEFAULT_WORLD_CONFIG, getBossSpawnAnchorForConfig } from './WorldGenerator';

const WALKABLE_TILE = packCell(GroundId.Dirt, WallId.None, OverlayId.None);

function makeSampleCookedDish(overrides?: Partial<CookedDishData>): CookedDishData {
  return {
    pairKey: 'cave_berry+slime_meat',
    ingredientIds: ['cave_berry', 'slime_meat'],
    dishName: 'スライムベリーシチュー',
    quality: 'rare',
    dualGoldenBonus: false,
    hungerRestore: 45,
    hpRestore: 20,
    permanentMaxHpBonus: 5,
    permanentHpSourceIds: ['cave_berry'],
    buffs: {
      damagePct: 0.15,
      miningPct: 0.1,
      armorFlat: 2,
      moveSpeedPct: 0.05,
      critPct: 0.05,
      hpRegenPerSec: 1,
      durationSec: 120,
    },
    ...overrides,
  };
}

function makeMockPlayer(x: number, y: number, playerId = 'p1'): OnlineCombatPlayerView {
  return {
    playerId,
    x,
    y,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    invulnSec: 0,
    blocking: false,
    dead: false,
    armor: 0,
    hasShield: false,
    blockReduction: 0,
    attackCooldownUntilMs: 0,
    swingUntilMs: 0,
  };
}

test('[P2-01] important drops survive clearTransientEntities and preserve metadata on pickup', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9101);
  try {
    assert.equal(
      sim.combat.spawnWorldDrop(2.5, 2.5, 'copper_pickaxe', 1, {
        durability: 72,
        maxDurability: 100,
        reinforced: true,
        priority: true,
      }),
      true,
    );
    assert.equal(sim.combat.spawnWorldDrop(3.5, 3.5, 'dirt_block', 5), true);

    sim.combat.clearTransientEntities();

    assert.equal(sim.combat.drops.length, 1);
    assert.equal(sim.combat.drops[0].itemId, 'copper_pickaxe');
    assert.equal(sim.combat.drops[0].durability, 72);
    assert.equal(sim.combat.drops[0].maxDurability, 100);
    assert.equal(sim.combat.drops[0].reinforced, true);
    assert.equal(sim.combat.drops[0].priority, true);

    // Move player directly onto the surviving important drop and pick it up
    const drop = sim.combat.drops[0];
    drop.vx = 0;
    drop.vy = 0;
    const created = repo.createPlayer('Picker', drop.x, drop.y);
    sim.attachPlayer(created.player, created.rawToken, () => {});
    for (let i = 0; i < 10; i++) {
      sim.combat.step(0.05);
    }

    assert.equal(sim.combat.drops.length, 0);
    assert.equal(repo.loadWorldDrops().length, 0);

    sim.flushDirty();
    const savedPlayer = repo.getPlayerById(created.player.playerId);
    assert.ok(savedPlayer);
    const invState = JSON.parse(savedPlayer.inventoryJson);
    const allSlots = [...invState.hotbar, ...invState.inventory].filter(Boolean);
    const picked = allSlots.find(
      (s: { itemId: string; durability?: number; reinforced?: boolean }) =>
        s.itemId === 'copper_pickaxe' && s.durability === 72 && s.reinforced === true,
    );
    assert.ok(picked, 'Picked up copper_pickaxe must preserve durability and reinforced metadata');
    assert.equal(picked.maxDurability, 100);
  } finally {
    repo.close();
  }
});

test('[P2-01] important drops do not expire after ONLINE_DROP_LIFETIME_SEC while normal drops expire', () => {
  const combat = new OnlineCombatSystem({
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 0,
    getPlayers: () => [],
    getTile: () => WALKABLE_TILE,
    getLoadedTileFast: () => WALKABLE_TILE,
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => 0,
    onDefeatedBossChanged: () => {},
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  assert.equal(combat.spawnWorldDrop(2.5, 2.5, 'core_slime', 1), true);
  assert.equal(combat.spawnWorldDrop(3.5, 2.5, 'dirt_block', 8, { priority: true }), true);
  assert.equal(combat.spawnWorldDrop(4.5, 2.5, 'dirt_block', 4), true);
  assert.equal(combat.drops.length, 3);

  const steps = Math.ceil((ONLINE_DROP_LIFETIME_SEC + 20) / 10);
  for (let i = 0; i < steps; i++) {
    combat.step(10);
  }

  assert.equal(combat.drops.length, 2);
  assert.ok(combat.drops.some((d) => d.itemId === 'core_slime'));
  assert.ok(combat.drops.some((d) => d.itemId === 'dirt_block' && d.priority === true));
});

test('[P2-01] SQLite restart restores important drops with metadata, skips corrupt rows, and avoids ID collision', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit1-drops-'));
  const dbPath = path.join(tmpDir, 'world.sqlite');
  const dish = makeSampleCookedDish();

  let repo1: WorldRepository | null = null;
  let repo2: WorldRepository | null = null;
  try {
    repo1 = new WorldRepository({ dbPath, baseDataDir: tmpDir, enableCloudSync: false });
    const sim1 = new WorldSimulation(repo1, 9102);

    assert.equal(
      sim1.combat.spawnWorldDrop(10.25, -4.5, 'copper_pickaxe', 1, {
        durability: 64,
        maxDurability: 100,
        reinforced: true,
      }),
      true,
    );
    assert.equal(
      sim1.combat.spawnWorldDrop(11.5, -4.5, 'cooked_meal', 2, {
        cookedData: dish,
      }),
      true,
    );
    assert.equal(
      sim1.combat.spawnWorldDrop(12.5, -4.5, 'dirt_block', 15, { priority: true }),
      true,
    );
    assert.equal(sim1.combat.spawnWorldDrop(13.5, -4.5, 'core_slime', 1), true);
    // Normal non-important drop must NOT be persisted
    assert.equal(sim1.combat.spawnWorldDrop(14.5, -4.5, 'dirt_block', 3), true);

    // Inject corrupt rows directly into world_drops to verify individual-record skip
    repo1.upsertWorldDrop({
      id: 500,
      itemId: 'dirt_block',
      count: 1,
      x: 1,
      y: 1,
      metaJson: '{not valid json',
      createdAt: Date.now(),
    });
    repo1.upsertWorldDrop({
      id: 501,
      itemId: 'unknown_item_id_xyz',
      count: 1,
      x: 2,
      y: 2,
      metaJson: JSON.stringify({ priority: true }),
      createdAt: Date.now(),
    });

    repo1.close();
    repo1 = null;

    repo2 = new WorldRepository({ dbPath, baseDataDir: tmpDir, enableCloudSync: false });
    const sim2 = new WorldSimulation(repo2, 9102);

    assert.equal(sim2.combat.drops.length, 4);

    const pickaxe = sim2.combat.drops.find((d) => d.itemId === 'copper_pickaxe');
    assert.ok(pickaxe);
    assert.equal(pickaxe.x, 10.25);
    assert.equal(pickaxe.y, -4.5);
    assert.equal(pickaxe.vx, 0);
    assert.equal(pickaxe.vy, 0);
    assert.equal(pickaxe.age, 0);
    assert.equal(pickaxe.durability, 64);
    assert.equal(pickaxe.maxDurability, 100);
    assert.equal(pickaxe.reinforced, true);

    const meal = sim2.combat.drops.find((d) => d.itemId === 'cooked_meal');
    assert.ok(meal?.cookedData);
    assert.equal(meal.count, 2);
    assert.equal(meal.cookedData.pairKey, dish.pairKey);
    assert.equal(meal.cookedData.dishName, dish.dishName);
    assert.equal(meal.cookedData.buffs.damagePct, dish.buffs.damagePct);

    const priorityBlock = sim2.combat.drops.find((d) => d.itemId === 'dirt_block');
    assert.ok(priorityBlock);
    assert.equal(priorityBlock.count, 15);
    assert.equal(priorityBlock.priority, true);

    const bossCore = sim2.combat.drops.find((d) => d.itemId === 'core_slime');
    assert.ok(bossCore);
    assert.equal(bossCore.count, 1);

    // Newly spawned drop must not collide with any restored or stored ID (max was 501)
    assert.equal(sim2.combat.spawnWorldDrop(20.5, 20.5, 'core_worm', 1), true);
    const newlySpawned = sim2.combat.drops.find((d) => d.itemId === 'core_worm');
    assert.ok(newlySpawned);
    assert.ok(newlySpawned.id > 501, `Expected new drop id > 501, got ${newlySpawned.id}`);
  } finally {
    repo1?.close();
    repo2?.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('[P2-01] important drop cap 1024 merges stackable same-tile drops and rejects non-stackable merges', () => {
  const saved: OnlineDropEntry[] = [];
  const combat = new OnlineCombatSystem({
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 0,
    getPlayers: () => [],
    getTile: () => WALKABLE_TILE,
    getLoadedTileFast: () => WALKABLE_TILE,
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => 0,
    onDefeatedBossChanged: () => {},
    onSaveImportantDrop: (d) => saved.push({ ...d }),
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  const dishA = makeSampleCookedDish({ quality: 'rare' });
  const dishB = makeSampleCookedDish({ quality: 'epic' });

  // Reserve 4 representative important drops on distinct tiles, then fill to 1024
  assert.equal(combat.spawnWorldDrop(5.2, 5.2, 'dirt_block', 10, { priority: true }), true);
  assert.equal(combat.spawnWorldDrop(6.2, 6.2, 'cooked_meal', 1, { cookedData: dishA }), true);
  assert.equal(
    combat.spawnWorldDrop(7.2, 7.2, 'copper_pickaxe', 1, {
      durability: 90,
      maxDurability: 100,
      reinforced: true,
    }),
    true,
  );
  assert.equal(combat.spawnWorldDrop(8.2, 8.2, 'core_slime', 1), true);

  for (let i = 4; i < ONLINE_IMPORTANT_DROP_MAX_COUNT; i++) {
    assert.equal(
      combat.spawnWorldDrop(100 + i, 100, 'stone_block', 1, { priority: true }),
      true,
    );
  }
  assert.equal(combat.drops.length, ONLINE_IMPORTANT_DROP_MAX_COUNT);

  // Same tile + stackable priority block merges cleanly within maxStack
  assert.equal(combat.spawnWorldDrop(5.9, 5.1, 'dirt_block', 5, { priority: true }), true);
  assert.equal(combat.drops.length, ONLINE_IMPORTANT_DROP_MAX_COUNT);
  assert.equal(combat.drops[0].count, 15);

  // Same tile + identical cookedData merges cleanly
  assert.equal(combat.spawnWorldDrop(6.8, 6.4, 'cooked_meal', 2, { cookedData: dishA }), true);
  assert.equal(combat.drops.length, ONLINE_IMPORTANT_DROP_MAX_COUNT);
  assert.equal(combat.drops[1].count, 3);

  // Different cookedData must NOT merge
  assert.equal(combat.spawnWorldDrop(6.8, 6.4, 'cooked_meal', 1, { cookedData: dishB }), false);
  assert.equal(combat.drops[1].count, 3);

  // Equipment with durability/reinforced must NOT merge
  assert.equal(
    combat.spawnWorldDrop(7.4, 7.4, 'copper_pickaxe', 1, {
      durability: 90,
      maxDurability: 100,
      reinforced: true,
    }),
    false,
  );
  assert.equal(combat.drops[2].count, 1);

  // Non-stackable boss core must NOT merge
  assert.equal(combat.spawnWorldDrop(8.4, 8.4, 'core_slime', 1), false);
  assert.equal(combat.drops[3].count, 1);

  // Different tile at cap must return false without exceeding cap
  assert.equal(combat.spawnWorldDrop(20.5, 20.5, 'dirt_block', 1, { priority: true }), false);
  assert.equal(combat.drops.length, ONLINE_IMPORTANT_DROP_MAX_COUNT);
  assert.ok(saved.length >= ONLINE_IMPORTANT_DROP_MAX_COUNT + 2);
});

test('[P2-01] write-through persistence writes on partial/full pickup and skips zero-pickup/movement ticks', () => {
  let saveCalls = 0;
  let deleteCalls = 0;
  let pickupReturn = 10;
  const player = makeMockPlayer(2.5, 2.5);

  const combat = new OnlineCombatSystem({
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 0,
    getPlayers: () => [player],
    getTile: () => WALKABLE_TILE,
    getLoadedTileFast: () => WALKABLE_TILE,
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => pickupReturn,
    onDefeatedBossChanged: () => {},
    onSaveImportantDrop: () => {
      saveCalls++;
    },
    onDeleteImportantDrop: () => {
      deleteCalls++;
    },
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  assert.equal(combat.spawnWorldDrop(2.5, 2.5, 'dirt_block', 10, { priority: true }), true);
  combat.drops[0].vx = 0;
  combat.drops[0].vy = 0;
  assert.equal(saveCalls, 1);

  // Movement/age tick before pickup threshold must not write
  combat.step(0.1);
  assert.equal(saveCalls, 1);
  assert.equal(deleteCalls, 0);

  // Zero pickup (inventory full: rem === count) must not write
  pickupReturn = 10;
  combat.step(0.2);
  assert.equal(saveCalls, 1);
  assert.equal(deleteCalls, 0);
  assert.equal(combat.drops[0].count, 10);

  // Partial pickup (rem = 4, pickedCount = 6) must UPSERT once
  pickupReturn = 4;
  combat.step(0.05);
  assert.equal(saveCalls, 2);
  assert.equal(deleteCalls, 0);
  assert.equal(combat.drops[0].count, 4);

  // Full pickup (rem = 0) must DELETE once
  pickupReturn = 0;
  combat.step(0.05);
  assert.equal(saveCalls, 2);
  assert.equal(deleteCalls, 1);
  assert.equal(combat.drops.length, 0);
});

test('[P2-02] unsocketed Arc 1 boss respawns after 600s, re-kill drops only unsocketed core, and socketing unlocks Great Barrier', () => {
  const cfg = DEFAULT_WORLD_CONFIG;
  const slimeBossDef = getEnemyDef('boss_glurch_slime');
  assert.ok(slimeBossDef);
  const anchor = getBossSpawnAnchorForConfig('boss_glurch_slime', cfg) ?? slimeBossDef.spawnAnchor;
  assert.ok(anchor);

  let simTimeSec = 10;
  const socketedCores = new Set<string>();
  const player = makeMockPlayer(anchor.x + 1.5, anchor.y + 0.5);

  const combat = new OnlineCombatSystem({
    getWorldConfig: () => cfg,
    getSimTimeSec: () => simTimeSec,
    getPlayers: () => [player],
    getTile: () => WALKABLE_TILE,
    getLoadedTileFast: () => WALKABLE_TILE,
    isCoreSocketed: (coreId) => socketedCores.has(coreId),
    onPlayerDamaged: () => {},
    onPlayerPickupItem: (_pid, _itemId, count) => count,
    onDefeatedBossChanged: () => {},
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  // First spawn at simTimeSec = 10
  combat.step(0.05);
  const firstBoss = combat.enemies.find((e) => e.defId === 'boss_glurch_slime');
  assert.ok(firstBoss, 'Arc 1 boss should spawn on first approach');

  // Kill boss on first encounter
  firstBoss.hp = 1;
  player.x = firstBoss.x - 1.0;
  player.y = firstBoss.y;
  assert.equal(combat.tryPlayerAttack(player, firstBoss.x, firstBoss.y, undefined, 1000), true);
  assert.ok(combat.getDefeatedBossIds().includes('boss_glurch_slime'));
  assert.ok(combat.drops.some((d) => d.itemId === 'core_slime'));
  assert.ok(combat.drops.some((d) => d.itemId === 'ancient_coin'));

  // Finish dying animation so boss leaves active enemies list
  combat.step(0.5);
  combat.drops.length = 0;

  // Before 600s cooldown: must NOT respawn (use -2s so next check at exact 600s satisfies 1.8s spawn eval cadence)
  simTimeSec = 10 + ARC1_BOSS_RESPAWN_COOLDOWN_SEC - 2;
  combat.step(0.05);
  assert.equal(
    combat.enemies.some((e) => e.defId === 'boss_glurch_slime'),
    false,
    'Unsocketed Arc 1 boss must not respawn before 600s cooldown',
  );

  // At >= 600s cooldown: MUST respawn
  simTimeSec = 10 + ARC1_BOSS_RESPAWN_COOLDOWN_SEC;
  combat.step(0.05);
  const respawned = combat.enemies.find((e) => e.defId === 'boss_glurch_slime');
  assert.ok(respawned, 'Unsocketed Arc 1 boss must respawn once 600s cooldown elapses');

  // Re-kill at simTimeSec = 615 -> drops ONLY unsocketed core_slime (count: 1)
  simTimeSec = 615;
  respawned.hp = 1;
  player.x = respawned.x - 1.0;
  player.y = respawned.y;
  assert.equal(combat.tryPlayerAttack(player, respawned.x, respawned.y, undefined, 5000), true);

  assert.equal(combat.drops.length, 1);
  assert.equal(combat.drops[0].itemId, 'core_slime');
  assert.equal(combat.drops[0].count, 1);
  assert.equal(
    combat.drops.some((d) => d.itemId === 'ancient_coin' || d.itemId === 'slime_meat' || d.itemId === 'cave_berry'),
    false,
  );

  // Cooldown must be reset by re-kill: 599s after re-kill must NOT respawn
  combat.step(0.5);
  simTimeSec = 615 + ARC1_BOSS_RESPAWN_COOLDOWN_SEC - 1;
  combat.step(0.05);
  assert.equal(combat.enemies.some((e) => e.defId === 'boss_glurch_slime'), false);

  // Verify Great Barrier unlock path via WorldSimulation.handleSocketCore
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9103);
  try {
    const p = repo.createPlayer('CoreBearer', 1.5, 1.5);
    sim.attachPlayer(p.player, p.rawToken, () => {});
    // Grant the 3 Arc 1 cores through pickup drops and socket them
    assert.equal(sim.combat.spawnWorldDrop(1.5, 1.5, 'core_slime', 1), true);
    assert.equal(sim.combat.spawnWorldDrop(1.5, 1.5, 'core_worm', 1), true);
    assert.equal(sim.combat.spawnWorldDrop(1.5, 1.5, 'core_mage', 1), true);
    for (const d of sim.combat.drops) {
      d.vx = 0;
      d.vy = 0;
    }
    for (let i = 0; i < 10; i++) {
      sim.combat.step(0.05);
    }
    assert.equal(sim.isGreatBarrierUnlocked(), false);
    assert.equal(sim.handleSocketCore(p.player.playerId, 'core_slime'), true);
    assert.equal(sim.handleSocketCore(p.player.playerId, 'core_worm'), true);
    assert.equal(sim.isGreatBarrierUnlocked(), false);
    assert.equal(sim.handleSocketCore(p.player.playerId, 'core_mage'), true);
    assert.equal(sim.isGreatBarrierUnlocked(), true);
  } finally {
    repo.close();
  }
});

test('[P2-02] socketed Arc 1 boss and defeated Arc 2 boss never respawn even after 600s', () => {
  const cfg = DEFAULT_WORLD_CONFIG;
  const arc1Boss = getEnemyDef('boss_glurch_slime');
  const arc2Boss = ALL_BOSSES.find((b) => b.arc === 2);
  assert.ok(arc1Boss);
  assert.ok(arc2Boss);

  const arc1Anchor = getBossSpawnAnchorForConfig(arc1Boss.id, cfg) ?? arc1Boss.spawnAnchor;
  const arc2Anchor = getBossSpawnAnchorForConfig(arc2Boss.id, cfg) ?? arc2Boss.spawnAnchor;
  assert.ok(arc1Anchor);
  assert.ok(arc2Anchor);

  let simTimeSec = 1000;
  const socketedCores = new Set<string>(['core_slime']);
  const player = makeMockPlayer(arc1Anchor.x + 1, arc1Anchor.y + 1);

  const combat = new OnlineCombatSystem(
    {
      getWorldConfig: () => cfg,
      getSimTimeSec: () => simTimeSec,
      getPlayers: () => [player],
      getTile: () => WALKABLE_TILE,
      getLoadedTileFast: () => WALKABLE_TILE,
      isCoreSocketed: (coreId) => socketedCores.has(coreId),
      onPlayerDamaged: () => {},
      onPlayerPickupItem: () => 0,
      onDefeatedBossChanged: () => {},
      broadcastEventAt: () => {},
      sendEventToPlayer: () => {},
    },
    [arc1Boss.id, arc2Boss.id],
  );

  // Socketed Arc 1 boss must NOT respawn even when cooldown is exceeded
  combat.step(0.05);
  assert.equal(combat.enemies.some((e) => e.defId === arc1Boss.id), false);

  simTimeSec += ARC1_BOSS_RESPAWN_COOLDOWN_SEC + 100;
  combat.step(0.05);
  assert.equal(combat.enemies.some((e) => e.defId === arc1Boss.id), false);

  // Defeated Arc 2 boss must NOT respawn even after >= 600s
  player.x = arc2Anchor.x + 1;
  player.y = arc2Anchor.y + 1;
  simTimeSec += ARC1_BOSS_RESPAWN_COOLDOWN_SEC + 100;
  combat.step(0.05);
  assert.equal(combat.enemies.some((e) => e.defId === arc2Boss.id), false);
});
