import test from 'node:test';
import assert from 'node:assert/strict';
import { createEmptyLoadout } from '../data/registry';
import { createInitialPouches } from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { evaluateBeginnerGuide } from './BeginnerGuide';
import { HudSnapshot } from '../types/entity';

function createBaseHud(overrides: Partial<HudSnapshot> = {}): HudSnapshot {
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
    miningPowerTotal: 42,
    blockReductionPct: 50,
    blocking: false,
    hunger: 70,
    maxHunger: 100,
    wellFedThreshold: 75,
    hungerDamagePct: 0,
    permanentMaxHpBonus: 0,
    ancientCoins: 0,
    skills: createInitialSkillsState(),
    activeFoodBuff: null,
    cookingPot: { input1: null, input2: null, outputDish: null, outputCount: 0 },
    cookingCodex: [],
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 40,
    playerX: 0,
    playerY: 3,
    biomeId: 'primordial_dirt',
    biomeName: '始原の土窟',
    seed: 12345,
    hardMode: false,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: [],
    inventory: [],
    pouches: createInitialPouches(),
    chests: [],
    hoveredTileName: null,
    hoveredTileHp: null,
    hoveredTileCoords: null,
    activeBoss: null,
    bossSummaries: [],
    socketedCores: [],
    unlockedSoulIds: [],
    activeSoulIds: [],
    greatBarrierUnlocked: false,
    cattle: [],
    troughs: [],
    saps: [],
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
      poweredDeviceCount: 0,
      generatorCount: 0,
      activeDrillCount: 0,
      totalOrePerHour: 0,
      boulders: [],
      arms: [],
      furnaces: [],
    },
    ...overrides,
  };
}

test('BeginnerGuide starts at Step 1 (mine walls) for brand-new player and advances step by step', () => {
  const fresh = evaluateBeginnerGuide(createBaseHud());
  assert.equal(fresh.completedCount, 0);
  assert.equal(fresh.totalCount, 8);
  assert.equal(fresh.currentStep.id, 'mine_walls');
  assert.equal(fresh.allCompleted, false);

  // After mining 5 tiles -> advances to gather_ore
  const afterMine = evaluateBeginnerGuide(createBaseHud({ tilesMined: 5 }));
  assert.equal(afterMine.completedCount, 1);
  assert.equal(afterMine.currentStep.id, 'gather_ore');

  // After mining 10 tiles + crafting gear -> advances to cook_food
  const afterGear = evaluateBeginnerGuide(
    createBaseHud({ tilesMined: 12, craftStationTier: 1 }),
  );
  assert.equal(afterGear.completedCount, 3);
  assert.equal(afterGear.currentStep.id, 'cook_food');

  // After cooking + defeating 2 enemies -> advances to automation_factory
  const afterSkill = evaluateBeginnerGuide(
    createBaseHud({
      tilesMined: 12,
      craftStationTier: 1,
      cookingCodex: [
        {
          pairKey: 'cave_berry+glow_mushroom',
          dishName: '発光ベリーシチュー',
          bestQuality: 'normal',
          ingredientIds: ['glow_mushroom', 'cave_berry'],
          timesCooked: 1,
        },
      ],
      enemiesDefeated: 2,
    }),
  );
  assert.equal(afterSkill.currentStep.id, 'automation_factory');
  assert.equal(afterSkill.currentStep.targetModal, 'automation');

  // After building automation + socketing 3 cores -> allCompleted = true
  const allDone = evaluateBeginnerGuide(
    createBaseHud({
      tilesMined: 20,
      craftStationTier: 2,
      cookingCodex: [
        {
          pairKey: 'cave_berry+glow_mushroom',
          dishName: '発光ベリーシチュー',
          bestQuality: 'normal',
          ingredientIds: ['glow_mushroom', 'cave_berry'],
          timesCooked: 1,
        },
      ],
      enemiesDefeated: 5,
      socketedCores: ['boss_glurch', 'boss_ghorm', 'boss_malugaz'],
      greatBarrierUnlocked: true,
      cattle: [
        {
          id: 'c1',
          speciesId: 'moomoo_cavern',
          name: 'ケイブ・ムームー',
          x: -16,
          y: -6,
          homeX: -16,
          homeY: -6,
          isBaby: false,
          hungerMeals: 2,
          digestTimerSec: 0,
          babyMealsDigested: 0,
          cumulativeFeedings: 5,
          breedingEnabled: true,
          breedingCooldownSec: 0,
          colorGene: 'standard',
          wanderAngle: 0,
          wanderTimer: 2,
          totalProduced: 1,
        },
      ],
      automationSummary: {
        totalDevices: 10,
        poweredDeviceCount: 10,
        generatorCount: 1,
        activeDrillCount: 1,
        totalOrePerHour: 27,
        boulders: [],
        arms: [],
        furnaces: [],
      },
    }),
  );
  assert.equal(allDone.completedCount, 8);
  assert.equal(allDone.allCompleted, true);
});
