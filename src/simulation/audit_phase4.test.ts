import assert from 'node:assert/strict';
import test from 'node:test';

import {
  ALL_RECIPES,
  ALL_SKILLS,
  ITEM_DEFS,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
} from '../data/registry';
import { FeedingTroughEntity, HudSnapshot, PlayerState } from '../types/entity';
import { GUIDE_CRAFT_CHECK_ITEM_IDS, evaluateBeginnerGuide } from './BeginnerGuide';
import { tryStockTrough } from './CattleSystem';
import {
  ARC1_BOSS_CORE_IDS,
  computePlayerStats,
  createInitialPouches,
  createInventorySlot,
  isRecipeAllowedAtStation,
  isValidArc1BossCoreId,
} from './InventorySystem';
import {
  computeSkillBonuses,
  createInitialSkillsState,
  rollExtraOreDrops,
  rollHarvestBonusDrops,
  rollRareFishBonus,
} from './SurvivalSystem';

function createTestPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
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
    miningXpNext: 10,
    meleeLevel: 1,
    meleeXp: 0,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: createStarterHotbar(),
    inventory: createStarterInventory(),
    invulnTimer: 0,
    swingTimer: 0,
    swingDuration: 0.2,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
  };
}

function createMinimalHud(overrides: Partial<HudSnapshot> = {}): HudSnapshot {
  const skills = createInitialSkillsState();
  return {
    phase: 'playing',
    activeModal: 'none',
    openChestId: null,
    craftStationKind: 'hand',
    craftStationTier: 0,
    craftStationCoords: null,
    nearbyChestCount: 0,
    hp: 100,
    maxHp: 100,
    armorTotal: 6,
    attackTotal: 10,
    miningPowerTotal: 43,
    blockReductionPct: 55,
    blocking: false,
    hunger: 80,
    maxHunger: 100,
    wellFedThreshold: 75,
    hungerDamagePct: 5,
    permanentMaxHpBonus: 0,
    ancientCoins: 250,
    activeFoodBuff: null,
    skills,
    cookingPot: { input1: null, input2: null, outputDish: null, outputCount: 0 },
    cookingCodex: [],
    unlockedSoulIds: [],
    activeSoulIds: [],
    bossSummaries: [],
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 25,
    playerX: 0,
    playerY: 0,
    biomeId: 'primordial_dirt',
    biomeName: '始原の土窟',
    seed: 1,
    hardMode: false,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: Array.from({ length: 10 }, () => null),
    inventory: Array.from({ length: 30 }, () => null),
    pouches: createInitialPouches(),
    chests: [],
    cattle: [],
    troughs: [],
    saps: [],
    hoveredTileName: null,
    hoveredTileHp: null,
    hoveredTileCoords: null,
    activeBoss: null,
    socketedCores: [],
    greatBarrierUnlocked: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    muted: false,
    lastSavedAt: null,
    hasExistingSave: false,
    toastMessage: null,
    nearbyInteractKind: null,
    placementDir: 1,
    automationSummary: {
      totalDevices: 0,
      generatorCount: 0,
      poweredDeviceCount: 0,
      activeDrillCount: 0,
      totalOrePerHour: 0,
      boulders: [],
      arms: [],
      furnaces: [],
    },
    ...overrides,
  };
}

// =========================================================================
// [D-1] Feeding trough rejects mismatched feed without overwriting/mutating
// =========================================================================
test('D-1: tryStockTrough rejects different feed type when trough is non-empty', () => {
  const trough: FeedingTroughEntity = {
    key: '1,2',
    tx: 1,
    ty: 2,
    feedItemId: 'cave_berry',
    count: 10,
  };

  const rejected = tryStockTrough(trough, 'live_bug', 5);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.added, 0);
  assert.equal(trough.feedItemId, 'cave_berry', 'existing feedItemId must not be overwritten');
  assert.equal(trough.count, 10, 'existing count must remain intact');

  // Same feed type is accepted and accumulates
  const sameAdded = tryStockTrough(trough, 'cave_berry', 5);
  assert.equal(sameAdded.ok, true);
  assert.equal(sameAdded.added, 5);
  assert.equal(trough.feedItemId, 'cave_berry');
  assert.equal(trough.count, 15);

  // Emptied trough accepts a new feed type cleanly
  trough.count = 0;
  trough.feedItemId = null;
  const freshAdded = tryStockTrough(trough, 'live_bug', 4);
  assert.equal(freshAdded.ok, true);
  assert.equal(trough.feedItemId, 'live_bug');
  assert.equal(trough.count, 4);
});

// =========================================================================
// [D-2] All 12 skill passives computed + extra ore/harvest/rare fish rolls
// =========================================================================
test('D-2: computeSkillBonuses applies passives for fishing, summoning, and explosives', () => {
  const skills = createInitialSkillsState();
  skills.fishing.level = 25;
  skills.summoning.level = 20;
  skills.explosives.level = 30;
  skills.farming.level = 15;

  const bonuses = computeSkillBonuses(skills);
  assert.ok(Math.abs(bonuses.rareFishChance - 25 * 0.004) < 1e-6);
  assert.ok(Math.abs(bonuses.summonBonusPct - 20 * 0.005) < 1e-6);
  assert.ok(Math.abs(bonuses.explosiveDamagePct - 30 * 0.005) < 1e-6);
  assert.ok(Math.abs(bonuses.extraHarvestChance - 15 * 0.004) < 1e-6);
  assert.equal(ALL_SKILLS.length, 12);

  // Summoning passive actually scales active Titan Soul buffs in computePlayerStats
  const basePlayer = createTestPlayer();
  const boostedPlayer = createTestPlayer();
  boostedPlayer.skills.summoning.level = 100; // +50% soul buff bonus
  const baseStats = computePlayerStats(basePlayer, ['soul_jade_titan']);
  const boostedStats = computePlayerStats(boostedPlayer, ['soul_jade_titan']);
  assert.ok(
    boostedStats.weaponDamage > baseStats.weaponDamage ||
      boostedStats.moveSpeedMultiplier > baseStats.moveSpeedMultiplier ||
      boostedStats.critChance > baseStats.critChance,
    'summonBonusPct should boost active Titan Soul bonuses',
  );
});

test('D-2: rollExtraOreDrops, rollHarvestBonusDrops, and rollRareFishBonus work deterministically', () => {
  const drops = [
    { itemId: 'dirt_block', count: 1 },
    { itemId: 'copper_ore', count: 1 },
  ];
  // With rng()=0.1 and chance=0.25, only ore drops get +1 extra (dirt_block ignored)
  const extraOres = rollExtraOreDrops(drops, 0.25, () => 0.1);
  assert.deepEqual(extraOres, [{ itemId: 'copper_ore', count: 1 }]);
  assert.deepEqual(rollExtraOreDrops(drops, 0.25, () => 0.9), []);

  // Harvest bonus rolls both extra crop and rare golden variant
  const harvestBonus = rollHarvestBonusDrops('glow_mushroom', 0.5, 0.2, () => 0.1);
  assert.deepEqual(harvestBonus, [
    { itemId: 'glow_mushroom', count: 1 },
    { itemId: 'golden_mushroom', count: 1 },
  ]);
  const berryBonus = rollHarvestBonusDrops('cave_berry', 0, 0.5, () => 0.2);
  assert.deepEqual(berryBonus, [{ itemId: 'golden_berry', count: 1 }]);

  // Rare fish bonus returns abyssal_fish (verified to exist in ITEM_DEFS)
  const rareFish = rollRareFishBonus(0.3, () => 0.1);
  assert.deepEqual(rareFish, { itemId: 'abyssal_fish', count: 1 });
  assert.ok(ITEM_DEFS.has('abyssal_fish'));
  assert.equal(rollRareFishBonus(0.3, () => 0.8), null);
});

// =========================================================================
// [D-6] BeginnerGuide item IDs valid, checks pouches & loadouts, exact copy
// =========================================================================
test('D-6: BeginnerGuide references only real item IDs, detects pouches/loadouts, and shows accurate hunger text', () => {
  for (const id of GUIDE_CRAFT_CHECK_ITEM_IDS) {
    assert.ok(ITEM_DEFS.has(id), `BeginnerGuide references non-existent item ID: ${id}`);
  }

  // Detect copper_ingot stored inside ore pouch (Step 3) and blocksPlaced (Step 2)
  const pouches = createInitialPouches();
  pouches.ore.slots[0] = createInventorySlot('copper_ingot', 3);
  const hudWithPouchIngot = createMinimalHud({ tilesMined: 5, blocksPlaced: 1, pouches });
  const guideFromPouch = evaluateBeginnerGuide(hudWithPouchIngot);
  assert.equal(guideFromPouch.steps[1].completed, true, 'placing a block should complete Step 2');
  assert.equal(
    guideFromPouch.steps[2].completed,
    true,
    'copper_ingot in pouch should complete Step 3',
  );

  // Detect copper_helm equipped in active loadout (Step 3)
  const loadouts: [
    ReturnType<typeof createEmptyLoadout>,
    ReturnType<typeof createEmptyLoadout>,
    ReturnType<typeof createEmptyLoadout>,
  ] = [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()];
  loadouts[0].helmet = createInventorySlot('copper_helm', 1);
  const hudWithLoadout = createMinimalHud({ tilesMined: 5, loadouts });
  const guideFromLoadout = evaluateBeginnerGuide(hudWithLoadout);
  assert.equal(
    guideFromLoadout.steps[2].completed,
    true,
    'equipment in loadout should complete Step 3',
  );

  // Step 4 hint text must match exact +5% well-fed rule
  assert.ok(
    guideFromLoadout.steps[3].pcHint.includes('+5%'),
    `Step 4 pcHint should mention +5%, got: ${guideFromLoadout.steps[3].pcHint}`,
  );
  assert.ok(!guideFromLoadout.steps[3].pcHint.includes('+15%'));
});

// =========================================================================
// [D-7] Defensive station validation & Arc 1 Boss Core ID validation
// =========================================================================
test('D-7: isRecipeAllowedAtStation enforces station kind and workbench tier', () => {
  const furnaceRecipe = ALL_RECIPES.find((r) => r.station === 'furnace');
  const handRecipe = ALL_RECIPES.find((r) => r.station === 'hand');
  const highTierWbRecipe = ALL_RECIPES.find((r) => r.station === 'workbench' && r.minTier >= 3);
  assert.ok(furnaceRecipe && handRecipe && highTierWbRecipe);

  // Hand crafting cannot craft furnace or workbench recipes
  assert.equal(isRecipeAllowedAtStation(handRecipe, 'hand', 0), true);
  assert.equal(isRecipeAllowedAtStation(furnaceRecipe, 'hand', 0), false);
  assert.equal(isRecipeAllowedAtStation(highTierWbRecipe, 'hand', 0), false);

  // Tier 1 workbench cannot craft Tier 3+ recipes or furnace recipes
  assert.equal(isRecipeAllowedAtStation(highTierWbRecipe, 'workbench', 1), false);
  assert.equal(isRecipeAllowedAtStation(furnaceRecipe, 'workbench', 8), false);
  assert.equal(isRecipeAllowedAtStation(highTierWbRecipe, 'workbench', highTierWbRecipe.minTier), true);

  // Furnace only allows furnace recipes
  assert.equal(isRecipeAllowedAtStation(furnaceRecipe, 'furnace', 0), true);
  assert.equal(isRecipeAllowedAtStation(handRecipe, 'furnace', 0), false);
});

test('D-7: isValidArc1BossCoreId only accepts Arc 1 boss cores', () => {
  for (const id of ARC1_BOSS_CORE_IDS) {
    assert.equal(isValidArc1BossCoreId(id), true);
  }
  assert.equal(isValidArc1BossCoreId('dirt_block'), false);
  assert.equal(isValidArc1BossCoreId('copper_ore'), false);
  assert.equal(isValidArc1BossCoreId('soul_azeos'), false);
  assert.equal(isValidArc1BossCoreId(''), false);
});
