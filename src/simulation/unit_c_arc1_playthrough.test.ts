import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_WORLD_CONFIG,
  generateChunkCells,
  getBossSpawnAnchorForConfig,
} from './WorldGenerator';
import { applyMiningHit } from './MiningSystem';
import { evaluateBeginnerGuide } from './BeginnerGuide';
import {
  addItemToPlayer,
  craftRecipe,
  createChestEntity,
  createInitialPouches,
  createInventorySlot,
} from './InventorySystem';
import {
  addSkillXp,
  computeHungerStatus,
  createActiveFoodBuff,
  createInitialSkillsState,
  recordCookingCodex,
  synthesizeCookedDish,
} from './SurvivalSystem';
import {
  computeIncomingDamage,
  computeOutgoingDamage,
  getScaledEnemyStats,
  rollEnemyDrops,
} from './CombatSystem';
import { ALL_RECIPES, getEnemyDef, getItemDef, getWallDef } from '../data/registry';
import {
  GroundId,
  OverlayId,
  WallId,
  getOverlayId,
  getWallId,
  localIndex,
  packCell,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';
import type { ActiveWallDamage, WorldConfig } from '../types/world';
import type { CookingCodexEntry, HudSnapshot, PlayerState } from '../types/entity';

function makeFreshPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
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
    skills: createInitialSkillsState(),
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
    selectedHotbarIndex: 0,
    hotbar: new Array(10).fill(null),
    inventory: new Array(20).fill(null),
    loadouts: [
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
    ],
    activeLoadoutIndex: 0,
    blocking: false,
    invulnTimer: 0,
    swingTimer: 0,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    miningLevel: 0,
    miningXp: 0,
    miningXpNext: 100,
    meleeLevel: 0,
    meleeXp: 0,
    permanentMaxHpBonus: 0,
    swingDuration: 0.25,
  };
}

function sampleGeneratedTile(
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

test('[Unit C][Stage 1] First-minute sanctuary has dirt/copper within radius 12, copper_pickaxe breaks dirt in 1-3 hits, and BeginnerGuide advances', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };
  const cache = new Map<string, Uint32Array>();

  let dirtCount = 0;
  let copperCount = 0;

  for (let ty = -24; ty <= 24; ty++) {
    for (let tx = -24; tx <= 24; tx++) {
      const distSq = tx * tx + ty * ty;
      if (distSq > 576) continue;
      const cell = sampleGeneratedTile(cache, config, tx, ty);
      const wallId = getWallId(cell);
      if (distSq <= 144 && wallId === WallId.Dirt) dirtCount++;
      if (getOverlayId(cell) === OverlayId.OreCopper) copperCount++;
    }
  }

  assert.ok(dirtCount >= 10, `expected >= 10 dirt walls within r=12, got ${dirtCount}`);
  assert.ok(copperCount >= 2, `expected >= 2 copper ore overlays within r=24, got ${copperCount}`);

  // copper_pickaxe breaks Dirt wall in 1..3 hits
  const pickDef = getItemDef('copper_pickaxe');
  assert.ok(pickDef && (pickDef.miningDamage ?? 0) > 0);
  const damageMap = new Map<string, ActiveWallDamage>();
  let cell = packCell(GroundId.Dirt, WallId.Dirt);
  let hits = 0;
  let destroyed = false;
  for (let i = 0; i < 6; i++) {
    hits++;
    const res = applyMiningHit(3, 3, cell, damageMap, pickDef.miningDamage ?? 1, false, i * 0.3, false);
    cell = res.newCell;
    if (res.destroyed) {
      destroyed = true;
      break;
    }
  }
  assert.equal(destroyed, true);
  assert.ok(hits >= 1 && hits <= 3, `expected copper_pickaxe to break dirt in 1-3 hits, took ${hits}`);

  // BeginnerGuide Step 1 -> advances after mining initial materials
  const basePlayer = makeFreshPlayer();
  const basePouches = createInitialPouches('small');
  const baseHud = {
    phase: 'playing',
    activeModal: 'none',
    hotbar: basePlayer.hotbar,
    inventory: basePlayer.inventory,
    loadouts: basePlayer.loadouts,
    activeLoadoutIndex: 0,
    pouches: basePouches,
    skills: basePlayer.skills,
    cookingCodex: [],
    craftStationTier: 0,
    armorTotal: 0,
    attackTotal: 8,
    automationSummary: { totalDevices: 0, activeDrillCount: 0, poweredGenerators: 0 },
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    defeatedBossIds: [],
    socketedCores: [],
    greatBarrierUnlocked: false,
    nearbyWorkbench: false,
    nearbyFurnace: false,
    nearbyCookingPot: false,
  } as unknown as HudSnapshot;

  const stepStart = evaluateBeginnerGuide(baseHud);
  assert.equal(stepStart.currentStep.id, 'mine_walls');
  assert.equal(stepStart.steps[0].completed, false);

  const afterMinePlayer = makeFreshPlayer();
  addItemToPlayer(afterMinePlayer, 'copper_ore', 8);
  addItemToPlayer(afterMinePlayer, 'wood_log', 6);
  const stepAfterMine = evaluateBeginnerGuide({
    ...baseHud,
    hotbar: afterMinePlayer.hotbar,
    inventory: afterMinePlayer.inventory,
    pouches: basePouches,
    tilesMined: 6,
  });
  assert.equal(stepAfterMine.steps[0].completed, true);
  assert.ok(
    stepAfterMine.completedCount > stepStart.completedCount,
    `expected completedCount to increase after mining`,
  );
});

test('[Unit C][Stage 2] Chest + 10-tile auto-craft produces copper gear and cooking pot cleanly', () => {
  const player = makeFreshPlayer();
  const pouches = createInitialPouches('small');
  player.x = 5.5;
  player.y = 5.5;

  const chest = createChestEntity(11, 5);
  chest.slots[0] = createInventorySlot('copper_ingot', 40);
  chest.slots[1] = createInventorySlot('wood_plank', 40);
  chest.slots[2] = createInventorySlot('wood_log', 20);
  chest.slots[3] = createInventorySlot('copper_ore', 20);

  const nearbyChests = [chest];
  const targetRecipeIds = ['copper_sword', 'copper_helm', 'cooking_pot'];

  for (const outId of targetRecipeIds) {
    const recipe = ALL_RECIPES.find((r) => r.outputItemId === outId);
    assert.ok(recipe, `missing recipe for ${outId}`);
    const res = craftRecipe(recipe, player, nearbyChests, pouches);
    assert.equal(res.ok, true, `craftRecipe failed for ${outId}: ${res.reason ?? ''}`);
  }
});

test('[Unit C][Stage 3] 2-slot cooking synthesizes dish, awards cooking XP/codex, and well-fed (>=75) grants +5% bonus', () => {
  const skills = createInitialSkillsState();
  const dish = synthesizeCookedDish('cave_berry', 'slime_meat', 'normal', 0);
  assert.ok(dish !== null);
  assert.ok(dish.hungerRestore > 0);
  assert.ok(dish.dishName.length > 0);

  const codex: CookingCodexEntry[] = [];
  recordCookingCodex(codex, dish);
  assert.equal(codex.length, 1);
  assert.equal(codex[0].timesCooked, 1);
  recordCookingCodex(codex, dish);
  assert.equal(codex.length, 1);
  assert.equal(codex[0].timesCooked, 2);

  const prevXp = skills.cooking.xp;
  const xpRes = addSkillXp(skills, 'cooking', 15);
  assert.ok(skills.cooking.xp > prevXp || xpRes.leveledUp);

  const buff = createActiveFoodBuff(dish);
  assert.ok(buff !== null && buff.remainingSec > 0);

  // Well-fed (>= 75) grants +5% bonus
  const wellFed = computeHungerStatus(80);
  assert.equal(wellFed.state, 'well_fed');
  assert.ok(Math.abs(wellFed.damageMultiplier - 1.05) < 1e-6);

  const normal = computeHungerStatus(40);
  assert.notEqual(normal.state, 'well_fed');
});

test('[Unit C][Stage 4] Combat vs regular mobs & all 3 Arc 1 bosses -> 3 cores unlock GreatBarrier for mining', () => {
  const config: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed: 20260401 };

  const slimeDef = getEnemyDef('slime_ling');
  assert.ok(slimeDef);
  const scaledSlime = getScaledEnemyStats(slimeDef, false);
  const hit = computeOutgoingDamage({
    baseDamage: 24,
    critChance: 0.1,
    critMultiplier: 1.5,
    rng: () => 0.9,
  });
  assert.ok(hit.damage >= 20 && scaledSlime.maxHp > 0);

  const blocked = computeIncomingDamage({
    rawDamage: 20,
    armor: 6,
    isBlocking: true,
    shieldBlockReduction: 0.65,
  });
  assert.equal(blocked.blocked, true);
  assert.ok(blocked.finalDamage < 20);

  const arc1Bosses: Array<{ id: string; coreId: string }> = [
    { id: 'boss_glurch_slime', coreId: 'core_slime' },
    { id: 'boss_ghorm_worm', coreId: 'core_worm' },
    { id: 'boss_malugaz_mage', coreId: 'core_mage' },
  ];

  const socketedCores = new Set<string>();
  for (const b of arc1Bosses) {
    const def = getEnemyDef(b.id);
    assert.ok(def && def.isBoss, `missing Arc 1 boss ${b.id}`);
    const anchor = getBossSpawnAnchorForConfig(b.id, config);
    assert.ok(anchor !== null, `missing spawn anchor for ${b.id}`);
    const drops = rollEnemyDrops(def, false, () => 0.01);
    assert.ok(
      drops.some((d) => d.itemId === b.coreId),
      `expected ${b.id} to drop ${b.coreId}`,
    );
    socketedCores.add(b.coreId);
  }
  assert.equal(socketedCores.size, 3);

  const barrierCell = packCell(GroundId.Stone, WallId.GreatBarrier);
  const barrierDef = getWallDef(WallId.GreatBarrier);
  assert.ok(barrierDef);

  const lockedRes = applyMiningHit(
    0,
    -180,
    barrierCell,
    new Map<string, ActiveWallDamage>(),
    999,
    false,
    0,
    false,
  );
  assert.equal(lockedRes.resisted, true);
  assert.equal(lockedRes.destroyed, false);

  const unlockedRes = applyMiningHit(
    0,
    -180,
    barrierCell,
    new Map<string, ActiveWallDamage>(),
    Math.max(barrierDef.maxHp, barrierDef.miningResistance + 50),
    false,
    1,
    true,
  );
  assert.equal(unlockedRes.resisted, false);
  assert.equal(unlockedRes.destroyed, true);
});
