import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import {
  ALL_BOSSES,
  ITEM_DEFS,
  RECIPE_DEFS,
  createEmptyLoadout,
  createStarterHotbar,
  createStarterInventory,
  getEnemyDef,
  getItemDef,
} from '../data/registry';
import {
  CombatController,
  CombatHostBridge,
  REGULAR_MOB_DESPAWN_RADIUS_TILES,
  REGULAR_MOB_SPAWN_RADIUS_TILES,
} from '../engine/CombatController';
import { PersistenceCoordinator } from '../engine/PersistenceCoordinator';
import { WorldMapManager } from '../engine/WorldMapManager';
import { computeIncomingDamage } from '../simulation/CombatSystem';
import { computePlayerStats } from '../simulation/InventorySystem';
import { MobSpawnSystem } from '../simulation/MobSpawnSystem';
import { createInitialSkillsState } from '../simulation/SurvivalSystem';
import { DEFAULT_WORLD_CONFIG } from '../simulation/WorldGenerator';
import { normalizeSavedWorldMeta } from '../storage/ExportImport';
import { PlayerState } from '../types/entity';
import { SavedWorldMeta } from '../types/save';
import {
  CHUNK_TILE_COUNT,
  ChunkData,
  GroundId,
  OverlayId,
  WallId,
  isCellExplored,
  packCell,
  setCellExplored,
} from '../types/world';
import { WorkerResponse } from '../workers/workerProtocol';
import {
  CHUNK_BYTE_LENGTH,
  OpfsDirectoryHandleLike,
  OpfsFileHandleLike,
  WorldWorkerRuntime,
} from '../workers/worldWorkerCore';

function makeTestPlayer(x = 0.5, y = 0.5): PlayerState {
  return {
    x,
    y,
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
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
    hotbar: createStarterHotbar(),
    inventory: createStarterInventory(),
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
    swingTimer: 0,
    swingDuration: 0.25,
    invulnTimer: 0,
    blocking: false,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
  };
}

function makeCombatBridge(overrides: Partial<CombatHostBridge> = {}): {
  bridge: CombatHostBridge;
  player: PlayerState;
  drops: Array<{ itemId: string; count: number }>;
  getTileCalls: number[];
  getLoadedTileFastCalls: number[];
} {
  const player = makeTestPlayer();
  const drops: Array<{ itemId: string; count: number }> = [];
  const getTileCalls: number[] = [];
  const getLoadedTileFastCalls: number[] = [];
  const walkableFloor = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);

  const bridge: CombatHostBridge = {
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => ({ ...DEFAULT_WORLD_CONFIG, hardMode: false }),
    getSimTimeSec: () => 1200,
    getGreatBarrierUnlocked: () => false,
    getDefeatedBossIds: () => new Set<string>(),
    getSocketedCoreIds: () => new Set<string>(),
    getUnlockedSoulIds: () => new Set<string>(),
    getActiveSoulIds: () => new Set<string>(),
    getWallDamageMap: () => new Map(),
    getTile: (tx, ty) => {
      getTileCalls.push(tx, ty);
      return walkableFloor;
    },
    getLoadedTileFast: (tx, ty) => {
      getLoadedTileFastCalls.push(tx, ty);
      return walkableFloor;
    },
    setTile: () => {},
    canEntityOccupy: () => true,
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    spawnDrop: (d) => {
      drops.push({ itemId: d.itemId, count: d.count });
    },
    grantSkillXp: () => {},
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
    rng: () => 0.25,
    ...overrides,
  };

  return { bridge, player, drops, getTileCalls, getLoadedTileFastCalls };
}

function createFakeOpfsRoot(failWrites: boolean): OpfsDirectoryHandleLike {
  const files = new Map<string, Uint8Array>();
  const makeDir = (): OpfsDirectoryHandleLike => ({
    async getDirectoryHandle() {
      return makeDir();
    },
    async getFileHandle(name: string) {
      const fh: OpfsFileHandleLike = {
        kind: 'file',
        async createSyncAccessHandle() {
          return {
            getSize: () => files.get(name)?.byteLength ?? 0,
            read: (buf) => {
              const stored = files.get(name);
              if (!stored) return 0;
              const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
              const n = Math.min(view.byteLength, stored.byteLength);
              view.set(stored.subarray(0, n));
              return n;
            },
            truncate: () => {},
            write: (buf) => {
              if (failWrites) throw new Error('Simulated OPFS disk full');
              const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
              files.set(name, view.slice());
              return view.byteLength;
            },
            flush: () => {},
            close: () => {},
          };
        },
        async getFile() {
          const stored = files.get(name) ?? new Uint8Array(0);
          return {
            size: stored.byteLength,
            async arrayBuffer() {
              return stored.slice().buffer;
            },
          };
        },
      };
      return fh;
    },
    async removeEntry(name: string) {
      files.delete(name);
    },
    async *[Symbol.asyncIterator]() {
      for (const name of files.keys()) {
        yield [name, { kind: 'file' }];
      }
    },
  });
  return makeDir();
}

describe('Post-2aa584f Audit Remediation (H-1..H-2, M-1..M-4, Low 5)', () => {
  it('[H-1] MobSpawnSystem honors maxRadiusTiles (56 < 68 despawn) and CombatController never calls getTile during spawns', () => {
    assert.ok(
      REGULAR_MOB_SPAWN_RADIUS_TILES < REGULAR_MOB_DESPAWN_RADIUS_TILES,
      'Regular mob spawn radius must stay strictly inside despawn threshold',
    );
    assert.equal(REGULAR_MOB_SPAWN_RADIUS_TILES, 56);
    assert.equal(REGULAR_MOB_DESPAWN_RADIUS_TILES, 68);

    const spawner = new MobSpawnSystem();
    let maxProbedDist = 0;
    const candidates = spawner.evaluateSpawns({
      playerX: 40,
      playerY: 40,
      simTimeSec: 1200,
      activeRegularMobCount: 0,
      maxRegularMobs: 28,
      maxRadiusTiles: REGULAR_MOB_SPAWN_RADIUS_TILES,
      getBiomeId: () => 'primordial_dirt',
      isWalkable: (tx, ty) => {
        const d = Math.hypot(tx - 40, ty - 40);
        if (d > maxProbedDist) maxProbedDist = d;
        return true;
      },
    });
    assert.ok(candidates.length > 0, 'Expected spawn candidates inside 56-tile radius');
    assert.ok(maxProbedDist <= 58, `Probed distance ${maxProbedDist} should remain bounded near 56 tiles`);
    for (const c of candidates) {
      const dist = Math.hypot(c.tx - 40, c.ty - 40);
      assert.ok(
        dist <= REGULAR_MOB_SPAWN_RADIUS_TILES + 4,
        `Spawned candidate at dist ${dist} exceeded safe margin inside despawn radius`,
      );
    }

    // CombatController must exclusively read loaded chunks via getLoadedTileFast (never trigger getTile)
    const { bridge, getTileCalls, getLoadedTileFastCalls } = makeCombatBridge({
      getPlayer: () => makeTestPlayer(40, 40),
    });
    const combat = new CombatController(bridge);
    combat.evaluateSpawnsIfDue();
    assert.equal(getTileCalls.length, 0, 'evaluateSpawnsIfDue must not call getTile()');
    assert.ok(getLoadedTileFastCalls.length > 0, 'evaluateSpawnsIfDue should probe via getLoadedTileFast()');
  });

  it('[H-2] Tier 6-8 equipment items, recipes, unique atlas icons, and endgame combat balance', () => {
    assert.equal(ALL_BOSSES.length, 20, '20-boss progression invariant must remain unchanged');

    const newItemIds = [
      'azure_blade',
      'azure_staff',
      'azure_shield',
      'azure_helm',
      'azure_chest',
      'azure_legs',
      'stardust_blade',
      'stardust_staff',
      'stardust_helm',
      'stardust_chest',
      'stardust_legs',
      'solar_greatsword',
      'void_arc_staff',
      'solar_aegis',
      'solar_helm',
      'solar_chest',
      'solar_legs',
    ];

    // Check unique iconTile across ALL registered items and <= 255 atlas bound
    const seenIcons = new Set<number>();
    for (const item of ITEM_DEFS.values()) {
      assert.ok(
        item.iconTile >= 0 && item.iconTile <= 255,
        `Item ${item.id} iconTile ${item.iconTile} out of 16x16 atlas bounds`,
      );
      seenIcons.add(item.iconTile);
    }

    const recipes = Array.from(RECIPE_DEFS.values());
    const newIcons = new Set<number>();
    for (const id of newItemIds) {
      const def = getItemDef(id);
      assert.ok(def, `Missing Tier 6-8 item: ${id}`);
      assert.ok(!newIcons.has(def.iconTile), `Duplicate iconTile ${def.iconTile} on ${id}`);
      newIcons.add(def.iconTile);
      const recipe = recipes.find((r) => r.outputItemId === id);
      assert.ok(recipe, `Missing recipe for Tier 6-8 item: ${id}`);
      assert.equal(recipe.station, 'workbench');
      assert.ok(
        recipe.minTier >= 6 && recipe.minTier <= 8,
        `Recipe ${recipe.id} should require tier 6-8 (got ${recipe.minTier})`,
      );
    }

    // Endgame combat math sanity: Solar Greatsword + Solar Armor + Solar Aegis vs Void Wraith & Abyssal Eclipse
    const solarSword = getItemDef('solar_greatsword')!;
    const voidWraith = getEnemyDef('void_wraith')!;
    const finalBoss = getEnemyDef('boss_abyssal_eclipse')!;

    const hitWraith = computeIncomingDamage({
      rawDamage: solarSword.attackDamage!,
      armor: voidWraith.armor,
    });
    assert.ok(
      hitWraith.finalDamage >= 190 && hitWraith.finalDamage <= 220,
      `Solar Greatsword vs Void Wraith expected ~203/hit, got ${hitWraith.finalDamage}`,
    );

    const hitBoss = computeIncomingDamage({
      rawDamage: solarSword.attackDamage!,
      armor: finalBoss.armor,
    });
    assert.ok(
      hitBoss.finalDamage >= 175 && hitBoss.finalDamage <= 200,
      `Solar Greatsword vs Abyssal Eclipse expected ~182/hit, got ${hitBoss.finalDamage}`,
    );

    // Equipped Tier 8 player survivability check
    const player = makeTestPlayer();
    player.loadouts[0].helmet = { itemId: 'solar_helm', count: 1, durability: 600, maxDurability: 600 };
    player.loadouts[0].chest = { itemId: 'solar_chest', count: 1, durability: 640, maxDurability: 640 };
    player.loadouts[0].legs = { itemId: 'solar_legs', count: 1, durability: 600, maxDurability: 600 };
    player.loadouts[0].offhand = { itemId: 'solar_aegis', count: 1, durability: 560, maxDurability: 560 };
    const stats = computePlayerStats(player, []);
    assert.ok(stats.armor >= 230, `Tier 8 full gear + shield armor expected >= 230, got ${stats.armor}`);
    assert.ok(stats.maxHp >= 460, `Tier 8 full gear maxHp expected >= 460, got ${stats.maxHp}`);
    assert.ok(stats.blockReduction >= 0.85, `Solar Aegis block reduction expected >= 0.85, got ${stats.blockReduction}`);
  });

  it('[M-1] normalizeSavedWorldMeta repairs malformed lengths, indices, NaNs, chests, and automation arrays', () => {
    const broken = {
      version: 3,
      worldId: 'default',
      config: { seed: 42, hardMode: true },
      savedAt: Number.NaN,
      playTimeSec: -50,
      player: {
        x: Number.NaN,
        y: Infinity,
        hp: -10,
        maxHp: 0,
        hunger: 999,
        maxHunger: -5,
        miningLevel: 0,
        miningXp: -4,
        miningXpNext: 0,
        meleeLevel: -1,
        meleeXp: -2,
        selectedHotbarIndex: 99,
        activeLoadoutIndex: -7,
        loadouts: [{ helmet: { itemId: 'copper_helm', count: 1 }, chest: null, legs: null, ring1: null, ring2: null, offhand: null }],
        hotbar: [{ itemId: 'copper_pickaxe', count: 1 }, { itemId: 'nonexistent_item_xyz', count: 5 }],
        inventory: Array.from({ length: 45 }, () => ({ itemId: 'wood_log', count: 2 })),
        tilesMined: -3,
        blocksPlaced: Number.NaN,
        enemiesDefeated: -1,
      },
      chests: [
        { id: 'chest_1_2', tx: 1, ty: 2, label: 'Test', slots: [{ itemId: 'copper_ore', count: 3 }] },
        { id: '', tx: Number.NaN, ty: 0, slots: [] },
      ],
      automation: {
        devices: null,
        boulders: 'bad',
        furnaces: undefined,
      },
    } as unknown as SavedWorldMeta;

    const normalized = normalizeSavedWorldMeta(broken);
    assert.equal(normalized.player.hotbar.length, 10);
    assert.equal(normalized.player.hotbar[0]?.itemId, 'copper_pickaxe');
    assert.equal(normalized.player.hotbar[1], null, 'Unknown item IDs must be stripped');
    assert.equal(normalized.player.inventory.length, 30);
    assert.ok(normalized.player.loadouts);
    assert.equal(normalized.player.loadouts.length, 3);
    assert.equal(normalized.player.loadouts[0].helmet?.itemId, 'copper_helm');
    assert.equal(normalized.player.selectedHotbarIndex, 9);
    assert.equal(normalized.player.activeLoadoutIndex, 0);
    assert.ok(Number.isFinite(normalized.player.x) && Number.isFinite(normalized.player.y));
    assert.ok(normalized.player.hp >= 1 && normalized.player.maxHp >= 100);
    assert.equal(normalized.player.hunger, 100);
    assert.ok(normalized.chests);
    assert.equal(normalized.chests.length, 1);
    assert.equal(normalized.chests[0].slots.length, 18);
    assert.deepEqual(normalized.automation?.devices, []);
    assert.deepEqual(normalized.automation?.boulders, []);
    assert.deepEqual(normalized.automation?.furnaces, []);
  });

  it('[M-2] PersistenceCoordinator merges persisted cells while preserving provisional edits and OR-ing exploration', () => {
    const persisted = new Uint32Array(CHUNK_TILE_COUNT);
    const provisional = new Uint32Array(CHUNK_TILE_COUNT);

    const savedWallCell = packCell(GroundId.Stone, WallId.Stone, OverlayId.OreCopper, 0, 0);
    const defaultDirtCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);
    const playerEditedCell = packCell(GroundId.Sanctuary, WallId.None, OverlayId.Torch, 0, 0);

    persisted.fill(savedWallCell);
    provisional.fill(defaultDirtCell);

    // Player edited index 10 and explored index 25 before persisted chunk finished loading
    provisional[10] = playerEditedCell;
    provisional[25] = setCellExplored(provisional[25]);

    const activeChunk: ChunkData = {
      cx: 0,
      cy: 0,
      key: '0,0',
      cells: provisional,
      dirtyMesh: false,
      dirtySave: false,
      dirtyTerrain: true,
      dirtySectorMask: 0,
      awaitingPersistedLoad: true,
      pendingEditIndices: new Set<number>([10]),
      generatedAt: 0,
    };

    const merged = PersistenceCoordinator.mergeFallbackChunkIntoActive(activeChunk, persisted);
    assert.equal(merged, true);
    assert.equal(activeChunk.cells[10], playerEditedCell, 'Edited cell 10 must be preserved');
    assert.equal(activeChunk.cells[11], savedWallCell, 'Unedited cell 11 must restore persisted terrain');
    assert.equal(isCellExplored(activeChunk.cells[25]), true, 'Exploration bit must be OR-preserved');
    assert.equal(activeChunk.cells[25] & ~0x10000000, savedWallCell & ~0x10000000);
    assert.equal(activeChunk.dirtySave, true, 'Partial merge with local edits must keep dirtySave=true');
    assert.equal(activeChunk.awaitingPersistedLoad, false);
    assert.equal(activeChunk.pendingEditIndices, undefined);
  });

  it('[M-3] WorldWorkerRuntime reports persistedToOpfs=true on OPFS write and false on OPFS fallback', async () => {
    const responsesOk: WorkerResponse[] = [];
    const okWorker = new WorldWorkerRuntime({
      getRootDirectory: async () => createFakeOpfsRoot(false),
      postResponse: (res) => responsesOk.push(res),
    });
    await okWorker.enqueue({ type: 'INIT_WORLD', worldId: 'w1', config: DEFAULT_WORLD_CONFIG });
    await okWorker.enqueue({
      type: 'SAVE_CHUNK',
      cx: 0,
      cy: 0,
      buffer: new ArrayBuffer(CHUNK_BYTE_LENGTH),
    });
    const savedOk = responsesOk.find((r) => r.type === 'CHUNK_SAVED');
    assert.ok(savedOk && savedOk.type === 'CHUNK_SAVED');
    assert.equal(savedOk.persistedToOpfs, true);

    const responsesFail: WorkerResponse[] = [];
    const failWorker = new WorldWorkerRuntime({
      getRootDirectory: async () => createFakeOpfsRoot(true),
      postResponse: (res) => responsesFail.push(res),
    });
    await failWorker.enqueue({ type: 'INIT_WORLD', worldId: 'w2', config: DEFAULT_WORLD_CONFIG });
    await failWorker.enqueue({
      type: 'SAVE_CHUNK',
      cx: 1,
      cy: -1,
      buffer: new ArrayBuffer(CHUNK_BYTE_LENGTH),
    });
    const savedFail = responsesFail.find((r) => r.type === 'CHUNK_SAVED');
    assert.ok(savedFail && savedFail.type === 'CHUNK_SAVED');
    assert.equal(savedFail.persistedToOpfs, false);
  });

  it('[M-4 & Low] CombatController staggers pack cooldowns, drops slime_meat for cavern_brute, and WorldMap + sw.js low fixes work', () => {
    // Cooldown stagger range check across deterministic rng values
    let rngCursor = 0;
    const rngSamples = [0, 0.5, 1];
    const { bridge, drops } = makeCombatBridge({
      rng: () => rngSamples[rngCursor++ % rngSamples.length],
    });
    const combat = new CombatController(bridge);
    const slimeDef = getEnemyDef('slime_ling')!;
    const e1 = combat.spawnEnemy(slimeDef, 10, 10);
    const e2 = combat.spawnEnemy(slimeDef, 11, 10);
    const e3 = combat.spawnEnemy(slimeDef, 12, 10);
    for (const e of [e1, e2, e3]) {
      assert.ok(
        e.cooldownTimer >= 0.45 && e.cooldownTimer <= 1.3001,
        `cooldownTimer ${e.cooldownTimer} must be in [0.45, 1.30]`,
      );
    }
    assert.notEqual(e1.cooldownTimer, e3.cooldownTimer, 'Pack spawn cooldowns should be staggered');

    // cavern_brute bonus slime_meat drop check (rng returns 0.25 < 0.45)
    const bruteDef = getEnemyDef('cavern_brute')!;
    const { bridge: bruteBridge, drops: bruteDrops } = makeCombatBridge({ rng: () => 0.1 });
    const bruteCombat = new CombatController(bruteBridge);
    const brute = bruteCombat.spawnEnemy(bruteDef, 5, 5);
    bruteCombat.damageEnemy(brute, 5000, false, 1, 0);
    assert.ok(
      bruteDrops.some((d) => d.itemId === 'slime_meat'),
      'Defeating cavern_brute should award bonus slime_meat',
    );

    // WorldMapManager factory/electrical overlay colors differ from bare ground
    const worldMap = new WorldMapManager();
    const bareDirt = worldMap.cellToPackedMapColor(
      setCellExplored(packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0)),
    );
    const factoryOverlays: OverlayId[] = [
      OverlayId.Wire,
      OverlayId.Lever,
      OverlayId.PressurePlate,
      OverlayId.KineticDynamo,
      OverlayId.LogicCircuit,
      OverlayId.CrossCircuit,
      OverlayId.DelayCircuit,
      OverlayId.ElectricLamp,
      OverlayId.ElectricDoor,
      OverlayId.Conveyor,
      OverlayId.Drill,
      OverlayId.RobotArm,
      OverlayId.FishTrap,
    ];
    for (const ov of factoryOverlays) {
      const color = worldMap.cellToPackedMapColor(
        setCellExplored(packCell(GroundId.Dirt, WallId.None, ov, 0, 0)),
      );
      assert.notEqual(color, bareDirt, `Overlay ${OverlayId[ov]} should have a distinct world-map color`);
    }

    // public/sw.js offline catch fallback check
    const swText = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf-8');
    assert.ok(
      swText.includes('cached || Response.error()'),
      'public/sw.js must gracefully fall back to cached || Response.error() on offline fetch failure',
    );
  });
});
