import assert from 'node:assert/strict';
import test from 'node:test';
import { DASH_CONFIG, createEmptyLoadout } from '../data/registry';
import {
  PersistenceCoordinator,
  SaveManagerLike,
  WorkerPersistenceBridge,
} from '../engine/PersistenceCoordinator';
import { normalizeSavedWorldMeta } from '../storage/ExportImport';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT, ChunkData, chunkKey } from '../types/world';
import {
  createInitialDashState,
  getDashCooldownRatio,
  stepDash,
  tryTriggerDash,
} from './DashSystem';
import { DEFAULT_WORLD_CONFIG } from './WorldGenerator';

function createMockSaveManager(overrides: Partial<SaveManagerLike> = {}): SaveManagerLike {
  return {
    requestPersistentStorage: async () => ({ persisted: true, usedKb: 0 }),
    getStorageUsageKb: async () => 12,
    loadSettings: () => ({ muted: false, lastSeed: 20260417 }),
    saveSettings: () => {},
    saveWorldMeta: async () => true,
    loadWorldMeta: async () => null,
    saveChunkFallback: async () => true,
    loadChunkFallback: async () => null,
    listAllFallbackChunks: async () => [],
    clearWorld: async () => {},
    ...overrides,
  };
}

function createMockBridge(
  overrides: Partial<WorkerPersistenceBridge> = {},
): WorkerPersistenceBridge {
  let reqId = 0;
  return {
    isOpfsWorkerReady: () => true,
    hasWorker: () => true,
    nextRequestId: () => ++reqId,
    postWorker: () => {},
    sendWorkerRequest: async () => null,
    ...overrides,
  };
}

function makeChunk(
  cx: number,
  cy: number,
  fillValue: number,
  overrides: Partial<ChunkData> = {},
): ChunkData {
  const cells = new Uint32Array(CHUNK_TILE_COUNT).fill(fillValue >>> 0);
  return {
    cx,
    cy,
    key: chunkKey(cx, cy),
    cells,
    dirtyMesh: false,
    dirtySave: true,
    dirtyTerrain: false,
    generatedAt: Date.now(),
    ...overrides,
  };
}

function makeBaseSavedMeta(): SavedWorldMeta {
  return {
    version: 3,
    worldId: 'default',
    config: { ...DEFAULT_WORLD_CONFIG, seed: 777 },
    savedAt: Date.now(),
    playTimeSec: 42,
    player: {
      x: 0.5,
      y: 3.2,
      hp: 100,
      maxHp: 100,
      hunger: 80,
      maxHunger: 100,
      miningLevel: 1,
      miningXp: 0,
      miningXpNext: 100,
      meleeLevel: 1,
      meleeXp: 0,
      selectedHotbarIndex: 0,
      activeLoadoutIndex: 0,
      loadouts: [createEmptyLoadout(), createEmptyLoadout(), createEmptyLoadout()],
      hotbar: Array.from({ length: 10 }, () => null),
      inventory: Array.from({ length: 30 }, () => null),
      tilesMined: 0,
      blocksPlaced: 0,
    },
    chests: [],
  };
}

test('[H-1] PersistenceCoordinator.saveSingleChunk skips writing provisional chunks awaiting persisted load', async () => {
  let workerPosts = 0;
  let idbSaves = 0;

  const coord = new PersistenceCoordinator(
    createMockSaveManager({
      saveChunkFallback: async () => {
        idbSaves++;
        return true;
      },
    }),
  );
  const bridge = createMockBridge({
    postWorker: () => {
      workerPosts++;
    },
  });

  const provisional = makeChunk(2, -1, 0x00000101, {
    dirtySave: true,
    awaitingPersistedLoad: true,
  });

  const ok = await coord.saveSingleChunk('default', provisional, bridge);
  assert.equal(ok, true);
  assert.equal(workerPosts, 0, 'Must not post SAVE_CHUNK to OPFS worker while provisional');
  assert.equal(idbSaves, 0, 'Must not write to IndexedDB while provisional');
  assert.equal(provisional.dirtySave, true, 'dirtySave must stay true until persisted load resolves');
  assert.equal(coord.getInFlightOpfsSaveCount(), 0);
});

test('[H-2] PersistenceCoordinator rescues unloaded chunk to IndexedDB when OPFS save fails and drops buffer on success', async () => {
  const rescuedCalls: Array<{ cx: number; cy: number; firstCell: number }> = [];
  let workerPosts = 0;

  const coord = new PersistenceCoordinator(
    createMockSaveManager({
      saveChunkFallback: async (_worldId, cx, cy, cells) => {
        rescuedCalls.push({ cx, cy, firstCell: cells[0] });
        return true;
      },
    }),
  );
  const bridge = createMockBridge({
    postWorker: () => {
      workerPosts++;
    },
  });

  // 1) OPFS write fails after chunk has already been unloaded (activeChunk === undefined)
  const unloadedChunk = makeChunk(4, 5, 0xdeadbeef, { dirtySave: true });
  await coord.saveSingleChunk('default', unloadedChunk, bridge);
  assert.equal(workerPosts, 1);
  assert.equal(coord.getInFlightOpfsSaveCount(), 1);

  const rescued = await coord.handleOpfsChunkSaved('default', 4, 5, false, undefined);
  assert.equal(rescued, true);
  assert.equal(coord.getInFlightOpfsSaveCount(), 0);
  assert.equal(rescuedCalls.length, 1);
  assert.deepEqual(rescuedCalls[0], { cx: 4, cy: 5, firstCell: 0xdeadbeef });

  // 2) OPFS write succeeds -> buffer dropped, no IndexedDB fallback write
  const okChunk = makeChunk(6, 7, 0x12345678, { dirtySave: true });
  await coord.saveSingleChunk('default', okChunk, bridge);
  assert.equal(coord.getInFlightOpfsSaveCount(), 1);

  const ackOk = await coord.handleOpfsChunkSaved('default', 6, 7, true, okChunk);
  assert.equal(ackOk, true);
  assert.equal(coord.getInFlightOpfsSaveCount(), 0);
  assert.equal(rescuedCalls.length, 1, 'Successful OPFS save must not trigger IDB fallback');
});

test('[H-2] PersistenceCoordinator.saveSnapshot dispatches dirty chunk writes before awaiting saveWorldMeta', async () => {
  const events: string[] = [];
  let resolveMeta!: (v: boolean) => void;
  const metaPromise = new Promise<boolean>((resolve) => {
    resolveMeta = resolve;
  });

  const coord = new PersistenceCoordinator(
    createMockSaveManager({
      saveWorldMeta: () => {
        events.push('meta:start');
        return metaPromise.then((v) => {
          events.push('meta:end');
          return v;
        });
      },
    }),
  );
  const bridge = createMockBridge({
    postWorker: (req) => {
      if (req.type === 'SAVE_CHUNK') {
        events.push(`chunk:${req.cx},${req.cy}`);
      }
    },
  });

  const dirtyChunk = makeChunk(1, 0, 0x00000002, { dirtySave: true });
  const provisionalChunk = makeChunk(2, 0, 0x00000003, {
    dirtySave: true,
    awaitingPersistedLoad: true,
  });

  const snapPromise = coord.saveSnapshot(
    'default',
    makeBaseSavedMeta(),
    [dirtyChunk, provisionalChunk],
    bridge,
  );

  // Even before metaPromise resolves, dirtyChunk must already have been posted to the worker
  assert.deepEqual(events, ['chunk:1,0', 'meta:start']);
  resolveMeta(true);

  const res = await snapPromise;
  assert.equal(res.metaSaved, true);
  assert.equal(res.chunkSaveFailures, 0);
  assert.deepEqual(events, ['chunk:1,0', 'meta:start', 'meta:end']);
});

test('[M-1] normalizeSavedWorldMeta preserves chest.locked and defensively sanitizes corrupted food/optional fields', () => {
  const rawMeta = makeBaseSavedMeta() as unknown as Record<string, unknown>;
  const player = rawMeta.player as Record<string, unknown>;
  player.hotbar = [
    {
      itemId: 'cooked_meal',
      count: 2,
      cookedData: {
        pairKey: 'cave_berry+glow_mushroom',
        ingredientIds: ['cave_berry', 'glow_mushroom'],
        dishName: '光るベリーシチュー',
        quality: 'invalid_tier',
        dualGoldenBonus: true,
        hungerRestore: Number.NaN,
        hpRestore: 35,
        permanentMaxHpBonus: -10,
        permanentHpSourceIds: ['amber_larva', 123, null],
        buffs: { damagePct: 0.15, moveSpeedPct: Number.POSITIVE_INFINITY, durationSec: 180 },
      },
    },
    {
      itemId: 'cooked_meal',
      count: 1,
      // Malformed cookedData (missing ingredientIds pair) -> stripped cleanly without crashing
      cookedData: { pairKey: '', ingredientIds: ['only_one'] },
    },
  ];
  player.activeFoodBuff = {
    dishName: '深淵スープ',
    quality: 'rare',
    remainingSec: 45,
    maxDurationSec: 120,
    buffs: { critPct: 0.1, armorFlat: Number.NaN },
  };
  player.cookingCodex = [
    {
      pairKey: 'cave_berry+slime_meat',
      ingredientIds: ['cave_berry', 'slime_meat'],
      dishName: 'ベリーゼリー煮',
      bestQuality: 'epic',
      timesCooked: 3,
    },
    { broken: true },
  ];
  player.permanentMaxHpBonus = -50;
  player.consumedPermanentHpIds = ['amber_larva', 999, ''];

  rawMeta.chests = [
    {
      id: 'chest_2_3',
      tx: 2,
      ty: 3,
      label: '金庫',
      locked: true,
      slots: [{ itemId: 'copper_ore', count: 5 }],
    },
    {
      id: 'chest_4_5',
      tx: 4,
      ty: 5,
      label: '通常箱',
      locked: false,
      slots: [],
    },
  ];
  rawMeta.defeatedBossIds = ['slime_king', null, 42];
  rawMeta.mapMarkers = [
    { tx: 2, ty: 3, kind: 'chest', label: '金庫', color: '#f59e0b' },
    { tx: 'oops', ty: 0, kind: 'invalid_kind', label: 'x', color: '#000' },
  ];
  rawMeta.cattle = {
    cattle: 'corrupted_not_array',
    troughs: null,
    saps: undefined,
  };

  const normalized = normalizeSavedWorldMeta(rawMeta as unknown as SavedWorldMeta);

  assert.ok(normalized.chests);
  assert.equal(normalized.chests.length, 2);
  assert.equal(normalized.chests[0].locked, true, 'chest.locked === true must be preserved');
  assert.equal(normalized.chests[1].locked, false);

  const cookedSlot = normalized.player.hotbar[0];
  assert.ok(cookedSlot?.cookedData);
  assert.equal(cookedSlot.cookedData.quality, 'normal');
  assert.equal(cookedSlot.cookedData.hungerRestore, 0);
  assert.equal(cookedSlot.cookedData.hpRestore, 35);
  assert.equal(cookedSlot.cookedData.permanentMaxHpBonus, 0);
  assert.deepEqual(cookedSlot.cookedData.permanentHpSourceIds, ['amber_larva']);
  assert.deepEqual(cookedSlot.cookedData.buffs, { damagePct: 0.15, durationSec: 180 });

  const brokenCookedSlot = normalized.player.hotbar[1];
  assert.ok(brokenCookedSlot);
  assert.equal(brokenCookedSlot.cookedData, undefined);

  assert.ok(normalized.player.activeFoodBuff);
  assert.equal(normalized.player.activeFoodBuff.remainingSec, 45);
  assert.deepEqual(normalized.player.activeFoodBuff.buffs, { critPct: 0.1 });

  assert.equal(normalized.player.cookingCodex?.length, 1);
  assert.equal(normalized.player.permanentMaxHpBonus, 0);
  assert.deepEqual(normalized.player.consumedPermanentHpIds, ['amber_larva']);

  assert.deepEqual(normalized.defeatedBossIds, ['slime_king']);
  assert.equal(normalized.mapMarkers?.length, 1);
  assert.equal(normalized.mapMarkers?.[0].label, '金庫');
  assert.deepEqual(normalized.cattle, { cattle: [], troughs: [], saps: [] });
});

test('DashSystem triggers along movement or facing direction, enforces cooldown, and decays ratio cleanly', () => {
  assert.ok(DASH_CONFIG.durationSec > 0);
  assert.ok(DASH_CONFIG.speedMultiplier > 1);
  assert.ok(DASH_CONFIG.invulnSec >= DASH_CONFIG.durationSec);
  assert.ok(DASH_CONFIG.cooldownSec > DASH_CONFIG.durationSec);

  const state = createInitialDashState();
  assert.equal(getDashCooldownRatio(state, DASH_CONFIG), 0);

  // 1) Moving diagonally normalizes dash vector
  const started = tryTriggerDash(state, 1, 1, 0, -1, DASH_CONFIG);
  assert.equal(started, true);
  assert.ok(Math.abs(Math.hypot(state.dirX, state.dirY) - 1) < 1e-6);
  assert.ok(state.dirX > 0.7 && state.dirY > 0.7);
  assert.equal(getDashCooldownRatio(state, DASH_CONFIG), 1);

  // 2) Cannot double-trigger while active or on cooldown
  assert.equal(tryTriggerDash(state, -1, 0, -1, 0, DASH_CONFIG), false);

  // 3) Step through dash duration -> emits velocity and afterimage particles
  const baseSpeed = 5.4;
  let afterimages = 0;
  let dashingTicks = 0;
  for (let i = 0; i < 6; i++) {
    const res = stepDash(state, 0.04, baseSpeed, DASH_CONFIG);
    if (res.isDashing) {
      dashingTicks++;
      assert.ok(
        Math.abs(Math.hypot(res.vx, res.vy) - baseSpeed * DASH_CONFIG.speedMultiplier) < 1e-4,
      );
      if (res.emitAfterimage) afterimages++;
    }
  }
  assert.ok(dashingTicks >= 4);
  assert.ok(afterimages >= 3);

  // After 0.24s (> durationSec 0.16s), dash velocity stops but cooldown remains active
  const postDash = stepDash(state, 0.04, baseSpeed, DASH_CONFIG);
  assert.equal(postDash.isDashing, false);
  const midRatio = getDashCooldownRatio(state, DASH_CONFIG);
  assert.ok(midRatio > 0 && midRatio < 1);
  assert.equal(tryTriggerDash(state, 0, 0, 1, 0, DASH_CONFIG), false);

  // 4) Advance past remaining cooldown -> ready again and stationary fallback uses facing vector
  stepDash(state, DASH_CONFIG.cooldownSec, baseSpeed, DASH_CONFIG);
  assert.equal(getDashCooldownRatio(state, DASH_CONFIG), 0);

  const stationaryStarted = tryTriggerDash(state, 0, 0, -1, 0, DASH_CONFIG);
  assert.equal(stationaryStarted, true);
  assert.equal(state.dirX, -1);
  assert.equal(state.dirY, 0);
});
