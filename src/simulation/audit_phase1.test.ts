import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_BOSSES, createEmptyLoadout, createStarterHotbar, createStarterInventory, getItemDef } from '../data/registry';
import { parseImportedSaveFile, serializeSaveBundleToGzip } from '../storage/ExportImport';
import { PlayerState } from '../types/entity';
import { CookedDishData, InventorySlot } from '../types/item';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_SIZE, CHUNK_TILE_COUNT, WallId, WorldConfig, getWallId, localIndex } from '../types/world';
import { computeOutgoingDamage } from './CombatSystem';
import {
  addCookedDishToPlayerRemaining,
  addItemToPlayerRemaining,
  computePlayerStats,
  createInventorySlot,
  transferSlotToSlots,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import {
  DEFAULT_WORLD_CONFIG,
  generateChunkCells,
  getBiomeIdAt,
  getBossArenasForConfig,
  resolveBossAnchor,
} from './WorldGenerator';

function makePlayer(): PlayerState {
  const skills = createInitialSkillsState();
  return {
    x: 0,
    y: 0,
    vx: 0,
    vy: 0,
    facingX: 0,
    facingY: 1,
    hp: 100,
    maxHp: 100,
    hunger: 60,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: skills.mining.level,
    miningXp: 0,
    miningXpNext: skills.mining.xpNext,
    meleeLevel: skills.melee.level,
    meleeXp: 0,
    skills,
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
    swingDuration: 0.22,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

function makeMeta(): SavedWorldMeta {
  const p = makePlayer();
  return {
    version: 3,
    worldId: 'default',
    config: { ...DEFAULT_WORLD_CONFIG, hardMode: false },
    savedAt: 1700000000000,
    playTimeSec: 60,
    player: {
      x: p.x,
      y: p.y,
      hp: p.hp,
      maxHp: p.maxHp,
      hunger: p.hunger,
      maxHunger: p.maxHunger,
      miningLevel: p.miningLevel,
      miningXp: p.miningXp,
      miningXpNext: p.miningXpNext,
      meleeLevel: p.meleeLevel,
      meleeXp: p.meleeXp,
      selectedHotbarIndex: p.selectedHotbarIndex,
      activeLoadoutIndex: p.activeLoadoutIndex,
      loadouts: p.loadouts,
      hotbar: p.hotbar,
      inventory: p.inventory,
      tilesMined: 0,
      blocksPlaced: 0,
      enemiesDefeated: 0,
      skills: p.skills,
    },
    chests: [],
    defeatedBossIds: [],
    socketedCoreIds: [],
    greatBarrierUnlocked: false,
  };
}

test('[Phase1 C-1] Gzip save export/import succeeds for 8 chunks (>128KB raw) without stream deadlock', async () => {
  const meta = makeMeta();
  const chunks = Array.from({ length: 8 }, (_, idx) => {
    const arr = new Uint32Array(CHUNK_TILE_COUNT);
    arr.fill((idx + 1) * 1024 + 7);
    return { cx: idx - 4, cy: idx % 2, buffer: arr.buffer as ArrayBuffer };
  });

  const blob = await serializeSaveBundleToGzip(meta, chunks);
  const parsed = await parseImportedSaveFile(blob);
  assert.equal(parsed.chunks.length, 8);
  assert.equal(new Uint32Array(parsed.chunks[3].buffer)[0], 4 * 1024 + 7);
});

test('[Phase1 C-4] Reinforced weapon applies 1.15x once, never double-compounding to 1.3225x', () => {
  const player = makePlayer();
  player.skills.melee.level = 0;
  const baseSword = createInventorySlot('iron_sword', 1);
  const itemDef = getItemDef('iron_sword')!;
  player.hotbar[0] = baseSword;
  player.selectedHotbarIndex = 0;

  const baseStats = computePlayerStats(player);
  const baseRoll = computeOutgoingDamage({
    baseDamage: baseStats.weaponDamage,
    critChance: 0,
    rng: () => 0.5,
  });

  const reinforcedSword = createInventorySlot('iron_sword', 1);
  reinforcedSword.reinforced = true;
  reinforcedSword.durability = (itemDef.maxDurability ?? 100) * 2;
  player.hotbar[0] = reinforcedSword;

  const reinfStats = computePlayerStats(player);
  const reinfRoll = computeOutgoingDamage({
    baseDamage: reinfStats.weaponDamage,
    critChance: 0,
    rng: () => 0.5,
  });

  const expectedSingle = Math.round(itemDef.attackDamage! * 1.15);
  const wrongDouble = Math.round(expectedSingle * 1.15);
  assert.equal(baseRoll.damage, itemDef.attackDamage);
  assert.equal(reinfRoll.damage, expectedSingle);
  assert.notEqual(reinfRoll.damage, wrongDouble);
});

test('[Phase1 C-5] Metadata-bearing slots (cookedData/durability/reinforced) survive transfer without loss', () => {
  const dish: CookedDishData = {
    pairKey: 'cave_berry+glow_mushroom',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    dishName: '特製きのこシチュー',
    quality: 'epic',
    dualGoldenBonus: true,
    hungerRestore: 45,
    hpRestore: 30,
    permanentMaxHpBonus: 10,
    permanentHpSourceIds: ['golden_berry'],
    buffs: { damagePct: 0.15 },
  };
  const spilledDishSlot: InventorySlot = {
    itemId: 'cooked_meal',
    count: 2,
    cookedData: dish,
  };
  const spilledToolSlot: InventorySlot = {
    itemId: 'iron_sword',
    count: 1,
    durability: 145,
    maxDurability: 100,
    reinforced: true,
  };

  const bag: (InventorySlot | null)[] = [null, null];
  assert.equal(transferSlotToSlots(bag, spilledDishSlot), 0);
  assert.equal(transferSlotToSlots(bag, spilledToolSlot), 0);
  assert.equal(bag[0]?.cookedData?.dishName, '特製きのこシチュー');
  assert.equal(bag[0]?.cookedData?.quality, 'epic');
  assert.equal(bag[1]?.durability, 145);
  assert.equal(bag[1]?.reinforced, true);
});

test('[Phase1 C-6] addItemToPlayerRemaining & addCookedDishToPlayerRemaining return exact overflow count', () => {
  const player = makePlayer();
  for (let i = 0; i < player.hotbar.length; i++) {
    player.hotbar[i] = createInventorySlot('wood_plank', 999);
  }
  for (let i = 0; i < player.inventory.length; i++) {
    player.inventory[i] = createInventorySlot('wood_plank', 999);
  }
  // Leave room for strictly 2 more dirt_block (maxStack 9999)
  player.inventory[0] = createInventorySlot('dirt_block', 9997);

  const rem = addItemToPlayerRemaining(player, 'dirt_block', 10);
  assert.equal(rem, 8, 'Adding 10 items with room for 2 must leave 8 remaining');
  assert.equal(player.inventory[0]?.count, 9999);

  // Leave room for 5 cooked meals (maxStack 99)
  const dish: CookedDishData = {
    pairKey: 'a+b',
    ingredientIds: ['a', 'b'],
    dishName: '携帯スープ',
    quality: 'rare',
    dualGoldenBonus: false,
    hungerRestore: 25,
    hpRestore: 10,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: {},
  };
  player.inventory[1] = { itemId: 'cooked_meal', count: 94, cookedData: dish };
  const dishRem = addCookedDishToPlayerRemaining(player, dish, 10);
  assert.equal(dishRem, 5);
  assert.equal(player.inventory[1]?.count, 99);
});

test('[Phase1 C-7] resolveBossAnchor matches biome across 5 seeds and GreatBarrier remains sealed', () => {
  const seeds = [101, 2026, 77777, 424242, 9876543];
  for (const seed of seeds) {
    const cfg: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed, biomeChaos: 1.0 };
    for (const boss of ALL_BOSSES) {
      const [bx, by] = resolveBossAnchor(boss, cfg);
      assert.equal(
        getBiomeIdAt(bx, by, cfg),
        boss.biomeId,
        `Seed ${seed}: ${boss.id} anchor (${bx},${by}) must match biome ${boss.biomeId}`,
      );
    }

    // Confirm Great Barrier chunks along arena rays remain unbroken WallId.GreatBarrier
    const arenas = getBossArenasForConfig(cfg);
    const jade = arenas.find((a) => a.bossId === 'boss_jade_titan')!;
    const dist = Math.hypot(jade.x, jade.y);
    const gx = Math.round((jade.x / dist) * 460);
    const gy = Math.round((jade.y / dist) * 460);
    const cx = Math.floor(gx / CHUNK_SIZE);
    const cy = Math.floor(gy / CHUNK_SIZE);
    const cells = generateChunkCells(cx, cy, cfg);
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const tx = cx * CHUNK_SIZE + lx;
        const ty = cy * CHUNK_SIZE + ly;
        if (getBiomeIdAt(tx, ty, cfg) === 'great_barrier') {
          assert.equal(getWallId(cells[localIndex(lx, ly)]), WallId.GreatBarrier);
        }
      }
    }
  }
});
