import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_BOSSES,
  ALL_CATTLE_SPECIES,
  ALL_RECIPES,
  CATTLE_CONFIG,
  SOUL_BOSS_DEFS,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
} from '../data/registry';
import {
  canCattleEatItem,
  createCattleEntity,
  createDemoRanchState,
  feedCattle,
  resolveOffspringColorGene,
  stepCattleSimulation,
} from './CattleSystem';
import {
  POUCH_KINDS,
  POUCH_TIER_CAPACITIES,
  classifyItemToPouch,
  computePlayerStats,
  countAvailableMaterials,
  craftRecipe,
  createInitialPouches,
  storeMatchingItemsToPouches,
  upgradePouchTier,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { selectSmartMobileTarget } from './TouchControlMath';
import { VOID_REACH_CHAMBERS, generateChunkCells } from './WorldGenerator';
import { PlayerState } from '../types/entity';
import { WallId, getWallId } from '../types/world';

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
    hunger: 80,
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
    hotbar: createStarterHotbar(),
    inventory: createStarterInventory(),
    swingTimer: 0,
    swingDuration: 0.25,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('Phase 5 Cattle: exactly 7 species (3 crop, 3 bug incl. v1.3 Prism Moth, 1 kelp)', () => {
  assert.equal(ALL_CATTLE_SPECIES.length, 7);
  assert.equal(ALL_CATTLE_SPECIES.filter((s) => s.feedType === 'crop').length, 3);
  assert.equal(ALL_CATTLE_SPECIES.filter((s) => s.feedType === 'bug').length, 3);
  assert.equal(ALL_CATTLE_SPECIES.filter((s) => s.feedType === 'kelp').length, 1);

  const moth = ALL_CATTLE_SPECIES.find((s) => s.id === 'moth_prism');
  assert.ok(moth);
  assert.equal(moth.isV13New, true);
  assert.equal(canCattleEatItem('moth_prism', 'live_bug'), true);
  assert.equal(canCattleEatItem('moth_prism', 'cave_berry'), false);
  assert.equal(canCattleEatItem('kelpie_tide', 'glow_kelp'), true);
  assert.equal(canCattleEatItem('moomoo_cavern', 'cave_berry'), true);
});

test('Phase 5 Cattle: adult starts at 1/4 meals, consumes 2 meals every 10 min to drop produce', () => {
  const cow = createCattleEntity('moomoo_cavern', 10, 10);
  assert.equal(cow.isBaby, false);
  assert.equal(cow.hungerMeals, 1);
  assert.equal(feedCattle(cow, 'cave_berry'), true);
  assert.equal(cow.hungerMeals, 2);

  const res = stepCattleSimulation(
    { cattle: [cow], troughs: [], saps: [] },
    CATTLE_CONFIG.adultDigestIntervalSec,
  );

  assert.equal(cow.hungerMeals, 0);
  assert.equal(cow.totalProduced, 1);
  assert.equal(res.produced.length, 1);
  assert.equal(res.produced[0].itemId, 'ranch_milk');
});

test('Phase 5 Cattle: baby capacity 1 meal, digests 1 every 20 min, grows to adult after 8 meals', () => {
  const calf = createCattleEntity('moomoo_cavern', 10, 10, { isBaby: true });
  assert.equal(calf.isBaby, true);
  assert.equal(calf.hungerMeals, 0);
  assert.equal(feedCattle(calf, 'cave_berry'), true);
  // Baby capacity is strictly 1 meal
  assert.equal(feedCattle(calf, 'cave_berry'), false);

  const trough = {
    key: '10,11',
    tx: 10,
    ty: 11,
    feedItemId: 'cave_berry',
    count: 20,
  };

  // Run 8 * 20 minutes = 160 minutes
  const res = stepCattleSimulation(
    { cattle: [calf], troughs: [trough], saps: [] },
    CATTLE_CONFIG.babyDigestIntervalSec * CATTLE_CONFIG.babyMealsToGrow + 60,
  );

  assert.equal(calf.isBaby, false);
  assert.ok(res.grownIds.includes(calf.id));
});

test('Phase 5 Cattle: breeding requires 2 same-species adults with >= 30 feedings and inherits/mutates color', () => {
  const a = createCattleEntity('dodo_ember', 12, 12, {
    colorGene: 'golden',
    cumulativeFeedings: 30,
    hungerMeals: 2,
  });
  const b = createCattleEntity('dodo_ember', 13, 12, {
    colorGene: 'standard',
    cumulativeFeedings: 30,
    hungerMeals: 2,
  });

  // Deterministic mutation when first roll < mutationChance
  let mutStep = 0;
  const mutated = resolveOffspringColorGene('standard', 'standard', 0.1, () => {
    mutStep++;
    return mutStep === 1 ? 0.01 : 0.4;
  });
  assert.equal(mutated, 'prism');

  // Deterministic non-mutation inherits parent A when roll < 0.5
  let inheritStep = 0;
  const inheritGene = resolveOffspringColorGene('golden', 'prism', 0.05, () => {
    inheritStep++;
    return inheritStep === 1 ? 0.9 : 0.2;
  });
  assert.equal(inheritGene, 'golden');

  // Hardened Sap supplies live bugs to bug-eaters and triggers breeding
  const sap = { key: '12,13', tx: 12, ty: 13, charges: 12, bugTimerSec: 0 };
  const sim = stepCattleSimulation(
    { cattle: [a, b], troughs: [], saps: [sap] },
    1200,
    {},
    () => 0.99,
  );

  assert.ok(sim.bornBabies.length >= 1);
  assert.equal(sim.bornBabies[0].speciesId, 'dodo_ember');
  assert.equal(sim.bornBabies[0].isBaby, true);
  assert.ok(sap.charges < 12, 'Hardened sap should spend charges feeding bug-eaters');
});

test('Phase 5 Demo Ranch spawns all 7 species plus troughs and hardened sap', () => {
  const demo = createDemoRanchState(-16, -6);
  const speciesSet = new Set(demo.cattle.map((c) => c.speciesId));
  assert.equal(speciesSet.size, 7);
  assert.ok(demo.troughs.length >= 2);
  assert.ok(demo.saps.length >= 1);
});

test('Phase 5 Pouches: 4 pouches (5/8/10 slots), auto-store routing, and crafting material lookup', () => {
  const pouches = createInitialPouches();
  assert.equal(POUCH_KINDS.length, 4);
  for (const k of POUCH_KINDS) {
    assert.equal(pouches[k].tier, 'small');
    assert.equal(pouches[k].slots.length, POUCH_TIER_CAPACITIES.small);
  }

  assert.equal(classifyItemToPouch('copper_ore'), 'ore');
  assert.equal(classifyItemToPouch('cave_berry_seed'), 'seed');
  assert.equal(classifyItemToPouch('abyssal_fish'), 'fish');
  assert.equal(classifyItemToPouch('ancient_gem'), 'valuable');

  const player = makeTestPlayer();
  player.inventory[0] = { itemId: 'copper_ore', count: 12 };
  player.inventory[1] = { itemId: 'cave_berry_seed', count: 5 };
  player.inventory[2] = { itemId: 'abyssal_fish', count: 3 };
  player.inventory[3] = { itemId: 'ancient_gem', count: 2 };

  const moved = storeMatchingItemsToPouches(player, pouches);
  assert.ok(moved >= 4);
  assert.equal(player.inventory[0], null);

  // Crafting & countAvailableMaterials must see ore stored inside the ore pouch
  const counts = countAvailableMaterials(player.hotbar, player.inventory, [], pouches);
  assert.equal(counts.get('copper_ore'), 12);

  // Upgrade ore pouch small(5) -> medium(8) -> large(10)
  player.inventory[8] = { itemId: 'copper_ingot', count: 10 };
  player.inventory[9] = { itemId: 'slime_gel', count: 10 };
  const up1 = upgradePouchTier(pouches, 'ore', player, []);
  assert.equal(up1.ok, true);
  assert.equal(pouches.ore.tier, 'medium');
  assert.equal(pouches.ore.slots.length, 8);

  player.inventory[10] = { itemId: 'iron_ingot', count: 10 };
  player.inventory[11] = { itemId: 'ranch_wool', count: 6 };
  const up2 = upgradePouchTier(pouches, 'ore', player, []);
  assert.equal(up2.ok, true);
  assert.equal(pouches.ore.tier, 'large');
  assert.equal(pouches.ore.slots.length, 10);

  // Craft basic bomb using materials across bag + pouches
  player.inventory[12] = { itemId: 'copper_ingot', count: 10 };
  player.inventory[13] = { itemId: 'slime_gel', count: 10 };
  const bombRecipe = ALL_RECIPES.find((r) => r.id === 'craft_bomb_basic');
  assert.ok(bombRecipe);
  const craftRes = craftRecipe(bombRecipe, player, [], pouches);
  assert.equal(craftRes.ok, true);
});

test('Phase 5 Bosses & Titan Souls: all 20 bosses across Arc 1-5 and toggleable soul buffs', () => {
  assert.equal(ALL_BOSSES.length, 20);
  assert.equal(ALL_BOSSES.filter((b) => b.arc === 1).length, 3);
  assert.equal(ALL_BOSSES.filter((b) => b.arc === 2).length, 3);
  assert.equal(ALL_BOSSES.filter((b) => b.arc === 3).length, 3);
  assert.equal(ALL_BOSSES.filter((b) => b.arc === 4).length, 1);
  assert.equal(ALL_BOSSES.filter((b) => b.arc === 5).length, 10);
  assert.ok(SOUL_BOSS_DEFS.size >= 6);

  const player = makeTestPlayer();
  const baseStats = computePlayerStats(player, []);
  const soulIds = Array.from(SOUL_BOSS_DEFS.keys());
  const buffedStats = computePlayerStats(player, soulIds);

  assert.ok(buffedStats.maxHp > baseStats.maxHp);
  assert.ok(buffedStats.weaponDamage > baseStats.weaponDamage);
  assert.ok(buffedStats.miningPercentBonus > baseStats.miningPercentBonus);
  assert.ok(buffedStats.armor > baseStats.armor);
});

test('Phase 5 Void Reach: central + 6 sub-chambers are carved open in WorldGenerator', () => {
  assert.equal(VOID_REACH_CHAMBERS.length, 7);
  const central = VOID_REACH_CHAMBERS[0];
  const cx = Math.floor(central.x / 64);
  const cy = Math.floor(central.y / 64);
  const cells = generateChunkCells(cx, cy, {
    seed: 20260417,
    biomeChaos: 1,
    oreDensity: 1,
    cavernDensity: 1,
    hardMode: false,
  });
  const lx = central.x - cx * 64;
  const ly = central.y - cy * 64;
  const cell = cells[ly * 64 + lx];
  assert.equal(getWallId(cell), WallId.None, 'Void Reach central chamber floor should be carved open');
});

test('Nearest-block auto-aim strictly selects closest block in 360 degrees', () => {
  const walls = new Set(['10,12', '8,10']); // (10,12) dist ~2.0 ahead, (8,10) dist ~1.0 to the left
  const res = selectSmartMobileTarget({
    playerX: 9.5,
    playerY: 10.5,
    facingX: 0,
    facingY: 1,
    aimRange: 2.5,
    miningReach: 2.75,
    preferCombat: false,
    enemies: [],
    isMineableWallAt: (tx, ty) => walls.has(`${tx},${ty}`),
  });
  assert.equal(res.kind, 'wall');
  assert.equal(res.tx, 8);
  assert.equal(res.ty, 10);
});
