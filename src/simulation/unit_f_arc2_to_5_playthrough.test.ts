import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORLD_CONFIG,
  generateChunkCells,
  getBossSpawnAnchorForConfig,
} from './WorldGenerator';
import { applyMiningHit } from './MiningSystem';
import {
  computePlayerStats,
  createInventorySlot,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import {
  computeIncomingDamage,
  computeOutgoingDamage,
  getScaledEnemyStats,
  rollEnemyDrops,
} from './CombatSystem';
import {
  ALL_BOSSES,
  BIOME_BY_ID,
  GROUND_WALKABLE,
  MINING_CONFIG,
  getEnemyDef,
  getItemDef,
  getWallDef,
} from '../data/registry';
import {
  GroundId,
  WallId,
  getGroundId,
  getWallId,
  localIndex,
  packCell,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';
import type { ActiveWallDamage, WorldConfig } from '../types/world';
import type { EnemyDef, PlayerState } from '../types/entity';

function makePlayer(): PlayerState {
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
    loadouts: [
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
    ],
    hotbar: new Array(10).fill(null),
    inventory: new Array(30).fill(null),
    swingTimer: 0,
    swingDuration: 0.25,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

function sampleTile(
  cache: Map<string, Uint32Array>,
  config: WorldConfig,
  tx: number,
  ty: number,
): number {
  const cx = worldToChunkCoord(tx);
  const cy = worldToChunkCoord(ty);
  const key = `${cx},${cy}`;
  let cells = cache.get(key);
  if (!cells) {
    cells = generateChunkCells(cx, cy, config);
    cache.set(key, cells);
  }
  return cells[localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty))];
}

function assertPickaxeBreaksWall(pickaxeId: string, wallId: WallId, groundId: GroundId): void {
  const pickDef = getItemDef(pickaxeId);
  assert.ok(pickDef && (pickDef.miningDamage ?? 0) > 0, `missing miningDamage on ${pickaxeId}`);
  const wallDef = getWallDef(wallId);
  assert.ok(wallDef && wallDef.maxHp > 0, `invalid wall def for ${wallId}`);

  const damageMap = new Map<string, ActiveWallDamage>();
  let cell = packCell(groundId, wallId);
  let destroyed = false;
  let hits = 0;
  for (let i = 0; i < 60; i++) {
    hits++;
    const res = applyMiningHit(
      10,
      10,
      cell,
      damageMap,
      pickDef.miningDamage ?? 0,
      false,
      i * 0.25,
      true,
    );
    assert.equal(
      res.resisted,
      false,
      `${pickaxeId} (${pickDef.miningDamage}) should not be resisted by wall ${wallDef.key} (res=${wallDef.miningResistance})`,
    );
    assert.ok(res.effectiveDamage > 0, `${pickaxeId} should deal > 0 mining dmg to ${wallDef.key}`);
    cell = res.newCell;
    if (res.destroyed) {
      destroyed = true;
      break;
    }
  }
  assert.equal(destroyed, true, `${pickaxeId} failed to break ${wallDef.key} within ${hits} hits`);
}

function assertWalkableArena(
  cache: Map<string, Uint32Array>,
  config: WorldConfig,
  bossId: string,
  minDist = 0,
): { x: number; y: number } {
  const anchor = getBossSpawnAnchorForConfig(bossId, config);
  assert.ok(anchor !== null, `missing spawn anchor for ${bossId}`);
  const dist = Math.hypot(anchor.x, anchor.y);
  assert.ok(dist > minDist, `${bossId} expected dist > ${minDist}, got ${dist.toFixed(1)}`);

  const centerCell = sampleTile(cache, config, anchor.x, anchor.y);
  assert.equal(
    getWallId(centerCell),
    WallId.None,
    `${bossId} arena center (${anchor.x},${anchor.y}) must have WallId.None`,
  );
  assert.equal(
    GROUND_WALKABLE[getGroundId(centerCell)],
    1,
    `${bossId} arena center (${anchor.x},${anchor.y}) must have walkable ground`,
  );

  // Confirm immediate 3x3 floor around center is clear and walkable
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cell = sampleTile(cache, config, anchor.x + dx, anchor.y + dy);
      assert.equal(
        getWallId(cell),
        WallId.None,
        `${bossId} arena tile (${anchor.x + dx},${anchor.y + dy}) blocked by wall`,
      );
      assert.equal(
        GROUND_WALKABLE[getGroundId(cell)],
        1,
        `${bossId} arena tile (${anchor.x + dx},${anchor.y + dy}) ground not walkable`,
      );
    }
  }
  return anchor;
}

test('[Unit F][Arc 2] Post-Great-Barrier biomes, pickaxe progression, Titan arenas & soul stat boosts', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const cache = new Map<string, Uint32Array>();

  for (const biomeId of ['jade_forest', 'sunken_sea', 'scorching_desert'] as const) {
    assert.ok(BIOME_BY_ID.has(biomeId), `missing biome ${biomeId}`);
  }

  // Pickaxe progression chain across post-Great-Barrier biomes
  assertPickaxeBreaksWall('crimson_pickaxe', WallId.Forest, GroundId.Forest);
  assertPickaxeBreaksWall('crimson_pickaxe', WallId.Sunken, GroundId.SunkenSand);
  assertPickaxeBreaksWall('azure_pickaxe', WallId.Sunken, GroundId.SunkenSand);
  assertPickaxeBreaksWall('azure_pickaxe', WallId.Desert, GroundId.DesertSand);
  assertPickaxeBreaksWall('stardust_pickaxe', WallId.Desert, GroundId.DesertSand);
  assertPickaxeBreaksWall('stardust_pickaxe', WallId.Crystal, GroundId.Crystal);

  const player = makePlayer();
  player.hotbar[0] = createInventorySlot('azure_blade', 1);
  const baseStats = computePlayerStats(player, []);

  // All 3 Arc 2 Titans have dist > 470 walkable arenas, valid drops, and active soul boosts
  const arc2Checks: Array<{
    bossId: string;
    soulId: string;
    verifyBoost: (s: ReturnType<typeof computePlayerStats>) => void;
  }> = [
    {
      bossId: 'boss_jade_titan',
      soulId: 'soul_jade_titan',
      verifyBoost: (s) => {
        assert.ok(s.weaponDamage > baseStats.weaponDamage, 'soul_jade_titan must boost weaponDamage');
        assert.ok(s.critChance > baseStats.critChance, 'soul_jade_titan must boost critChance');
      },
    },
    {
      bossId: 'boss_sunken_titan',
      soulId: 'soul_sea_titan',
      verifyBoost: (s) => {
        assert.ok(s.armor > baseStats.armor, 'soul_sea_titan must boost armor');
        assert.ok(s.maxHp > baseStats.maxHp, 'soul_sea_titan must boost maxHp');
      },
    },
    {
      bossId: 'boss_desert_titan',
      soulId: 'soul_desert_titan',
      verifyBoost: (s) => {
        assert.ok(s.armor > baseStats.armor, 'soul_desert_titan must boost armor');
        assert.ok(
          s.moveSpeedMultiplier > baseStats.moveSpeedMultiplier,
          'soul_desert_titan must boost moveSpeedMultiplier',
        );
      },
    },
  ];

  for (const check of arc2Checks) {
    const def = getEnemyDef(check.bossId);
    assert.ok(def && def.isBoss && def.arc === 2, `invalid Arc 2 boss ${check.bossId}`);
    assert.equal(def.soulId, check.soulId);
    assertWalkableArena(cache, config, check.bossId, 470);
    for (const drop of def.drops) {
      assert.ok(getItemDef(drop.itemId), `missing drop item ${drop.itemId} on ${check.bossId}`);
    }
    const boostedStats = computePlayerStats(player, [check.soulId]);
    check.verifyBoost(boostedStats);
  }
});

test('[Unit F][Arc 3] Hydras arenas, Normal vs Hard scaling (2x HP/DMG, 1.5x drops), and Dragon Soul boosts', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const cache = new Map<string, Uint32Array>();

  const player = makePlayer();
  player.hotbar[0] = createInventorySlot('stardust_blade', 1);
  const baseStats = computePlayerStats(player, []);

  const hydraChecks: Array<{
    bossId: string;
    soulId: string;
    verifyBoost: (s: ReturnType<typeof computePlayerStats>) => void;
  }> = [
    {
      bossId: 'boss_hydra_wood',
      soulId: 'soul_hydra_wood',
      verifyBoost: (s) => {
        assert.ok(
          s.miningPercentBonus > baseStats.miningPercentBonus,
          'soul_hydra_wood must boost miningPercentBonus',
        );
        assert.ok(
          s.moveSpeedMultiplier > baseStats.moveSpeedMultiplier,
          'soul_hydra_wood must boost moveSpeedMultiplier',
        );
      },
    },
    {
      bossId: 'boss_hydra_frost',
      soulId: 'soul_hydra_frost',
      verifyBoost: (s) => {
        assert.ok(s.maxHp > baseStats.maxHp, 'soul_hydra_frost must boost maxHp');
        assert.ok(
          s.hpRegenPerSec > baseStats.hpRegenPerSec,
          'soul_hydra_frost must boost hpRegenPerSec',
        );
      },
    },
    {
      bossId: 'boss_hydra_flame',
      soulId: 'soul_hydra_flame',
      verifyBoost: (s) => {
        assert.ok(s.weaponDamage > baseStats.weaponDamage, 'soul_hydra_flame must boost weaponDamage');
        assert.ok(
          s.miningPercentBonus > baseStats.miningPercentBonus,
          'soul_hydra_flame must boost miningPercentBonus',
        );
      },
    },
  ];

  for (const check of hydraChecks) {
    const def = getEnemyDef(check.bossId);
    assert.ok(def && def.isBoss && def.arc === 3, `invalid Arc 3 boss ${check.bossId}`);
    assert.equal(def.soulId, check.soulId);
    assertWalkableArena(cache, config, check.bossId, 470);

    const normalStats = getScaledEnemyStats(def, false);
    const hardStats = getScaledEnemyStats(def, true);
    assert.equal(normalStats.maxHp, def.maxHp);
    assert.equal(normalStats.damage, def.damage);
    assert.equal(hardStats.maxHp, Math.round(def.maxHp * MINING_CONFIG.hardModeHpMultiplier));
    assert.equal(hardStats.damage, Math.round(def.damage * MINING_CONFIG.hardModeDamageMultiplier));
    assert.equal(hardStats.maxHp, def.maxHp * 2);
    assert.equal(hardStats.damage, def.damage * 2);

    const normalDrops = rollEnemyDrops(def, false, () => 0.5);
    const hardDrops = rollEnemyDrops(def, true, () => 0.5);
    assert.equal(hardDrops.length, normalDrops.length);
    for (let i = 0; i < def.drops.length; i++) {
      const entry: EnemyDef['drops'][number] = def.drops[i];
      assert.ok(getItemDef(entry.itemId), `missing drop ${entry.itemId} on ${check.bossId}`);
      if (!entry.guaranteed && entry.chance >= 1) {
        assert.equal(
          hardDrops[i].count,
          Math.max(1, Math.round(normalDrops[i].count * MINING_CONFIG.hardModeBossDropMultiplier)),
          `${check.bossId} non-guaranteed drop ${entry.itemId} should scale by 1.5x in Hard Mode`,
        );
      }
    }

    const boostedStats = computePlayerStats(player, [check.soulId]);
    check.verifyBoost(boostedStats);
  }
});

test('[Unit F][Arc 4] Starlight frontier gear, solar_pickaxe vs Crystal/Fossil, and boss_core_commander combat/soul', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const cache = new Map<string, Uint32Array>();

  assert.ok(BIOME_BY_ID.has('starlight_frontier'), 'missing starlight_frontier biome');

  for (const itemId of [
    'solar_pickaxe',
    'solar_greatsword',
    'solar_aegis',
    'solar_helm',
    'solar_chest',
    'solar_legs',
  ]) {
    assert.ok(getItemDef(itemId), `missing Arc 4 item ${itemId}`);
  }

  assertPickaxeBreaksWall('solar_pickaxe', WallId.Crystal, GroundId.Crystal);
  assertPickaxeBreaksWall('solar_pickaxe', WallId.Fossil, GroundId.Fossil);

  const commander = getEnemyDef('boss_core_commander');
  assert.ok(commander && commander.isBoss && commander.arc === 4);
  assertWalkableArena(cache, config, commander.id, 470);
  for (const drop of commander.drops) {
    assert.ok(getItemDef(drop.itemId), `missing drop ${drop.itemId} on ${commander.id}`);
  }

  const player = makePlayer();
  player.hotbar[0] = createInventorySlot('solar_greatsword', 1);
  player.loadouts[0] = {
    helmet: createInventorySlot('solar_helm', 1),
    chest: createInventorySlot('solar_chest', 1),
    legs: createInventorySlot('solar_legs', 1),
    offhand: createInventorySlot('solar_aegis', 1),
    ring1: null,
    ring2: null,
  };

  const baseStats = computePlayerStats(player, []);
  assert.equal(baseStats.hasShield, true);
  assert.ok(baseStats.blockReduction >= 0.85, `expected solar_aegis block >= 0.85, got ${baseStats.blockReduction}`);
  assert.ok(baseStats.armor > 150, `expected full solar armor > 150, got ${baseStats.armor}`);

  const boostedStats = computePlayerStats(player, ['soul_core_commander']);
  assert.ok(boostedStats.weaponDamage > baseStats.weaponDamage);
  assert.ok(boostedStats.armor > baseStats.armor);
  assert.ok(boostedStats.maxHp > baseStats.maxHp);

  const out = computeOutgoingDamage({
    baseDamage: boostedStats.weaponDamage,
    critChance: 0,
    rng: () => 0.5,
  });
  const mitigated = computeIncomingDamage({
    rawDamage: out.damage,
    armor: commander.armor,
  });
  assert.ok(
    mitigated.finalDamage > 100,
    `expected solar_greatsword to deal meaningful dmg (>100) to core commander, got ${mitigated.finalDamage}`,
  );
});

test('[Unit F][Arc 5] Void Reach trio, all 10 Arc 5 bosses, and complete 20-boss integrity audit', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const cache = new Map<string, Uint32Array>();

  assert.equal(ALL_BOSSES.length, 20, `expected 20 total bosses, got ${ALL_BOSSES.length}`);

  const arc5Bosses = ALL_BOSSES.filter((b) => b.arc === 5);
  assert.equal(arc5Bosses.length, 10, `expected 10 Arc 5 bosses, got ${arc5Bosses.length}`);

  for (const voidBossId of ['boss_nimruza', 'boss_oblidra', 'boss_abyssal_eclipse']) {
    const found = arc5Bosses.find((b) => b.id === voidBossId);
    assert.ok(found, `missing Void Reach boss ${voidBossId}`);
    assert.equal(found.biomeId, 'void_reach');
  }

  const solarDef = getItemDef('solar_greatsword');
  const voidStaffDef = getItemDef('void_arc_staff');
  assert.ok(solarDef && solarDef.attackDamage);
  assert.ok(voidStaffDef && voidStaffDef.attackDamage);

  for (const boss of ALL_BOSSES) {
    assertWalkableArena(cache, config, boss.id, 0);
    assert.ok(
      typeof boss.soulDescription === 'string' && boss.soulDescription.trim().length > 0,
      `missing soulDescription on ${boss.id}`,
    );
    assert.ok(boss.drops.length > 0, `boss ${boss.id} has empty drop table`);
    for (const drop of boss.drops) {
      assert.ok(getItemDef(drop.itemId), `missing drop item ${drop.itemId} on ${boss.id}`);
    }

    const meleeOut = computeOutgoingDamage({
      baseDamage: solarDef.attackDamage,
      critChance: 0,
      rng: () => 0.5,
    });
    const meleeHit = computeIncomingDamage({ rawDamage: meleeOut.damage, armor: boss.armor });
    assert.ok(
      meleeHit.finalDamage > 100,
      `solar_greatsword dealt only ${meleeHit.finalDamage} to ${boss.id} (armor=${boss.armor})`,
    );

    const magicOut = computeOutgoingDamage({
      baseDamage: voidStaffDef.attackDamage,
      critChance: 0,
      rng: () => 0.5,
    });
    const magicHit = computeIncomingDamage({ rawDamage: magicOut.damage, armor: boss.armor });
    assert.ok(
      magicHit.finalDamage > 100,
      `void_arc_staff dealt only ${magicHit.finalDamage} to ${boss.id} (armor=${boss.armor})`,
    );
  }

  const player = makePlayer();
  player.hotbar[0] = createInventorySlot('solar_greatsword', 1);
  const baseStats = computePlayerStats(player, []);
  const eclipseStats = computePlayerStats(player, ['soul_abyssal_eclipse']);
  assert.ok(eclipseStats.weaponDamage > baseStats.weaponDamage);
  assert.ok(eclipseStats.miningPercentBonus > baseStats.miningPercentBonus);
  assert.ok(eclipseStats.maxHp > baseStats.maxHp);
});
