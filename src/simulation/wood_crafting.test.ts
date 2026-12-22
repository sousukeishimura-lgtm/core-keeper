import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ALL_CATTLE_SPECIES,
  ALL_RECIPES,
  ENEMY_DEFS,
  OVERLAY_DEFS,
  RECIPE_DEFS,
  WALL_DEFS,
  createEmptyLoadout,
} from '../data/registry';
import { PlayerState } from '../types/entity';
import {
  GroundId,
  OverlayId,
  WallId,
  getWallId,
  packCell,
} from '../types/world';
import { countAvailableMaterials, craftRecipe, createInventorySlot } from './InventorySystem';
import { applyMiningHit } from './MiningSystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG, generateChunkCells } from './WorldGenerator';

function createTestPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 3.2,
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
    miningXpNext: 100,
    meleeLevel: 1,
    meleeXp: 0,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: Array.from({ length: 9 }, () => null),
    inventory: Array.from({ length: 27 }, () => null),
    swingTimer: 0,
    swingDuration: 0.22,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('Every crafting recipe ingredient across ALL_RECIPES has at least one obtainment source', () => {
  const obtainable = new Set<string>();
  for (const w of WALL_DEFS.values()) {
    if (w.dropItemId) obtainable.add(w.dropItemId);
  }
  for (const o of OVERLAY_DEFS.values()) {
    if (o.dropItemId) obtainable.add(o.dropItemId);
  }
  for (const e of ENEMY_DEFS.values()) {
    for (const d of e.drops ?? []) {
      obtainable.add(d.itemId);
    }
  }
  for (const c of ALL_CATTLE_SPECIES) {
    if (c.produceItemId) obtainable.add(c.produceItemId);
  }
  for (const r of ALL_RECIPES) {
    obtainable.add(r.outputItemId);
  }

  for (const recipe of ALL_RECIPES) {
    for (const ing of recipe.ingredients) {
      assert.ok(
        obtainable.has(ing.itemId),
        `Recipe ${recipe.id} requires ${ing.itemId}, which has no obtainment source`,
      );
    }
  }
});

test('Wood hand crafting chain (dirt -> wood_log -> wood_plank -> wood_wall -> wood_plank) works without duplication', () => {
  const player = createTestPlayer();
  player.hotbar[0] = createInventorySlot('dirt_block', 8);

  const rLog = RECIPE_DEFS.get('hand_wood_log');
  const rPlank = RECIPE_DEFS.get('hand_wood_plank');
  const rWall = RECIPE_DEFS.get('hand_wood_wall');
  const rRecycle = RECIPE_DEFS.get('hand_wood_plank_from_wall');
  assert.ok(rLog && rPlank && rWall && rRecycle, 'Expected all wood hand recipes to exist');

  // 1. Craft wood_log from dirt_block (4 dirt -> 2 wood_log)
  const res1 = craftRecipe(rLog, player, []);
  assert.equal(res1.ok, true);
  let counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(counts.get('dirt_block'), 4);
  assert.equal(counts.get('wood_log'), 2);

  // 2. Craft wood_plank from wood_log (1 wood_log -> 2 wood_plank)
  const res2 = craftRecipe(rPlank, player, []);
  assert.equal(res2.ok, true);
  counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(counts.get('wood_log'), 1);
  assert.equal(counts.get('wood_plank'), 2);

  // 3. Craft wood_wall from wood_plank (2 wood_plank -> 4 wood_wall)
  const res3 = craftRecipe(rWall, player, []);
  assert.equal(res3.ok, true);
  counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(counts.get('wood_plank') ?? 0, 0);
  assert.equal(counts.get('wood_wall'), 4);

  // 4. Recycle wood_wall back to wood_plank (4 wood_wall -> 2 wood_plank, exact 1:1 non-duplicating)
  const res4 = craftRecipe(rRecycle, player, []);
  assert.equal(res4.ok, true);
  counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(counts.get('wood_wall') ?? 0, 0);
  assert.equal(counts.get('wood_plank'), 2);
});

test('Forest walls drop wood_log and WorldGenerator spawns deterministic natural wood root walls', () => {
  const forestCell = packCell(GroundId.Forest, WallId.Forest, OverlayId.None);
  const dmg = new Map();
  const hit = applyMiningHit(500, 10, forestCell, dmg, 400, false, 1.0);
  assert.equal(hit.destroyed, true);
  assert.ok(
    hit.drops.some((d) => d.itemId === 'wood_log'),
    'Breaking WallId.Forest should drop wood_log',
  );

  const cells = generateChunkCells(0, 0, DEFAULT_WORLD_CONFIG);
  let woodWallCount = 0;
  for (let i = 0; i < cells.length; i++) {
    if (getWallId(cells[i]) === WallId.Wood) woodWallCount++;
  }
  assert.ok(woodWallCount > 0, 'Chunk (0,0) should contain natural WallId.Wood root pockets');
});
