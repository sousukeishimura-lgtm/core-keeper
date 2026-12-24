import {
  VALID_FOOD_QUALITIES,
  finiteOr,
  sanitizeCookedDishData,
  sanitizeFoodBuffSpec,
  sanitizeStringArray,
} from '../../shared/protocol';
import { getItemDef } from '../data/registry';
import { ActiveFoodBuff, CookingCodexEntry, WorldMapMarker } from '../types/entity';
import { FoodQuality } from '../types/item';
import { ExportedSaveBundle, SavedWorldMeta } from '../types/save';
import { CHUNK_TILE_COUNT } from '../types/world';

const EXPECTED_CHUNK_BYTE_LENGTH = CHUNK_TILE_COUNT * 4;

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, i + step));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(b64: string): ArrayBuffer {
  let binary: string;
  try {
    binary = atob(b64);
  } catch {
    throw new Error('チャンクデータのBase64デコードに失敗しました');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

export async function serializeSaveBundleToGzip(
  meta: SavedWorldMeta,
  chunks: { cx: number; cy: number; buffer: ArrayBuffer }[],
): Promise<Blob> {
  const bundle: ExportedSaveBundle = {
    format: 'abyssal-core-save-v1',
    meta,
    chunks: chunks.map((c) => ({
      cx: c.cx,
      cy: c.cy,
      base64: arrayBufferToBase64(c.buffer),
    })),
  };

  const jsonBytes = new TextEncoder().encode(JSON.stringify(bundle));

  if (typeof CompressionStream !== 'undefined') {
    const stream = new Blob([jsonBytes]).stream().pipeThrough(new CompressionStream('gzip'));
    const compressed = await new Response(stream).arrayBuffer();
    return new Blob([compressed], { type: 'application/gzip' });
  }

  return new Blob([jsonBytes], { type: 'application/json' });
}

export async function parseImportedSaveFile(file: Blob): Promise<{
  meta: SavedWorldMeta;
  chunks: { cx: number; cy: number; buffer: ArrayBuffer }[];
}> {
  const raw = await file.arrayBuffer();
  const bytes = new Uint8Array(raw);
  let text: string;

  // Detect gzip magic header (0x1f, 0x8b)
  const isGzip = bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
  if (isGzip) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('このブラウザは圧縮セーブデータ（gzip）の読み込みに対応していません');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
    const decompressed = await new Response(stream).arrayBuffer();
    text = new TextDecoder().decode(decompressed);
  } else {
    text = new TextDecoder().decode(bytes);
  }

  let parsed: ExportedSaveBundle;
  try {
    parsed = JSON.parse(text) as ExportedSaveBundle;
  } catch {
    throw new Error('セーブデータのJSON解析に失敗しました');
  }

  if (
    !parsed ||
    typeof parsed !== 'object' ||
    parsed.format !== 'abyssal-core-save-v1' ||
    !parsed.meta ||
    typeof parsed.meta !== 'object' ||
    !Array.isArray(parsed.chunks)
  ) {
    throw new Error('無効なセーブデータ形式です');
  }

  const seed = parsed.meta.config?.seed;
  if (typeof seed !== 'number' || !Number.isFinite(seed)) {
    throw new Error('無効なワールドシード値が含まれています');
  }

  const player = parsed.meta.player;
  if (
    !player ||
    typeof player !== 'object' ||
    !Array.isArray(player.hotbar) ||
    !Array.isArray(player.inventory)
  ) {
    throw new Error('プレイヤーデータが破損または欠落しています');
  }

  const decodedChunks: { cx: number; cy: number; buffer: ArrayBuffer }[] = [];
  for (const c of parsed.chunks) {
    if (
      !c ||
      typeof c !== 'object' ||
      !Number.isInteger(c.cx) ||
      !Number.isInteger(c.cy) ||
      typeof c.base64 !== 'string'
    ) {
      throw new Error('チャンク座標またはデータ形式が不正です');
    }
    const buffer = base64ToArrayBuffer(c.base64);
    if (buffer.byteLength !== EXPECTED_CHUNK_BYTE_LENGTH) {
      throw new Error(
        `チャンク (${c.cx}, ${c.cy}) のサイズが不正です (${buffer.byteLength}B / 期待値 ${EXPECTED_CHUNK_BYTE_LENGTH}B)`,
      );
    }
    decodedChunks.push({
      cx: c.cx,
      cy: c.cy,
      buffer,
    });
  }

  return {
    meta: normalizeSavedWorldMeta(parsed.meta),
    chunks: decodedChunks,
  };
}

const EQUIP_KEYS = ['helmet', 'chest', 'legs', 'offhand', 'ring1', 'ring2'] as const;
const VALID_MARKER_KINDS = new Set<WorldMapMarker['kind']>([
  'chest',
  'station',
  'cooking_pot',
  'boulder',
  'generator',
  'ranch',
]);


function sanitizeActiveFoodBuff(raw: unknown): ActiveFoodBuff | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.dishName !== 'string' || obj.dishName.length === 0) return null;
  const maxDurationSec = finiteOr(obj.maxDurationSec, 0, 0, 86400);
  const remainingSec = finiteOr(obj.remainingSec, 0, 0, maxDurationSec || 86400);
  if (remainingSec <= 0 || maxDurationSec <= 0) return null;
  const quality: FoodQuality = VALID_FOOD_QUALITIES.has(obj.quality as FoodQuality)
    ? (obj.quality as FoodQuality)
    : 'normal';
  return {
    dishName: obj.dishName,
    quality,
    remainingSec,
    maxDurationSec,
    buffs: sanitizeFoodBuffSpec(obj.buffs),
  };
}

function sanitizeCookingCodex(raw: unknown): CookingCodexEntry[] {
  if (!Array.isArray(raw)) return [];
  const out: CookingCodexEntry[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    if (typeof obj.pairKey !== 'string' || typeof obj.dishName !== 'string') continue;
    if (
      !Array.isArray(obj.ingredientIds) ||
      obj.ingredientIds.length !== 2 ||
      typeof obj.ingredientIds[0] !== 'string' ||
      typeof obj.ingredientIds[1] !== 'string'
    ) {
      continue;
    }
    const bestQuality: FoodQuality = VALID_FOOD_QUALITIES.has(obj.bestQuality as FoodQuality)
      ? (obj.bestQuality as FoodQuality)
      : 'normal';
    out.push({
      pairKey: obj.pairKey,
      ingredientIds: [obj.ingredientIds[0], obj.ingredientIds[1]],
      dishName: obj.dishName,
      bestQuality,
      timesCooked: Math.max(1, Math.round(finiteOr(obj.timesCooked, 1, 1))),
    });
  }
  return out;
}

function sanitizeSlot(raw: unknown): SavedWorldMeta['player']['hotbar'][number] {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.itemId !== 'string' || obj.itemId.length === 0) return null;
  const sanitizedCooked =
    obj.cookedData !== undefined ? sanitizeCookedDishData(obj.cookedData) : null;
  const def = getItemDef(obj.itemId);
  if (!sanitizedCooked && !def) return null;
  const count =
    typeof obj.count === 'number' && Number.isFinite(obj.count)
      ? Math.max(1, Math.floor(obj.count))
      : 1;
  const slot: NonNullable<SavedWorldMeta['player']['hotbar'][number]> = {
    itemId: obj.itemId,
    count,
  };
  if (def && typeof def.maxDurability === 'number' && def.maxDurability > 0) {
    const reinforced = obj.reinforced === true;
    const cap = reinforced ? def.maxDurability * 2 : def.maxDurability;
    slot.maxDurability = cap;
    slot.durability =
      typeof obj.durability === 'number' && Number.isFinite(obj.durability)
        ? Math.max(0, Math.min(cap, Math.round(obj.durability)))
        : cap;
    if (reinforced) {
      slot.reinforced = true;
    }
  }
  if (sanitizedCooked) {
    slot.cookedData = sanitizedCooked;
  }
  return slot;
}

function normalizeSlotArray(raw: unknown, exactLength: number): SavedWorldMeta['player']['hotbar'] {
  const src = Array.isArray(raw) ? raw : [];
  const out: SavedWorldMeta['player']['hotbar'] = new Array(exactLength).fill(null);
  const limit = Math.min(src.length, exactLength);
  for (let i = 0; i < limit; i++) {
    out[i] = sanitizeSlot(src[i]);
  }
  return out;
}

function createNormalizedLoadout(raw: unknown): NonNullable<SavedWorldMeta['player']['loadouts']>[number] {
  const src = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const loadout: NonNullable<SavedWorldMeta['player']['loadouts']>[number] = {
    helmet: null,
    chest: null,
    legs: null,
    offhand: null,
    ring1: null,
    ring2: null,
  };
  for (const key of EQUIP_KEYS) {
    loadout[key] = sanitizeSlot(src[key]);
  }
  return loadout;
}


/**
 * Pure defensive normalizer for imported or loaded SavedWorldMeta:
 * - Enforces exact array lengths: hotbar (10), inventory (30), loadouts (3), chest slots (18)
 * - Clamps activeLoadoutIndex (0..2) and selectedHotbarIndex (0..9)
 * - Sanitizes player coordinates, HP, hunger, playTimeSec, cookedData, activeFoodBuff against NaN/corruption
 * - Preserves chest.locked, drops malformed chests, and normalizes optional arrays & automation/cattle sub-arrays
 */
export function normalizeSavedWorldMeta(meta: SavedWorldMeta): SavedWorldMeta {
  const p = meta.player;
  const rawMaxHp = typeof p.maxHp === 'number' && Number.isFinite(p.maxHp) && p.maxHp >= 1 ? p.maxHp : 100;
  const maxHp = Math.round(finiteOr(rawMaxHp, 100, 1, 100000));
  const rawHp = typeof p.hp === 'number' && Number.isFinite(p.hp) && p.hp >= 0 ? p.hp : maxHp;
  const hp = Math.round(finiteOr(rawHp, maxHp, 0, maxHp));
  const rawMaxHunger =
    typeof p.maxHunger === 'number' && Number.isFinite(p.maxHunger) && p.maxHunger >= 1 ? p.maxHunger : 100;
  const maxHunger = Math.round(finiteOr(rawMaxHunger, 100, 1, 1000));
  const hunger = finiteOr(p.hunger, maxHunger, 0, maxHunger);

  const rawLoadouts = Array.isArray(p.loadouts) ? p.loadouts : [];
  const loadouts: [
    ReturnType<typeof createNormalizedLoadout>,
    ReturnType<typeof createNormalizedLoadout>,
    ReturnType<typeof createNormalizedLoadout>,
  ] = [
    createNormalizedLoadout(rawLoadouts[0]),
    createNormalizedLoadout(rawLoadouts[1]),
    createNormalizedLoadout(rawLoadouts[2]),
  ];

  const normalizedPlayer: SavedWorldMeta['player'] = {
    ...p,
    x: finiteOr(p.x, 0.5, -100000, 100000),
    y: finiteOr(p.y, 3.5, -100000, 100000),
    hp,
    maxHp,
    hunger,
    maxHunger,
    miningLevel: Math.round(finiteOr(p.miningLevel, 1, 1, 100)),
    miningXp: Math.round(finiteOr(p.miningXp, 0, 0)),
    miningXpNext: Math.round(finiteOr(p.miningXpNext, 60, 1)),
    permanentMaxHpBonus: Math.round(finiteOr(p.permanentMaxHpBonus, 0, 0, 10000)),
    consumedPermanentHpIds: sanitizeStringArray(p.consumedPermanentHpIds),
    activeFoodBuff: sanitizeActiveFoodBuff(p.activeFoodBuff),
    cookingCodex: sanitizeCookingCodex(p.cookingCodex),
    selectedHotbarIndex: Math.floor(finiteOr(p.selectedHotbarIndex, 0, 0, 9)),
    activeLoadoutIndex: Math.floor(finiteOr(p.activeLoadoutIndex, 0, 0, 2)),
    loadouts,
    hotbar: normalizeSlotArray(p.hotbar, 10),
    inventory: normalizeSlotArray(p.inventory, 30),
    tilesMined: Math.round(finiteOr(p.tilesMined, 0, 0)),
    blocksPlaced: Math.round(finiteOr(p.blocksPlaced, 0, 0)),
    enemiesDefeated: Math.round(finiteOr(p.enemiesDefeated, 0, 0)),
  };

  const rawChests = Array.isArray(meta.chests) ? meta.chests : [];
  const normalizedChests: NonNullable<SavedWorldMeta['chests']> = [];
  for (const c of rawChests) {
    if (!c || typeof c !== 'object') continue;
    const tx = finiteOr(c.tx, NaN);
    const ty = finiteOr(c.ty, NaN);
    if (!Number.isInteger(tx) || !Number.isInteger(ty)) continue;
    const chest: NonNullable<SavedWorldMeta['chests']>[number] = {
      id: typeof c.id === 'string' && c.id.length > 0 ? c.id : `chest_${tx}_${ty}`,
      tx,
      ty,
      label: typeof c.label === 'string' && c.label.length > 0 ? c.label : '木製チェスト',
      slots: normalizeSlotArray(c.slots, 18),
    };
    if (typeof c.locked === 'boolean') {
      chest.locked = c.locked;
    }
    normalizedChests.push(chest);
  }

  let normalizedAutomation = meta.automation;
  if (normalizedAutomation && typeof normalizedAutomation === 'object') {
    const validDevices = Array.isArray(normalizedAutomation.devices)
      ? normalizedAutomation.devices.filter(
          (d) =>
            Boolean(
              d &&
                typeof d === 'object' &&
                typeof d.key === 'string' &&
                Number.isInteger(d.tx) &&
                Number.isInteger(d.ty) &&
                typeof d.kind === 'string' &&
                typeof d.dir === 'number' &&
                Number.isInteger(d.dir) &&
                d.dir >= 0 &&
                d.dir <= 3,
            ),
        )
      : [];
    const validBoulders = Array.isArray(normalizedAutomation.boulders)
      ? normalizedAutomation.boulders.filter(
          (b) =>
            Boolean(
              b &&
                typeof b === 'object' &&
                typeof b.key === 'string' &&
                Number.isInteger(b.tx) &&
                Number.isInteger(b.ty) &&
                typeof b.oreItemId === 'string' &&
                typeof b.remaining === 'number' &&
                Number.isFinite(b.remaining) &&
                b.remaining >= 0 &&
                typeof b.maxReserve === 'number' &&
                Number.isFinite(b.maxReserve) &&
                b.maxReserve > 0,
            ),
        )
      : [];
    const validFurnaces = Array.isArray(normalizedAutomation.furnaces)
      ? normalizedAutomation.furnaces.filter(
          (f) =>
            Boolean(
              f &&
                typeof f === 'object' &&
                typeof f.key === 'string' &&
                Number.isInteger(f.tx) &&
                Number.isInteger(f.ty) &&
                typeof f.inputCount === 'number' &&
                Number.isFinite(f.inputCount) &&
                f.inputCount >= 0 &&
                typeof f.outputCount === 'number' &&
                Number.isFinite(f.outputCount) &&
                f.outputCount >= 0,
            ),
        )
      : [];
    normalizedAutomation = {
      ...normalizedAutomation,
      devices: validDevices,
      boulders: validBoulders,
      furnaces: validFurnaces,
    };
  } else if (normalizedAutomation !== undefined) {
    normalizedAutomation = undefined;
  }

  let normalizedCattle = meta.cattle;
  if (normalizedCattle && typeof normalizedCattle === 'object') {
    const validGenes = new Set(['standard', 'golden', 'prism', 'abyssal']);
    const validCattle = Array.isArray(normalizedCattle.cattle)
      ? normalizedCattle.cattle
          .filter(
            (c) =>
              Boolean(
                c &&
                  typeof c === 'object' &&
                  typeof c.id === 'string' &&
                  typeof c.speciesId === 'string' &&
                  typeof c.x === 'number' &&
                  Number.isFinite(c.x) &&
                  typeof c.y === 'number' &&
                  Number.isFinite(c.y),
              ),
          )
          .map((c) => ({
            ...c,
            homeX: finiteOr(c.homeX, c.x),
            homeY: finiteOr(c.homeY, c.y),
            hungerMeals: Math.max(0, Math.round(finiteOr(c.hungerMeals, 0, 0, 100))),
            digestTimerSec: finiteOr(c.digestTimerSec, 0, 0, 3600),
            babyMealsDigested: Math.max(0, Math.round(finiteOr(c.babyMealsDigested, 0, 0, 100))),
            cumulativeFeedings: Math.max(0, Math.round(finiteOr(c.cumulativeFeedings, 0, 0, 100000))),
            breedingCooldownSec: finiteOr(c.breedingCooldownSec, 0, 0, 86400),
            colorGene: validGenes.has(c.colorGene) ? c.colorGene : 'standard',
            wanderAngle: finiteOr(c.wanderAngle, 0),
            wanderTimer: finiteOr(c.wanderTimer, 0, 0, 60),
            totalProduced: Math.max(0, Math.round(finiteOr(c.totalProduced, 0, 0, 100000))),
          }))
      : [];
    const validTroughs = Array.isArray(normalizedCattle.troughs)
      ? normalizedCattle.troughs
          .filter(
            (t) =>
              Boolean(
                t &&
                  typeof t === 'object' &&
                  typeof t.key === 'string' &&
                  Number.isInteger(t.tx) &&
                  Number.isInteger(t.ty),
              ),
          )
          .map((t) => ({
            ...t,
            feedItemId:
              typeof t.feedItemId === 'string' && getItemDef(t.feedItemId) ? t.feedItemId : null,
            count: Math.max(0, Math.round(finiteOr(t.count, 0, 0, 999))),
          }))
      : [];
    const validSaps = Array.isArray(normalizedCattle.saps)
      ? normalizedCattle.saps
          .filter(
            (s) =>
              Boolean(
                s &&
                  typeof s === 'object' &&
                  typeof s.key === 'string' &&
                  Number.isInteger(s.tx) &&
                  Number.isInteger(s.ty),
              ),
          )
          .map((s) => ({
            ...s,
            charges: Math.max(0, Math.round(finiteOr(s.charges, 0, 0, 100))),
            bugTimerSec: finiteOr(s.bugTimerSec, 0, 0, 3600),
          }))
      : [];
    normalizedCattle = {
      cattle: validCattle,
      troughs: validTroughs,
      saps: validSaps,
    };
  } else if (normalizedCattle !== undefined) {
    normalizedCattle = undefined;
  }

  let normalizedCookingPot = meta.cookingPot;
  if (normalizedCookingPot && typeof normalizedCookingPot === 'object') {
    const rawIn1 = normalizedCookingPot.input1;
    const rawIn2 = normalizedCookingPot.input2;
    const sanitizedOut =
      normalizedCookingPot.outputDish !== undefined
        ? sanitizeCookedDishData(normalizedCookingPot.outputDish)
        : null;
    const outCount = sanitizedOut
      ? Math.max(1, Math.round(finiteOr(normalizedCookingPot.outputCount, 1, 0, 999)))
      : 0;
    normalizedCookingPot = {
      input1: typeof rawIn1 === 'string' && getItemDef(rawIn1) ? rawIn1 : null,
      input2: typeof rawIn2 === 'string' && getItemDef(rawIn2) ? rawIn2 : null,
      outputDish: sanitizedOut,
      outputCount: outCount,
      xpAwarded: Boolean(normalizedCookingPot.xpAwarded),
    };
  } else if (normalizedCookingPot !== undefined) {
    normalizedCookingPot = undefined;
  }

  const normalizedExploredChunks = Array.isArray(meta.exploredMapChunks)
    ? meta.exploredMapChunks.filter(
        (c): c is NonNullable<SavedWorldMeta['exploredMapChunks']>[number] =>
          Boolean(
            c &&
              typeof c === 'object' &&
              Number.isInteger(c.cx) &&
              Number.isInteger(c.cy) &&
              typeof c.base64 === 'string' &&
              c.base64.length > 0,
          ),
      )
    : undefined;

  const normalizedMapMarkers = Array.isArray(meta.mapMarkers)
    ? meta.mapMarkers.filter(
        (m): m is WorldMapMarker =>
          Boolean(
            m &&
              typeof m === 'object' &&
              Number.isInteger(m.tx) &&
              Number.isInteger(m.ty) &&
              VALID_MARKER_KINDS.has(m.kind) &&
              typeof m.label === 'string',
          ),
      )
    : undefined;

  return {
    ...meta,
    worldId: 'default',
    playTimeSec: finiteOr(meta.playTimeSec, 0, 0),
    savedAt: finiteOr(meta.savedAt, Date.now(), 0),
    player: normalizedPlayer,
    chests: normalizedChests,
    defeatedBossIds:
      meta.defeatedBossIds !== undefined ? sanitizeStringArray(meta.defeatedBossIds) : undefined,
    socketedCoreIds:
      meta.socketedCoreIds !== undefined ? sanitizeStringArray(meta.socketedCoreIds) : undefined,
    unlockedSoulIds:
      meta.unlockedSoulIds !== undefined ? sanitizeStringArray(meta.unlockedSoulIds) : undefined,
    activeSoulIds:
      meta.activeSoulIds !== undefined ? sanitizeStringArray(meta.activeSoulIds) : undefined,
    depletedBoulderTiles:
      meta.depletedBoulderTiles !== undefined
        ? sanitizeStringArray(meta.depletedBoulderTiles)
        : undefined,
    exploredMapChunks: normalizedExploredChunks,
    mapMarkers: normalizedMapMarkers,
    cookingPot: normalizedCookingPot,
    automation: normalizedAutomation,
    cattle: normalizedCattle,
  };
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
