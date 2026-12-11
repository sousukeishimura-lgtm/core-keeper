import assert from 'node:assert/strict';
import test from 'node:test';
import {
  ActiveWallDamage,
  GroundId,
  OverlayId,
  WallId,
  getGroundId,
  getOverlayId,
  getWallId,
  localIndex,
  packCell,
} from '../types/world';
import { isRayOccluded, solveDynamicLightMap } from './LightingSolver';
import {
  applyMiningHit,
  computeEffectiveDamage,
  computeMiningDamage,
  isOneShotWall,
  tickWallRegeneration,
  tryPlaceItemAt,
} from './MiningSystem';
import {
  DEFAULT_WORLD_CONFIG,
  generateChunkCells,
  getBiomeIdAt,
  isTileWalkable,
} from './WorldGenerator';

test('WorldGenerator creates deterministic chunks with open spawn sanctuary and Core pedestal', () => {
  const c1 = generateChunkCells(0, 0, DEFAULT_WORLD_CONFIG);
  const c2 = generateChunkCells(0, 0, DEFAULT_WORLD_CONFIG);
  assert.deepEqual(c1, c2);

  // Core pedestal at (0, 0)
  const coreCell = c1[localIndex(0, 0)];
  assert.equal(getGroundId(coreCell), GroundId.Sanctuary);
  assert.equal(getOverlayId(coreCell), OverlayId.CorePedestal);

  // Player spawn tile (0, 3) is walkable open sanctuary floor
  const spawnCell = c1[localIndex(0, 3)];
  assert.equal(isTileWalkable(spawnCell), true);
  assert.equal(getWallId(spawnCell), WallId.None);

  // Perimeter torch at (4, 4)
  const torchCell = c1[localIndex(4, 4)];
  assert.equal(getOverlayId(torchCell), OverlayId.Torch);
});

test('WorldGenerator resolves concentric biome rings across world radii', () => {
  const calmConfig = { ...DEFAULT_WORLD_CONFIG, biomeChaos: 0 };
  assert.equal(getBiomeIdAt(0, 0, calmConfig), 'primordial_dirt');
  assert.equal(getBiomeIdAt(0, 145, calmConfig), 'inner_chasm');

  const midBiome = getBiomeIdAt(260, 40, calmConfig);
  assert.ok(midBiome === 'red_clay' || midBiome === 'ancient_stone' || midBiome === 'primordial_dirt');

  assert.equal(getBiomeIdAt(460, 0, calmConfig), 'great_barrier');

  const outerBiome = getBiomeIdAt(720, 80, calmConfig);
  assert.ok(
    outerBiome === 'jade_forest' ||
      outerBiome === 'sunken_sea' ||
      outerBiome === 'scorching_desert' ||
      outerBiome === 'primordial_dirt',
  );

  assert.equal(getBiomeIdAt(1100, 0, calmConfig), 'starlight_frontier');
  assert.equal(getBiomeIdAt(1260, 0, calmConfig), 'fossil_passage');
  assert.equal(getBiomeIdAt(1400, 0, calmConfig), 'void_reach');
});

test('WorldGenerator generates continuous terrain in chunk (0,2) and expanded outer regions beyond 1500', () => {
  // Chunk (0, 2) covers x=0..63, y=128..191 (spanning Primordial Dirt, Inner Chasm, and Red Clay / Ancient Stone)
  const chunk02 = generateChunkCells(0, 2, DEFAULT_WORLD_CONFIG);
  let mineableWalls02 = 0;
  let walkableFloors02 = 0;
  for (let i = 0; i < chunk02.length; i++) {
    const w = getWallId(chunk02[i]);
    const g = getGroundId(chunk02[i]);
    if (w !== WallId.None && w !== WallId.Obsidian) mineableWalls02++;
    if (w === WallId.None && g !== GroundId.Void) walkableFloors02++;
  }
  assert.ok(mineableWalls02 > 1000, `Chunk (0,2) should have rich mineable walls (got ${mineableWalls02})`);
  assert.ok(walkableFloors02 > 400, `Chunk (0,2) should have walkable terrain & chasm crossings (got ${walkableFloors02})`);

  // Far outer chunk (35, 0) covers x=2240..2303 (well beyond old 1500 cutoff, inside expanded 10,000 radius)
  const farChunk = generateChunkCells(35, 0, DEFAULT_WORLD_CONFIG);
  let farMineableWalls = 0;
  let farWalkable = 0;
  let farObsidian = 0;
  for (let i = 0; i < farChunk.length; i++) {
    const w = getWallId(farChunk[i]);
    const g = getGroundId(farChunk[i]);
    if (w === WallId.Obsidian) farObsidian++;
    else if (w !== WallId.None) farMineableWalls++;
    else if (g !== GroundId.Void) farWalkable++;
  }
  assert.equal(farObsidian, 0, 'Expanded world at x=2240 should not hit Obsidian wall cutoff');
  assert.ok(farMineableWalls > 500, 'Expanded Void Reach should generate mineable crystal/void walls');
  assert.ok(farWalkable > 500, 'Expanded Void Reach should generate explorable caverns');
});

test('MiningSystem enforces exact Section 5.1 damage, resistance, bare-hand, and one-shot math', () => {
  // D_mine = (42 + 8 + 10) * (1 + 0.25) = 75
  const dmg = computeMiningDamage({
    toolDamage: 42,
    flatBonus: 8,
    miningLevel: 10,
    percentBonuses: [0.15, 0.1],
  });
  assert.equal(dmg, 75);

  // Resistance gate: D_mine <= R_wall => 0
  assert.equal(computeEffectiveDamage(45, 45), 0);
  assert.equal(computeEffectiveDamage(44, 45), 0);
  assert.equal(computeEffectiveDamage(60, 45), 15);

  // One-shot condition: D_mine >= H_wall + R_wall
  assert.equal(isOneShotWall(205, 160, 45), true);
  assert.equal(isOneShotWall(204, 160, 45), false);

  // Bare hand bypasses resistance for chip damage; obsidian always immune
  assert.equal(computeEffectiveDamage(4, 100, { isBareHand: true }), 4);
  assert.equal(computeEffectiveDamage(500, 9_999_999, { isBareHand: true, indestructible: true }), 0);
});

test('MiningSystem tracks wall HP, drops ore + block, awards XP >= 12, and regens after 5.0s', () => {
  const damageMap = new Map<string, ActiveWallDamage>();
  // Dirt wall (HP 45, Res 0) with Copper Ore vein
  const oreWallCell = packCell(GroundId.Dirt, WallId.Dirt, OverlayId.OreCopper);

  // Hit 1: 20 effective damage -> survives, grants +1 XP, damage stage > 0
  const hit1 = applyMiningHit(10, 2, oreWallCell, damageMap, 20, false, 10.0);
  assert.equal(hit1.hit, true);
  assert.equal(hit1.destroyed, false);
  assert.equal(hit1.remainingHp, 25);
  assert.equal(hit1.xpGained, 1);

  // 4.9s later: still damaged
  assert.equal(tickWallRegeneration(damageMap, 14.9).length, 0);
  // 5.0s later: self-regenerates to full HP
  const healed = tickWallRegeneration(damageMap, 15.0);
  assert.equal(healed.length, 1);
  assert.equal(damageMap.size, 0);

  // Low chip damage (< 12) grants 0 XP
  const chip = applyMiningHit(10, 2, oreWallCell, damageMap, 8, true, 20.0);
  assert.equal(chip.xpGained, 0);

  // Finishing strike breaks wall and drops both dirt_block and copper_ore
  const breakHit = applyMiningHit(10, 2, chip.newCell, damageMap, 50, false, 20.5);
  assert.equal(breakHit.destroyed, true);
  assert.equal(getWallId(breakHit.newCell), WallId.None);
  assert.deepEqual(
    breakHit.drops.map((d) => d.itemId).sort(),
    ['copper_ore', 'dirt_block'],
  );
});

test('MiningSystem enforces dual block placement and water-preserving bridges', () => {
  // 1. Block on Void -> creates Ground
  const voidCell = packCell(GroundId.Void, WallId.None);
  const fillRes = tryPlaceItemAt(voidCell, 'dirt_block', false);
  assert.equal(fillRes.placed, true);
  assert.equal(fillRes.kind, 'ground');
  assert.equal(getGroundId(fillRes.newCell), GroundId.Dirt);
  assert.equal(getWallId(fillRes.newCell), WallId.None);

  // 2. Block on Ground -> creates Wall (blocked if player is on tile)
  const blockedRes = tryPlaceItemAt(fillRes.newCell, 'dirt_block', true);
  assert.equal(blockedRes.placed, false);

  const wallRes = tryPlaceItemAt(fillRes.newCell, 'dirt_block', false);
  assert.equal(wallRes.placed, true);
  assert.equal(wallRes.kind, 'wall');
  assert.equal(getWallId(wallRes.newCell), WallId.Dirt);

  // 3. Bridge on Water -> walkable bridge without erasing underlying Water!
  const waterCell = packCell(GroundId.Water, WallId.None);
  const bridgeRes = tryPlaceItemAt(waterCell, 'wood_bridge', false);
  assert.equal(bridgeRes.placed, true);
  assert.equal(bridgeRes.kind, 'bridge');
  assert.equal(getGroundId(bridgeRes.newCell), GroundId.Water);
  assert.equal(getOverlayId(bridgeRes.newCell), OverlayId.WoodBridge);
  assert.equal(isTileWalkable(bridgeRes.newCell), true);
});

test('LightingSolver occludes light behind solid walls with zero bleed-through', () => {
  // Solid vertical wall barrier along x = 2
  const isOpaque = (tx: number, _ty: number) => tx === 2;

  assert.equal(isRayOccluded(0.5, 0.5, 1.5, 0.5, isOpaque), false);
  assert.equal(isRayOccluded(0.5, 0.5, 4.5, 0.5, isOpaque), true);

  const lm = solveDynamicLightMap(
    0,
    0,
    16,
    [0.05, 0.05, 0.05],
    [{ x: 0.5, y: 0.5, radius: 10, intensity: 1.4, color: [1.0, 0.8, 0.4] }],
    isOpaque,
  );

  const sampleR = (tx: number, ty: number) => {
    const gx = tx - lm.originX;
    const gy = ty - lm.originY;
    return lm.data[(gy * lm.size + gx) * 4];
  };

  // Open tile beside light is brightly lit
  assert.ok(sampleR(1, 0) > 150, `Expected lit tile > 150, got ${sampleR(1, 0)}`);
  // Tile behind wall x=2 at x=4 receives only ambient (~13)
  assert.ok(sampleR(4, 0) <= 20, `Expected occluded tile <= 20, got ${sampleR(4, 0)}`);
});
