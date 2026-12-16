import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_BOSSES, ALL_RECIPES, ITEM_DEFS, getBiomeDef, getWallDef } from '../data/registry';
import { AutomationSystem } from './AutomationSystem';
import {
  BOSS_LEASH_HOME_DIST,
  BOSS_LEASH_PLAYER_DIST,
  rescaleEnemyForHardMode,
  shouldBossLeash,
} from './CombatSystem';
import { getBiomeAt } from './WorldGenerator';
import { EnemyDef, EnemyInstance } from '../types/entity';
import { WallId, WorldConfig } from '../types/world';

const TEST_WORLD_CONFIG_NO_WAVE: WorldConfig = {
  seed: 20260417,
  biomeChaos: 0,
  oreDensity: 1.0,
  cavernDensity: 1.0,
};

// =========================================================================
// [Gate 2.1] Softlock fixes: wood_wall_block, azure_pickaxe, stardust_pickaxe
// =========================================================================
test('Gate 2.1: wood_wall_block, azure_pickaxe, and stardust_pickaxe recipes & items exist cleanly', () => {
  const requiredItems = ['wood_wall_block', 'azure_pickaxe', 'stardust_pickaxe'];
  for (const id of requiredItems) {
    assert.ok(ITEM_DEFS.has(id), `Missing item definition: ${id}`);
    const recipe = ALL_RECIPES.find((r) => r.outputItemId === id);
    assert.ok(recipe, `Missing recipe producing: ${id}`);
    for (const ing of recipe.ingredients) {
      assert.ok(
        ITEM_DEFS.has(ing.itemId),
        `Recipe ${recipe.id} references unknown ingredient: ${ing.itemId}`,
      );
    }
  }
});

// =========================================================================
// [Gate 2.2] Pickaxe tier miningDamage progression strictly clears biome walls
// =========================================================================
test('Gate 2.2: All 8 pickaxe tiers strictly exceed corresponding biome wall miningResistance', () => {
  const checks: { pickaxeId: string; wallId: WallId }[] = [
    { pickaxeId: 'wood_pickaxe', wallId: WallId.Dirt },
    { pickaxeId: 'copper_pickaxe', wallId: WallId.Clay },
    { pickaxeId: 'tin_pickaxe', wallId: WallId.Stone },
    { pickaxeId: 'iron_pickaxe', wallId: WallId.Forest },
    { pickaxeId: 'crimson_pickaxe', wallId: WallId.Sunken },
    { pickaxeId: 'azure_pickaxe', wallId: WallId.Desert },
    { pickaxeId: 'stardust_pickaxe', wallId: WallId.Crystal },
    { pickaxeId: 'solar_pickaxe', wallId: WallId.Fossil },
  ];

  let prevPower = 0;
  for (const { pickaxeId, wallId } of checks) {
    const pick = ITEM_DEFS.get(pickaxeId);
    assert.ok(pick && typeof pick.miningDamage === 'number', `Invalid pickaxe: ${pickaxeId}`);
    const wall = getWallDef(wallId);
    assert.ok(wall, `Missing wall definition for WallId ${wallId}`);
    assert.ok(
      pick.miningDamage > wall.miningResistance,
      `${pickaxeId} (${pick.miningDamage}) must exceed ${wall.name} resistance (${wall.miningResistance})`,
    );
    assert.ok(
      pick.miningDamage > prevPower,
      `${pickaxeId} (${pick.miningDamage}) must strictly increase over previous tier (${prevPower})`,
    );
    prevPower = pick.miningDamage;
  }
});

// =========================================================================
// [Gate 2.3] All 20 boss spawn anchors fall inside their assigned biome ring
// =========================================================================
test('Gate 2.3: All 20 boss spawn anchors lie strictly inside their declared biome radius ring', () => {
  assert.equal(ALL_BOSSES.length, 20, 'Expected all 20 bosses in bosses.json');
  const radialRingBiomes = new Set([
    'primordial_dirt',
    'starlight_frontier',
    'fossil_passage',
    'void_reach',
  ]);
  for (const boss of ALL_BOSSES) {
    assert.ok(boss.spawnAnchor, `Boss ${boss.id} is missing spawnAnchor`);
    const def = getBiomeDef(boss.biomeId);
    const dist = Math.hypot(boss.spawnAnchor.x, boss.spawnAnchor.y);
    assert.ok(
      dist >= def.minRadius && dist < def.maxRadius,
      `Boss ${boss.id} at dist=${dist.toFixed(1)} is outside ${boss.biomeId} [${def.minRadius}, ${def.maxRadius})`,
    );
    if (radialRingBiomes.has(boss.biomeId)) {
      const resolved = getBiomeAt(boss.spawnAnchor.x, boss.spawnAnchor.y, TEST_WORLD_CONFIG_NO_WAVE);
      assert.equal(
        resolved.id,
        boss.biomeId,
        `Boss ${boss.id} at (${boss.spawnAnchor.x},${boss.spawnAnchor.y}) resolved to ${resolved.id}, expected ${boss.biomeId}`,
      );
    }
  }
});

// =========================================================================
// [Step 3] AutomationSystem lightingDirtyVersion increments only on lamp/door change
// =========================================================================
test('Step 3: lightingDirtyVersion only increments when electric lamp or door power changes', () => {
  const sys = new AutomationSystem();
  const v0 = sys.lightingDirtyVersion;

  sys.addDevice(0, 0, 'wire');
  assert.equal(sys.lightingDirtyVersion, v0, 'Unpowered wire should not dirty lighting');

  sys.addDevice(2, 0, 'electric_lamp');
  const v1 = sys.lightingDirtyVersion;
  assert.ok(v1 > v0, 'Adding an electric lamp registers lighting state');

  // Re-evaluating unchanged network must NOT bump version
  sys.evaluatePowerNetwork();
  assert.equal(sys.lightingDirtyVersion, v1, 'Idempotent evaluatePowerNetwork must not bump version');

  // Powering the lamp via lever toggles lightingDirtyVersion
  sys.addDevice(1, 0, 'lever');
  sys.toggleLever(1, 0);
  const v2 = sys.lightingDirtyVersion;
  assert.ok(v2 > v1, 'Powering electric lamp must increment lightingDirtyVersion');

  sys.evaluatePowerNetwork();
  assert.equal(sys.lightingDirtyVersion, v2, 'Repeated evaluation while steady must not bump version');
});

// =========================================================================
// [Step 4] Boss leash thresholds & Hard Mode enemy rescaling
// =========================================================================
test('Step 4: shouldBossLeash and rescaleEnemyForHardMode enforce exact rules', () => {
  assert.equal(BOSS_LEASH_HOME_DIST, 48);
  assert.equal(BOSS_LEASH_PLAYER_DIST, 36);

  const mockDef: EnemyDef = {
    id: 'boss_worm_ghorm',
    name: 'テストボス',
    isBoss: true,
    biomeId: 'primordial_dirt',
    policy: 'boss_worm',
    maxHp: 1000,
    damage: 20,
    armor: 5,
    speed: 3,
    radius: 1.5,
    aggroRange: 20,
    attackRange: 3,
    attackCooldownSec: 2,
    windupSec: 0.5,
    primaryHex: '#ffffff',
    accentHex: '#ffffff',
    drops: [],
  };

  const mockBoss: EnemyInstance = {
    uid: 1,
    defId: mockDef.id,
    name: mockDef.name,
    isBoss: true,
    policy: 'boss_worm',
    x: 100,
    y: 0,
    homeX: 100,
    homeY: 0,
    vx: 0,
    vy: 0,
    hp: 500,
    maxHp: 1000,
    damage: 20,
    armor: 5,
    speed: 3,
    radius: 1.5,
    state: 'move',
    stateTimer: 0,
    cooldownTimer: 0,
    hitFlashTimer: 0,
    dyingTimer: 0,
    telegraphX: 0,
    telegraphY: 0,
    telegraphRadius: 0,
    orbitAngle: 0,
  };

  // Near home & near player -> no leash
  assert.equal(shouldBossLeash(mockBoss, 105, 0), false);
  // 48+ tiles from home -> leash
  mockBoss.x = 149;
  assert.equal(shouldBossLeash(mockBoss, 148, 0), true);
  // Back near home, but player 36+ tiles away -> leash
  mockBoss.x = 102;
  assert.equal(shouldBossLeash(mockBoss, 140, 0), true);

  // Hard mode rescale preserves 50% HP ratio and scales damage 2x -> 1x
  rescaleEnemyForHardMode(mockBoss, mockDef, true);
  assert.equal(mockBoss.maxHp, 2000);
  assert.equal(mockBoss.hp, 1000);
  assert.equal(mockBoss.damage, 40);

  rescaleEnemyForHardMode(mockBoss, mockDef, false);
  assert.equal(mockBoss.maxHp, 1000);
  assert.equal(mockBoss.hp, 500);
  assert.equal(mockBoss.damage, 20);
});
