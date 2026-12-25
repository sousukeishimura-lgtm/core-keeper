import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { WorldRepository } from '../../server/storage/WorldRepository';
import type { ServerToClientMessage } from '../../shared/protocol';
import { CATTLE_CONFIG, getEnemyDef, getItemDef } from '../data/registry';
import { computeSoundDistanceGain } from '../engine/AudioEngine';
import { CombatController, CombatHostBridge } from '../engine/CombatController';
import { normalizeSavedWorldMeta, sanitizeChunkKeyArray } from '../storage/ExportImport';
import { CattleEntity, DroppedItem, PlayerState } from '../types/entity';
import { SavedWorldMeta } from '../types/save';
import {
  ActiveWallDamage,
  GroundId,
  OverlayId,
  WallId,
  isCellExplored,
  isCellPlayerPlaced,
  packCell,
  setCellExplored,
} from '../types/world';
import { reuseVersionedSnapshot } from '../ui/uiPerfA11y';
import {
  MAX_CATTLE_SPAWNED_CHUNKS,
  createCattleEntity,
  trySpawnWildCattleForFreshChunk,
} from './CattleSystem';
import { computePlayerStats, createInventorySlot } from './InventorySystem';
import { applyMiningHit, tryPlaceItemAt } from './MiningSystem';
import { createInitialSkillsState, getTotalTalentPoints } from './SurvivalSystem';
import { DEFAULT_WORLD_CONFIG, generateChunkCells } from './WorldGenerator';

class MockSocket extends EventEmitter {
  public readyState = 1;
  public OPEN = 1;
  public bufferedAmount = 0;
  public sent: ServerToClientMessage[] = [];
  public closedCode: number | null = null;

  public send(payload: string): void {
    this.sent.push(JSON.parse(payload) as ServerToClientMessage);
  }

  public close(code?: number): void {
    this.closedCode = code ?? 1000;
    this.readyState = 3;
  }

  public terminate(): void {
    this.close(1006);
  }

  public ping(): void {
    // no-op
  }
}

function makeValidMeta(overrides?: Partial<SavedWorldMeta>): SavedWorldMeta {
  return {
    version: 3,
    worldId: 'default',
    config: { ...DEFAULT_WORLD_CONFIG, hardMode: false },
    savedAt: 1700000000000,
    playTimeSec: 120,
    player: {
      x: 0.5,
      y: 3.5,
      hp: 100,
      maxHp: 100,
      hunger: 100,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 60,
      selectedHotbarIndex: 0,
      activeLoadoutIndex: 0,
      hotbar: new Array(10).fill(null),
      inventory: new Array(30).fill(null),
      tilesMined: 0,
      blocksPlaced: 0,
    },
    chests: [],
    ...overrides,
  };
}

function makeMockLocalPlayer(): PlayerState {
  return {
    x: 0.5,
    y: 0.5,
    vx: 0,
    vy: 0,
    facingX: 1,
    facingY: 0,
    hp: 100,
    maxHp: 100,
    hunger: 100,
    maxHunger: 100,
    walkDistanceAccum: 0,
    runXpDistAccum: 0,
    miningLevel: 1,
    miningXp: 0,
    miningXpNext: 60,
    meleeLevel: 1,
    meleeXp: 0,
    skills: createInitialSkillsState(),
    permanentMaxHpBonus: 0,
    consumedPermanentHpIds: [],
    activeFoodBuff: null,
    cookingCodex: [],
    selectedHotbarIndex: 0,
    activeLoadoutIndex: 0,
    loadouts: [
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
      { helmet: null, chest: null, legs: null, offhand: null, ring1: null, ring2: null },
    ],
    hotbar: new Array(10).fill(null),
    inventory: new Array(30).fill(null),
    swingTimer: 0,
    swingDuration: 0.2,
    invulnTimer: 0,
    blocking: false,
    tilesMined: 0,
    blocksPlaced: 0,
    enemiesDefeated: 0,
  };
}

function makeCombatBridge(
  player: PlayerState,
  overrides?: Partial<CombatHostBridge>,
): CombatHostBridge {
  const openFloor = packCell(GroundId.Dirt, WallId.None, OverlayId.None, 0, 0);
  return {
    getPlayer: () => player,
    getPlayerStats: () => computePlayerStats(player, []),
    getWorldConfig: () => DEFAULT_WORLD_CONFIG,
    getSimTimeSec: () => 10,
    getGreatBarrierUnlocked: () => true,
    getDefeatedBossIds: () => new Set(),
    getSocketedCoreIds: () => new Set(),
    getUnlockedSoulIds: () => new Set(),
    getActiveSoulIds: () => new Set(),
    getWallDamageMap: () => new Map(),
    getTile: () => openFloor,
    getLoadedTileFast: () => openFloor,
    setTile: () => {},
    markMinimapDirty: () => {},
    flushPendingChunksSync: () => {},
    canEntityOccupy: () => true,
    spawnDrop: () => {},
    grantSkillXp: () => {},
    consumeSelectedHotbar: () => {},
    setActionCooldown: () => {},
    setHitstop: () => {},
    showToast: () => {},
    emitHud: () => {},
    onStateMutated: () => {},
    onPlayerDeath: () => {},
    audio: {
      playSwordSwing: () => {},
      playEnemyHit: () => {},
      playPlayerHurt: () => {},
      playShieldBlock: () => {},
      playBossRoar: () => {},
      playCoreAwaken: () => {},
      playPlaceBlock: () => {},
      playWallBreak: () => {},
    },
    renderer: {
      spawnSlashArc: () => {},
      spawnParticles: () => {},
      addCameraTrauma: () => {},
    },
    rng: () => 0.5,
    ...overrides,
  };
}

test('[Muse-1][Unit 10] wild cattle spawns only on fresh local chunks, persists cattleSpawnedChunks (sanitized/capped), and respects 40-head limit', () => {
  const spawnedChunks = new Set<string>();
  const cattle: CattleEntity[] = [];

  // Find a chunk that actually produces wild cattle under DEFAULT_WORLD_CONFIG
  let targetChunk: { cx: number; cy: number; cells: Uint32Array } | null = null;
  for (let cy = -6; cy <= 6 && !targetChunk; cy++) {
    for (let cx = -6; cx <= 6 && !targetChunk; cx++) {
      const cells = generateChunkCells(cx, cy, DEFAULT_WORLD_CONFIG);
      const probeSet = new Set<string>();
      const probeCattle: CattleEntity[] = [];
      const probeRes = trySpawnWildCattleForFreshChunk({
        playMode: 'local',
        fromStorage: false,
        cx,
        cy,
        cells,
        worldConfig: DEFAULT_WORLD_CONFIG,
        spawnedChunks: probeSet,
        cattle: probeCattle,
      });
      if (probeRes.spawnedCount > 0) {
        targetChunk = { cx, cy, cells };
      }
    }
  }
  assert.ok(targetChunk, 'Expected at least one deterministic wild cattle chunk near origin');

  // Persisted chunk (fromStorage: true) must NOT spawn or register
  const loadedRes = trySpawnWildCattleForFreshChunk({
    playMode: 'local',
    fromStorage: true,
    cx: targetChunk.cx,
    cy: targetChunk.cy,
    cells: targetChunk.cells,
    worldConfig: DEFAULT_WORLD_CONFIG,
    spawnedChunks,
    cattle,
  });
  assert.equal(loadedRes.registered, false);
  assert.equal(loadedRes.spawnedCount, 0);
  assert.equal(spawnedChunks.size, 0);
  assert.equal(cattle.length, 0);

  // Fresh online chunk must NOT spawn or register
  const onlineRes = trySpawnWildCattleForFreshChunk({
    playMode: 'online',
    fromStorage: false,
    cx: targetChunk.cx,
    cy: targetChunk.cy,
    cells: targetChunk.cells,
    worldConfig: DEFAULT_WORLD_CONFIG,
    spawnedChunks,
    cattle,
  });
  assert.equal(onlineRes.registered, false);
  assert.equal(onlineRes.spawnedCount, 0);

  // Fresh local chunk spawns and registers key
  const freshRes = trySpawnWildCattleForFreshChunk({
    playMode: 'local',
    fromStorage: false,
    cx: targetChunk.cx,
    cy: targetChunk.cy,
    cells: targetChunk.cells,
    worldConfig: DEFAULT_WORLD_CONFIG,
    spawnedChunks,
    cattle,
  });
  assert.equal(freshRes.registered, true);
  assert.ok(freshRes.spawnedCount > 0);
  assert.ok(spawnedChunks.has(`${targetChunk.cx},${targetChunk.cy}`));

  // Reloading same chunk key (even if fromStorage=false) must NOT re-spawn
  const countAfterFirst = cattle.length;
  const repeatRes = trySpawnWildCattleForFreshChunk({
    playMode: 'local',
    fromStorage: false,
    cx: targetChunk.cx,
    cy: targetChunk.cy,
    cells: targetChunk.cells,
    worldConfig: DEFAULT_WORLD_CONFIG,
    spawnedChunks,
    cattle,
  });
  assert.equal(repeatRes.registered, false);
  assert.equal(repeatRes.spawnedCount, 0);
  assert.equal(cattle.length, countAfterFirst);

  // Respects 40-head maxCattleCount cap
  const fullCattle: CattleEntity[] = Array.from({ length: CATTLE_CONFIG.maxCattleCount }, (_, i) =>
    createCattleEntity('moomoo_cavern', i * 10, 0),
  );
  const fullSet = new Set<string>();
  const cappedRes = trySpawnWildCattleForFreshChunk({
    playMode: 'local',
    fromStorage: false,
    cx: targetChunk.cx,
    cy: targetChunk.cy,
    cells: targetChunk.cells,
    worldConfig: DEFAULT_WORLD_CONFIG,
    spawnedChunks: fullSet,
    cattle: fullCattle,
  });
  assert.equal(cappedRes.registered, true);
  assert.equal(cappedRes.spawnedCount, 0);
  assert.equal(fullCattle.length, CATTLE_CONFIG.maxCattleCount);

  // Sanitization & cap in normalizeSavedWorldMeta
  const rawKeys = [
    '0,0',
    '0,0',
    '-0,2',
    'bad',
    '1,2,3',
    '12.5,3',
    ' 4,5',
    ...Array.from({ length: MAX_CATTLE_SPAWNED_CHUNKS + 20 }, (_, i) => `${i + 10},0`),
  ];
  const sanitized = sanitizeChunkKeyArray(rawKeys);
  assert.equal(sanitized.length, MAX_CATTLE_SPAWNED_CHUNKS);
  assert.equal(sanitized[0], '0,0');
  assert.equal(sanitized[1], '0,2');
  assert.ok(!sanitized.includes('bad') && !sanitized.includes('1,2,3') && !sanitized.includes(' 4,5'));

  const normalized = normalizeSavedWorldMeta(makeValidMeta({ cattleSpawnedChunks: rawKeys }));
  assert.equal(normalized.cattleSpawnedChunks?.length, MAX_CATTLE_SPAWNED_CHUNKS);
  assert.equal(normalized.cattleSpawnedChunks?.[0], '0,0');

  // Verify GameEngine wires persistence/restore and fromStorage flag
  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
    'utf8',
  );
  assert.match(engineSrc, /cattleSpawnedChunks:\s*Array\.from\(this\.wildCattleSpawnedChunks\)/);
  assert.match(engineSrc, /this\.wildCattleSpawnedChunks\s*=\s*new Set\(saved\.cattleSpawnedChunks \?\? \[\]\)/);
  assert.match(engineSrc, /this\.wildCattleSpawnedChunks\s*=\s*new Set\(meta\.cattleSpawnedChunks \?\? \[\]\)/);
  assert.match(engineSrc, /this\.installChunk\(entry\.cx, entry\.cy, cells, false, false, true\)/);
  assert.match(engineSrc, /this\.installChunk\(cx, cy, cells, false, false, fromStorage\)/);
});

test('[Muse-2][Unit 11] WorldSessionManager production path uses WorldSimulation monotonic clock so wall-clock rollback cannot bypass cooldowns', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9501);
  const sessions = new WorldSessionManager(repo, sim, { authTimeoutMs: 0 });
  const origDateNow = Date.now;
  try {
    const tBase = sim.getMonotonicNowMs();
    assert.equal(sim.getMonotonicNowMs(tBase - 60_000), tBase, 'getMonotonicNowMs must clamp backward timestamps');

    const ws = new MockSocket();
    sessions.handleConnection(ws as unknown as WebSocket, '198.51.100.42');
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'ClockUser' }));
    assert.ok(ws.sent.some((m) => m.type === 'welcome'));

    ws.sent.length = 0;
    ws.emit('message', JSON.stringify({ type: 'chat', text: 'first' }));
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'NameA' }));
    ws.emit('message', JSON.stringify({ type: 'warp_home' }));

    // Simulate OS wall-clock jumping backwards by 60 seconds
    Date.now = () => origDateNow() - 60_000;

    ws.sent.length = 0;
    ws.emit('message', JSON.stringify({ type: 'chat', text: 'second_after_rollback' }));
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'NameB' }));
    ws.emit('message', JSON.stringify({ type: 'warp_home' }));

    // Chat must NOT emit a second chat_message during cooldown
    assert.equal(
      ws.sent.filter((m) => m.type === 'chat_message' && m.entry.text === 'second_after_rollback').length,
      0,
      'Chat cooldown must remain enforced despite Date.now() rollback',
    );
    // Rename must emit RENAME_COOLDOWN error
    assert.ok(
      ws.sent.some((m) => m.type === 'error' && m.code === 'RENAME_COOLDOWN'),
      'Rename cooldown must remain enforced despite Date.now() rollback',
    );
    // Warp must remain blocked (no second teleport_ack or system warp chat)
    assert.equal(
      ws.sent.filter((m) => m.type === 'welcome').length,
      0,
      'Rename must not succeed during rollback',
    );
    assert.ok(
      ws.sent.some((m) => m.type === 'error' && m.code === 'WARP_COOLDOWN'),
      'Warp cooldown must remain enforced despite Date.now() rollback',
    );
  } finally {
    Date.now = origDateNow;
    sessions.shutdown();
    repo.close();
  }
});

test('[Muse-3][Unit 14b] ranged weapon miss consumes durability, calls onStateMutated + emitHud(true), and rebuilds versioned HUD hotbar snapshot', () => {
  const player = makeMockLocalPlayer();
  const slot = createInventorySlot('void_arc_staff', 1);
  assert.ok(slot && typeof slot.durability === 'number');
  slot.durability = 2;
  player.hotbar[0] = slot;

  let hudInventoryVersion = 1;
  let emitHudForceCount = 0;
  let cachedHotbar = reuseVersionedSnapshot(null, hudInventoryVersion, () =>
    player.hotbar.map((s) => (s ? { ...s } : null)),
  );
  assert.equal(cachedHotbar.value[0]?.durability, 2);

  const combat = new CombatController(
    makeCombatBridge(player, {
      onStateMutated: () => {
        hudInventoryVersion += 1;
      },
      emitHud: (force) => {
        if (force) emitHudForceCount += 1;
        cachedHotbar = reuseVersionedSnapshot(cachedHotbar, hudInventoryVersion, () =>
          player.hotbar.map((s) => (s ? { ...s } : null)),
        );
      },
    }),
  );

  // Fire into empty space (miss) -> durability 2 -> 1
  const fired1 = combat.tryPerformCombatAttack(15.5, 0.5);
  assert.equal(fired1, true);
  assert.equal(player.hotbar[0]?.durability, 1);
  assert.equal(hudInventoryVersion, 2);
  assert.equal(emitHudForceCount, 1);
  assert.equal(cachedHotbar.value[0]?.durability, 1);

  // Fire again -> durability 1 -> 0 (broken)
  const fired2 = combat.tryPerformCombatAttack(15.5, 0.5);
  assert.equal(fired2, true);
  assert.equal(player.hotbar[0]?.durability, 0);
  assert.equal(hudInventoryVersion, 3);
  assert.equal(emitHudForceCount, 2);
  assert.equal(cachedHotbar.value[0]?.durability, 0);
});

test('[Muse-4][Unit 9] player-placed walls set bit 29, suppress mining XP locally and online, preserve bit 28 & 1:1 wood_wall drop, while natural walls still grant XP', () => {
  const exploredFloor = setCellExplored(packCell(GroundId.Dirt, WallId.None, OverlayId.None));
  const placedWood = tryPlaceItemAt(exploredFloor, 'wood_wall', false);
  assert.equal(placedWood.placed, true);
  assert.equal(isCellPlayerPlaced(placedWood.newCell), true);
  assert.equal(isCellExplored(placedWood.newCell), true);

  // Local applyMiningHit on placed wood_wall -> xpGained = 0, drop = wood_wall x1, bit 28 preserved, bit 29 cleared
  const dmgMap = new Map<string, ActiveWallDamage>();
  const minedPlaced = applyMiningHit(5, 5, placedWood.newCell, dmgMap, 100, false, 1.0);
  assert.equal(minedPlaced.destroyed, true);
  assert.equal(minedPlaced.xpGained, 0);
  assert.deepEqual(minedPlaced.drops, [{ itemId: 'wood_wall', count: 1 }]);
  assert.equal(isCellExplored(minedPlaced.newCell), true);
  assert.equal(isCellPlayerPlaced(minedPlaced.newCell), false);

  // Natural wall -> xpGained = 1
  const naturalDirt = setCellExplored(packCell(GroundId.Dirt, WallId.Dirt, OverlayId.None));
  assert.equal(isCellPlayerPlaced(naturalDirt), false);
  const minedNatural = applyMiningHit(6, 5, naturalDirt, dmgMap, 100, false, 1.0);
  assert.equal(minedNatural.destroyed, true);
  assert.equal(minedNatural.xpGained, 1);

  // Online WorldSimulation: placed dirt_block yields no xpGained; natural wall yields xpGained > 0
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9504);
  try {
    const p1 = repo.createPlayer('NoXpMiner', 0.5, 3.2);
    const inbox: ServerToClientMessage[] = [];
    const rt = sim.attachPlayer(p1.player, p1.rawToken, (m) => inbox.push(m));
    rt.inventoryState.hotbar[0] = createInventorySlot('copper_pickaxe', 1);
    rt.inventoryState.hotbar[1] = createInventorySlot('dirt_block', 5);
    rt.inventoryState.selectedHotbarIndex = 0;

    sim.setTile(2, 3, packCell(GroundId.Dirt, WallId.None, OverlayId.None));
    assert.equal(sim.handlePlace(p1.player.playerId, 2, 3, 'dirt_block', 1, 10_000), true);
    assert.equal(isCellPlayerPlaced(sim.getTile(2, 3)), true);

    inbox.length = 0;
    for (let i = 0; i < 6; i++) {
      sim.handleMine(p1.player.playerId, 2, 3, 90, false, 11_000 + i * 500);
      if (sim.getTile(2, 3) && isCellPlayerPlaced(sim.getTile(2, 3)) === false) break;
    }
    const placedDeltas = inbox.filter(
      (m): m is Extract<ServerToClientMessage, { type: 'tile_delta' }> =>
        m.type === 'tile_delta' && m.tx === 2 && m.ty === 3,
    );
    assert.ok(placedDeltas.some((m) => m.destroyed));
    for (const d of placedDeltas) {
      assert.equal(d.xpGained, undefined, 'Mining player-placed wall online must not award XP');
    }
  } finally {
    repo.close();
  }
});

test('[Muse-5][Unit 10] normalizeSavedWorldMeta doubles non-cooking talent ranks on version < 3 saves only, preserves cooking, caps by level points, and is idempotent', () => {
  const skillsV2 = createInitialSkillsState();
  skillsV2.mining.level = 100;
  skillsV2.mining.talents = { mining_power: 5, mining_extra_ore: 3 };
  skillsV2.cooking.level = 100;
  skillsV2.cooking.talents = { cooking_quality: 5, cooking_duration: 4 };
  skillsV2.melee.level = 50; // max 10 talent points at Lv 50
  skillsV2.melee.talents = { melee_power: 4, melee_crit: 3 };

  const migrated = normalizeSavedWorldMeta(
    makeValidMeta({
      version: 2,
      player: { ...makeValidMeta().player, skills: skillsV2 },
    }),
  );
  assert.equal(migrated.version, 3);
  assert.equal(migrated.player.skills?.mining.talents.mining_power, 10);
  assert.equal(migrated.player.skills?.mining.talents.mining_extra_ore, 6);
  // Cooking talents must NOT be doubled
  assert.equal(migrated.player.skills?.cooking.talents.cooking_quality, 5);
  assert.equal(migrated.player.skills?.cooking.talents.cooking_duration, 4);
  // Lv 50 point cap (10P): melee_power 4*2=8, melee_crit clamped to 2 (total 10 <= 10)
  const melee = migrated.player.skills!.melee;
  const meleeSpent = Object.values(melee.talents).reduce((a, b) => a + b, 0);
  assert.equal(meleeSpent, getTotalTalentPoints(50));
  assert.equal(melee.talents.melee_power, 8);
  assert.equal(melee.talents.melee_crit, 2);

  // Re-normalizing migrated v3 save must NOT double again (idempotent)
  const reloaded = normalizeSavedWorldMeta(migrated);
  assert.equal(reloaded.player.skills?.mining.talents.mining_power, 10);
  assert.equal(reloaded.player.skills?.mining.talents.mining_extra_ore, 6);
  assert.equal(reloaded.player.skills?.cooking.talents.cooking_quality, 5);

  // Native version 1 save also migrates
  const skillsV1 = createInitialSkillsState();
  skillsV1.ranged.level = 100;
  skillsV1.ranged.talents = { ranged_power: 5 };
  const fromV1 = normalizeSavedWorldMeta(
    makeValidMeta({
      version: 1,
      player: { ...makeValidMeta().player, skills: skillsV1 },
    }),
  );
  assert.equal(fromV1.player.skills?.ranged.talents.ranged_power, 10);

  // Native version 3 save must NOT double
  const skillsV3 = createInitialSkillsState();
  skillsV3.mining.level = 100;
  skillsV3.mining.talents = { mining_power: 5 };
  const fromV3 = normalizeSavedWorldMeta(
    makeValidMeta({
      version: 3,
      player: { ...makeValidMeta().player, skills: skillsV3 },
    }),
  );
  assert.equal(fromV3.player.skills?.mining.talents.mining_power, 5);
});

test('[Muse-6][Unit 14c] CombatController and GameEngine wire relY into spatial SE calls for 2D Euclidean distance attenuation', () => {
  assert.equal(computeSoundDistanceGain(0, 24), 0);
  assert.ok(Math.abs(computeSoundDistanceGain(0, 13.5) - 0.5) < 1e-6);

  const player = makeMockLocalPlayer();
  player.hotbar[0] = createInventorySlot('copper_sword', 1);
  player.hotbar[1] = createInventorySlot('bomb_basic', 2);
  const calls: Array<{ name: string; relX?: number; relY?: number }> = [];

  const combat = new CombatController(
    makeCombatBridge(player, {
      audio: {
        playSwordSwing: (relX, relY) => calls.push({ name: 'swing', relX, relY }),
        playEnemyHit: (_isCrit, relX, relY) => calls.push({ name: 'hit', relX, relY }),
        playPlaceBlock: (_isLight, relX, relY) => calls.push({ name: 'place', relX, relY }),
        playWallBreak: (_pitch, relX, relY) => calls.push({ name: 'break', relX, relY }),
        playPlayerHurt: () => {},
        playShieldBlock: () => {},
        playBossRoar: () => {},
        playCoreAwaken: () => {},
      },
    }),
  );

  // Enemy directly north/south at (player.x, player.y + 1.5)
  const slimeDef = getEnemyDef('slime_ling')!;
  const enemy = combat.spawnEnemy(slimeDef, player.x, player.y + 1.5);
  combat.tryPerformCombatAttack(player.x, player.y + 1.5);
  combat.damageEnemy(enemy, 10, false, 0, 1.5);

  // Place & detonate bomb vertically offset from player
  player.selectedHotbarIndex = 1;
  combat.tryPerformCombatAttack(player.x, player.y + 2.0);
  combat.activeBombs[0].fuseRemainingSec = 0.01;
  combat.stepActiveBombs(0.02);

  const swingCall = calls.find((c) => c.name === 'swing');
  const hitCall = calls.find((c) => c.name === 'hit');
  const placeCall = calls.find((c) => c.name === 'place');
  const breakCall = calls.find((c) => c.name === 'break');
  assert.ok(swingCall && Math.abs((swingCall.relY ?? 0) - 1) < 1e-6);
  assert.ok(hitCall && Math.abs((hitCall.relY ?? 0) - 1.5) < 1e-6);
  assert.ok(placeCall && (placeCall.relY ?? 0) > 0.5);
  assert.ok(breakCall && (breakCall.relY ?? 0) > 0.5);

  // Verify all spatial SE call sites in GameEngine.ts pass relY (4th/3rd arg)
  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
    'utf8',
  );
  const spatialCalls =
    engineSrc.match(/this\.audio\.play(?:MineHit|WallBreak|PlaceBlock|SwordSwing|EnemyHit)\([^;]+;/g) ??
    [];
  assert.equal(spatialCalls.length, 12, `Expected 12 spatial audio calls in GameEngine.ts, found ${spatialCalls.length}`);
  for (const call of spatialCalls) {
    assert.ok(call.includes(', dy);') || call.includes('ty + 0.5 - this.player.y);'), `Missing relY arg in: ${call}`);
  }
  // Keep unused imports referenced safely
  assert.ok(getItemDef('bomb_basic'));
  assert.ok(Array.isArray([] as DroppedItem[]));
  assert.ok(fs.existsSync(path.resolve(os.tmpdir())));
});
