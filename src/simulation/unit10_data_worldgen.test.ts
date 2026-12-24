import test from 'node:test';
import assert from 'node:assert/strict';

import {
  ALL_BOSSES,
  AUTOMATION_CONFIG,
  BIOME_BY_ID,
  CATTLE_SPECIES_LIST,
  ENEMY_DEFS,
  ITEM_DEFS,
  PHASE5_KIT_ITEMS,
  SKILL_CONFIG,
  SKILL_DEFS,
  getItemDef,
  getOverlayDef,
} from '../data/registry';
import {
  AutomationSystem,
  AutomationTickContext,
  getDrillHourlyRate,
} from './AutomationSystem';
import {
  DEFAULT_WORLD_CONFIG,
  VOID_REACH_CHAMBERS,
  generateChunkCells,
  getBossSpawnAnchorForConfig,
  getWildCattleSpawnsInChunk,
} from './WorldGenerator';
import {
  addItemToSlots,
  canEquipItemInSlot,
  createChestEntity,
} from './InventorySystem';
import { evaluateBeginnerGuide } from './BeginnerGuide';
import { resolveBombDamage } from '../engine/CombatController';
import { BIOME_AMBIENT_PROFILES, getAmbientParticleProfile } from '../../shared/appearance';
import {
  CHUNK_SIZE,
  OverlayId,
  WallId,
  getOverlayId,
  getWallId,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';
import { DroppedItem, HudSnapshot } from '../types/entity';
import { ChestEntity } from '../types/item';

test('[P3-03] fishTrapPool IDs exist in ITEM_DEFS, fish_trap -> robot_arm -> chest transfers succeed, and undefined itemId is rejected', () => {
  const pool = AUTOMATION_CONFIG.logistics.fishTrapPool;
  const poolIds = pool.map((e) => e.itemId);
  assert.ok(poolIds.length > 0, 'fishTrapPool must not be empty');
  for (const itemId of poolIds) {
    assert.ok(
      getItemDef(itemId),
      `fishTrapPool itemId "${itemId}" must exist in ITEM_DEFS`,
    );
  }

  const auto = new AutomationSystem();
  // Direction: 0=North, 1=East, 2=South, 3=West
  // fish_trap at (0, 0), robot_arm at (1, 0) facing East (1) -> picks from West (0,0), inserts to East (2,0)
  auto.addDevice(0, 0, 'fish_trap', 2);
  auto.addDevice(1, 0, 'robot_arm', 1);
  auto.addDevice(1, 1, 'generator', 2);
  auto.evaluatePowerNetwork();

  const trap = auto.getDevice(0, 0);
  assert.ok(trap, 'fish_trap device should exist');

  const chest = createChestEntity(2, 0);
  const chests = new Map<string, ChestEntity>([[chest.id, chest]]);
  const droppedItems: DroppedItem[] = [
    // Ghost undefined item on source tile should be rejected by canAcceptAtDest
    {
      id: 999,
      itemId: 'nonexistent_ghost_fish',
      count: 1,
      x: 0.5,
      y: 0.5,
      vx: 0,
      vy: 0,
      age: 0,
    },
  ];
  const ctx: AutomationTickContext = {
    droppedItems,
    chests,
    actors: [],
    spawnDrop: (itemId, count, x, y) => {
      droppedItems.push({ id: droppedItems.length + 1, itemId, count, x, y, vx: 0, vy: 0, age: 0 });
    },
    insertIntoChest: (targetChest, itemId, count) => {
      return addItemToSlots(targetChest.slots, itemId, count);
    },
  };

  // Run enough time for fish trap to catch a fish and robot arm to transfer it
  for (let i = 0; i < 40; i++) {
    auto.tick(1.0, ctx);
  }

  // Ghost item must NOT have been transferred into chest (still on ground)
  assert.ok(
    droppedItems.some((d) => d.itemId === 'nonexistent_ghost_fish'),
    'Undefined ghost item must be skipped by robot arm',
  );
  assert.ok(
    !chest.slots.some((s) => s?.itemId === 'nonexistent_ghost_fish'),
    'Undefined ghost item must never enter chest',
  );

  // Valid fish from fishTrapPool must have reached the chest
  const validFishInChest = chest.slots.filter((s) => s !== null && poolIds.includes(s.itemId));
  assert.ok(
    validFishInChest.length > 0,
    'Expected fish_trap -> robot_arm -> chest to deposit valid fish from fishTrapPool',
  );
});

test('[P3-06] all 20 bosses have non-null arena anchors, zero ghost bosses in VOID_REACH_CHAMBERS, and walkable floor around each center', () => {
  assert.equal(ALL_BOSSES.length, 20, 'Expected 20 bosses across Arc 1-5');

  const bossIdSet = new Set(ALL_BOSSES.map((b) => b.id));
  for (const chamber of VOID_REACH_CHAMBERS) {
    if (chamber.bossId) {
      assert.ok(
        bossIdSet.has(chamber.bossId),
        `VOID_REACH_CHAMBERS contains unknown ghost bossId "${chamber.bossId}"`,
      );
    }
  }
  assert.ok(VOID_REACH_CHAMBERS.some((c) => c.bossId === 'boss_nimruza'));
  assert.ok(VOID_REACH_CHAMBERS.some((c) => c.bossId === 'boss_oblidra'));
  assert.ok(VOID_REACH_CHAMBERS.some((c) => c.bossId === 'boss_abyssal_eclipse'));

  const chunkCache = new Map<string, Uint32Array>();
  const getCellAt = (wx: number, wy: number): number => {
    const cx = worldToChunkCoord(wx);
    const cy = worldToChunkCoord(wy);
    const key = `${cx},${cy}`;
    let cells = chunkCache.get(key);
    if (!cells) {
      cells = generateChunkCells(cx, cy, DEFAULT_WORLD_CONFIG);
      chunkCache.set(key, cells);
    }
    const lx = worldToLocalCoord(wx);
    const ly = worldToLocalCoord(wy);
    return cells[ly * CHUNK_SIZE + lx];
  };

  for (const boss of ALL_BOSSES) {
    const anchor = getBossSpawnAnchorForConfig(boss.id, DEFAULT_WORLD_CONFIG);
    assert.ok(anchor !== null, `Boss "${boss.id}" must have a non-null spawn anchor`);
    const ax = Math.floor(anchor.x);
    const ay = Math.floor(anchor.y);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const cell = getCellAt(ax + dx, ay + dy);
        assert.equal(
          getWallId(cell),
          WallId.None,
          `Boss "${boss.id}" arena tile (${ax + dx}, ${ay + dy}) must have no wall`,
        );
      }
    }
  }
});

test('[P3-07] bomb_basic uses items.json bombDamage (95) instead of hardcoded 240/85, and PHASE5_KIT_ITEMS all exist in ITEM_DEFS', () => {
  const basicDef = getItemDef('bomb_basic');
  assert.ok(basicDef);
  const basic = resolveBombDamage(basicDef);
  assert.equal(basic.wallDamage, 95);
  assert.equal(basic.entityDamage, 95);

  // Explicit wall/entity overrides still take precedence over bombDamage
  const custom = resolveBombDamage({ bombDamage: 95, bombWallDamage: 180, bombEntityDamage: 60 });
  assert.equal(custom.wallDamage, 180);
  assert.equal(custom.entityDamage, 60);

  assert.ok(PHASE5_KIT_ITEMS.length > 0);
  for (const entry of PHASE5_KIT_ITEMS) {
    assert.ok(
      ITEM_DEFS.has(entry.itemId),
      `PHASE5_KIT_ITEMS itemId "${entry.itemId}" must exist in ITEM_DEFS`,
    );
  }
});

test('[P3-08] normal world generation spawns giant ore boulders & wild cattle, and large pouch materials are obtainable without demo kit', () => {
  let boulderCount = 0;
  let wildCattleCount = 0;
  let foundBambuckWool = false;

  for (let cy = -10; cy <= 10; cy += 2) {
    for (let cx = -10; cx <= 10; cx += 2) {
      const cells = generateChunkCells(cx, cy, DEFAULT_WORLD_CONFIG);
      for (let i = 0; i < cells.length; i++) {
        const ovId = getOverlayId(cells[i]);
        if (ovId !== OverlayId.None && getOverlayDef(ovId)?.isBoulder) {
          boulderCount++;
        }
      }
      const spawns = getWildCattleSpawnsInChunk(cx, cy, cells, DEFAULT_WORLD_CONFIG);
      for (const sp of spawns) {
        wildCattleCount++;
        if (sp.speciesId === 'bambuck_wool') foundBambuckWool = true;
      }
    }
  }

  assert.ok(boulderCount > 0, `Expected natural giant ore boulders in generated chunks, got ${boulderCount}`);
  assert.ok(wildCattleCount > 0, `Expected natural wild cattle spawns in generated chunks, got ${wildCattleCount}`);
  assert.ok(foundBambuckWool, 'Expected bambuck_wool wild cattle spawn for ranch_wool obtainment');

  const allDropIds = new Set<string>();
  for (const enemy of ENEMY_DEFS.values()) {
    for (const d of enemy.drops) allDropIds.add(d.itemId);
  }
  assert.ok(allDropIds.has('live_bug'), 'live_bug must be obtainable from enemy drops');
  assert.ok(allDropIds.has('glow_kelp'), 'glow_kelp must be obtainable from enemy drops');
  assert.ok(allDropIds.has('cave_berry_seed'), 'cave_berry_seed must be obtainable from enemy drops');

  const woolSpecies = CATTLE_SPECIES_LIST.find((s) => s.id === 'bambuck_wool');
  assert.ok(woolSpecies && woolSpecies.produceItemId === 'ranch_wool');
});

test('[P3-10] mining_ring has category "ring" and can be equipped in both ring1 and ring2', () => {
  const def = getItemDef('mining_ring');
  assert.ok(def, 'mining_ring must exist');
  assert.equal(def.category, 'ring');
  assert.equal(canEquipItemInSlot('mining_ring', 'ring1'), true);
  assert.equal(canEquipItemInSlot('mining_ring', 'ring2'), true);
  assert.equal(canEquipItemInSlot('mining_ring', 'helmet'), false);
});

test('[P3-11] giant ore boulder drill limit is 4 and hourly rate matches 87.4/h in simulation', () => {
  assert.equal(AUTOMATION_CONFIG.boulder.maxDrillsPerBoulder, 4);
  assert.equal(AUTOMATION_CONFIG.boulder.drillMaxRatePerHour, 21.85);
  assert.equal(Math.round(getDrillHourlyRate(4) * 4 * 10) / 10, 87.4);

  const auto = new AutomationSystem();
  auto.addBoulder(10, 10, 'iron_ore');
  // 0=North, 1=East, 2=South, 3=West
  auto.addDevice(10, 9, 'drill', 2);
  auto.addDevice(10, 11, 'drill', 0);
  auto.addDevice(9, 10, 'drill', 1);
  auto.addDevice(11, 10, 'drill', 3);
  auto.addDevice(9, 9, 'generator', 2);
  auto.addDevice(11, 11, 'generator', 2);
  auto.evaluatePowerNetwork();

  const summary = auto.getHudSummary();
  assert.equal(summary.boulders.length, 1);
  assert.equal(summary.boulders[0].attachedDrills, 4);
  assert.equal(summary.boulders[0].ratePerHour, 87.4);
});

test('[P3-15][P3-16] all 11 official BiomeIds have ambient profiles, cattle biomes are valid, bosses have soulDescription, skills sum to 20P, and BeginnerGuide hotbar numbers match', () => {
  const officialBiomes = Array.from(BIOME_BY_ID.keys());
  assert.equal(officialBiomes.length, 11, 'Expected 11 official BiomeIds');
  for (const biomeId of officialBiomes) {
    assert.ok(
      biomeId in BIOME_AMBIENT_PROFILES,
      `BIOME_AMBIENT_PROFILES missing official biome "${biomeId}"`,
    );
    const prof = getAmbientParticleProfile(biomeId);
    assert.equal(prof, BIOME_AMBIENT_PROFILES[biomeId]);
  }

  for (const species of CATTLE_SPECIES_LIST) {
    assert.ok(
      BIOME_BY_ID.has(species.biomeId as never),
      `cattle.json species "${species.id}" references invalid biomeId "${species.biomeId}"`,
    );
  }

  for (const boss of ALL_BOSSES) {
    assert.ok(
      typeof boss.soulDescription === 'string' && boss.soulDescription.trim().length > 0,
      `Boss "${boss.id}" must have a non-empty soulDescription`,
    );
  }

  for (const skill of SKILL_DEFS.values()) {
    const totalRanks = skill.talents.reduce((sum, t) => sum + t.maxRank, 0);
    assert.equal(
      totalRanks,
      SKILL_CONFIG.maxTalentPointsPerSkill,
      `Skill "${skill.id}" talent maxRanks sum (${totalRanks}) must equal maxTalentPointsPerSkill (${SKILL_CONFIG.maxTalentPointsPerSkill})`,
    );
  }

  const minimalHud = {
    hotbar: [],
    inventory: [],
    loadouts: [{}, {}, {}],
    activeLoadoutIndex: 0,
    chests: [],
    pouches: {
      ore: { tier: 'small', slots: [] },
      seed: { tier: 'small', slots: [] },
      fish: { tier: 'small', slots: [] },
      loot: { tier: 'small', slots: [] },
    },
    tilesMined: 0,
    blocksPlaced: 0,
    craftStationTier: 0,
    armorTotal: 0,
    attackTotal: 0,
    activeFoodBuff: null,
    cookingCodex: [],
    skills: {},
    enemiesDefeated: 0,
    automationSummary: { totalDevices: 0, activeDrillCount: 0, boulders: [], totalPowerNetworks: 0 },
    socketedCores: [],
    greatBarrierUnlocked: false,
  } as unknown as HudSnapshot;

  const guide = evaluateBeginnerGuide(minimalHud);
  const allText = guide.steps.map((s) => `${s.shortTask} ${s.pcHint} ${s.touchHint}`).join('\n');
  assert.ok(!allText.includes('松明(3番)'), 'BeginnerGuide must not refer to torch as slot 3');
  assert.ok(!allText.includes('2番の剣'), 'BeginnerGuide must not refer to sword as slot 2');
  assert.ok(!allText.includes('8番の木製チェスト'), 'BeginnerGuide must not refer to chest as slot 8');
});
