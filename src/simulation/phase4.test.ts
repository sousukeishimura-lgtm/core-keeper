import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AutomationSystem,
  AutomationTickContext,
  getDrillHourlyRate,
  getLampLightFactor,
} from './AutomationSystem';
import { DroppedItem } from '../types/entity';
import { ChestEntity } from '../types/item';
import { WallId } from '../types/world';

function createTestContext(overrides?: Partial<AutomationTickContext>): AutomationTickContext {
  let nextDropId = 1;
  const droppedItems: DroppedItem[] = [];
  const chests = new Map<string, ChestEntity>();
  return {
    droppedItems,
    chests,
    actors: [],
    spawnDrop(itemId, count, x, y) {
      const existing = droppedItems.find(
        (d) => d.itemId === itemId && Math.floor(d.x) === Math.floor(x) && Math.floor(d.y) === Math.floor(y),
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
    ...overrides,
  };
}

test('Generator BFS power propagation: S0=23 (18 full + 5 weak decay) and lamp dimming', () => {
  const sys = new AutomationSystem();
  sys.addDevice(0, 0, 'generator');
  for (let x = 1; x <= 25; x++) {
    sys.addDevice(x, 0, 'wire');
  }
  assert.equal(sys.getDevice(0, 0)?.power, 23);
  assert.equal(sys.getDevice(1, 0)?.power, 22);
  assert.equal(sys.getDevice(17, 0)?.power, 6);
  assert.equal(getLampLightFactor(sys.getDevice(17, 0)!.power), 1.0);
  // Weak signal zone: 5..1 at distances 18..22
  assert.equal(sys.getDevice(18, 0)?.power, 5);
  assert.ok(getLampLightFactor(5) < 1.0 && getLampLightFactor(5) > 0);
  assert.equal(sys.getDevice(22, 0)?.power, 1);
  assert.ok(getLampLightFactor(1) > 0 && getLampLightFactor(1) < getLampLightFactor(5));
  // Exhausted at distance 23
  assert.equal(sys.getDevice(23, 0)?.power, 0);
  assert.equal(getLampLightFactor(0), 0);
});

test('Lever (S0=11), Pressure Plate, Kinetic Dynamo 1.0s pulse, and Electric Door gating', () => {
  const sys = new AutomationSystem();
  const ctx = createTestContext();

  // Lever OFF -> ON -> OFF
  sys.addDevice(0, 0, 'lever');
  for (let x = 1; x <= 12; x++) sys.addDevice(x, 0, 'wire');
  sys.addDevice(10, 0, 'electric_door');
  assert.equal(sys.getDevice(0, 0)?.power, 0);
  assert.equal(sys.isDoorBlocking(10, 0), true);

  sys.toggleLever(0, 0);
  assert.equal(sys.getDevice(0, 0)?.power, 11);
  assert.equal(sys.getDevice(10, 0)?.power, 1); // still opens electric door on weak signal >= 1
  assert.equal(sys.isDoorBlocking(10, 0), false);
  assert.equal(sys.getDevice(11, 0)?.power, 0);

  // Pressure plate activates when actor stands on it
  sys.addDevice(0, 5, 'pressure_plate');
  sys.addDevice(1, 5, 'wire');
  ctx.actors = [{ x: 0.4, y: 5.6 }];
  sys.tick(0.05, ctx);
  assert.equal(sys.getDevice(0, 5)?.power, 11);
  assert.equal(sys.getDevice(1, 5)?.power, 10);
  ctx.actors = [];
  sys.tick(0.05, ctx);
  assert.equal(sys.getDevice(0, 5)?.power, 0);

  // Kinetic dynamo emits 1.0s pulse (strength 15)
  sys.addDevice(0, 8, 'kinetic_dynamo');
  sys.addDevice(1, 8, 'wire');
  sys.triggerKineticDynamo(0, 8);
  assert.equal(sys.getDevice(0, 8)?.power, 15);
  assert.equal(sys.getDevice(1, 8)?.power, 14);
  sys.tick(0.6, ctx);
  assert.equal(sys.getDevice(0, 8)?.power, 15);
  sys.tick(0.5, ctx);
  assert.equal(sys.getDevice(0, 8)?.power, 0);
});

test('Logic Circuit exact-2 rule, signal-amplifying repeater relay, Cross Circuit isolation & Delay Circuit', () => {
  const sys = new AutomationSystem();
  const ctx = createTestContext();

  // Logic circuit at (5,5) facing East (dir=1); inputs are N(5,4), S(5,6), W(4,5); output E(6,5)
  sys.addDevice(5, 5, 'logic_circuit', 1);
  sys.addDevice(6, 5, 'wire');

  // 0 inputs -> 0
  assert.equal(sys.getDevice(6, 5)?.power, 0);

  // 1 input (Generator directly north, strength 23) -> 0
  sys.addDevice(5, 4, 'generator');
  assert.equal(sys.getDevice(6, 5)?.power, 0);

  // 2 inputs: Generator (23) on North + weak signal (strength 2) on West -> Amplified repeater output = 23 - 1 = 22!
  sys.addDevice(4, 5, 'wire');
  for (let x = -5; x <= 3; x++) sys.addDevice(x, 5, 'wire');
  sys.addDevice(-5, 5, 'lever');
  sys.toggleLever(-5, 5); // lever=11 at x=-5 -> at x=4 (dist 9), strength = 2!
  assert.equal(sys.getDevice(4, 5)?.power, 2);
  assert.equal(sys.getDevice(5, 5)?.power, 22);
  assert.equal(sys.getDevice(6, 5)?.power, 22);

  // 3 inputs (add Lever ON at South) -> exact-2 violated -> output drops to 0!
  sys.addDevice(5, 6, 'lever');
  sys.toggleLever(5, 6);
  assert.equal(sys.getDevice(5, 5)?.power, 0);
  assert.equal(sys.getDevice(6, 5)?.power, 0);

  // Cross Circuit isolation: EW powered, NS unpowered
  sys.addDevice(20, 20, 'cross_circuit');
  sys.addDevice(19, 20, 'generator');
  sys.addDevice(21, 20, 'wire');
  sys.addDevice(20, 19, 'wire');
  sys.addDevice(20, 21, 'wire');
  assert.equal(sys.getDevice(21, 20)?.power, 21);
  assert.equal(sys.getDevice(20, 19)?.power, 0);
  assert.equal(sys.getDevice(20, 21)?.power, 0);

  // Delay Circuit (1.0s): rear W(29,20) -> delay(30,20, dir=1) -> E(31,20)
  sys.addDevice(29, 20, 'lever');
  sys.addDevice(30, 20, 'delay_circuit', 1);
  sys.addDevice(31, 20, 'wire');
  sys.toggleLever(29, 20);
  sys.tick(0.5, ctx);
  assert.equal(sys.getDevice(31, 20)?.power, 0);
  sys.tick(0.6, ctx);
  assert.equal(sys.getDevice(31, 20)?.power, 10);
});

test('Ore Boulder 1800 reserve, Drill exact diminishing returns (27/h -> 21.85/h at max 4 drills, 87.4/h) & wall resistance bypass', () => {
  assert.equal(getDrillHourlyRate(1), 27);
  assert.equal(getDrillHourlyRate(4), 21.85);
  assert.equal(Math.round(getDrillHourlyRate(4) * 4 * 10) / 10, 87.4);
  assert.equal(getDrillHourlyRate(8), getDrillHourlyRate(4));

  // Verify wall resistance bypass except Obsidian
  const sys = new AutomationSystem();
  let wallAtTarget: WallId = WallId.Crystal; // very high mining resistance
  let brokenCount = 0;
  const ctx = createTestContext({
    getWallAt: (tx, ty) => (tx === 1 && ty === 0 ? wallAtTarget : WallId.None),
    breakWallAt: () => {
      brokenCount++;
      wallAtTarget = WallId.None;
    },
  });
  sys.addDevice(-1, 0, 'generator');
  sys.addDevice(0, 0, 'drill', 1); // facing East toward (1,0)
  sys.settleElapsedTime(10, ctx);
  assert.equal(brokenCount, 1);

  // Obsidian is indestructible even by powered drill
  wallAtTarget = WallId.Obsidian;
  sys.settleElapsedTime(30, ctx);
  assert.equal(brokenCount, 1);
});

test('Robot Arm strict 1-tile gap rule & Fish Trap filter extraction', () => {
  const sys = new AutomationSystem();
  const ctx = createTestContext();

  // Generator powers arm at (5,0) facing East (pickup=(4,0), dropoff=(6,0))
  sys.addDevice(5, -1, 'generator');
  const arm = sys.addDevice(5, 0, 'robot_arm', 1);

  // Put item directly ON TOP of the Robot Arm tile (5, 0) -> MUST NOT be picked up!
  ctx.spawnDrop('copper_ore', 1, 5.5, 0.5);
  sys.tick(2.0, ctx);
  assert.equal(ctx.droppedItems.length, 1);
  assert.equal(Math.floor(ctx.droppedItems[0].x), 5);

  // Now put item at proper 1-tile gap pickup tile (4, 0) -> MUST be transferred to (6, 0)!
  ctx.spawnDrop('copper_ore', 1, 4.5, 0.5);
  sys.tick(1.5, ctx);
  const droppedAtDest = ctx.droppedItems.find((d) => Math.floor(d.x) === 6 && Math.floor(d.y) === 0);
  assert.ok(droppedAtDest);
  assert.equal(droppedAtDest.itemId, 'copper_ore');

  // Filter extraction from Fish Trap: only extract amber_larva, leave cave_fish behind
  const trap = sys.addDevice(4, 0, 'fish_trap');
  trap.trapStorage = { cave_fish: 3, amber_larva: 2 };
  arm.filterItemId = 'amber_larva';
  const chest: ChestEntity = {
    id: 'c_filter',
    tx: 6,
    ty: 0,
    label: 'Filter Chest',
    slots: Array.from({ length: 18 }, () => null),
  };
  ctx.chests.set(chest.id, chest);

  sys.settleElapsedTime(5.0, ctx);
  assert.equal(trap.trapStorage.cave_fish, 3);
  assert.equal(trap.trapStorage.amber_larva ?? 0, 0);
  const larvaSlot = chest.slots.find((s) => s?.itemId === 'amber_larva');
  assert.equal(larvaSlot?.count, 2);
});

test('End-to-end automated pipeline & 1-hour offscreen bulk settlement (Boulder -> Drill -> Conveyor -> Arm -> Furnace -> Arm -> Chest)', () => {
  const sys = new AutomationSystem();
  const ctx = createTestContext();

  // Layout along y = 0:
  // (0,0) Copper Ore Boulder (1800)
  // (1,0) Drill facing West (dir=3) -> ejects ore behind it at (2,0)
  // (2,0) Conveyor facing East (dir=1) -> moves ore to (3,0)
  // (3,0) Empty pickup floor (strict 1-tile gap!)
  // (4,0) Robot Arm 1 facing East (dir=1) -> picks from (3,0), inserts into Furnace at (5,0)
  // (5,0) Auto-Furnace -> smelts copper_ore -> copper_ingot
  // (6,0) Robot Arm 2 facing East (dir=1) -> extracts ingot from Furnace (5,0), inserts into Chest at (7,0)
  // (7,0) Wooden Chest
  // Power row along y = -1: Generator at (4,-1) + wires to (1,-1)..(6,-1)
  sys.addBoulder(0, 0, 'copper_ore');
  sys.addDevice(1, 0, 'drill', 3);
  sys.addDevice(2, 0, 'conveyor', 1);
  sys.addDevice(4, 0, 'robot_arm', 1);
  sys.registerFurnace(5, 0);
  sys.addDevice(6, 0, 'robot_arm', 1);

  const chest: ChestEntity = {
    id: 'c_factory',
    tx: 7,
    ty: 0,
    label: '工場出荷チェスト',
    slots: Array.from({ length: 18 }, () => null),
  };
  ctx.chests.set(chest.id, chest);

  sys.addDevice(4, -1, 'generator');
  for (let x = 1; x <= 6; x++) {
    if (x !== 4) sys.addDevice(x, -1, 'wire');
  }
  sys.evaluatePowerNetwork();

  assert.ok((sys.getDevice(1, 0)?.power ?? 0) > 0);
  assert.ok((sys.getDevice(4, 0)?.power ?? 0) > 0);
  assert.ok((sys.getDevice(6, 0)?.power ?? 0) > 0);

  // Settle 1 full hour (3,600 seconds) while player is completely offscreen
  sys.settleElapsedTime(3600, ctx);

  // 1 drill mines exactly 27 ores/hour from 1,800 -> 1,773 remaining
  assert.equal(sys.getBoulder(0, 0)?.remaining, 1773);

  // Smelted copper_ingot should be inside the destination chest!
  const ingotSlot = chest.slots.find((s) => s?.itemId === 'copper_ingot');
  assert.ok(ingotSlot, 'Expected copper_ingot in destination chest');
  assert.ok(ingotSlot.count >= 25 && ingotSlot.count <= 27, `Expected 25..27 ingots, got ${ingotSlot.count}`);
});
