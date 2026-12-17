import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_BOSSES, ENEMY_DEFS, getEnemyDef, getItemDef } from '../data/registry';
import { BiomeId } from '../types/world';
import { MobSpawnSystem } from './MobSpawnSystem';

const COMBAT_BIOMES: { biome: BiomeId; signatureMobId: string }[] = [
  { biome: 'primordial_dirt', signatureMobId: 'slime_ling' },
  { biome: 'red_clay', signatureMobId: 'cavern_grub' },
  { biome: 'ancient_stone', signatureMobId: 'ruin_sentinel' },
  { biome: 'jade_forest', signatureMobId: 'jade_stalker' },
  { biome: 'sunken_sea', signatureMobId: 'sunken_crab' },
  { biome: 'scorching_desert', signatureMobId: 'desert_scorpion' },
  { biome: 'starlight_frontier', signatureMobId: 'crystal_golem' },
  { biome: 'fossil_passage', signatureMobId: 'fossil_hound' },
  { biome: 'void_reach', signatureMobId: 'void_wraith' },
];

test('ALL_BOSSES preserves exactly 20 bosses and regular enemy roster has >= 11 species with valid drops', () => {
  assert.equal(ALL_BOSSES.length, 20, 'Boss count must remain strictly 20');
  const regularMobs = Array.from(ENEMY_DEFS.values()).filter((e) => !e.isBoss);
  assert.ok(
    regularMobs.length >= 11,
    `Expected at least 11 regular enemy species, got ${regularMobs.length}`,
  );

  const requiredNewIds = [
    'cavern_brute',
    'clay_spitter',
    'jade_stalker',
    'sunken_crab',
    'desert_scorpion',
    'crystal_golem',
    'fossil_hound',
    'void_wraith',
  ];
  for (const id of requiredNewIds) {
    const def = getEnemyDef(id);
    assert.ok(def && !def.isBoss, `Regular enemy ${id} must exist with isBoss=false`);
  }

  for (const enemy of ENEMY_DEFS.values()) {
    for (const drop of enemy.drops) {
      assert.ok(
        getItemDef(drop.itemId),
        `Enemy ${enemy.id} references unknown drop itemId: ${drop.itemId}`,
      );
    }
  }
});

test('pickEnemyForBiome returns biome-specific valid EnemyDef across all combat biomes and null for barrier/chasm', () => {
  assert.equal(MobSpawnSystem.pickEnemyForBiome('inner_chasm'), null);
  assert.equal(MobSpawnSystem.pickEnemyForBiome('great_barrier'), null);

  for (const { biome, signatureMobId } of COMBAT_BIOMES) {
    const pickedLow = MobSpawnSystem.pickEnemyForBiome(biome, () => 0.1);
    const pickedHigh = MobSpawnSystem.pickEnemyForBiome(biome, () => 0.95);
    assert.ok(pickedLow, `pickEnemyForBiome(${biome}) must return an enemy id`);
    assert.ok(pickedHigh, `pickEnemyForBiome(${biome}) must return an enemy id at high rng`);
    assert.equal(
      pickedLow,
      signatureMobId,
      `Primary biome enemy for ${biome} must be ${signatureMobId}`,
    );

    const defLow = getEnemyDef(pickedLow);
    const defHigh = getEnemyDef(pickedHigh);
    assert.ok(defLow && !defLow.isBoss, `${pickedLow} must be a valid regular EnemyDef`);
    assert.ok(defHigh && !defHigh.isBoss, `${pickedHigh} must be a valid regular EnemyDef`);
  }

  // Verify primordial_dirt 70/30 split and red_clay 60/40 split
  assert.equal(MobSpawnSystem.pickEnemyForBiome('primordial_dirt', () => 0.69), 'slime_ling');
  assert.equal(MobSpawnSystem.pickEnemyForBiome('primordial_dirt', () => 0.71), 'cavern_brute');
  assert.equal(MobSpawnSystem.pickEnemyForBiome('red_clay', () => 0.59), 'cavern_grub');
  assert.equal(MobSpawnSystem.pickEnemyForBiome('red_clay', () => 0.61), 'clay_spitter');
});

test('Pack spawning spawns multiple mobs per cell while obeying maxRegularMobs cap and 1,200s cell cooldown', () => {
  const spawner = new MobSpawnSystem();
  // Restrict walkable area to a single 16x16 cell: mx=2, my=2 -> tiles [32..47, 32..47]
  const inSingleCell = (tx: number, ty: number) =>
    tx >= 32 && tx < 48 && ty >= 32 && ty < 48;

  const packWave = spawner.evaluateSpawns({
    playerX: 16,
    playerY: 16,
    simTimeSec: 100,
    activeRegularMobCount: 0,
    maxRegularMobs: 28,
    getBiomeId: () => 'jade_forest',
    isWalkable: inSingleCell,
    rng: () => 0.5,
  });

  assert.ok(
    packWave.length >= 2 && packWave.length <= 4,
    `Expected outer biome single-cell pack size 2..4, got ${packWave.length}`,
  );
  assert.equal(
    new Set(packWave.map((c) => c.cellKey)).size,
    1,
    'All pack members in this test must originate from the single walkable cell',
  );
  assert.equal(spawner.getTrackedCellCount(), 1);

  // Within 1,200s cooldown, the same cell must NOT spawn again
  const blockedWave = spawner.evaluateSpawns({
    playerX: 16,
    playerY: 16,
    simTimeSec: 1299,
    activeRegularMobCount: 0,
    maxRegularMobs: 28,
    getBiomeId: () => 'jade_forest',
    isWalkable: inSingleCell,
    rng: () => 0.5,
  });
  assert.equal(blockedWave.length, 0, 'Cell inside 1,200s cooldown must not respawn');

  // At >= 1,200s elapsed, the cell respawns and strictly respects maxRegularMobs budget
  const cappedWave = spawner.evaluateSpawns({
    playerX: 16,
    playerY: 16,
    simTimeSec: 1300,
    activeRegularMobCount: 26,
    maxRegularMobs: 28,
    getBiomeId: () => 'jade_forest',
    isWalkable: inSingleCell,
    rng: () => 0.9,
  });
  assert.equal(
    cappedWave.length,
    2,
    'Pack spawn must never exceed remaining maxRegularMobs budget (28 - 26 = 2)',
  );
});
