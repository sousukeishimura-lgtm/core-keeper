import assert from 'node:assert/strict';
import test from 'node:test';
import {
  sanitizeEquipmentLoadoutShared,
  sanitizeInventorySlotShared,
} from '../../shared/protocol';
import { CATTLE_CONFIG } from '../data/registry';
import { consumeSlotDurability, normalizePouches } from './InventorySystem';
import { normalizeSavedWorldMeta, parseImportedSaveFile } from '../storage/ExportImport';
import { SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT } from '../types/world';

function makeValidMeta(overrides?: Partial<SavedWorldMeta>): SavedWorldMeta {
  return {
    version: 3,
    worldId: 'default',
    config: {
      seed: 20260417,
      biomeChaos: 0.75,
      oreDensity: 1.0,
      cavernDensity: 1.0,
      hardMode: false,
    },
    savedAt: 1700000000000,
    playTimeSec: 60,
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

function makeValidChunkBase64(): string {
  const bytes = new Uint8Array(CHUNK_TILE_COUNT * 4);
  bytes[0] = 1;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

test('[P5-01] reinforced iron_helm preserves baseline maxDurability=180 and reinforced=true across normalizeSavedWorldMeta and consumeSlotDurability', () => {
  const meta = makeValidMeta();
  meta.player.loadouts = [
    {
      helmet: {
        itemId: 'iron_helm',
        count: 1,
        durability: 360,
        maxDurability: 180,
        reinforced: true,
      },
      chest: null,
      legs: null,
      ring1: null,
      ring2: null,
      offhand: null,
    },
    { helmet: null, chest: null, legs: null, ring1: null, ring2: null, offhand: null },
    { helmet: null, chest: null, legs: null, ring1: null, ring2: null, offhand: null },
  ];

  const normalized = normalizeSavedWorldMeta(meta);
  const helm = normalized.player.loadouts?.[0].helmet ?? null;
  assert.ok(helm, 'reinforced helmet should survive normalization');
  assert.equal(helm.maxDurability, 180, 'maxDurability must stay at baseline 180 (not 360)');
  assert.equal(helm.durability, 360, 'reinforced durability should stay at 360 (200%)');
  assert.equal(helm.reinforced, true, 'reinforced flag must remain true');

  // Re-normalizing multiple times (simulating repeated reloads) must remain idempotent
  const reloaded = normalizeSavedWorldMeta(normalized);
  const reloadedHelm = reloaded.player.loadouts?.[0].helmet ?? null;
  assert.ok(reloadedHelm);
  assert.equal(reloadedHelm.maxDurability, 180);
  assert.equal(reloadedHelm.durability, 360);
  assert.equal(reloadedHelm.reinforced, true);

  // Consuming 1 durability keeps reinforced active
  consumeSlotDurability(reloadedHelm, 1);
  assert.equal(reloadedHelm.durability, 359);
  assert.equal(reloadedHelm.reinforced, true);

  // Consuming down to <= baseline 180 clears reinforced
  consumeSlotDurability(reloadedHelm, 179);
  assert.equal(reloadedHelm.durability, 180);
  assert.equal(reloadedHelm.reinforced, false);

  // Normalizing a slot with reinforced: true but durability <= baseline strips reinforced
  const staleReinforced = sanitizeInventorySlotShared({
    itemId: 'iron_helm',
    count: 1,
    durability: 180,
    maxDurability: 360,
    reinforced: true,
  });
  assert.ok(staleReinforced);
  assert.equal(staleReinforced.maxDurability, 180);
  assert.equal(staleReinforced.durability, 180);
  assert.equal(staleReinforced.reinforced, undefined);
});

test('[P5-01][P6-06] sanitizeEquipmentLoadoutShared and normalizeSavedWorldMeta reject mismatched equipSlots and clamp count to maxStack', () => {
  const loadout = sanitizeEquipmentLoadoutShared({
    helmet: { itemId: 'iron_chest', count: 5 }, // chestplate in helmet slot -> rejected
    chest: { itemId: 'wood_log', count: 99 }, // non-equippable item -> rejected
    legs: { itemId: 'iron_legs', count: 50 }, // valid slot, count clamped to maxStack=1
    ring1: { itemId: 'mining_ring', count: 3 }, // ring1 in ring1 -> allowed, count=1
    ring2: { itemId: 'mining_ring', count: 2 }, // ring1 item in ring2 -> allowed interchangeably
    offhand: { itemId: 'iron_helm', count: 1 }, // helmet in offhand -> rejected
  });

  assert.equal(loadout.helmet, null);
  assert.equal(loadout.chest, null);
  assert.equal(loadout.legs?.itemId, 'iron_legs');
  assert.equal(loadout.legs?.count, 1);
  assert.equal(loadout.ring1?.itemId, 'mining_ring');
  assert.equal(loadout.ring1?.count, 1);
  assert.equal(loadout.ring2?.itemId, 'mining_ring');
  assert.equal(loadout.ring2?.count, 1);
  assert.equal(loadout.offhand, null);

  // Over-stack clamping in inventory/hotbar via normalizeSavedWorldMeta
  const meta = makeValidMeta();
  meta.player.hotbar[0] = { itemId: 'iron_helm', count: 99 }; // maxStack = 1
  meta.player.hotbar[1] = { itemId: 'wood_log', count: 999999 }; // maxStack = 999
  meta.player.hotbar[2] = { itemId: 'a'.repeat(65), count: 1 }; // itemId > 64 chars
  meta.player.loadouts = [
    {
      helmet: { itemId: 'iron_shield', count: 1 }, // mismatch -> stripped
      chest: { itemId: 'iron_chest', count: 5 }, // valid -> clamped to 1
      legs: null,
      ring1: null,
      ring2: { itemId: 'mining_ring', count: 1 }, // interchangeable ring -> preserved
      offhand: null,
    },
    { helmet: null, chest: null, legs: null, ring1: null, ring2: null, offhand: null },
    { helmet: null, chest: null, legs: null, ring1: null, ring2: null, offhand: null },
  ];

  const normalized = normalizeSavedWorldMeta(meta);
  assert.equal(normalized.player.hotbar[0]?.count, 1);
  assert.equal(normalized.player.hotbar[1]?.count, 999);
  assert.equal(normalized.player.hotbar[2], null);
  assert.equal(normalized.player.loadouts?.[0].helmet, null);
  assert.equal(normalized.player.loadouts?.[0].chest?.itemId, 'iron_chest');
  assert.equal(normalized.player.loadouts?.[0].chest?.count, 1);
  assert.equal(normalized.player.loadouts?.[0].ring2?.itemId, 'mining_ring');
});

test('[P5-04] parseImportedSaveFile rejects >32MB gzip bomb without OOM and rejects unsupported versions and >2048 chunks', async () => {
  // 1) Gzip bomb: 33MB of zeros compresses to ~33KB
  const rawPayload = new Uint8Array(33 * 1024 * 1024);
  const compressedStream = new Blob([rawPayload]).stream().pipeThrough(new CompressionStream('gzip'));
  const compressedBytes = await new Response(compressedStream).arrayBuffer();
  const bombBlob = new Blob([compressedBytes], { type: 'application/gzip' });
  assert.ok(bombBlob.size < 1024 * 1024, 'compressed bomb should be well under 16MB raw limit');

  await assert.rejects(() => parseImportedSaveFile(bombBlob), /32MB/);

  // 2) Unsupported versions (0 and 99)
  for (const badVersion of [0, 99, 1.5, -1]) {
    const badMeta = makeValidMeta({ version: badVersion });
    const blob = new Blob(
      [JSON.stringify({ format: 'abyssal-core-save-v1', meta: badMeta, chunks: [] })],
      { type: 'application/json' },
    );
    await assert.rejects(() => parseImportedSaveFile(blob), /未対応のセーブデータバージョン/);
  }

  // 3) > 2048 chunks
  const tooManyChunks = Array.from({ length: 2049 }, (_, i) => ({
    cx: i,
    cy: 0,
    base64: '',
  }));
  const chunkLimitBlob = new Blob(
    [JSON.stringify({ format: 'abyssal-core-save-v1', meta: makeValidMeta(), chunks: tooManyChunks })],
    { type: 'application/json' },
  );
  await assert.rejects(() => parseImportedSaveFile(chunkLimitBlob), /チャンク数が上限/);
});

test('[P5-04] parseImportedSaveFile accepts v1 save and migrates version to 3', async () => {
  const v1Meta = makeValidMeta({ version: 1 });
  const blob = new Blob(
    [JSON.stringify({ format: 'abyssal-core-save-v1', meta: v1Meta, chunks: [] })],
    { type: 'application/json' },
  );

  const parsed = await parseImportedSaveFile(blob);
  assert.equal(parsed.meta.version, 3);
  assert.equal(parsed.meta.worldId, 'default');
  assert.equal(parsed.meta.config.seed, 20260417);
});

test('[P5-04] normalizeSavedWorldMeta repairs invalid config and strips duplicate chests, unknown/excess cattle, invalid exploredMapChunks, and control chars in mapMarkers', () => {
  const validBase64 = makeValidChunkBase64();
  const manyCattle = Array.from({ length: CATTLE_CONFIG.maxCattleCount + 10 }, (_, i) => ({
    id: `cow_${i}`,
    speciesId: i === 0 ? 'unknown_species_xyz' : 'moomoo_cavern',
    x: i,
    y: 0,
    homeX: Number.NaN,
    homeY: Number.NaN,
    isBaby: 'yes' as unknown as boolean,
    breedingEnabled: 0 as unknown as boolean,
    hungerMeals: -5,
    digestTimerSec: Number.NaN,
    babyMealsDigested: -1,
    cumulativeFeedings: -1,
    breedingCooldownSec: -1,
    colorGene: 'invalid_gene',
    wanderAngle: Number.NaN,
    wanderTimer: Number.NaN,
    totalProduced: -1,
  }));

  const rawMeta = makeValidMeta({
    config: {
      seed: -999,
      biomeChaos: 99,
      oreDensity: Number.NaN,
      cavernDensity: -5,
      hardMode: 'truthy' as unknown as boolean,
    },
    chests: [
      { id: 'chest_a', tx: 1, ty: 2, label: '  \x00秘密\x1fの箱  ', slots: [] },
      { id: 'chest_a', tx: 5, ty: 6, label: 'ID重複', slots: [] }, // duplicate id -> dropped
      { id: 'chest_b', tx: 1, ty: 2, label: '座標重複', slots: [] }, // duplicate coords -> dropped
      { id: 'chest_c', tx: 3, ty: 4, label: '   ', slots: [] }, // empty after trim -> default label
    ],
    cattle: {
      cattle: manyCattle as unknown as NonNullable<SavedWorldMeta['cattle']>['cattle'],
      troughs: [],
      saps: [],
    },
    exploredMapChunks: [
      { cx: 0, cy: 0, base64: validBase64 },
      { cx: 0, cy: 0, base64: validBase64 }, // duplicate coord -> dropped
      { cx: 1, cy: 0, base64: 'not-valid-base64!!!' }, // invalid base64 -> dropped
      { cx: 2, cy: 0, base64: btoa('short') }, // wrong byteLength -> dropped
    ],
    mapMarkers: [
      {
        tx: 1,
        ty: 2,
        kind: 'chest',
        label: `\x00拠点\x07${'あ'.repeat(50)}`,
      },
    ],
  });

  const normalized = normalizeSavedWorldMeta(rawMeta);

  // Config repaired
  assert.equal(normalized.config.seed, 20260417);
  assert.equal(normalized.config.biomeChaos, 2);
  assert.equal(normalized.config.oreDensity, 1.0);
  assert.equal(normalized.config.cavernDensity, 0);
  assert.equal(normalized.config.hardMode, true);

  // Duplicate chests removed & labels sanitized
  assert.equal(normalized.chests?.length, 2);
  assert.equal(normalized.chests?.[0].id, 'chest_a');
  assert.equal(normalized.chests?.[0].label, '秘密の箱');
  assert.equal(normalized.chests?.[1].id, 'chest_c');
  assert.equal(normalized.chests?.[1].label, '木製チェスト');

  // Unknown cattle stripped, count capped at 40, booleans normalized
  assert.equal(normalized.cattle?.cattle.length, CATTLE_CONFIG.maxCattleCount);
  assert.equal(normalized.cattle?.cattle.some((c) => c.speciesId === 'unknown_species_xyz'), false);
  assert.strictEqual(normalized.cattle?.cattle[0].isBaby, true);
  assert.strictEqual(normalized.cattle?.cattle[0].breedingEnabled, false);

  // exploredMapChunks deduplicated & byteLength validated
  assert.equal(normalized.exploredMapChunks?.length, 1);
  assert.equal(normalized.exploredMapChunks?.[0].cx, 0);
  assert.equal(normalized.exploredMapChunks?.[0].cy, 0);

  // mapMarkers control chars stripped & capped at 40 chars
  assert.equal(normalized.mapMarkers?.length, 1);
  assert.equal(normalized.mapMarkers?.[0].label.length, 40);
  assert.equal(/[\u0000-\u001f\u007f]/.test(normalized.mapMarkers?.[0].label ?? ''), false);
  assert.ok(normalized.mapMarkers?.[0].label.startsWith('拠点'));
});

test('[P5-04] normalizePouches strips unknown items, mismatched pouch-kind items, and clamps over-stack counts', () => {
  const pouches = normalizePouches({
    ore: {
      kind: 'ore',
      tier: 'small',
      slots: [
        { itemId: 'copper_ore', count: 50000 }, // valid ore -> clamped to maxStack (999)
        { itemId: 'cave_berry_seed', count: 10 }, // seed in ore pouch -> stripped
        { itemId: 'unknown_ore_xyz', count: 5 }, // unknown item -> stripped
        null,
        null,
      ],
    },
    seed: {
      kind: 'seed',
      tier: 'medium',
      slots: [
        { itemId: 'cave_berry_seed', count: 25 }, // valid seed -> preserved
        { itemId: 'copper_ore', count: 5 }, // ore in seed pouch -> stripped
      ],
    },
  });

  assert.equal(pouches.ore.slots.length, 5);
  assert.equal(pouches.ore.slots[0]?.itemId, 'copper_ore');
  assert.equal(pouches.ore.slots[0]?.count, 999);
  assert.equal(pouches.ore.slots[1], null);
  assert.equal(pouches.ore.slots[2], null);

  assert.equal(pouches.seed.slots.length, 8);
  assert.equal(pouches.seed.slots[0]?.itemId, 'cave_berry_seed');
  assert.equal(pouches.seed.slots[0]?.count, 25);
  assert.equal(pouches.seed.slots[1], null);

  // Also verify normalizeSavedWorldMeta normalizes player.pouches
  const meta = makeValidMeta();
  meta.player.pouches = {
    ore: {
      kind: 'ore',
      tier: 'small',
      slots: [
        { itemId: 'cave_berry_seed', count: 3 },
        { itemId: 'copper_ore', count: 9999 },
        null,
        null,
        null,
      ],
    },
    seed: { kind: 'seed', tier: 'small', slots: [null, null, null, null, null] },
    fish: { kind: 'fish', tier: 'small', slots: [null, null, null, null, null] },
    valuable: { kind: 'valuable', tier: 'small', slots: [null, null, null, null, null] },
  };
  const normalized = normalizeSavedWorldMeta(meta);
  assert.equal(normalized.player.pouches?.ore.slots[0], null);
  assert.equal(normalized.player.pouches?.ore.slots[1]?.itemId, 'copper_ore');
  assert.equal(normalized.player.pouches?.ore.slots[1]?.count, 999);
});
