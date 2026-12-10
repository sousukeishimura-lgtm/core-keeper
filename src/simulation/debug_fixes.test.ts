import test from 'node:test';
import assert from 'node:assert/strict';
import { ALL_RECIPES, createEmptyLoadout } from '../data/registry';
import { evaluateBeginnerGuide } from './BeginnerGuide';
import {
  canMergeSlots,
  craftRecipe,
  createInventorySlot,
  transferSlotToSlots,
} from './InventorySystem';
import { createInitialSkillsState, synthesizeCookedDish } from './SurvivalSystem';
import { HudSnapshot, PlayerState } from '../types/entity';
import { InventorySlot } from '../types/item';

function makeDummyPlayer(): PlayerState {
  const skills = createInitialSkillsState();
  return {
    x: 0.5,
    y: 3.2,
    vx: 0,
    vy: 0,
    facingX: 0,
    facingY: 1,
    hp: 101,
    maxHp: 101,
    hunger: 70,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 25,
    meleeLevel: 1,
    meleeXp: 0,
    skills,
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
    swingDuration: 0.22,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('transferSlotToSlots preserves cookedData, durability, and reinforced flags', () => {
  const dishA = synthesizeCookedDish('glow_mushroom', 'cave_berry', 'rare', 0)!;
  const dishB = synthesizeCookedDish('cave_fish', 'cave_berry', 'normal', 0)!;
  assert.ok(dishA && dishB);

  const chestSlots: (InventorySlot | null)[] = Array.from({ length: 18 }, () => null);
  const cookedSlotA: InventorySlot = { itemId: 'cooked_meal', count: 2, cookedData: dishA };
  const cookedSlotB: InventorySlot = { itemId: 'cooked_meal', count: 1, cookedData: dishB };
  const reinforcedPick: InventorySlot = {
    ...createInventorySlot('copper_pickaxe', 1),
    durability: 240,
    reinforced: true,
  };

  assert.equal(transferSlotToSlots(chestSlots, cookedSlotA), 0);
  assert.equal(transferSlotToSlots(chestSlots, cookedSlotB), 0);
  assert.equal(transferSlotToSlots(chestSlots, reinforcedPick), 0);

  // Distinct dishes must stay in separate slots with full cookedData preserved
  assert.equal(chestSlots[0]?.cookedData?.pairKey, dishA.pairKey);
  assert.equal(chestSlots[0]?.cookedData?.quality, 'rare');
  assert.equal(chestSlots[0]?.count, 2);

  assert.equal(chestSlots[1]?.cookedData?.pairKey, dishB.pairKey);
  assert.equal(chestSlots[1]?.count, 1);

  // Reinforced tool preserves exact durability & reinforced state
  assert.equal(chestSlots[2]?.itemId, 'copper_pickaxe');
  assert.equal(chestSlots[2]?.durability, 240);
  assert.equal(chestSlots[2]?.reinforced, true);
});

test('canMergeSlots blocks merging distinct cooked meals and allows identical cooked meals', () => {
  const dishA1 = synthesizeCookedDish('glow_mushroom', 'cave_berry', 'normal', 0)!;
  const dishA2 = synthesizeCookedDish('cave_berry', 'glow_mushroom', 'normal', 0)!;
  const dishARare = synthesizeCookedDish('glow_mushroom', 'cave_berry', 'rare', 0)!;
  const dishB = synthesizeCookedDish('cave_fish', 'cave_berry', 'normal', 0)!;

  assert.equal(
    canMergeSlots(
      { itemId: 'cooked_meal', count: 1, cookedData: dishA1 },
      { itemId: 'cooked_meal', count: 1, cookedData: dishA2 },
    ),
    true,
  );
  assert.equal(
    canMergeSlots(
      { itemId: 'cooked_meal', count: 1, cookedData: dishA1 },
      { itemId: 'cooked_meal', count: 1, cookedData: dishARare },
    ),
    false,
  );
  assert.equal(
    canMergeSlots(
      { itemId: 'cooked_meal', count: 1, cookedData: dishA1 },
      { itemId: 'cooked_meal', count: 1, cookedData: dishB },
    ),
    false,
  );
});

test('craftRecipe is atomic and never consumes materials when inventory is completely full', () => {
  const player = makeDummyPlayer();
  // Fill every hotbar and inventory slot with non-matching wood stacks so no space exists for output
  for (let i = 0; i < player.hotbar.length; i++) {
    player.hotbar[i] = createInventorySlot('dirt_block', 99);
  }
  for (let i = 0; i < player.inventory.length; i++) {
    player.inventory[i] = createInventorySlot('dirt_block', 99);
  }
  // Put wood_plank in a nearby chest so crafting tries to pull from chest while player slots stay full
  const chest = {
    id: 'chest_1_1',
    tx: 1,
    ty: 1,
    label: 'Test',
    slots: [createInventorySlot('wood_plank', 50), ...Array.from({ length: 17 }, () => null)],
  };

  const chestRecipe = ALL_RECIPES.find((r) => r.outputItemId === 'wooden_chest')!;
  assert.ok(chestRecipe);
  const ingId = chestRecipe.ingredients[0].itemId;
  chest.slots[0] = createInventorySlot(ingId, 50);
  const res = craftRecipe(chestRecipe, player, [chest]);
  assert.equal(res.ok, false);
  assert.equal(chest.slots[0]?.count, 50, 'Chest materials must be preserved when inventory is full');
});

test('BeginnerGuide PC combat hint matches Space key hold for 360 shield block', () => {
  const baseHud = {
    phase: 'playing',
    activeModal: 'none',
    openChestId: null,
    craftStationKind: 'hand',
    craftStationTier: 0,
    craftStationCoords: null,
    nearbyChestCount: 0,
    hp: 101,
    maxHp: 101,
    armorTotal: 6,
    attackTotal: 10,
    miningPowerTotal: 43,
    blockReductionPct: 55,
    blocking: false,
    hunger: 70,
    maxHunger: 100,
    wellFedThreshold: 75,
    hungerDamagePct: 0,
    permanentMaxHpBonus: 0,
    ancientCoins: 250,
    skills: createInitialSkillsState(),
    activeFoodBuff: null,
    cookingPot: { input1: null, input2: null, outputDish: null, outputCount: 0 },
    cookingCodex: [],
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 25,
    playerX: 0.5,
    playerY: 3.2,
    biomeId: 'primordial_dirt',
    biomeName: '始原の土窟',
    seed: 20260417,
    hardMode: false,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: [],
    inventory: [],
    chests: [],
    hoveredTileName: null,
    hoveredTileHp: null,
    hoveredTileCoords: null,
    nearbyInteractKind: null,
    activeBoss: null,
    bossSummaries: [],
    socketedCores: [],
    greatBarrierUnlocked: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    muted: false,
    lastSavedAt: null,
    toastMessage: null,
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
  } as unknown as HudSnapshot;

  const guide = evaluateBeginnerGuide(baseHud);
  const combatStep = guide.steps.find((s) => s.id === 'combat_skills')!;
  assert.ok(combatStep.pcHint.includes('Space'), 'PC shield hint must instruct Space key hold');
  assert.ok(!combatStep.pcHint.includes('右クリック長押し'), 'PC shield hint must not say right-click hold');
});
