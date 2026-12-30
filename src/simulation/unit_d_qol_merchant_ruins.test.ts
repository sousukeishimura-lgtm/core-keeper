import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  countAvailableMaterials,
  createChestEntity,
  createInitialPouches,
  createInventorySlot,
  quickStackToNearbyChests,
  sortInventorySlots,
} from './InventorySystem';
import {
  MERCHANT_CATALOG,
  MERCHANT_GEM_SELL_PRICE,
  canFitItemInPlayerSlots,
  executeMerchantPurchase,
  executeMerchantSellGem,
  isMerchantOfferUnlocked,
} from './MerchantSystem';
import {
  DEFAULT_WORLD_CONFIG,
  generateChunkCells,
  getBossArenasForConfig,
  getRuinRoomPlacementForChunk,
} from './WorldGenerator';
import { rollRuinChestLoot, stampRuinRoomIntoChunkCells } from './RuinTreasureSystem';
import { createInitialSkillsState, synthesizeCookedDish } from './SurvivalSystem';
import { normalizeSavedWorldMeta } from '../storage/ExportImport';
import { getItemDef } from '../data/registry';
import {
  CHUNK_SIZE,
  OverlayId,
  WallId,
  getOverlayId,
  getWallId,
  localIndex,
} from '../types/world';
import type { PlayerState } from '../types/entity';
import type { SavedWorldMeta } from '../types/save';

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

test('[Unit D][QoL] quickStackToNearbyChests stacks matching items only from bag, preserving hotbar, coins, cores, and gear', () => {
  const player = makePlayer();
  const chest = createChestEntity(2, 0, '鉱石チェスト');
  chest.slots[0] = createInventorySlot('copper_ore', 10);
  chest.slots[1] = createInventorySlot('ancient_coin', 50);
  chest.slots[2] = createInventorySlot('core_slime', 1);

  // Hotbar copper_ore must NOT be touched
  player.hotbar[0] = createInventorySlot('copper_ore', 7);
  // Bag items
  player.inventory[0] = createInventorySlot('copper_ore', 15); // should stack
  player.inventory[1] = createInventorySlot('tin_ore', 8); // no matching chest -> stay
  player.inventory[2] = createInventorySlot('ancient_coin', 40); // excluded currency -> stay
  player.inventory[3] = createInventorySlot('core_slime', 1); // excluded boss core -> stay
  player.inventory[4] = createInventorySlot('copper_sword', 1); // gear -> stay

  const res = quickStackToNearbyChests(player, [chest]);
  assert.equal(res.slotsMoved, 1);
  assert.equal(res.itemsMoved, 15);
  assert.equal(res.chestsTouched, 1);
  assert.equal(chest.slots[0]?.count, 25);
  assert.equal(player.hotbar[0]?.count, 7);
  assert.equal(player.inventory[0], null);
  assert.equal(player.inventory[1]?.itemId, 'tin_ore');
  assert.equal(player.inventory[2]?.itemId, 'ancient_coin');
  assert.equal(player.inventory[3]?.itemId, 'core_slime');
  assert.equal(player.inventory[4]?.itemId, 'copper_sword');
});

test('[Unit D][QoL] sortInventorySlots merges identical stacks, preserves distinct cooked dishes and gear, and sorts deterministically', () => {
  const slots = new Array(10).fill(null);
  slots[0] = createInventorySlot('dirt_block', 20);
  slots[2] = createInventorySlot('copper_pickaxe', 1);
  slots[4] = createInventorySlot('dirt_block', 30);
  slots[5] = createInventorySlot('copper_ore', 12);

  const dishA = synthesizeCookedDish('cave_berry', 'slime_meat', 'normal', 0)!;
  const dishB = synthesizeCookedDish('cave_berry', 'glow_mushroom', 'normal', 0)!;
  slots[6] = { itemId: 'cooked_meal', count: 2, cookedData: dishA };
  slots[7] = { itemId: 'cooked_meal', count: 3, cookedData: dishB };
  slots[8] = { itemId: 'cooked_meal', count: 4, cookedData: dishA };

  const changed = sortInventorySlots(slots);
  assert.equal(changed, true);
  // Tool comes before block, ore, cooked meals
  assert.equal(slots[0]?.itemId, 'copper_pickaxe');
  assert.equal(slots[1]?.itemId, 'dirt_block');
  assert.equal(slots[1]?.count, 50);
  assert.equal(slots[2]?.itemId, 'copper_ore');
  // Identical cooked dishes merge (2 + 4 = 6), distinct stays separate (3)
  const cookedSlots = slots.filter((s) => s?.itemId === 'cooked_meal');
  assert.equal(cookedSlots.length, 2);
  assert.ok(cookedSlots.some((s) => s?.count === 6 && s.cookedData?.pairKey === dishA.pairKey));
  assert.ok(cookedSlots.some((s) => s?.count === 3 && s.cookedData?.pairKey === dishB.pairKey));
  // Calling sort a second time reports no change (idempotent)
  assert.equal(sortInventorySlots(slots), false);
});

test('[Unit D][Merchant] catalog IDs are valid, unlock gates work, purchase is atomic on full bag, and gem selling works', () => {
  for (const offer of MERCHANT_CATALOG) {
    assert.ok(getItemDef(offer.itemId), `Invalid merchant itemId: ${offer.itemId}`);
    assert.ok(offer.count >= 1 && offer.costCoins >= 1);
  }

  const torchOffer = MERCHANT_CATALOG.find((o) => o.id === 'torch_pack')!;
  const woolOffer = MERCHANT_CATALOG.find((o) => o.id === 'wool_pack')!;
  const heartOffer = MERCHANT_CATALOG.find((o) => o.id === 'heart_fruit_offer')!;
  assert.equal(isMerchantOfferUnlocked(torchOffer, { greatBarrierUnlocked: false, defeatedBossCount: 0 }), true);
  assert.equal(isMerchantOfferUnlocked(woolOffer, { greatBarrierUnlocked: false, defeatedBossCount: 0 }), false);
  assert.equal(isMerchantOfferUnlocked(woolOffer, { greatBarrierUnlocked: true, defeatedBossCount: 0 }), true);
  assert.equal(isMerchantOfferUnlocked(heartOffer, { greatBarrierUnlocked: true, defeatedBossCount: 5 }), false);
  assert.equal(isMerchantOfferUnlocked(heartOffer, { greatBarrierUnlocked: true, defeatedBossCount: 6 }), true);

  // Full inventory with no room for mining_ring -> coins must NOT be deducted!
  const fullPlayer = makePlayer();
  fullPlayer.hotbar.fill(createInventorySlot('stone_block', 10));
  fullPlayer.inventory.fill(createInventorySlot('stone_block', 10));
  fullPlayer.inventory[0] = createInventorySlot('ancient_coin', 300);
  const pouches = createInitialPouches('small');
  assert.equal(canFitItemInPlayerSlots(fullPlayer, 'mining_ring', 1), false);
  const failBuy = executeMerchantPurchase('mining_ring_offer', fullPlayer, [], pouches, {
    greatBarrierUnlocked: false,
    defeatedBossCount: 0,
  });
  assert.equal(failBuy.ok, false);
  assert.equal(fullPlayer.inventory[0]?.count, 300);

  // Normal purchase (mining_ring with durability) + gem selling
  const player = makePlayer();
  player.inventory[0] = createInventorySlot('ancient_coin', 200);
  const okBuy = executeMerchantPurchase('mining_ring_offer', player, [], pouches, {
    greatBarrierUnlocked: false,
    defeatedBossCount: 0,
  });
  assert.equal(okBuy.ok, true);
  assert.equal(player.inventory[0]?.count, 20);
  const boughtRing = [...player.hotbar, ...player.inventory].find((s) => s?.itemId === 'mining_ring');
  assert.ok(boughtRing && boughtRing.durability !== undefined && boughtRing.durability > 0);

  player.inventory[1] = createInventorySlot('ancient_gem', 2);
  const sellRes = executeMerchantSellGem(player, [], pouches);
  assert.equal(sellRes.ok, true);
  assert.equal(sellRes.coinsGained, MERCHANT_GEM_SELL_PRICE);
  assert.equal(countAvailableMaterials(player.hotbar, player.inventory, []).get('ancient_coin'), 100);
  assert.equal(player.inventory[1]?.count, 1);
});

test('[Unit D][Ruins] ruin rooms stay inside chunk bounds, avoid sanctuary/chasm/barrier/boss arenas, and generate valid loot', () => {
  const cfg = { ...DEFAULT_WORLD_CONFIG, seed: 20260417 };
  const arenas = getBossArenasForConfig(cfg);
  let found = 0;

  for (let cy = -10; cy <= 10; cy++) {
    for (let cx = -10; cx <= 10; cx++) {
      const room = getRuinRoomPlacementForChunk(cx, cy, cfg);
      if (!room) continue;
      found++;
      const lx = room.centerTx - cx * CHUNK_SIZE;
      const ly = room.centerTy - cy * CHUNK_SIZE;
      assert.ok(lx >= 12 && lx <= 51 && ly >= 12 && ly <= 51, `ruin center out of safe bounds: (${lx},${ly})`);
      assert.notEqual(room.biomeId, 'inner_chasm');
      assert.notEqual(room.biomeId, 'great_barrier');
      assert.ok(Math.hypot(room.centerTx, room.centerTy) > 36);
      for (const a of arenas) {
        const d = Math.hypot(room.centerTx - a.x, room.centerTy - a.y);
        assert.ok(d > a.radius + 7, `ruin overlapped boss arena ${a.bossId}`);
      }

      if (found <= 5) {
        const cells = generateChunkCells(cx, cy, cfg);
        assert.equal(stampRuinRoomIntoChunkCells(cells, room), true);
        assert.equal(getOverlayId(cells[localIndex(lx, ly)]), OverlayId.WoodenChest);
        assert.equal(getWallId(cells[localIndex(lx, ly)]), WallId.None);
        // 4 cardinal doorways open
        assert.equal(getWallId(cells[localIndex(lx + 2, ly)]), WallId.None);
        assert.equal(getWallId(cells[localIndex(lx - 2, ly)]), WallId.None);
        assert.equal(getWallId(cells[localIndex(lx, ly + 2)]), WallId.None);
        assert.equal(getWallId(cells[localIndex(lx, ly - 2)]), WallId.None);
        // Corner walls present
        assert.notEqual(getWallId(cells[localIndex(lx + 2, ly + 2)]), WallId.None);
      }

      const loot = rollRuinChestLoot(room.biomeId, room.centerTx, room.centerTy, cfg.seed);
      assert.ok(loot.length >= 4);
      for (const slot of loot) {
        assert.ok(getItemDef(slot.itemId), `invalid ruin loot item ${slot.itemId}`);
        assert.ok(slot.count >= 1);
      }
    }
  }
  assert.ok(found >= 5, `expected multiple ruin rooms in 21x21 chunk grid, found ${found}`);
});

test('[Unit D][Persistence] normalizeSavedWorldMeta sanitizes ruinSpawnedChunks and GameEngine wires save/load/fresh-chunk hooks', () => {
  const player = makePlayer();
  const rawMeta: SavedWorldMeta = {
    version: 3,
    worldId: 'default',
    config: DEFAULT_WORLD_CONFIG,
    savedAt: Date.now(),
    playTimeSec: 12,
    player: {
      x: player.x,
      y: player.y,
      hp: 100,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 25,
      selectedHotbarIndex: 0,
      hotbar: player.hotbar,
      inventory: player.inventory,
      tilesMined: 0,
      blocksPlaced: 0,
    },
    ruinSpawnedChunks: ['1,2', '1,2', 'bad-key', '-3,4'],
  };
  const normalized = normalizeSavedWorldMeta(rawMeta);
  assert.deepEqual(normalized.ruinSpawnedChunks, ['1,2', '-3,4']);

  const engineSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/engine/GameEngine.ts'), 'utf8');
  assert.match(engineSrc, /ruinSpawnedChunks:\s*Array\.from\(this\.ruinSpawnedChunks\)/);
  assert.match(engineSrc, /this\.ruinSpawnedChunks\s*=\s*new Set\(saved\.ruinSpawnedChunks \?\? \[\]\)/);
  assert.match(engineSrc, /this\.ruinSpawnedChunks\s*=\s*new Set\(meta\.ruinSpawnedChunks \?\? \[\]\)/);
  assert.match(engineSrc, /maybePopulateRuinChestForFreshChunk\(current,\s*false\)/);
  assert.match(engineSrc, /maybePopulateRuinChestForFreshChunk\(chunk,\s*false\)/);
});
