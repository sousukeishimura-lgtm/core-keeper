import assert from 'node:assert/strict';
import test from 'node:test';
import { createEmptyLoadout, createStarterHotbar, createStarterInventory } from '../data/registry';
import { SaveManager } from '../storage/SaveManager';
import { PlayerState } from '../types/entity';
import { ChestEntity } from '../types/item';
import { CHUNK_TILE_COUNT, GroundId, OverlayId, WallId, packCell } from '../types/world';
import { AutomationSystem, getDrillHourlyRate } from './AutomationSystem';
import { computePlayerStats, createChestEntity, createInventorySlot } from './InventorySystem';
import { isRayOccluded } from './LightingSolver';
import { applyMiningHit, tryPlaceItemAt } from './MiningSystem';
import { MobSpawnSystem } from './MobSpawnSystem';
import { createInitialSkillsState } from './SurvivalSystem';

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

test('[Phase2 H-1] Sealed GreatBarrier resists bare hands and powered drills until unlocked', () => {
  const cell = packCell(GroundId.Stone, WallId.GreatBarrier, OverlayId.None);
  const dmg = new Map();
  const bare = applyMiningHit(460, 0, cell, dmg, 15, true, 1, false);
  assert.equal(bare.effectiveDamage, 0);
  assert.equal(bare.destroyed, false);

  const auto = new AutomationSystem();
  auto.addDevice(458, 0, 'generator', 0);
  auto.addDevice(459, 0, 'drill', 1);
  let broken = 0;
  auto.tick(20, {
    droppedItems: [],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: (tx, ty) => (tx === 460 && ty === 0 ? WallId.GreatBarrier : WallId.None),
    breakWallAt: () => {
      broken++;
    },
    greatBarrierUnlocked: false,
  });
  assert.equal(broken, 0);
});

test('[Phase2 H-2] Unpowered drills do not occupy boulder drill slots or dilute rate, and arm rolls back on failed chest delivery', () => {
  const auto = new AutomationSystem();
  auto.addBoulder(10, 10, 'copper_ore');

  // Surround boulder with 3 unpowered drills first, then 1 powered drill
  auto.addDevice(9, 10, 'drill', 1); // unpowered
  auto.addDevice(11, 10, 'drill', 3); // unpowered
  auto.addDevice(10, 9, 'drill', 2); // unpowered
  auto.addDevice(10, 11, 'drill', 0); // powered via generator below
  auto.addDevice(10, 12, 'generator', 0);

  const hud = auto.getHudSummary();
  const bHud = hud.boulders.find((b) => b.tx === 10 && b.ty === 10)!;
  assert.equal(bHud.attachedDrills, 4);
  assert.equal(bHud.poweredDrills, 1);
  // Rate must reflect 1 powered drill, NOT 4 attached drills
  const expectedSingleRate = Math.round(getDrillHourlyRate(1) * 1 * 10) / 10;
  assert.equal(bHud.ratePerHour, expectedSingleRate);

  // Robot arm Source 4 rollback when target chest rejects delivery
  const armAuto = new AutomationSystem();
  armAuto.addDevice(0, 1, 'generator', 0);
  armAuto.addDevice(0, 0, 'robot_arm', 1); // rear=(-1,0), dest=(1,0)

  const srcChest: ChestEntity = createChestEntity(-1, 0);
  srcChest.slots[0] = createInventorySlot('copper_ore', 3);

  const dstChest: ChestEntity = createChestEntity(1, 0);
  // Fill every slot of dstChest with full stacks except one reinforced/non-stackable slot
  for (let i = 0; i < dstChest.slots.length; i++) {
    dstChest.slots[i] = createInventorySlot('wood_plank', 999);
  }
  // Place a durability-bearing item at slot 0 to verify canAcceptAtDest rejects stacking onto it
  dstChest.slots[0] = createInventorySlot('iron_sword', 1);

  const chests = new Map<string, ChestEntity>([
    [srcChest.id, srcChest],
    [dstChest.id, dstChest],
  ]);

  let insertRollbackCount = 0;
  // Also simulate a dest chest that has an empty slot during canAcceptAtDest, but insertIntoChest returns leftover=1
  dstChest.slots[1] = null;
  armAuto.tick(5, {
    droppedItems: [],
    chests,
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: (chest, itemId, count) => {
      if (chest === dstChest) {
        return count; // simulate destination failure
      }
      // Rollback into srcChest
      insertRollbackCount += count;
      if (chest.slots[0] && chest.slots[0].itemId === itemId) {
        chest.slots[0].count += count;
      }
      return 0;
    },
    extractFromChest: (chest, itemId) => {
      const slot = chest.slots.find((s) => s && s.itemId === itemId && s.count > 0);
      if (!slot) return null;
      slot.count -= 1;
      return itemId;
    },
  });

  assert.ok(insertRollbackCount > 0, 'Failed destination delivery must roll back to source chest');
  assert.equal(srcChest.slots[0]?.count, 3, 'Source chest item count must be preserved on delivery failure');
});

test('[Phase2 H-3] Broken weapon fallback, arcane_staff magic-only scaling, and Math.max blockReduction', () => {
  const player = makePlayer();
  const broken = createInventorySlot('iron_sword', 1);
  broken.durability = 0;
  player.hotbar[0] = broken;
  assert.equal(computePlayerStats(player).weaponDamage, 6);

  player.hotbar[0] = createInventorySlot('arcane_staff', 1);
  player.skills.ranged.level = 80;
  const rangedOnlyDmg = computePlayerStats(player).weaponDamage;
  player.skills.ranged.level = 0;
  const baseMagicDmg = computePlayerStats(player).weaponDamage;
  assert.equal(rangedOnlyDmg, baseMagicDmg);

  player.skills.magic.level = 30;
  assert.ok(computePlayerStats(player).weaponDamage > baseMagicDmg);

  // Two shields do not additively exceed single shield max + blockBonusPct
  player.loadouts[0].offhand = createInventorySlot('wooden_shield', 1);
  player.loadouts[0].ring1 = createInventorySlot('wooden_shield', 1);
  const stats = computePlayerStats(player);
  assert.ok(Math.abs(stats.blockReduction - 0.55) < 1e-6);
});

test('[Phase2 H-5] WoodBridge places over Void/Water while FishTrap rejects Void', () => {
  const voidCell = packCell(GroundId.Void, WallId.None, OverlayId.None);
  const waterCell = packCell(GroundId.Water, WallId.None, OverlayId.None);

  assert.equal(tryPlaceItemAt(voidCell, 'wood_bridge', false).placed, true);
  assert.equal(tryPlaceItemAt(waterCell, 'wood_bridge', false).placed, true);
  assert.equal(tryPlaceItemAt(voidCell, 'fish_trap', false).placed, false);
  assert.equal(tryPlaceItemAt(waterCell, 'fish_trap', false).placed, true);
});

test('[Phase2 H-8] SaveManager returns false cleanly when IndexedDB is unavailable', async () => {
  const mgr = new SaveManager();
  assert.equal(await mgr.saveChunkFallback('default', 0, 0, new Uint32Array(CHUNK_TILE_COUNT)), false);
});

test('[Phase2 H-9] MobSpawnSystem spawns in fossil_passage/void_reach up to 208 tiles and evicts expired cells', () => {
  assert.ok(MobSpawnSystem.pickEnemyForBiome('fossil_passage'));
  assert.ok(MobSpawnSystem.pickEnemyForBiome('void_reach'));

  const spawner = new MobSpawnSystem();
  const spawns = spawner.evaluateSpawns({
    playerX: 0,
    playerY: 0,
    simTimeSec: 5,
    activeRegularMobCount: 0,
    maxRegularMobs: 2,
    getBiomeId: () => 'fossil_passage',
    isWalkable: (tx, ty) => Math.hypot(tx, ty) >= 140 && Math.hypot(tx, ty) <= 200,
    rng: () => 0.4,
  });
  assert.equal(spawns.length, 2);
  spawner.evaluateSpawns({
    playerX: 0,
    playerY: 0,
    simTimeSec: 1300,
    activeRegularMobCount: 10,
    maxRegularMobs: 10,
    getBiomeId: () => 'fossil_passage',
    isWalkable: () => false,
  });
  assert.equal(spawner.getTrackedCellCount(), 0);
});

test('[Phase2 H-10] LightingSolver supercover DDA blocks diagonal corner light leak', () => {
  const cornerWalls = (tx: number, ty: number) => (tx === 1 && ty === 0) || (tx === 0 && ty === 1);
  assert.equal(isRayOccluded(0.5, 0.5, 1.5, 1.5, cornerWalls), true);
  assert.equal(isRayOccluded(0.5, 0.5, 1.5, 0.5, cornerWalls), false);
});
