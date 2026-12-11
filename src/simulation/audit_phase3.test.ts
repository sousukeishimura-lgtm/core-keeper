import assert from 'node:assert/strict';
import test from 'node:test';
import { CATTLE_CONFIG } from '../data/registry';
import { DroppedItem, EnemyDef, SavedCattleData } from '../types/entity';
import { CookedDishData } from '../types/item';
import { WallId } from '../types/world';
import { AutomationSystem } from './AutomationSystem';
import { createCattleEntity, stepCattleSimulation } from './CattleSystem';
import { computeIncomingDamage, rollEnemyDrops } from './CombatSystem';
import { recordCookingCodex } from './SurvivalSystem';

test('[Phase3 M-2] Hardened Sap preserves ready timer when no hungry bug-eater exists, wandering respects isWalkable, and breeding caps at 40', () => {
  // 1. Sap timer conservation
  const dodo = createCattleEntity('dodo_ember', 5.5, 5.5, {
    hungerMeals: CATTLE_CONFIG.adultMaxMeals, // currently full
  });
  const state: SavedCattleData = {
    cattle: [dodo],
    troughs: [],
    saps: [
      {
        key: '5,5',
        tx: 5,
        ty: 5,
        charges: 3,
        bugTimerSec: 0,
      },
    ],
  };

  stepCattleSimulation(state, CATTLE_CONFIG.sapBugIntervalSec + 15);
  assert.equal(state.saps[0].charges, 3, 'No charge consumed while bug-eater is full');
  assert.equal(
    state.saps[0].bugTimerSec,
    CATTLE_CONFIG.sapBugIntervalSec,
    'Sap timer must stay ready at sapBugIntervalSec instead of draining empty',
  );

  // Once dodo becomes hungry, even a tiny dt immediately feeds it!
  dodo.hungerMeals = 0;
  stepCattleSimulation(state, 0.1);
  assert.equal(dodo.hungerMeals, 1);
  assert.equal(state.saps[0].charges, 2);

  // 2. Wandering respects isWalkable callback
  const cow = createCattleEntity('moomoo_cavern', 2.5, 2.5, { hungerMeals: 0 });
  cow.wanderAngle = 0; // moving +X into tile (3, 2)
  cow.wanderTimer = 5;
  const walkState: SavedCattleData = { cattle: [cow], troughs: [], saps: [] };
  stepCattleSimulation(
    walkState,
    1.0,
    { isWalkable: (tx, ty) => tx === 2 && ty === 2 },
    () => 0.5,
  );
  assert.equal(Math.floor(cow.x), 2, 'Cattle must not wander into unwalkable wall/water tiles');
  assert.equal(Math.floor(cow.y), 2);

  // 3. Breeding cap strictly enforces <= 40 cattle even with multiple ready pairs in one step
  const capState: SavedCattleData = { cattle: [], troughs: [], saps: [] };
  for (let i = 0; i < 38; i++) {
    capState.cattle.push(
      createCattleEntity('moomoo_cavern', 10.5, 10.5, {
        hungerMeals: 4,
        cumulativeFeedings: CATTLE_CONFIG.breedingMinFeedings,
        breedingEnabled: true,
      }),
    );
  }
  const breedRes = stepCattleSimulation(capState, 1, {}, () => 0.5);
  assert.equal(capState.cattle.length, 40, 'Simultaneous pairs must never exceed 40-cattle cap');
  assert.equal(breedRes.bornBabies.length, 2);
});

test('[Phase3 M-4] rollEnemyDrops skips chance=0 and computeIncomingDamage floors positive armorIgnoring at 1 and clamps shield', () => {
  const enemy: EnemyDef = {
    id: 'boundary_mob',
    name: '境界テスト',
    isBoss: false,
    biomeId: 'primordial_dirt',
    policy: 'leaper',
    maxHp: 30,
    damage: 10,
    armor: 0,
    speed: 2,
    radius: 0.4,
    aggroRange: 8,
    attackRange: 1.4,
    attackCooldownSec: 1,
    windupSec: 0.3,
    primaryHex: '#ffffff',
    accentHex: '#000000',
    drops: [
      { itemId: 'zero_chance', min: 1, max: 1, chance: 0 },
      { itemId: 'full_chance', min: 1, max: 1, chance: 1 },
    ],
  };
  const drops = rollEnemyDrops(enemy, false, () => 0);
  assert.equal(drops.some((d) => d.itemId === 'zero_chance'), false);
  assert.equal(drops.some((d) => d.itemId === 'full_chance'), true);

  const tinyTrue = computeIncomingDamage({ rawDamage: 0.2, armor: 50, armorIgnoring: true });
  assert.equal(tinyTrue.finalDamage, 1);

  const clampedShield = computeIncomingDamage({
    rawDamage: 100,
    armor: 0,
    isBlocking: true,
    shieldBlockReduction: 1.5,
  });
  assert.equal(clampedShield.finalDamage, 10);
  assert.equal(clampedShield.shieldMitigated, 90);
});

test('[Phase3 M-5] stepConveyors stops before walls and breaks cleanly on closed conveyor loops', () => {
  // 1. Conveyor into wall (both short frame and macro step)
  const auto = new AutomationSystem();
  auto.addDevice(0, 0, 'conveyor', 1); // east -> (1, 0) is a wall!
  const dropRt: DroppedItem = { id: 1, itemId: 'copper_ore', count: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, age: 1 };
  auto.tick(0.4, {
    droppedItems: [dropRt],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: (tx, ty) => (tx === 1 && ty === 0 ? WallId.Stone : WallId.None),
  });
  assert.equal(Math.floor(dropRt.x), 0, 'Real-time conveyor must not push item into solid wall');

  const dropMacro: DroppedItem = { id: 2, itemId: 'copper_ore', count: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, age: 1 };
  auto.tick(10, {
    droppedItems: [dropMacro],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: (tx, ty) => (tx === 1 && ty === 0 ? WallId.Stone : WallId.None),
  });
  assert.equal(Math.floor(dropMacro.x), 0, 'Macro-step conveyor must stop before solid wall');

  // 2. 2x2 closed conveyor loop terminates cleanly during macro step
  const loopAuto = new AutomationSystem();
  loopAuto.addDevice(0, 0, 'conveyor', 1); // -> (1,0)
  loopAuto.addDevice(1, 0, 'conveyor', 2); // -> (1,1)
  loopAuto.addDevice(1, 1, 'conveyor', 3); // -> (0,1)
  loopAuto.addDevice(0, 1, 'conveyor', 0); // -> (0,0)
  const loopDrop: DroppedItem = { id: 3, itemId: 'copper_ore', count: 1, x: 0.5, y: 0.5, vx: 0, vy: 0, age: 1 };
  loopAuto.tick(30, {
    droppedItems: [loopDrop],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: () => WallId.None,
  });
  // Visited set halts after touring each unique tile once (ends at (0,1))
  assert.equal(Math.floor(loopDrop.x), 0);
  assert.equal(Math.floor(loopDrop.y), 1);
});

test('[Phase3 M-7] recordCookingCodex defensively clones ingredientIds tuple', () => {
  const codex: ReturnType<typeof recordCookingCodex> = [];
  const dish: CookedDishData = {
    pairKey: 'cave_berry+glow_kelp',
    ingredientIds: ['cave_berry', 'glow_kelp'],
    dishName: '海藻ベリー煮',
    quality: 'normal',
    dualGoldenBonus: false,
    hungerRestore: 20,
    hpRestore: 10,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: {},
  };
  recordCookingCodex(codex, dish);
  dish.ingredientIds[0] = 'tampered';
  assert.deepEqual(codex[0].ingredientIds, ['cave_berry', 'glow_kelp']);
});
