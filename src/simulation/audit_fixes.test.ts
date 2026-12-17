import assert from 'node:assert/strict';
import test from 'node:test';
import { ALL_BOSSES, createEmptyLoadout, createStarterHotbar, createStarterInventory } from '../data/registry';
import { parseImportedSaveFile, serializeSaveBundleToGzip } from '../storage/ExportImport';
import { SaveManager } from '../storage/SaveManager';
import { EnemyDef, PlayerState } from '../types/entity';
import { CookedDishData } from '../types/item';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_SIZE, CHUNK_TILE_COUNT, GroundId, OverlayId, WallId, WorldConfig, getWallId, localIndex, packCell } from '../types/world';
import { WorkerResponse } from '../workers/workerProtocol';
import { CHUNK_BYTE_LENGTH, OpfsDirectoryHandleLike, OpfsFileHandleLike, WorldWorkerRuntime } from '../workers/worldWorkerCore';
import { AutomationSystem } from './AutomationSystem';
import { computeIncomingDamage, rollEnemyDrops } from './CombatSystem';
import { addCookedDishToPlayerDetailed, addItemToPlayerDetailed, computePlayerStats, createInventorySlot } from './InventorySystem';
import { isRayOccluded, solveDynamicLightMap } from './LightingSolver';
import { applyMiningHit, computeMiningDamage } from './MiningSystem';
import { MobSpawnSystem } from './MobSpawnSystem';
import { createInitialSkillsState, recordCookingCodex } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG, generateChunkCells, getBiomeIdAt, getBossArenasForConfig } from './WorldGenerator';

function makeTestPlayer(): PlayerState {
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
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
  };
}

function makeMinimalMeta(): SavedWorldMeta {
  const player = makeTestPlayer();
  return {
    version: 1,
    worldId: 'default',
    config: { ...DEFAULT_WORLD_CONFIG, hardMode: false },
    savedAt: 1700000001000,
    playTimeSec: 120,
    player: {
      x: player.x,
      y: player.y,
      hp: player.hp,
      maxHp: player.maxHp,
      hunger: player.hunger,
      maxHunger: player.maxHunger,
      miningLevel: player.miningLevel,
      miningXp: player.miningXp,
      miningXpNext: player.miningXpNext,
      meleeLevel: player.meleeLevel,
      meleeXp: player.meleeXp,
      selectedHotbarIndex: player.selectedHotbarIndex,
      activeLoadoutIndex: player.activeLoadoutIndex,
      loadouts: player.loadouts,
      hotbar: player.hotbar,
      inventory: player.inventory,
      tilesMined: 0,
      blocksPlaced: 0,
      enemiesDefeated: 0,
      skills: player.skills,
    },
    chests: [],
    defeatedBossIds: [],
    socketedCoreIds: [],
    greatBarrierUnlocked: false,
  };
}

// =========================================================================
// [C-1] Export / Import large gzip bundle (> 64KB backpressure limit)
// =========================================================================
test('[C-1] ExportImport round-trips 10+ chunks via gzip without deadlocking', async () => {
  const meta = makeMinimalMeta();
  const chunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
  for (let i = 0; i < 12; i++) {
    const arr = new Uint32Array(CHUNK_TILE_COUNT);
    for (let k = 0; k < CHUNK_TILE_COUNT; k++) {
      arr[k] = ((i + 1) * 131 + k) >>> 0;
    }
    chunks.push({ cx: i - 6, cy: i % 3, buffer: arr.buffer as ArrayBuffer });
  }

  const blob = await serializeSaveBundleToGzip(meta, chunks);
  assert.ok(blob.size > 0, 'Exported gzip blob should be non-empty');

  const restored = await parseImportedSaveFile(blob);
  assert.equal(restored.meta.worldId, meta.worldId);
  assert.equal(restored.chunks.length, chunks.length);
  for (let i = 0; i < chunks.length; i++) {
    assert.equal(restored.chunks[i].cx, chunks[i].cx);
    assert.equal(restored.chunks[i].cy, chunks[i].cy);
    const orig = new Uint32Array(chunks[i].buffer);
    const dec = new Uint32Array(restored.chunks[i].buffer);
    assert.equal(dec.length, orig.length);
    assert.equal(dec[0], orig[0]);
    assert.equal(dec[CHUNK_TILE_COUNT - 1], orig[CHUNK_TILE_COUNT - 1]);
  }
});

test('[C-1] parseImportedSaveFile throws explicit error when DecompressionStream is unavailable for gzip', async () => {
  const meta = makeMinimalMeta();
  const chunk = new Uint32Array(CHUNK_TILE_COUNT);
  const blob = await serializeSaveBundleToGzip(meta, [{ cx: 0, cy: 0, buffer: chunk.buffer as ArrayBuffer }]);

  const original = globalThis.DecompressionStream;
  try {
    (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream = undefined;
    await assert.rejects(
      () => parseImportedSaveFile(blob),
      /gzip|圧縮セーブデータ/,
    );
  } finally {
    (globalThis as unknown as { DecompressionStream?: unknown }).DecompressionStream = original;
  }
});

// =========================================================================
// [C-2] World Worker serialized OPFS access, fallback consistency, no RAM leak, ERROR requestId
// =========================================================================
test('[C-2] WorldWorkerRuntime serializes concurrent OPFS access, avoids RAM leak, and unifies fallback priority', async () => {
  const files = new Map<string, Uint8Array>();
  const locked = new Set<string>();
  let failNextWrite = false;
  let lockCollisionCount = 0;

  const makeFileHandle = (name: string): OpfsFileHandleLike => ({
    kind: 'file',
    createSyncAccessHandle: async () => {
      if (locked.has(name)) {
        lockCollisionCount++;
        throw new Error('NoModificationAllowedError');
      }
      locked.add(name);
      // Simulate async tick where unserialized workers would collide
      await new Promise((r) => setTimeout(r, 4));
      return {
        getSize: () => files.get(name)?.byteLength ?? 0,
        read: (buf) => {
          const src = files.get(name);
          if (!src) return 0;
          new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength).set(src);
          return src.byteLength;
        },
        truncate: (size) => {
          if (failNextWrite) {
            failNextWrite = false;
            throw new Error('QuotaExceededError');
          }
          files.set(name, new Uint8Array(size));
        },
        write: (buf) => {
          const copy = new Uint8Array(buf.byteLength);
          copy.set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
          files.set(name, copy);
          return copy.byteLength;
        },
        flush: () => {},
        close: () => {
          locked.delete(name);
        },
      };
    },
    getFile: async () => {
      const data = files.get(name) ?? new Uint8Array(0);
      return {
        size: data.byteLength,
        arrayBuffer: async () => data.slice().buffer,
      };
    },
  });

  const makeDir = (): OpfsDirectoryHandleLike => ({
    getDirectoryHandle: async () => makeDir(),
    getFileHandle: async (name, opts) => {
      if (!files.has(name) && !opts?.create) {
        throw new Error('NotFoundError');
      }
      return makeFileHandle(name);
    },
    removeEntry: async (name) => {
      files.delete(name);
    },
    async *[Symbol.asyncIterator]() {
      for (const name of files.keys()) {
        yield [name, makeFileHandle(name)] as [string, { kind: string }];
      }
    },
  });

  const responses: WorkerResponse[] = [];
  const runtime = new WorldWorkerRuntime({
    getRootDirectory: async () => makeDir(),
    postResponse: (res) => responses.push(res),
  });

  await runtime.enqueue({ type: 'INIT_WORLD', worldId: 'w1', config: DEFAULT_WORLD_CONFIG });

  const buf1 = new Uint32Array(CHUNK_TILE_COUNT).fill(111).buffer as ArrayBuffer;
  const buf2 = new Uint32Array(CHUNK_TILE_COUNT).fill(222).buffer as ArrayBuffer;

  // Fire concurrent SAVE_CHUNK, LOAD_OR_GENERATE_CHUNK, SAVE_CHUNK, LOAD_OR_GENERATE_CHUNK on same chunk
  await Promise.all([
    runtime.enqueue({ type: 'SAVE_CHUNK', cx: 0, cy: 0, buffer: buf1 }),
    runtime.enqueue({ type: 'LOAD_OR_GENERATE_CHUNK', requestId: 10, cx: 0, cy: 0 }),
    runtime.enqueue({ type: 'SAVE_CHUNK', cx: 0, cy: 0, buffer: buf2 }),
    runtime.enqueue({ type: 'LOAD_OR_GENERATE_CHUNK', requestId: 11, cx: 0, cy: 0 }),
  ]);

  assert.equal(lockCollisionCount, 0, 'Serialized worker must never trigger OPFS lock collision');
  assert.equal(runtime.getFallbackCacheSize(), 0, 'Successful OPFS writes must not retain chunks in memoryChunks');

  const r10 = responses.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 10);
  const r11 = responses.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 11);
  assert.ok(r10 && r10.type === 'CHUNK_DATA');
  assert.ok(r11 && r11.type === 'CHUNK_DATA');
  assert.equal(new Uint32Array(r10.buffer)[0], 111);
  assert.equal(new Uint32Array(r11.buffer)[0], 222);

  // Now simulate OPFS write failure -> fallback memoryChunks must win consistently for BOTH read and export
  failNextWrite = true;
  const buf3 = new Uint32Array(CHUNK_TILE_COUNT).fill(333).buffer as ArrayBuffer;
  await runtime.enqueue({ type: 'SAVE_CHUNK', cx: 0, cy: 0, buffer: buf3 });
  assert.equal(runtime.getFallbackCacheSize(), 1, 'Failed OPFS write falls back to memoryChunks');

  await runtime.enqueue({ type: 'LOAD_OR_GENERATE_CHUNK', requestId: 12, cx: 0, cy: 0 });
  await runtime.enqueue({ type: 'EXPORT_ALL_CHUNKS', requestId: 13 });

  const r12 = responses.find((r) => r.type === 'CHUNK_DATA' && r.requestId === 12);
  const r13 = responses.find((r) => r.type === 'ALL_CHUNKS_EXPORTED' && r.requestId === 13);
  assert.ok(r12 && r12.type === 'CHUNK_DATA');
  assert.ok(r13 && r13.type === 'ALL_CHUNKS_EXPORTED');
  assert.equal(new Uint32Array(r12.buffer)[0], 333, 'readChunk must prefer newer fallback over stale OPFS');
  assert.equal(new Uint32Array(r13.chunks[0].buffer)[0], 333, 'exportAllChunks must match readChunk priority');

  // Verify ERROR response preserves requestId
  const errResponses: WorkerResponse[] = [];
  const failingRuntime = new WorldWorkerRuntime({
    getRootDirectory: async () => null,
    postResponse: (res) => errResponses.push(res),
    now: () => {
      throw new Error('Clock failure');
    },
  });
  await failingRuntime.enqueue({ type: 'LOAD_OR_GENERATE_CHUNK', requestId: 99, cx: 0, cy: 0 });
  assert.equal(errResponses.length, 1);
  assert.equal(errResponses[0].type, 'ERROR');
  if (errResponses[0].type === 'ERROR') {
    assert.equal(errResponses[0].requestId, 99);
  }
});

// =========================================================================
// [C-3] & [M-3] Seed-aligned boss arenas & intact GreatBarrier
// =========================================================================
test('[C-3] Boss arenas align with seed-rotated biomes across 10+ seeds and never breach GreatBarrier', () => {
  const seeds = [1, 42, 1337, 99999, 20260417, 5551234, 8888888, 314159, 777777, 12345678];
  const bossBiomeById = new Map(ALL_BOSSES.map((b) => [b.id, b.biomeId]));

  for (const seed of seeds) {
    const cfg: WorldConfig = { ...DEFAULT_WORLD_CONFIG, seed, biomeChaos: 1.0 };
    const arenas = getBossArenasForConfig(cfg);
    assert.ok(arenas.length >= ALL_BOSSES.length);

    for (const arena of arenas) {
      const actualBiome = getBiomeIdAt(arena.x, arena.y, cfg);
      assert.equal(
        actualBiome,
        arena.biomeId,
        `Seed ${seed}: arena ${arena.bossId ?? 'void_chamber'} at (${arena.x},${arena.y}) expected ${arena.biomeId}, got ${actualBiome}`,
      );
      if (arena.bossId && bossBiomeById.has(arena.bossId)) {
        assert.equal(arena.biomeId, bossBiomeById.get(arena.bossId));
      }

      // Check every perimeter point around arena is NEVER inside great_barrier
      for (let deg = 0; deg < 360; deg += 45) {
        const rad = (deg * Math.PI) / 180;
        const px = Math.round(arena.x + Math.cos(rad) * arena.radius);
        const py = Math.round(arena.y + Math.sin(rad) * arena.radius);
        assert.notEqual(
          getBiomeIdAt(px, py, cfg),
          'great_barrier',
          `Seed ${seed}: arena ${arena.bossId} edge (${px},${py}) overlapped great_barrier`,
        );
      }
    }

    // Verify generated chunk tiles classified as great_barrier ALWAYS contain WallId.GreatBarrier
    // Sample chunks around the post-barrier Arc 2 arenas
    const arc2Arenas = arenas.filter((a) => a.bossId === 'boss_jade_titan' || a.bossId === 'boss_sunken_titan');
    for (const a of arc2Arenas) {
      // Check a chunk right on the Great Barrier along the same ray as the arena
      const len = Math.hypot(a.x, a.y);
      const bx = Math.round((a.x / len) * 460);
      const by = Math.round((a.y / len) * 460);
      const cx = Math.floor(bx / CHUNK_SIZE);
      const cy = Math.floor(by / CHUNK_SIZE);
      const cells = generateChunkCells(cx, cy, cfg);
      for (let ly = 0; ly < CHUNK_SIZE; ly++) {
        for (let lx = 0; lx < CHUNK_SIZE; lx++) {
          const tx = cx * CHUNK_SIZE + lx;
          const ty = cy * CHUNK_SIZE + ly;
          if (getBiomeIdAt(tx, ty, cfg) === 'great_barrier') {
            assert.equal(
              getWallId(cells[localIndex(lx, ly)]),
              WallId.GreatBarrier,
              `Seed ${seed}: GreatBarrier breached at (${tx},${ty})`,
            );
          }
        }
      }
    }
  }
});

// =========================================================================
// [H-1] Sealed GreatBarrier indestructible by bare hand AND placed drill
// =========================================================================
test('[H-1] Sealed GreatBarrier takes 0 damage from bare hands, tools, and drills until unlocked', () => {
  const cell = packCell(GroundId.Stone, WallId.GreatBarrier, OverlayId.None);
  const dmgMap = new Map();

  // Bare hand while sealed -> 0 damage
  const bareRes = applyMiningHit(460, 0, cell, dmgMap, 12, true, 1.0, false);
  assert.equal(bareRes.effectiveDamage, 0);
  assert.equal(bareRes.destroyed, false);
  assert.equal(bareRes.resisted, true);

  // Powerful pickaxe while sealed -> 0 damage
  const toolRes = applyMiningHit(460, 0, cell, dmgMap, 999, false, 2.0, false);
  assert.equal(toolRes.effectiveDamage, 0);
  assert.equal(toolRes.destroyed, false);
  assert.equal(toolRes.resisted, true);

  // Unlocked -> breaks normally
  const unlockedRes = applyMiningHit(460, 0, cell, dmgMap, 80, false, 3.0, true);
  assert.ok(unlockedRes.effectiveDamage > 0);
  assert.equal(unlockedRes.destroyed, true);

  // Automation drill vs sealed GreatBarrier
  const auto = new AutomationSystem();
  auto.addDevice(458, 0, 'generator', 0);
  auto.addDevice(459, 0, 'drill', 1); // facing east -> (460, 0)
  let brokenCount = 0;
  auto.tick(30, {
    droppedItems: [],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: (tx, ty) => (tx === 460 && ty === 0 ? WallId.GreatBarrier : WallId.None),
    breakWallAt: () => {
      brokenCount++;
    },
    greatBarrierUnlocked: false,
  });
  assert.equal(brokenCount, 0, 'Drill must NOT break sealed GreatBarrier');

  auto.tick(30, {
    droppedItems: [],
    chests: new Map(),
    actors: [],
    spawnDrop: () => {},
    insertIntoChest: () => 0,
    getWallAt: (tx, ty) => (tx === 460 && ty === 0 ? WallId.GreatBarrier : WallId.None),
    breakWallAt: () => {
      brokenCount++;
    },
    greatBarrierUnlocked: true,
  });
  assert.equal(brokenCount, 1, 'Drill should break GreatBarrier once unlocked');
});

// =========================================================================
// [H-2] Broken weapon fallback, magic vs ranged separation, blockReduction, talent miningFlat
// =========================================================================
test('[H-2] computePlayerStats handles broken weapon, magic vs ranged separation, blockReduction stacking, and miningFlat', () => {
  const player = makeTestPlayer();
  player.hunger = 60; // neutral hunger (1.0x)

  // 1. Broken held weapon degrades to bare hand (base 6, crit 0.05)
  const brokenSword = createInventorySlot('iron_sword', 1);
  brokenSword.durability = 0;
  player.hotbar[0] = brokenSword;
  player.selectedHotbarIndex = 0;
  const brokenStats = computePlayerStats(player);
  assert.equal(brokenStats.weaponDamage, 6);
  assert.ok(Math.abs(brokenStats.critChance - 0.05) < 1e-6);

  // 2. Magic weapon (arcane_staff) uses ONLY magicDamagePct, NOT rangedDamagePct
  const staff = createInventorySlot('arcane_staff', 1);
  player.hotbar[0] = staff;
  player.skills.ranged.level = 50; // huge ranged level
  player.skills.magic.level = 0;
  const staffWithRangedOnly = computePlayerStats(player);

  player.skills.ranged.level = 0;
  const staffBase = computePlayerStats(player);
  assert.equal(
    staffWithRangedOnly.weaponDamage,
    staffBase.weaponDamage,
    'arcane_staff should NOT receive rangedDamagePct',
  );

  player.skills.magic.level = 40;
  const staffWithMagic = computePlayerStats(player);
  assert.ok(
    staffWithMagic.weaponDamage > staffBase.weaponDamage,
    'arcane_staff MUST receive magicDamagePct',
  );

  // 3. miningFlat talent applies without double-counting mining.level
  player.skills.mining.level = 10;
  player.miningLevel = 10;
  const statsBeforeTalent = computePlayerStats(player);
  assert.equal(statsBeforeTalent.miningFlatBonus, 0, 'mining.level passive must not double-count into miningFlatBonus');

  const dmgNoTalent = computeMiningDamage({
    toolDamage: 20,
    flatBonus: statsBeforeTalent.miningFlatBonus,
    miningLevel: player.miningLevel,
  });
  assert.equal(dmgNoTalent, 30); // 20 + 0 + 10

  // Allocate mining_power (effectKey: miningDamagePct, valuePerRank: 0.04) and equip mining_ring (+10 miningFlatBonus)
  player.skills.mining.talents['mining_power'] = 2; // +8%
  player.loadouts[0].ring2 = createInventorySlot('mining_ring', 1);
  const statsWithTalentAndRing = computePlayerStats(player);
  assert.ok(statsWithTalentAndRing.miningFlatBonus > 0, 'Equipment miningFlatBonus must be applied without double-counting level');
  assert.ok(Math.abs(statsWithTalentAndRing.miningPercentBonus - 0.08) < 1e-6);
  const dmgWithTalent = computeMiningDamage({
    toolDamage: 20,
    flatBonus: statsWithTalentAndRing.miningFlatBonus,
    miningLevel: player.miningLevel,
    percentBonuses: [statsWithTalentAndRing.miningPercentBonus],
  });
  assert.ok(dmgWithTalent > dmgNoTalent);

  // 4. Shield blockReduction uses Math.max across slots and clamps cleanly at 0.9
  player.loadouts[0].offhand = createInventorySlot('wooden_shield', 1); // 0.55
  player.loadouts[0].ring1 = createInventorySlot('wooden_shield', 1); // simulated second block item
  const shieldStats = computePlayerStats(player);
  assert.equal(shieldStats.hasShield, true);
  assert.ok(Math.abs(shieldStats.blockReduction - 0.55) < 1e-6);
});

// =========================================================================
// [H-3] SaveManager resets dbPromise on failure and reports boolean status
// =========================================================================
test('[H-3] SaveManager returns false when IndexedDB unavailable and retries cleanly later', async () => {
  const manager = new SaveManager();
  const meta = makeMinimalMeta();

  // In Node, indexedDB is undefined -> should return false (not throw) and reset dbPromise
  const ok1 = await manager.saveWorldMeta(meta);
  assert.equal(ok1, false);

  const okChunk = await manager.saveChunkFallback('default', 0, 0, new Uint32Array(CHUNK_TILE_COUNT));
  assert.equal(okChunk, false);

  // Calling again should still retry (dbPromise was cleared rather than permanently stuck rejected)
  const ok2 = await manager.saveWorldMeta(meta);
  assert.equal(ok2, false);
});

// =========================================================================
// [H-4] MobSpawnSystem: fossil_passage/void_reach, 208-tile reach, expiry eviction
// =========================================================================
test('[H-4] MobSpawnSystem supports fossil_passage/void_reach, reaches 208 tiles, and evicts expired entries', () => {
  assert.ok(MobSpawnSystem.pickEnemyForBiome('fossil_passage') !== null);
  assert.ok(MobSpawnSystem.pickEnemyForBiome('void_reach') !== null);

  const spawner = new MobSpawnSystem();
  // Only tiles between 130 and 195 tiles away are walkable (beyond old 48-tile cap!)
  const farSpawns = spawner.evaluateSpawns({
    playerX: 0,
    playerY: 0,
    simTimeSec: 10,
    activeRegularMobCount: 0,
    maxRegularMobs: 2,
    getBiomeId: () => 'void_reach',
    isWalkable: (tx, ty) => {
      const d = Math.hypot(tx, ty);
      return d >= 130 && d <= 195;
    },
    rng: () => 0.5,
  });
  assert.equal(farSpawns.length, 2, 'Should spawn mobs in cells > 48 tiles away within 208-tile radius');
  const voidPool = new Set(MobSpawnSystem.getBiomeEnemyPool('void_reach'));
  assert.ok(voidPool.has('void_wraith'), 'void_reach pool must include void_wraith');
  assert.ok(
    farSpawns.every((c) => voidPool.has(c.enemyDefId)),
    'void_reach spawns must draw from void_reach enemy pool',
  );
  assert.ok(spawner.getTrackedCellCount() >= 1, 'spawned pack cells must be tracked for cooldown');

  // After 1,200s cycle expires, calling evaluateSpawns (even at max mobs) evicts expired entries
  spawner.evaluateSpawns({
    playerX: 0,
    playerY: 0,
    simTimeSec: 1250,
    activeRegularMobCount: 12,
    maxRegularMobs: 12,
    getBiomeId: () => 'void_reach',
    isWalkable: () => false,
  });
  assert.equal(spawner.getTrackedCellCount(), 0, 'Expired cellLastSpawn entries must be evicted');
});

// =========================================================================
// [H-5] LightingSolver: Supercover DDA prevents diagonal corner light leak
// =========================================================================
test('[H-5] LightingSolver supercover DDA blocks diagonal corner light leaks and preserves wall face lighting', () => {
  const cornerOpaque = (tx: number, ty: number) => (tx === 1 && ty === 0) || (tx === 0 && ty === 1);

  assert.equal(
    isRayOccluded(0.5, 0.5, 1.5, 1.5, cornerOpaque),
    true,
    'Diagonal ray (0.5,0.5)->(1.5,1.5) must be blocked by corner walls (1,0) & (0,1)',
  );
  assert.equal(
    isRayOccluded(0.5, 0.5, 2.5, 2.5, cornerOpaque),
    true,
    'Diagonal ray (0.5,0.5)->(2.5,2.5) must be blocked by corner walls (1,0) & (0,1)',
  );
  assert.equal(
    isRayOccluded(0.9, 0.9, 1.1, 1.1, cornerOpaque),
    true,
    'Short diagonal ray across shared corner must also be occluded',
  );
  assert.equal(
    isRayOccluded(0.5, 0.5, 1.5, 0.5, cornerOpaque),
    false,
    'Wall face directly facing light must remain illuminated',
  );

  // Verify solveDynamicLightMap works cleanly across repeated calls with pooled buffers
  const out = new Uint8Array(16 * 16 * 4);
  const lights = [{ x: 0.5, y: 0.5, radius: 6, intensity: 1.4, color: [1, 0.9, 0.7] as [number, number, number] }];
  const g1 = solveDynamicLightMap(0.5, 0.5, 16, [0.05, 0.05, 0.05], lights, cornerOpaque, out);
  const idxDiag = ((1 - g1.originY) * 16 + (1 - g1.originX)) * 4;
  const idxOrigin = ((0 - g1.originY) * 16 + (0 - g1.originX)) * 4;
  assert.ok(g1.data[idxOrigin] > 180, 'Light origin should be brightly lit');
  assert.ok(g1.data[idxDiag] <= 20, 'Tile behind sealed diagonal corner should stay at ambient light');
});

// =========================================================================
// [M-1] InventorySystem detailed add reports partial overflow cleanly
// =========================================================================
test('[M-1] addItemToPlayerDetailed and addCookedDishToPlayerDetailed report exact added and remaining counts', () => {
  const player = makeTestPlayer();
  // Fill every slot except one inventory slot with 9995 dirt_block (maxStack 9999)
  for (let i = 0; i < player.hotbar.length; i++) {
    player.hotbar[i] = createInventorySlot('wood_plank', 999);
  }
  for (let i = 0; i < player.inventory.length; i++) {
    player.inventory[i] = createInventorySlot('wood_plank', 999);
  }
  player.inventory[0] = createInventorySlot('dirt_block', 9995);

  const res = addItemToPlayerDetailed(player, 'dirt_block', 10);
  assert.equal(res.added, 4);
  assert.equal(res.remaining, 6);
  assert.equal(player.inventory[0]?.count, 9999);

  // Dish partial add test
  player.inventory[1] = null;
  const dish: CookedDishData = {
    pairKey: 'cave_berry+glow_mushroom',
    ingredientIds: ['cave_berry', 'glow_mushroom'],
    dishName: 'テストスープ',
    quality: 'normal',
    dualGoldenBonus: false,
    hungerRestore: 20,
    hpRestore: 10,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: {},
  };
  const dishRes = addCookedDishToPlayerDetailed(player, dish, 105);
  assert.equal(dishRes.added, 99);
  assert.equal(dishRes.remaining, 6);
});

// =========================================================================
// [M-2] CombatSystem: rollEnemyDrops boundary & computeIncomingDamage edge cases
// =========================================================================
test('[M-2] rollEnemyDrops never drops chance=0 and computeIncomingDamage clamps armorIgnoring & shieldBlockReduction', () => {
  const dummyEnemy: EnemyDef = {
    id: 'test_mob',
    name: 'テスト',
    isBoss: false,
    biomeId: 'primordial_dirt',
    policy: 'leaper',
    maxHp: 50,
    damage: 10,
    armor: 0,
    speed: 2,
    radius: 0.4,
    aggroRange: 8,
    attackRange: 1.5,
    attackCooldownSec: 1,
    windupSec: 0.3,
    primaryHex: '#ffffff',
    accentHex: '#000000',
    drops: [
      { itemId: 'never_item', min: 1, max: 1, chance: 0 },
      { itemId: 'always_item', min: 2, max: 2, chance: 1 },
    ],
  };

  const dropsZeroRng = rollEnemyDrops(dummyEnemy, false, () => 0);
  assert.equal(dropsZeroRng.some((d) => d.itemId === 'never_item'), false, 'chance=0 must never drop even when rng()===0');
  assert.equal(dropsZeroRng.some((d) => d.itemId === 'always_item'), true, 'chance=1 must always drop');

  const dropsHighRng = rollEnemyDrops(dummyEnemy, false, () => 0.999999);
  assert.equal(dropsHighRng.some((d) => d.itemId === 'always_item'), true, 'chance=1 must always drop even when rng()~1');

  // armorIgnoring with fractional positive damage -> min 1
  const tinyTrueDmg = computeIncomingDamage({ rawDamage: 0.3, armor: 100, armorIgnoring: true });
  assert.equal(tinyTrueDmg.finalDamage, 1);

  // shieldBlockReduction > 0.9 clamps to 0.9 and shieldMitigated matches post-clamp reduction
  const overShield = computeIncomingDamage({
    rawDamage: 100,
    armor: 0,
    isBlocking: true,
    shieldBlockReduction: 1.5,
  });
  assert.equal(overShield.finalDamage, 10);
  assert.equal(overShield.shieldMitigated, 90);
  assert.equal(overShield.blocked, true);

  // Small hit clamped to finalDamage 1 -> shieldMitigated reflects actual mitigated amount
  const tinyBlocked = computeIncomingDamage({
    rawDamage: 4,
    armor: 0,
    isBlocking: true,
    shieldBlockReduction: 0.9,
  });
  assert.equal(tinyBlocked.finalDamage, 1);
  assert.equal(tinyBlocked.shieldMitigated, 3);
});

// =========================================================================
// [M-4] SurvivalSystem: recordCookingCodex defensively clones ingredientIds
// =========================================================================
test('[M-4] recordCookingCodex defensively copies ingredientIds tuple', () => {
  const codex: ReturnType<typeof recordCookingCodex> = [];
  const dish: CookedDishData = {
    pairKey: 'a+b',
    ingredientIds: ['a', 'b'],
    dishName: '煮込み',
    quality: 'normal',
    dualGoldenBonus: false,
    hungerRestore: 15,
    hpRestore: 5,
    permanentMaxHpBonus: 0,
    permanentHpSourceIds: [],
    buffs: {},
  };

  recordCookingCodex(codex, dish);
  dish.ingredientIds[0] = 'mutated';
  assert.deepEqual(codex[0].ingredientIds, ['a', 'b']);
});
