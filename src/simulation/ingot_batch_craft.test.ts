import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { WorldSimulation } from '../../server/WorldSimulation';
import { ALL_RECIPES, RECIPE_DEFS, createEmptyLoadout } from '../data/registry';
import {
  countAvailableMaterials,
  craftAllIngotsFromInventory,
  craftRecipeBatch,
  createInitialPouches,
  createInventorySlot,
  getMaxCraftableCount,
  isIngotRecipe,
} from './InventorySystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { PlayerState } from '../types/entity';
import { GroundId, OverlayId, WallId, packCell } from '../types/world';

function makeTestPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 3.5,
    vx: 0,
    vy: 0,
    facingX: 0,
    facingY: 1,
    hp: 100,
    maxHp: 100,
    hunger: 100,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    skills: createInitialSkillsState(),
    cookingCodex: [],
    invulnTimer: 0,
    blocking: false,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 40,
    meleeLevel: 1,
    meleeXp: 0,
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    hotbar: new Array(10).fill(null),
    inventory: new Array(30).fill(null),
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    swingTimer: 0,
    swingDuration: 0.25,
  };
}

function tempDbPath(label: string): string {
  return path.join(
    os.tmpdir(),
    `ingot-batch-${label}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sqlite`,
  );
}

function cleanupSqliteFiles(dbPath: string): void {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(dbPath + suffix);
    } catch {
      // ignore missing sidecar files
    }
  }
}

test('isIngotRecipe identifies all 9 furnace ingot recipes and getMaxCraftableCount computes accurately', () => {
  const ingotRecipes = ALL_RECIPES.filter(isIngotRecipe);
  assert.equal(ingotRecipes.length, 9);
  const avail = new Map<string, number>([
    ['copper_ore', 17],
    ['iron_ore', 5],
  ]);
  assert.equal(getMaxCraftableCount(RECIPE_DEFS.get('smelt_copper')!, avail), 17);
  assert.equal(getMaxCraftableCount(RECIPE_DEFS.get('smelt_iron')!, avail), 5);
  assert.equal(getMaxCraftableCount(RECIPE_DEFS.get('smelt_gold')!, avail), 0);
});

test('craftRecipeBatch atomically replaces ore stack in a completely full inventory without losing ore', () => {
  const player = makeTestPlayer();
  // Fill every hotbar and inventory slot with non-stacking dirt blocks except last slot with 25 copper_ore
  for (let i = 0; i < player.hotbar.length; i++) {
    player.hotbar[i] = createInventorySlot('wood_pickaxe', 1);
  }
  for (let i = 0; i < player.inventory.length - 1; i++) {
    player.inventory[i] = createInventorySlot('wood_pickaxe', 1);
  }
  player.inventory[player.inventory.length - 1] = createInventorySlot('copper_ore', 25);

  const res = craftRecipeBatch(RECIPE_DEFS.get('smelt_copper')!, 25, player, []);
  assert.equal(res.ok, true);
  assert.equal(res.craftedTimes, 25);
  assert.equal(res.outputTotal, 25);

  const after = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(after.get('copper_ore') ?? 0, 0);
  assert.equal(after.get('copper_ingot') ?? 0, 25);
});

test('craftAllIngotsFromInventory batch-smelts multiple ore types across hotbar, bag, and ore pouch', () => {
  const player = makeTestPlayer();
  const pouches = createInitialPouches('small');
  player.hotbar[0] = createInventorySlot('copper_ore', 12);
  player.inventory[0] = createInventorySlot('tin_ore', 7);
  player.inventory[1] = createInventorySlot('dirt_block', 10);
  pouches.ore.slots[0] = createInventorySlot('iron_ore', 9);
  pouches.ore.slots[1] = createInventorySlot('gold_ore', 4);

  const res = craftAllIngotsFromInventory(player, [], pouches);
  assert.equal(res.ok, true);
  assert.equal(res.totalIngots, 32);
  assert.equal(res.craftedByItem.length, 4);

  const after = countAvailableMaterials(player.hotbar, player.inventory, [], pouches);
  assert.equal(after.get('copper_ore') ?? 0, 0);
  assert.equal(after.get('tin_ore') ?? 0, 0);
  assert.equal(after.get('iron_ore') ?? 0, 0);
  assert.equal(after.get('gold_ore') ?? 0, 0);
  assert.equal(after.get('copper_ingot') ?? 0, 12);
  assert.equal(after.get('tin_ingot') ?? 0, 7);
  assert.equal(after.get('iron_ingot') ?? 0, 9);
  assert.equal(after.get('gold_ingot') ?? 0, 4);
  assert.equal(after.get('dirt_block') ?? 0, 10);
});

test('Online WorldSimulation enforces Furnace for batch ingot crafting and ReinforceBench for repair/reinforce', () => {
  const dbPath = tempDbPath('stations');
  const repo = new WorldRepository({ dbPath, baseDataDir: os.tmpdir(), enableCloudSync: false });
  const sim = new WorldSimulation(repo);

  try {
    for (let ty = 1; ty <= 5; ty++) {
      for (let tx = -1; tx <= 5; tx++) {
        sim.setTile(tx, ty, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
      }
    }
    const p1 = repo.createPlayer('Smith', 1.5, 3.5);
    const rt = sim.attachPlayer(p1.player, p1.rawToken, () => {});
    rt.inventoryState.inventory[0] = createInventorySlot('copper_ore', 10);
    rt.inventoryState.inventory[1] = createInventorySlot('iron_ore', 6);
    rt.inventoryState.hotbar[0] = {
      itemId: 'copper_pickaxe',
      count: 1,
      durability: 20,
      maxDurability: 140,
    };

    // Without Furnace, both batch craft_recipe and craft_all_ingots must be rejected
    assert.equal(sim.handleCraftRecipe(p1.player.playerId, 'smelt_copper', 10), false);
    assert.equal(sim.handleCraftAllIngots(p1.player.playerId), false);

    // Place Furnace nearby -> batch smelting succeeds
    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.None, OverlayId.Furnace));
    assert.equal(sim.handleCraftAllIngots(p1.player.playerId), true);
    const counts = countAvailableMaterials(rt.inventoryState.hotbar, rt.inventoryState.inventory, []);
    assert.equal(counts.get('copper_ore') ?? 0, 0);
    assert.equal(counts.get('iron_ore') ?? 0, 0);
    assert.equal(counts.get('copper_ingot') ?? 0, 10);
    assert.equal(counts.get('iron_ingot') ?? 0, 6);

    // Without ReinforceBench, reinforce must be rejected even though copper ingots exist
    assert.equal(
      sim.handleReinforceSlot(p1.player.playerId, { container: 'hotbar', index: 0 }),
      false,
    );
    assert.equal(rt.inventoryState.hotbar[0]?.durability, 20);

    // Place ReinforceBench nearby -> repair & reinforce succeeds
    sim.setTile(3, 3, packCell(GroundId.Dirt, WallId.None, OverlayId.ReinforceBench));
    assert.equal(
      sim.handleReinforceSlot(p1.player.playerId, { container: 'hotbar', index: 0 }),
      true,
    );
    assert.equal(rt.inventoryState.hotbar[0]?.reinforced, true);
    assert.ok((rt.inventoryState.hotbar[0]?.durability ?? 0) > 140);
  } finally {
    repo.close();
    cleanupSqliteFiles(dbPath);
  }
});
