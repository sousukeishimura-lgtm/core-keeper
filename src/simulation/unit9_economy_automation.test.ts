import assert from 'node:assert/strict';
import test from 'node:test';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import {
  RECIPE_DEFS,
  createEmptyLoadout,
  getItemDef,
} from '../data/registry';
import { CombatController, CombatHostBridge } from '../engine/CombatController';
import { DroppedItem, PlayerState } from '../types/entity';
import { ChestEntity, CookedDishData } from '../types/item';
import {
  ActiveWallDamage,
  GroundId,
  OverlayId,
  WallId,
  getDamageStage,
  getOverlayId,
  getWallId,
  isCellExplored,
  isCellPlayerPlaced,
  packCell,
  setCellExplored,
} from '../types/world';
import {
  AutomationSystem,
  AutomationTickContext,
  extractPlainItemFromChest,
  hasItemMetadata,
} from './AutomationSystem';
import {
  addItemToSlots,
  countAvailableMaterials,
  craftRecipe,
  createChestEntity,
  createInventorySlot,
} from './InventorySystem';
import {
  PLACED_FACILITY_OVERLAY_MAX_HP,
  applyMiningHit,
  getOverlayMaxHp,
  getRecipeCraftingXp,
  isBridgeBlockedByPlayers,
  isNaturalGlowMushroomHarvest,
  tryPlaceItemAt,
} from './MiningSystem';
import { createInitialSkillsState } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';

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
    hotbar: Array.from({ length: 10 }, () => null),
    inventory: Array.from({ length: 30 }, () => null),
    swingTimer: 0,
    swingDuration: 0.22,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

test('[P3-01] wood_plank -> wood_wall -> place -> mine -> recycle never duplicates planks or grants crafting XP', () => {
  const player = createTestPlayer();
  player.hotbar[0] = createInventorySlot('wood_plank', 2);

  const rWall = RECIPE_DEFS.get('hand_wood_wall') as
    | (typeof RECIPE_DEFS extends Map<string, infer V> ? V & { noCraftingXp?: boolean } : never)
    | undefined;
  const rWallBlock = RECIPE_DEFS.get('hand_wood_wall_block') as
    | (typeof RECIPE_DEFS extends Map<string, infer V> ? V & { noCraftingXp?: boolean } : never)
    | undefined;
  const rRecycle = RECIPE_DEFS.get('hand_wood_plank_from_wall') as
    | (typeof RECIPE_DEFS extends Map<string, infer V> ? V & { noCraftingXp?: boolean } : never)
    | undefined;

  assert.ok(rWall && rWallBlock && rRecycle);
  assert.equal(getRecipeCraftingXp(rWall, 1), 0);
  assert.equal(getRecipeCraftingXp(rWall, 10), 0);
  assert.equal(getRecipeCraftingXp(rWallBlock, 1), 0);
  assert.equal(getRecipeCraftingXp(rRecycle, 1), 0);
  assert.equal(getRecipeCraftingXp(rRecycle, 10), 0);

  // Normal recipe still grants crafting XP
  const rTorch = RECIPE_DEFS.get('hand_torch');
  assert.equal(getRecipeCraftingXp(rTorch, 1), 3);

  // Craft 2 wood_plank -> 4 wood_wall
  assert.equal(craftRecipe(rWall, player, []).ok, true);
  let counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.equal(counts.get('wood_plank') ?? 0, 0);
  assert.equal(counts.get('wood_wall') ?? 0, 4);

  // Place all 4 wood_walls and mine them back
  const damageMap = new Map<string, ActiveWallDamage>();
  const recovered: { itemId: string; count: number }[] = [];
  for (let i = 0; i < 4; i++) {
    const floor = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
    const placed = tryPlaceItemAt(floor, 'wood_wall', false);
    assert.equal(placed.placed, true);
    assert.equal(getWallId(placed.newCell), WallId.Wood);
    const mined = applyMiningHit(10 + i, 5, placed.newCell, damageMap, 100, false, 1.0);
    assert.equal(mined.destroyed, true);
    recovered.push(...mined.drops);
  }

  // Must drop wood_wall x1 each (never wood_log)
  assert.equal(recovered.length, 4);
  assert.ok(recovered.every((d) => d.itemId === 'wood_wall' && d.count === 1));

  // Replace inventory wood_wall with mined drops and recycle back to wood_plank
  player.hotbar.fill(null);
  player.inventory.fill(null);
  for (const d of recovered) {
    addItemToSlots(player.hotbar, d.itemId, d.count);
  }
  assert.equal(craftRecipe(rRecycle, player, []).ok, true);
  counts = countAvailableMaterials(player.hotbar, player.inventory, []);
  assert.ok((counts.get('wood_plank') ?? 0) <= 2, 'Final wood_plank must not exceed starting 2');
  assert.equal(counts.get('wood_plank'), 2);
  assert.equal(counts.get('wood_log') ?? 0, 0);
});

test('[P3-02] player-placed glow_mushroom sets bit 29, suppresses farming bonus, and preserves bit 28 explored flag', () => {
  const naturalExplored = setCellExplored(
    packCell(GroundId.Dirt, WallId.None, OverlayId.GlowMushroom),
  );
  assert.equal(isCellExplored(naturalExplored), true);
  assert.equal(isCellPlayerPlaced(naturalExplored), false);
  assert.equal(isNaturalGlowMushroomHarvest(naturalExplored), true);

  // Place glow_mushroom on an explored floor tile
  const exploredFloor = setCellExplored(packCell(GroundId.Dirt, WallId.None, OverlayId.None));
  const placed = tryPlaceItemAt(exploredFloor, 'glow_mushroom', false);
  assert.equal(placed.placed, true);
  assert.equal(getOverlayId(placed.newCell), OverlayId.GlowMushroom);
  assert.equal(isCellExplored(placed.newCell), true, 'Explored bit (bit 28) must remain set');
  assert.equal(isCellPlayerPlaced(placed.newCell), true, 'Player-placed bit (bit 29) must be set');
  assert.equal(
    isNaturalGlowMushroomHarvest(placed.newCell),
    false,
    'Placed glow_mushroom must NOT qualify for natural farming XP or golden bonus drops',
  );

  // Destroying the placed mushroom returns only glow_mushroom x1 and clears bit 29 while preserving bit 28
  const dmg = new Map<string, ActiveWallDamage>();
  const hit = applyMiningHit(4, 4, placed.newCell, dmg, 4, true, 1.0);
  assert.equal(hit.destroyed, true);
  assert.deepEqual(hit.drops, [{ itemId: 'glow_mushroom', count: 1 }]);
  assert.equal(isCellExplored(hit.newCell), true);
  assert.equal(isCellPlayerPlaced(hit.newCell), false);
});

test('[P3-04] Robot Arm skips metadata ground drops and extracts only plain items from chests without touching durability/reinforced/cooked slots', () => {
  const sys = new AutomationSystem();
  sys.addDevice(5, -1, 'generator');
  sys.addDevice(5, 0, 'robot_arm', 1); // pickup=(4,0), dropoff=(6,0)

  const srcChest = createChestEntity(4, 0);
  const dstChest = createChestEntity(6, 0);
  const specialDish: CookedDishData = {
    pairKey: 'cave_berry+glow_mushroom',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    dishName: '特製シチュー',
    quality: 'epic',
    dualGoldenBonus: true,
    hungerRestore: 30,
    hpRestore: 20,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: { damagePct: 0.15, durationSec: 120 },
  };
  srcChest.slots[0] = { itemId: 'iron_sword', count: 1, durability: 10, maxDurability: 300 };
  srcChest.slots[1] = {
    itemId: 'iron_helm',
    count: 1,
    durability: 360,
    maxDurability: 180,
    reinforced: true,
  };
  srcChest.slots[2] = { itemId: 'cooked_meal', count: 1, cookedData: specialDish };
  srcChest.slots[3] = { itemId: 'copper_ore', count: 2 };

  const chests = new Map<string, ChestEntity>([
    [srcChest.id, srcChest],
    [dstChest.id, dstChest],
  ]);

  // Ground drop with durability metadata on pickup tile (4, 0) must be skipped
  const droppedItems: DroppedItem[] = [
    {
      id: 1,
      itemId: 'iron_sword',
      count: 1,
      x: 4.5,
      y: 0.5,
      vx: 0,
      vy: 0,
      age: 1,
      durability: 15,
      maxDurability: 300,
    },
  ];
  assert.equal(hasItemMetadata(droppedItems[0]), true);

  const ctx: AutomationTickContext = {
    droppedItems,
    chests,
    actors: [],
    spawnDrop: (itemId, count, x, y) => {
      droppedItems.push({ id: droppedItems.length + 10, itemId, count, x, y, vx: 0, vy: 0, age: 0 });
    },
    insertIntoChest: (chest, itemId, count) => addItemToSlots(chest.slots, itemId, count),
    extractFromChest: (chest, filterItemId) => extractPlainItemFromChest(chest, filterItemId),
  };

  sys.tick(5.0, ctx);

  // Broken sword on ground remains untouched
  assert.equal(droppedItems.length, 1);
  assert.equal(droppedItems[0].durability, 15);

  // All metadata slots in srcChest remain intact
  assert.equal(srcChest.slots[0]?.durability, 10);
  assert.equal(srcChest.slots[1]?.reinforced, true);
  assert.equal(srcChest.slots[2]?.cookedData?.dishName, '特製シチュー');
  // Plain copper_ore x2 was moved to dstChest
  assert.equal(srcChest.slots[3], null);
  assert.equal(dstChest.slots[0]?.itemId, 'copper_ore');
  assert.equal(dstChest.slots[0]?.count, 2);

  // Further extraction from metadata-only chest returns null
  assert.equal(extractPlainItemFromChest(srcChest, null), null);
});

test('[P3-12] bridge mining is rejected when any living player stands on the bridge (local helper & online WorldSimulation)', () => {
  const bridgeCell = packCell(GroundId.Water, WallId.None, OverlayId.WoodBridge);
  assert.equal(isBridgeBlockedByPlayers(bridgeCell, 4, 4, [{ x: 4.5, y: 4.5, hp: 100 }]), true);
  assert.equal(isBridgeBlockedByPlayers(bridgeCell, 4, 4, [{ x: 4.5, y: 4.5, hp: 0 }]), false);
  assert.equal(isBridgeBlockedByPlayers(bridgeCell, 5, 4, [{ x: 4.5, y: 4.5, hp: 100 }]), false);

  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9901);
  try {
    sim.setTile(2, 3, bridgeCell);
    sim.setTile(3, 3, bridgeCell);
    const p1 = repo.createPlayer('Miner', 1.5, 3.5);
    const p2 = repo.createPlayer('StandOnBridge', 2.5, 3.5);
    sim.attachPlayer(p1.player, p1.rawToken, () => {});
    sim.attachPlayer(p2.player, p2.rawToken, () => {});

    // Mining bridge at (2,3) where p2 stands must be rejected
    assert.equal(sim.handleMine(p1.player.playerId, 2, 3, 24, false, 10_000), false);
    assert.equal(getOverlayId(sim.getTile(2, 3)), OverlayId.WoodBridge);

    // Mining adjacent unoccupied bridge at (3,3) succeeds
    assert.equal(sim.handleMine(p1.player.playerId, 3, 3, 24, false, 11_000), true);
    assert.equal(getOverlayId(sim.getTile(3, 3)), OverlayId.None);
  } finally {
    repo.close();
  }
});

test('[P3-12] placed facility overlays resist bare-hand 1-shot (4 hits) and break in 1 copper pickaxe hit', () => {
  const facilities: OverlayId[] = [
    OverlayId.WoodenChest,
    OverlayId.Furnace,
    OverlayId.WorkbenchBasic,
    OverlayId.Generator,
    OverlayId.FeedingTrough,
  ];
  for (const ov of facilities) {
    assert.equal(getOverlayMaxHp(ov), PLACED_FACILITY_OVERLAY_MAX_HP);
    const cell = packCell(GroundId.Dirt, WallId.None, ov);
    const dmg = new Map<string, ActiveWallDamage>();

    // Bare hand (4 damage) must NOT break on hits 1..3
    let cur = cell;
    for (let h = 1; h <= 3; h++) {
      const res = applyMiningHit(10, 10, cur, dmg, 4, true, h * 0.5);
      assert.equal(res.hit, true);
      assert.equal(res.destroyed, false, `Facility ${ov} should survive bare-hand hit ${h}`);
      assert.ok(getDamageStage(res.newCell) > 0);
      cur = res.newCell;
    }
    // 4th bare-hand hit breaks it (4 * 4 = 16)
    const finalHit = applyMiningHit(10, 10, cur, dmg, 4, true, 2.0);
    assert.equal(finalHit.destroyed, true);
    assert.equal(getOverlayId(finalHit.newCell), OverlayId.None);

    // Copper pickaxe (24 damage) breaks in 1 hit
    const pickDmg = new Map<string, ActiveWallDamage>();
    const pickRes = applyMiningHit(11, 10, cell, pickDmg, 24, false, 1.0);
    assert.equal(pickRes.destroyed, true);
  }
});

test('[P4-04] CombatController bomb detonation destroys overlays, invokes onOverlayDestroyed for cleanup, and skips CorePedestal/occupied bridge', () => {
  const tiles = new Map<string, number>();
  const setTile = (tx: number, ty: number, cell: number) => tiles.set(`${tx},${ty}`, cell);
  const getTile = (tx: number, ty: number) =>
    tiles.get(`${tx},${ty}`) ?? packCell(GroundId.Dirt, WallId.None, OverlayId.None);

  // Set up chest at (5,5), generator at (6,5), CorePedestal at (4,5), and player-occupied bridge at (5,6)
  setTile(5, 5, packCell(GroundId.Dirt, WallId.None, OverlayId.WoodenChest));
  setTile(6, 5, packCell(GroundId.Dirt, WallId.None, OverlayId.Generator));
  setTile(4, 5, packCell(GroundId.Sanctuary, WallId.None, OverlayId.CorePedestal));
  setTile(5, 6, packCell(GroundId.Water, WallId.None, OverlayId.WoodBridge));

  const player = createTestPlayer();
  player.x = 5.5;
  player.y = 6.5; // Standing on bridge (5,6)

  const wallDamage = new Map<string, ActiveWallDamage>();
  const destroyedOverlays: Array<{ tx: number; ty: number; overlayId: OverlayId }> = [];
  const spawnedDrops: Omit<DroppedItem, 'id'>[] = [];
  const automation = new AutomationSystem();
  automation.addDevice(6, 5, 'generator');

  const chest = createChestEntity(5, 5);
  chest.slots[0] = { itemId: 'gold_ore', count: 5 };
  const chests = new Map<string, ChestEntity>([[chest.id, chest]]);

  const bridge: CombatHostBridge = {
    getPlayer: () => player,
    getPlayerStats: () => ({
      weaponDamage: 10,
      critChance: 0.05,
      armor: 0,
      maxHp: 100,
      miningFlatBonus: 0,
      miningPercentBonus: 0,
      moveSpeedMultiplier: 1,
      blockReduction: 0,
      hasShield: false,
      hpRegenPerSec: 0,
      wellFedThreshold: 75,
      hungerStrideBonus: 0,
      hungerDamagePct: 0,
    }),
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 10,
    getGreatBarrierUnlocked: () => false,
    getDefeatedBossIds: () => new Set(),
    getSocketedCoreIds: () => new Set(),
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => wallDamage,
    getTile,
    getLoadedTileFast: getTile,
    setTile,
    canEntityOccupy: () => true,
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    spawnDrop: (d) => spawnedDrops.push(d),
    grantSkillXp: () => {},
    onOverlayDestroyed: (tx, ty, overlayId) => {
      destroyedOverlays.push({ tx, ty, overlayId });
      if (overlayId === OverlayId.WoodenChest) {
        const cid = `chest_${tx}_${ty}`;
        const c = chests.get(cid);
        if (c) {
          for (const s of c.slots) {
            if (s) spawnedDrops.push({ itemId: s.itemId, count: s.count, x: tx + 0.5, y: ty + 0.5, vx: 0, vy: 0, age: 0 });
          }
          chests.delete(cid);
        }
      } else if (overlayId === OverlayId.Generator) {
        automation.removeDevice(tx, ty);
      }
    },
    onPlayerDeath: () => {},
    onStateMutated: () => {},
    markMinimapDirty: () => {},
    showToast: () => {},
    emitHud: () => {},
    flushPendingChunksSync: () => {},
    audio: {
      playBossRoar: () => {},
      playWallBreak: () => {},
      playSwordSwing: () => {},
      playPlaceBlock: () => {},
      playShieldBlock: () => {},
      playPlayerHurt: () => {},
      playEnemyHit: () => {},
      playCoreAwaken: () => {},
    },
    renderer: {
      spawnParticles: () => {},
      addCameraTrauma: () => {},
      spawnSlashArc: () => {},
    },
    rng: () => 0.5,
  };

  const combat = new CombatController(bridge);
  const bombDef = getItemDef('bomb_basic')!;
  combat.deployBomb(bombDef, 5.5, 5.5);
  combat.stepActiveBombs(2.0);

  // Chest & Generator were destroyed and cleaned up via onOverlayDestroyed
  assert.equal(getOverlayId(getTile(5, 5)), OverlayId.None);
  assert.equal(getOverlayId(getTile(6, 5)), OverlayId.None);
  assert.equal(chests.size, 0, 'Chest record must be removed');
  assert.equal(automation.devices.size, 0, 'Generator record must be removed');
  assert.ok(
    spawnedDrops.some((d) => d.itemId === 'gold_ore' && d.count === 5),
    'Chest contents must spill onto ground',
  );
  assert.ok(destroyedOverlays.some((e) => e.tx === 5 && e.ty === 5 && e.overlayId === OverlayId.WoodenChest));
  assert.ok(destroyedOverlays.some((e) => e.tx === 6 && e.ty === 5 && e.overlayId === OverlayId.Generator));

  // CorePedestal and player-occupied bridge remain untouched
  assert.equal(getOverlayId(getTile(4, 5)), OverlayId.CorePedestal);
  assert.equal(getOverlayId(getTile(5, 6)), OverlayId.WoodBridge);
});
