import assert from 'node:assert/strict';
import test from 'node:test';
import { AutomationSystem, AutomationTickContext } from './AutomationSystem';
import { solveDynamicLightMap } from './LightingSolver';
import { computePinchZoom } from './TouchControlMath';
import { generateChunkCells, getBiomeAt } from './WorldGenerator';
import { DroppedItem } from '../types/entity';
import { ChestEntity } from '../types/item';
import { WorldConfig } from '../types/world';

function createTestWorldConfig(seed: number): WorldConfig {
  return {
    seed,
    biomeChaos: 1.0,
    oreDensity: 1.0,
    cavernDensity: 1.0,
  };
}

function createPerfTestContext(): AutomationTickContext {
  let nextDropId = 1;
  const droppedItems: DroppedItem[] = [];
  const chests = new Map<string, ChestEntity>();
  return {
    droppedItems,
    chests,
    actors: [],
    spawnDrop(itemId, count, x, y) {
      const existing = droppedItems.find(
        (d) =>
          d.itemId === itemId &&
          Math.floor(d.x) === Math.floor(x) &&
          Math.floor(d.y) === Math.floor(y),
      );
      if (existing) {
        existing.count += count;
        return;
      }
      droppedItems.push({ id: nextDropId++, itemId, count, x, y, vx: 0, vy: 0, age: 0 });
    },
    insertIntoChest(chest, itemId, count) {
      let rem = count;
      for (const slot of chest.slots) {
        if (slot && slot.itemId === itemId && slot.count < 999) {
          const add = Math.min(rem, 999 - slot.count);
          slot.count += add;
          rem -= add;
          if (rem <= 0) return 0;
        }
      }
      for (let i = 0; i < chest.slots.length; i++) {
        if (!chest.slots[i]) {
          chest.slots[i] = { itemId, count: rem };
          return 0;
        }
      }
      return rem;
    },
    extractFromChest(chest, filterItemId) {
      for (let i = 0; i < chest.slots.length; i++) {
        const s = chest.slots[i];
        if (!s || s.count <= 0) continue;
        if (filterItemId && s.itemId !== filterItemId) continue;
        const id = s.itemId;
        s.count--;
        if (s.count <= 0) chest.slots[i] = null;
        return id;
      }
      return null;
    },
  };
}

// =========================================================================
// [Perf 1] computePinchZoom exact ratio & min/max clamping
// =========================================================================
test('Perf-1: computePinchZoom scales zoom proportionally to pinch distance and clamps cleanly', () => {
  assert.equal(computePinchZoom(100, 150, 2.0, 0.25, 12), 3.0);
  assert.equal(computePinchZoom(150, 75, 2.0, 0.25, 12), 1.0);
  assert.equal(computePinchZoom(100, 1000, 5.0, 0.25, 12), 12);
  assert.equal(computePinchZoom(1000, 10, 0.5, 0.25, 12), 0.25);
  assert.equal(computePinchZoom(0, 100, 2.5, 0.25, 12), 2.5);
});

// =========================================================================
// [Perf 2] WorldGenerator LUT determinism & radial biome boundaries
// =========================================================================
test('Perf-2: WorldGenerator boundaryWaveLut is deterministic and preserves biome rings', () => {
  const cfgNoWave: WorldConfig = {
    seed: 20260417,
    biomeChaos: 0,
    oreDensity: 1.0,
    cavernDensity: 1.0,
  };
  const cfgA = createTestWorldConfig(20260417);
  const cfgB = createTestWorldConfig(20260417);

  // Exact radial rings match biomes.json when wave chaos = 0
  assert.equal(getBiomeAt(0, 0, cfgNoWave).id, 'primordial_dirt');
  assert.equal(getBiomeAt(145, 0, cfgNoWave).id, 'inner_chasm');
  assert.equal(getBiomeAt(460, 0, cfgNoWave).id, 'great_barrier');
  assert.equal(getBiomeAt(1100, 0, cfgNoWave).id, 'starlight_frontier');
  assert.equal(getBiomeAt(1260, 0, cfgNoWave).id, 'fossil_passage');
  assert.equal(getBiomeAt(1400, 0, cfgNoWave).id, 'void_reach');

  // Identical biome sampling across independent configs with same seed
  const sampleCoords: [number, number][] = [
    [130, 45],
    [220, -180],
    [-310, 190],
    [620, 410],
    [-680, -320],
    [1015, -240],
    [1340, 200],
  ];
  for (const [tx, ty] of sampleCoords) {
    assert.equal(getBiomeAt(tx, ty, cfgA).id, getBiomeAt(tx, ty, cfgB).id);
  }

  // Deterministic chunk generation byte-for-byte
  const cellsA = generateChunkCells(0, 0, cfgA);
  const cellsB = generateChunkCells(0, 0, cfgB);
  assert.deepEqual(cellsA, cellsB);
});

// =========================================================================
// [Perf 3] LightingSolver wall occlusion, bright center, and radius cutoff
// =========================================================================
test('Perf-3: solveDynamicLightMap lights source tile, occludes behind wall, and cuts off outside radius', () => {
  const size = 25;
  const ambient: [number, number, number] = [0.1, 0.1, 0.1];
  const lights = [
    {
      x: 10.5,
      y: 10.5,
      radius: 7,
      color: [1.0, 0.9, 0.7] as [number, number, number],
      intensity: 1.0,
    },
  ];
  // Vertical solid wall at x = 12, y = 7..13 blocking rays to the east
  const isOpaque = (tx: number, ty: number) => tx === 12 && ty >= 7 && ty <= 13;

  const result = solveDynamicLightMap(10, 10, size, ambient, lights, isOpaque);
  const sampleR = (tx: number, ty: number) => {
    const gx = tx - result.originX;
    const gy = ty - result.originY;
    return result.data[(gy * result.size + gx) * 4];
  };

  const rCenter = sampleR(10, 10);
  const rOpenWest = sampleR(8, 10);
  const rBehindWall = sampleR(14, 10);
  const rOutsideRadius = sampleR(10, 20);

  assert.ok(rCenter > 170, `Light center should be bright, got R=${rCenter}`);
  assert.ok(rOpenWest > rBehindWall + 40, `Open tile (${rOpenWest}) should be much brighter than occluded tile (${rBehindWall})`);
  assert.equal(rBehindWall, rOutsideRadius, 'Fully occluded tile should remain at ambient light level');
});

// =========================================================================
// [Perf 4] AutomationSystem.settleElapsedTime(3600) speed & exact production
// =========================================================================
test('Perf-4: AutomationSystem.settleElapsedTime(3600) finishes under 100ms with exact 27 ores processed', () => {
  const sys = new AutomationSystem();
  const ctx = createPerfTestContext();

  // Boulder(0,0) -> Drill(1,0) -> Conveyor(2,0) -> Gap(3,0) -> Arm(4,0) -> Furnace(5,0) -> Arm(6,0) -> Chest(7,0)
  sys.addBoulder(0, 0, 'copper_ore');
  sys.addDevice(1, 0, 'drill', 3);
  sys.addDevice(2, 0, 'conveyor', 1);
  sys.addDevice(4, 0, 'robot_arm', 1);
  sys.registerFurnace(5, 0);
  sys.addDevice(6, 0, 'robot_arm', 1);

  const chest: ChestEntity = {
    id: 'c_perf',
    tx: 7,
    ty: 0,
    label: 'Perf Chest',
    slots: Array.from({ length: 18 }, () => null),
  };
  ctx.chests.set(chest.id, chest);

  sys.addDevice(4, -1, 'generator');
  for (let x = 1; x <= 6; x++) {
    if (x !== 4) sys.addDevice(x, -1, 'wire');
  }
  sys.evaluatePowerNetwork();

  const t0 = performance.now();
  sys.settleElapsedTime(3600, ctx);
  const elapsedMs = performance.now() - t0;

  assert.ok(elapsedMs < 100, `Expected settleElapsedTime(3600) < 100ms, took ${elapsedMs.toFixed(2)}ms`);
  assert.equal(sys.getBoulder(0, 0)?.remaining, 1773, '1 drill should mine exactly 27 ores in 1 hour');

  const ingotSlot = chest.slots.find((s) => s?.itemId === 'copper_ingot');
  assert.ok(ingotSlot, 'Smelted copper_ingot should arrive in destination chest');
  assert.ok(
    ingotSlot.count >= 25 && ingotSlot.count <= 27,
    `Expected 25..27 ingots in chest, got ${ingotSlot.count}`,
  );
});
