import { getItemDef } from '../data/registry';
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

function sanitizeSlot(raw: unknown): SavedWorldMeta['player']['hotbar'][number] {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.itemId !== 'string' || obj.itemId.length === 0) return null;
  const hasCookedData = Boolean(obj.cookedData && typeof obj.cookedData === 'object');
  if (!hasCookedData && !getItemDef(obj.itemId)) return null;
  const count = typeof obj.count === 'number' && Number.isFinite(obj.count)
    ? Math.max(1, Math.floor(obj.count))
    : 1;
  const slot: NonNullable<SavedWorldMeta['player']['hotbar'][number]> = {
    itemId: obj.itemId,
    count,
  };
  if (typeof obj.durability === 'number' && Number.isFinite(obj.durability)) {
    slot.durability = Math.max(0, Math.round(obj.durability));
  }
  if (typeof obj.maxDurability === 'number' && Number.isFinite(obj.maxDurability)) {
    slot.maxDurability = Math.max(1, Math.round(obj.maxDurability));
  }
  if (typeof obj.reinforced === 'boolean') {
    slot.reinforced = obj.reinforced;
  }
  if (obj.cookedData && typeof obj.cookedData === 'object') {
    slot.cookedData = obj.cookedData as NonNullable<typeof slot.cookedData>;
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

function finiteOr(val: unknown, fallback: number, min?: number, max?: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  const low = min !== undefined ? Math.max(min, n) : n;
  return max !== undefined ? Math.min(max, low) : low;
}

/**
 * Pure defensive normalizer for imported or loaded SavedWorldMeta:
 * - Enforces exact array lengths: hotbar (10), inventory (30), loadouts (3), chest slots (18)
 * - Clamps activeLoadoutIndex (0..2) and selectedHotbarIndex (0..9)
 * - Sanitizes player coordinates, HP, hunger, playTimeSec against NaN/Infinity
 * - Drops malformed chests and guards automation sub-arrays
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
    normalizedChests.push({
      id: typeof c.id === 'string' && c.id.length > 0 ? c.id : `chest_${tx}_${ty}`,
      tx,
      ty,
      label: typeof c.label === 'string' && c.label.length > 0 ? c.label : '木製チェスト',
      slots: normalizeSlotArray(c.slots, 18),
    });
  }

  let normalizedAutomation = meta.automation;
  if (normalizedAutomation && typeof normalizedAutomation === 'object') {
    normalizedAutomation = {
      ...normalizedAutomation,
      devices: Array.isArray(normalizedAutomation.devices) ? normalizedAutomation.devices : [],
      boulders: Array.isArray(normalizedAutomation.boulders) ? normalizedAutomation.boulders : [],
      furnaces: Array.isArray(normalizedAutomation.furnaces) ? normalizedAutomation.furnaces : [],
    };
  }

  return {
    ...meta,
    playTimeSec: finiteOr(meta.playTimeSec, 0, 0),
    savedAt: finiteOr(meta.savedAt, Date.now(), 0),
    player: normalizedPlayer,
    chests: normalizedChests,
    automation: normalizedAutomation,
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
