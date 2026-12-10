import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ARC1_BOSSES,
  RECIPE_DEFS,
  createEmptyLoadout,
  getEnemyDef,
} from '../data/registry';
import {
  computeIncomingDamage,
  computeOutgoingDamage,
  getScaledEnemyStats,
  rollEnemyDrops,
} from './CombatSystem';
import {
  computePlayerStats,
  consumeSlotDurability,
  craftRecipe,
  createChestEntity,
  createInventorySlot,
  findNearbyEligibleChests,
  getAvailableRecipes,
  reinforceEquipmentSlot,
} from './InventorySystem';
import { applyMiningHit } from './MiningSystem';
import { MobSpawnSystem } from './MobSpawnSystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { PlayerState } from '../types/entity';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

function makeTestPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 3.2,
    vx: 0,
    vy: 0,
    facingX: 0,
    facingY: 1,
    hp: 100,
    maxHp: 100,
    hunger: 70,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 25,
    meleeLevel: 1,
    meleeXp: 0,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: Array.from({ length: 10 }, () => null),
    inventory: Array.from({ length: 30 }, () => null),
    swingTimer: 0,
    swingDuration: 0.2,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('Nearby chest auto-reference enforces <=10.0 tile radius, excludes locked, caps at 20 (including empty)', () => {
  const chests = [];
  // 22 unlocked empty chests within 10 tiles
  for (let i = 1; i <= 22; i++) {
    chests.push(createChestEntity(i * 0.4, 0, `Empty ${i}`));
  }
  // 1 locked chest right next to workbench (must be skipped)
  const locked = createChestEntity(0.2, 0, 'Locked');
  locked.locked = true;
  chests.push(locked);
  // 1 chest outside 10.0 tiles (distance 10.5)
  chests.push(createChestEntity(10.5, 0, 'Far'));

  const eligible = findNearbyEligibleChests(0, 0, chests);
  assert.equal(eligible.length, 20, 'Must cap at 20 nearest eligible chests');
  assert.ok(!eligible.some((c) => c.label === 'Locked'), 'Locked chests must be excluded');
  assert.ok(!eligible.some((c) => c.label === 'Far'), 'Chests beyond 10.0 tiles must be excluded');
  assert.equal(eligible[0].label, 'Empty 1', 'Nearest chest must come first');
  assert.equal(eligible[19].label, 'Empty 20', '20th nearest chest must be last included');
});

test('8-tier workbench includes all lower-tier recipes and crafts using nearby chest materials', () => {
  const tier1Recipes = getAvailableRecipes('workbench', 1);
  const tier4Recipes = getAvailableRecipes('workbench', 4);
  const tier8Recipes = getAvailableRecipes('workbench', 8);

  assert.ok(tier4Recipes.length > tier1Recipes.length);
  assert.ok(tier8Recipes.length >= tier4Recipes.length);
  for (const r of tier1Recipes) {
    assert.ok(
      tier8Recipes.some((t8) => t8.id === r.id),
      `Tier 8 workbench must include lower-tier recipe ${r.id}`,
    );
  }

  // Craft Iron Sword pulling iron_ingot from a nearby chest
  const player = makeTestPlayer();
  player.inventory[0] = { itemId: 'wood_plank', count: 4 };
  const chest = createChestEntity(3, 4); // distance 5 <= 10
  chest.slots[0] = { itemId: 'iron_ingot', count: 10 };

  const ironSwordRecipe = RECIPE_DEFS.get('t4_iron_sword')!;
  const res = craftRecipe(ironSwordRecipe, player, [chest]);
  assert.equal(res.ok, true);
  assert.equal(player.hotbar[0]?.itemId, 'iron_sword');
  assert.equal(chest.slots[0]?.count, 3, 'Should consume 7 iron_ingot from nearby chest');
});

test('Equipment reinforcement grants +15% stats & 200% durability and expires at <=100% durability', () => {
  const player = makeTestPlayer();
  const helm = createInventorySlot('iron_helm', 1);
  helm.durability = 0; // Broken!
  player.loadouts[0].helmet = helm;
  player.inventory[0] = { itemId: 'iron_ingot', count: 6 };

  // Broken helm gives 0 armor
  assert.equal(computePlayerStats(player).armor, 0);

  // Reinforce auto-repairs to 200% durability and grants +15% stats
  const res = reinforceEquipmentSlot(helm, player, []);
  assert.equal(res.ok, true);
  assert.equal(helm.reinforced, true);
  assert.equal(helm.durability, 360, '180 * 2.0 = 360 (200%)');
  // Base iron_helm armor = 22 -> reinforced = round(22 * 1.15) = 25
  assert.equal(computePlayerStats(player).armor, 25);

  // Wear down above 100% stays reinforced
  consumeSlotDurability(helm, 179);
  assert.equal(helm.durability, 181);
  assert.equal(helm.reinforced, true);

  // Crossing <= 100% (180) removes reinforcement cleanly
  consumeSlotDurability(helm, 1);
  assert.equal(helm.durability, 180);
  assert.equal(helm.reinforced, false);
  assert.equal(computePlayerStats(player).armor, 22);
});

test('Combat armor mitigation caps at 75% and 360-degree shield block mitigates beyond cap', () => {
  // Huge armor (500) vs 100 raw damage -> capped at 75% mitigation => 25 final damage
  const armorOnly = computeIncomingDamage({
    rawDamage: 100,
    armor: 500,
    isBlocking: false,
  });
  assert.equal(armorOnly.armorMitigated, 75);
  assert.equal(armorOnly.finalDamage, 25);
  assert.equal(armorOnly.blocked, false);

  // Same hit with Iron Shield (75% block reduction) -> reduces remaining 25 down to 6!
  const withShield = computeIncomingDamage({
    rawDamage: 100,
    armor: 500,
    isBlocking: true,
    shieldBlockReduction: 0.75,
  });
  assert.equal(withShield.blocked, true);
  assert.equal(withShield.finalDamage, 6);

  // Armor-ignoring damage bypasses armor & shield completely
  const lavaHit = computeIncomingDamage({
    rawDamage: 20,
    armor: 500,
    isBlocking: true,
    shieldBlockReduction: 0.75,
    armorIgnoring: true,
  });
  assert.equal(lavaHit.finalDamage, 20);
  assert.equal(lavaHit.armorMitigated, 0);
  assert.equal(lavaHit.blocked, false);

  // Outgoing damage variance [0.9, 1.1] + crit
  const lowRoll = computeOutgoingDamage({ baseDamage: 100, critChance: 0, rng: () => 0 });
  const highRoll = computeOutgoingDamage({ baseDamage: 100, critChance: 0, rng: () => 1 });
  assert.equal(lowRoll.damage, 90);
  assert.equal(highRoll.damage, 110);
});

test('Hard Mode doubles enemy HP & damage and scales boss non-guaranteed drops by 1.5x', () => {
  assert.equal(ARC1_BOSSES.length, 3, 'Arc 1 must define 3 initial bosses');
  const slimeBoss = getEnemyDef('boss_glurch_slime')!;
  const normalStats = getScaledEnemyStats(slimeBoss, false);
  const hardStats = getScaledEnemyStats(slimeBoss, true);

  assert.equal(hardStats.maxHp, normalStats.maxHp * 2);
  assert.equal(hardStats.damage, normalStats.damage * 2);

  // Guaranteed boss core stays 1; non-guaranteed drops scale by 1.5x
  const normalDrops = rollEnemyDrops(slimeBoss, false, () => 0.0);
  const hardDrops = rollEnemyDrops(slimeBoss, true, () => 0.0);
  assert.equal(normalDrops.find((d) => d.itemId === 'core_slime')?.count, 1);
  assert.equal(hardDrops.find((d) => d.itemId === 'core_slime')?.count, 1);
  const normalIngots = normalDrops.find((d) => d.itemId === 'copper_ingot')!.count;
  const hardIngots = hardDrops.find((d) => d.itemId === 'copper_ingot')!.count;
  assert.equal(hardIngots, Math.round(normalIngots * 1.5));
});

test('Great Barrier becomes mineable once all 3 Arc 1 Boss Cores unlock it', () => {
  const barrierCell = packCell(GroundId.Stone, WallId.GreatBarrier, OverlayId.None, 0, 0);
  const dmgMap = new Map();

  const locked = applyMiningHit(460, 0, barrierCell, dmgMap, 200, false, 1, false);
  assert.equal(locked.resisted, true, 'Locked Great Barrier must resist mining');

  const unlocked = applyMiningHit(460, 0, barrierCell, dmgMap, 200, false, 2, true);
  assert.equal(unlocked.resisted, false);
  assert.equal(unlocked.destroyed, true, 'Unlocked Great Barrier must break cleanly');
});

test('MobSpawnSystem respects 16x16 cell 1,200s cycle cooldown', () => {
  const spawner = new MobSpawnSystem();
  const firstWave = spawner.evaluateSpawns({
    playerX: 50,
    playerY: 50,
    simTimeSec: 100,
    activeRegularMobCount: 0,
    maxRegularMobs: 2,
    getBiomeId: () => 'primordial_dirt',
    isWalkable: () => true,
    rng: () => 0.5,
  });
  assert.equal(firstWave.length, 2);

  // Immediate re-eval in same cells within <1200s should not respawn in those same cells
  const sameCells = new Set(firstWave.map((c) => c.cellKey));
  const secondWave = spawner.evaluateSpawns({
    playerX: 50,
    playerY: 50,
    simTimeSec: 500,
    activeRegularMobCount: 0,
    maxRegularMobs: 2,
    getBiomeId: () => 'primordial_dirt',
    isWalkable: () => true,
    rng: () => 0.5,
  });
  for (const cand of secondWave) {
    assert.ok(!sameCells.has(cand.cellKey), 'Cells inside 1200s cooldown must not respawn');
  }
});
