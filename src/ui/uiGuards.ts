import type { ActiveModal } from '../types/entity';
import type { InventorySlot } from '../types/item';

export type PlayMode = 'local' | 'online';

export type LocalOnlyAction =
  | 'resetWorld'
  | 'importSave'
  | 'exportSave'
  | 'debugCheat'
  | 'demoFactory'
  | 'demoRanch'
  | 'pouchMutate';

const UNSUPPORTED_ONLINE_MODALS = new Set<ActiveModal>(['cooking', 'automation', 'ranch']);

/**
 * Returns true if the given modal is supported in online mode.
 * Singleplayer-only mechanics (cooking, automation, ranch) are blocked online (Unit 14a P5-03).
 */
export function isOnlineModalSupported(modal: ActiveModal): boolean {
  return !UNSUPPORTED_ONLINE_MODALS.has(modal);
}

/**
 * Returns true if the given action must be blocked when running in online mode (Unit 14a P5-03).
 */
export function isOnlineActionBlocked(playMode: PlayMode, action: LocalOnlyAction): boolean {
  if (playMode !== 'online') return false;
  switch (action) {
    case 'resetWorld':
    case 'importSave':
    case 'exportSave':
    case 'debugCheat':
    case 'demoFactory':
    case 'demoRanch':
    case 'pouchMutate':
      return true;
    default:
      return false;
  }
}

export interface ChestSlotsSummary {
  usedSlots: number;
  totalSlots: number;
  totalItems: number;
}

/**
 * Computes accurate slot occupancy and total item count for a chest (Unit 14a P5-07).
 */
export function summarizeChestSlots(slots: (InventorySlot | null)[]): ChestSlotsSummary {
  let usedSlots = 0;
  let totalItems = 0;
  for (let i = 0; i < slots.length; i++) {
    const s = slots[i];
    if (s && s.count > 0) {
      usedSlots++;
      totalItems += s.count;
    }
  }
  return {
    usedSlots,
    totalSlots: slots.length,
    totalItems,
  };
}

/**
 * Returns true when an equipment/tool slot has durability depleted to 0 (Unit 14a P5-07).
 */
export function isSlotBroken(slot: InventorySlot | null | undefined): boolean {
  return Boolean(
    slot &&
      slot.durability !== undefined &&
      slot.maxDurability !== undefined &&
      slot.maxDurability > 0 &&
      slot.durability <= 0,
  );
}

export interface MapCanvasMetrics {
  width: number;
  height: number;
  cssWidth: number;
  cssHeight: number;
  dpr: number;
}

/**
 * Computes backing-store pixel dimensions and clamped DPR for WorldMapModal canvas (Unit 14a P5-10).
 */
export function computeMapCanvasMetrics(
  cssWidth: number,
  cssHeight: number,
  rawDpr: number,
): MapCanvasMetrics {
  const dpr = Math.max(1, Math.min(3, Number.isFinite(rawDpr) && rawDpr > 0 ? rawDpr : 1));
  const safeW = Math.max(1, Math.round(Number.isFinite(cssWidth) ? cssWidth : 1));
  const safeH = Math.max(1, Math.round(Number.isFinite(cssHeight) ? cssHeight : 1));
  return {
    width: Math.max(1, Math.round(safeW * dpr)),
    height: Math.max(1, Math.round(safeH * dpr)),
    cssWidth: safeW,
    cssHeight: safeH,
    dpr,
  };
}

/**
 * Converts client pointer coordinates to world tile coordinates using logical CSS dimensions (Unit 14a P5-10).
 */
export function mapClientToWorldTile(
  clientX: number,
  clientY: number,
  rect: { left: number; top: number; width: number; height: number },
  camera: { centerX: number; centerY: number; zoom: number },
): { tx: number; ty: number } {
  const w = Math.max(1, rect.width);
  const h = Math.max(1, rect.height);
  const zoom = Math.max(0.05, camera.zoom);
  const localX = clientX - rect.left;
  const localY = clientY - rect.top;
  return {
    tx: Math.floor(camera.centerX + (localX - w / 2) / zoom),
    ty: Math.floor(camera.centerY + (localY - h / 2) / zoom),
  };
}
