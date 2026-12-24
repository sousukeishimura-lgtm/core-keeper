import type { AllyMapMarker } from '../../shared/protocol';
import { getGroundDef, getOverlayDef, getWallDef } from '../data/registry';
import { BossStatusSummary, WorldMapMarker } from '../types/entity';
import { SavedExploredMapChunk, SavedWorldMeta } from '../types/save';
import {
  CHUNK_SIZE,
  ChunkData,
  GroundId,
  OverlayId,
  WallId,
  WorldConfig,
  chunkKey,
  getGroundId,
  getOverlayId,
  getWallId,
  isCellExplored,
  localIndex,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';

const MINIMAP_BG_ABGR = 0xff100b09; // #090b10 in little-endian ABGR

export interface ExploredMapChunkEntry {
  cx: number;
  cy: number;
  colors: Uint32Array;
  revision: number;
}

export interface WorldMapDataPayload {
  revision: number;
  exploredChunks: ExploredMapChunkEntry[];
  markers: WorldMapMarker[];
  playerX: number;
  playerY: number;
  bossSummaries: BossStatusSummary[];
  seed: number;
  worldConfig: WorldConfig;
  allies?: AllyMapMarker[];
}

export interface MinimapEnemySample {
  x: number;
  y: number;
  state: string;
  isBoss: boolean;
}

export type ChestLabelResolver = (tx: number, ty: number) => string | undefined;

export function hexToPackedAbgr(hex: string): number {
  const clean = hex.startsWith('#') ? hex.slice(1) : hex;
  const n = parseInt(clean, 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return ((0xff << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

const GROUND_MAP_COLOR_LUT = new Uint32Array(32);
const WALL_MAP_COLOR_LUT = new Uint32Array(32);
const OVERLAY_MAP_COLOR_LUT = new Uint32Array(128);
let mapColorLutsInitialized = false;

function ensureMapColorLuts(): void {
  if (mapColorLutsInitialized) return;
  mapColorLutsInitialized = true;
  const defaultWall = hexToPackedAbgr('#6b7280');
  const defaultGround = hexToPackedAbgr('#2a241e');
  GROUND_MAP_COLOR_LUT.fill(defaultGround);
  WALL_MAP_COLOR_LUT.fill(defaultWall);

  for (let gId = 0; gId < GROUND_MAP_COLOR_LUT.length; gId++) {
    const g = getGroundDef(gId as GroundId);
    if (g?.accentHex) GROUND_MAP_COLOR_LUT[gId] = hexToPackedAbgr(g.accentHex);
  }
  for (let wId = 1; wId < WALL_MAP_COLOR_LUT.length; wId++) {
    const w = getWallDef(wId as WallId);
    if (w?.baseHex) WALL_MAP_COLOR_LUT[wId] = hexToPackedAbgr(w.baseHex);
  }

  OVERLAY_MAP_COLOR_LUT[OverlayId.CorePedestal] = hexToPackedAbgr('#38bdf8');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Torch] = hexToPackedAbgr('#fbbf24');
  OVERLAY_MAP_COLOR_LUT[OverlayId.WoodenChest] = hexToPackedAbgr('#d97706');
  OVERLAY_MAP_COLOR_LUT[OverlayId.CookingPot] = hexToPackedAbgr('#fb923c');
  OVERLAY_MAP_COLOR_LUT[OverlayId.WoodBridge] = hexToPackedAbgr('#a17244');
  OVERLAY_MAP_COLOR_LUT[OverlayId.FeedingTrough] = hexToPackedAbgr('#d9a841');
  OVERLAY_MAP_COLOR_LUT[OverlayId.HardenedSap] = hexToPackedAbgr('#f59e0b');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Generator] = hexToPackedAbgr('#0ea5e9');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Wire] = hexToPackedAbgr('#38bdf8');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Lever] = hexToPackedAbgr('#f59e0b');
  OVERLAY_MAP_COLOR_LUT[OverlayId.PressurePlate] = hexToPackedAbgr('#94a3b8');
  OVERLAY_MAP_COLOR_LUT[OverlayId.KineticDynamo] = hexToPackedAbgr('#eab308');
  OVERLAY_MAP_COLOR_LUT[OverlayId.LogicCircuit] = hexToPackedAbgr('#a855f7');
  OVERLAY_MAP_COLOR_LUT[OverlayId.CrossCircuit] = hexToPackedAbgr('#06b6d4');
  OVERLAY_MAP_COLOR_LUT[OverlayId.DelayCircuit] = hexToPackedAbgr('#f97316');
  OVERLAY_MAP_COLOR_LUT[OverlayId.ElectricLamp] = hexToPackedAbgr('#fde047');
  OVERLAY_MAP_COLOR_LUT[OverlayId.ElectricDoor] = hexToPackedAbgr('#64748b');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Conveyor] = hexToPackedAbgr('#94a3b8');
  OVERLAY_MAP_COLOR_LUT[OverlayId.Drill] = hexToPackedAbgr('#d97706');
  OVERLAY_MAP_COLOR_LUT[OverlayId.RobotArm] = hexToPackedAbgr('#10b981');
  OVERLAY_MAP_COLOR_LUT[OverlayId.FishTrap] = hexToPackedAbgr('#0891b2');
  for (let ov = OverlayId.Furnace; ov <= OverlayId.WorkbenchSolar; ov++) {
    OVERLAY_MAP_COLOR_LUT[ov] = hexToPackedAbgr('#34d399');
  }
  for (let ov = OverlayId.OreBoulderCopper; ov <= OverlayId.OreBoulderCrimson; ov++) {
    const def = getOverlayDef(ov as OverlayId);
    if (def?.baseHex) {
      OVERLAY_MAP_COLOR_LUT[ov] = hexToPackedAbgr(def.baseHex);
    }
  }
}

function encodeUint32ToBase64(arr: Uint32Array): string {
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  let binary = '';
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    binary += String.fromCharCode(...bytes.subarray(i, Math.min(i + step, bytes.length)));
  }
  return btoa(binary);
}

function decodeBase64ToUint32(b64: string, expectedLen: number): Uint32Array | null {
  try {
    const binary = atob(b64);
    if (binary.length !== expectedLen * 4) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new Uint32Array(bytes.buffer);
  } catch {
    return null;
  }
}

export const MAX_EXPLORED_MAP_CHUNKS = 512;

/**
 * Owns explored world-map chunk color caches (with per-chunk revisions),
 * base facility markers, world-map serialization, and ImageData minimap rendering.
 */
export class WorldMapManager {
  private exploredMapChunks = new Map<string, ExploredMapChunkEntry>();
  private mapMarkers = new Map<string, WorldMapMarker>();
  private worldMapRevision = 0;
  private readonly maxExploredChunks: number;

  private minimapCanvas: HTMLCanvasElement | null = null;
  private minimapOffscreen: HTMLCanvasElement | null = null;
  private minimapOffCtx: CanvasRenderingContext2D | null = null;
  private minimapImageData: ImageData | null = null;
  private minimapPixels32: Uint32Array | null = null;
  public minimapDirty = true;

  constructor(maxExploredChunks = MAX_EXPLORED_MAP_CHUNKS) {
    this.maxExploredChunks = Math.max(1, Math.floor(maxExploredChunks));
    ensureMapColorLuts();
  }

  public getExploredChunkCount(): number {
    return this.exploredMapChunks.size;
  }

  private touchExploredChunk(key: string, entry: ExploredMapChunkEntry): void {
    if (this.exploredMapChunks.has(key)) {
      this.exploredMapChunks.delete(key);
    }
    this.exploredMapChunks.set(key, entry);
    while (this.exploredMapChunks.size > this.maxExploredChunks) {
      const oldestKey = this.exploredMapChunks.keys().next().value;
      if (oldestKey === undefined) break;
      this.exploredMapChunks.delete(oldestKey);
    }
  }

  public getRevision(): number {
    return this.worldMapRevision;
  }

  public bumpRevision(): void {
    this.worldMapRevision += 1;
  }

  public clear(): void {
    this.exploredMapChunks.clear();
    this.mapMarkers.clear();
    this.worldMapRevision += 1;
    this.minimapDirty = true;
  }

  public setMarker(key: string, marker: WorldMapMarker): void {
    this.mapMarkers.set(key, marker);
  }

  public deleteMarker(key: string): void {
    this.mapMarkers.delete(key);
  }

  public removeMarkersByPrefix(prefix: string): void {
    for (const key of Array.from(this.mapMarkers.keys())) {
      if (key.startsWith(prefix)) {
        this.mapMarkers.delete(key);
      }
    }
  }

  public getMarkers(): WorldMapMarker[] {
    return Array.from(this.mapMarkers.values());
  }

  public cellToPackedMapColor(cell: number): number {
    if (!isCellExplored(cell)) return 0;
    const ovId = getOverlayId(cell);
    if (ovId !== OverlayId.None) {
      const ovCol = OVERLAY_MAP_COLOR_LUT[ovId];
      if (ovCol !== 0) return ovCol;
    }
    const wallId = getWallId(cell);
    if (wallId !== WallId.None) {
      return WALL_MAP_COLOR_LUT[wallId] || WALL_MAP_COLOR_LUT[1];
    }
    return GROUND_MAP_COLOR_LUT[getGroundId(cell)] || GROUND_MAP_COLOR_LUT[0];
  }

  public syncMarkerAt(
    tx: number,
    ty: number,
    ovId: OverlayId,
    resolveChestLabel?: ChestLabelResolver,
  ): void {
    const key = `${tx},${ty}`;
    if (ovId === OverlayId.WoodenChest) {
      this.mapMarkers.set(key, {
        kind: 'chest',
        tx,
        ty,
        label: resolveChestLabel?.(tx, ty) ?? 'チェスト',
      });
    } else if (ovId === OverlayId.CookingPot) {
      this.mapMarkers.set(key, {
        kind: 'cooking_pot',
        tx,
        ty,
        label: '調理鍋',
      });
    } else if (ovId >= OverlayId.Furnace && ovId <= OverlayId.WorkbenchSolar) {
      const def = getOverlayDef(ovId);
      this.mapMarkers.set(key, {
        kind: 'station',
        tx,
        ty,
        label: def?.name ?? '作業台',
      });
    } else if (ovId === OverlayId.FeedingTrough) {
      this.mapMarkers.set(key, {
        kind: 'ranch',
        tx,
        ty,
        label: '牧場（餌箱）',
      });
    } else {
      this.mapMarkers.delete(key);
    }
  }

  public syncChunk(chunk: ChunkData, resolveChestLabel?: ChestLabelResolver): void {
    let entry = this.exploredMapChunks.get(chunk.key);
    if (!entry) {
      entry = {
        cx: chunk.cx,
        cy: chunk.cy,
        colors: new Uint32Array(CHUNK_SIZE * CHUNK_SIZE),
        revision: 0,
      };
    }
    this.touchExploredChunk(chunk.key, entry);
    const baseTx = chunk.cx * CHUNK_SIZE;
    const baseTy = chunk.cy * CHUNK_SIZE;
    let anyChanged = false;
    for (let ly = 0; ly < CHUNK_SIZE; ly++) {
      for (let lx = 0; lx < CHUNK_SIZE; lx++) {
        const idx = localIndex(lx, ly);
        const cell = chunk.cells[idx];
        const col = this.cellToPackedMapColor(cell);
        if (entry.colors[idx] !== col) {
          entry.colors[idx] = col;
          anyChanged = true;
        }
        const ovId = getOverlayId(cell);
        if (
          ovId === OverlayId.WoodenChest ||
          ovId === OverlayId.CookingPot ||
          ovId === OverlayId.FeedingTrough ||
          (ovId >= OverlayId.Furnace && ovId <= OverlayId.WorkbenchSolar)
        ) {
          this.syncMarkerAt(baseTx + lx, baseTy + ly, ovId, resolveChestLabel);
        }
      }
    }
    if (anyChanged || entry.revision === 0) {
      entry.revision += 1;
      this.worldMapRevision += 1;
    }
  }

  public updateTile(
    tx: number,
    ty: number,
    cell: number,
    bumpGlobalRevision = true,
    resolveChestLabel?: ChestLabelResolver,
  ): void {
    const cx = worldToChunkCoord(tx);
    const cy = worldToChunkCoord(ty);
    const key = chunkKey(cx, cy);
    let entry = this.exploredMapChunks.get(key);
    if (!entry) {
      entry = { cx, cy, colors: new Uint32Array(CHUNK_SIZE * CHUNK_SIZE), revision: 0 };
    }
    this.touchExploredChunk(key, entry);
    const idx = localIndex(worldToLocalCoord(tx), worldToLocalCoord(ty));
    const nextColor = this.cellToPackedMapColor(cell);
    if (entry.colors[idx] !== nextColor) {
      entry.colors[idx] = nextColor;
      entry.revision += 1;
    }
    this.syncMarkerAt(tx, ty, getOverlayId(cell), resolveChestLabel);
    if (bumpGlobalRevision) {
      this.worldMapRevision += 1;
    }
  }

  public serializeExploredChunks(): SavedExploredMapChunk[] {
    const out: SavedExploredMapChunk[] = [];
    for (const entry of this.exploredMapChunks.values()) {
      let hasAny = false;
      for (let i = 0; i < entry.colors.length; i++) {
        if (entry.colors[i] !== 0) {
          hasAny = true;
          break;
        }
      }
      if (!hasAny) continue;
      out.push({
        cx: entry.cx,
        cy: entry.cy,
        base64: encodeUint32ToBase64(entry.colors),
      });
    }
    return out;
  }

  public restorePersisted(
    saved: SavedWorldMeta,
    chests: Iterable<{ tx: number; ty: number; label?: string }>,
    troughs: Iterable<{ tx: number; ty: number }>,
    furnaces: Iterable<{ tx: number; ty: number }>,
    resolveChestLabel?: ChestLabelResolver,
  ): void {
    this.exploredMapChunks.clear();
    this.mapMarkers.clear();
    if (saved.exploredMapChunks) {
      for (const entry of saved.exploredMapChunks) {
        const colors = decodeBase64ToUint32(entry.base64, CHUNK_SIZE * CHUNK_SIZE);
        if (!colors) continue;
        this.touchExploredChunk(chunkKey(entry.cx, entry.cy), {
          cx: entry.cx,
          cy: entry.cy,
          colors,
          revision: 1,
        });
      }
    }
    if (saved.mapMarkers) {
      for (const m of saved.mapMarkers) {
        this.mapMarkers.set(`${m.tx},${m.ty}`, { ...m });
      }
    }
    for (const chest of chests) {
      this.syncMarkerAt(chest.tx, chest.ty, OverlayId.WoodenChest, resolveChestLabel);
    }
    for (const trough of troughs) {
      this.syncMarkerAt(trough.tx, trough.ty, OverlayId.FeedingTrough);
    }
    for (const furn of furnaces) {
      this.syncMarkerAt(furn.tx, furn.ty, OverlayId.Furnace);
    }
    this.worldMapRevision += 1;
    this.minimapDirty = true;
  }

  public getWorldMapData(params: {
    playerX: number;
    playerY: number;
    bossSummaries: BossStatusSummary[];
    seed: number;
    worldConfig: WorldConfig;
    allies?: AllyMapMarker[];
  }): WorldMapDataPayload {
    return {
      revision: this.worldMapRevision,
      exploredChunks: Array.from(this.exploredMapChunks.values()),
      markers: Array.from(this.mapMarkers.values()),
      playerX: params.playerX,
      playerY: params.playerY,
      bossSummaries: params.bossSummaries,
      seed: params.seed,
      worldConfig: params.worldConfig,
      allies: params.allies,
    };
  }

  public setMinimapCanvas(canvas: HTMLCanvasElement | null): void {
    this.minimapCanvas = canvas;
    this.minimapDirty = true;
  }

  public renderMinimap(
    playerX: number,
    playerY: number,
    enemies: ReadonlyArray<MinimapEnemySample>,
    allies: ReadonlyArray<AllyMapMarker> = [],
  ): void {
    const canvas = this.minimapCanvas;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const size = canvas.width;
    const half = Math.floor(size / 2);
    const scale = 2;
    const tilesHalf = Math.floor(half / scale);
    const tilesSpan = tilesHalf * 2;
    const ptx = Math.floor(playerX);
    const pty = Math.floor(playerY);

    if (
      !this.minimapOffscreen ||
      this.minimapOffscreen.width !== tilesSpan ||
      this.minimapOffscreen.height !== tilesSpan
    ) {
      this.minimapOffscreen = document.createElement('canvas');
      this.minimapOffscreen.width = tilesSpan;
      this.minimapOffscreen.height = tilesSpan;
      this.minimapOffCtx = this.minimapOffscreen.getContext('2d');
      if (this.minimapOffCtx) {
        this.minimapImageData = this.minimapOffCtx.createImageData(tilesSpan, tilesSpan);
        this.minimapPixels32 = new Uint32Array(this.minimapImageData.data.buffer);
      }
    }

    if (this.minimapOffCtx && this.minimapImageData && this.minimapPixels32 && this.minimapOffscreen) {
      const pixels = this.minimapPixels32;
      pixels.fill(MINIMAP_BG_ABGR);

      const minTx = ptx - tilesHalf;
      const minTy = pty - tilesHalf;
      const maxTx = minTx + tilesSpan - 1;
      const maxTy = minTy + tilesSpan - 1;

      const minCx = worldToChunkCoord(minTx);
      const maxCx = worldToChunkCoord(maxTx);
      const minCy = worldToChunkCoord(minTy);
      const maxCy = worldToChunkCoord(maxTy);

      for (let cy = minCy; cy <= maxCy; cy++) {
        const baseTy = cy * CHUNK_SIZE;
        const startLy = Math.max(0, minTy - baseTy);
        const endLy = Math.min(CHUNK_SIZE - 1, maxTy - baseTy);
        for (let cx = minCx; cx <= maxCx; cx++) {
          const entry = this.exploredMapChunks.get(chunkKey(cx, cy));
          if (!entry) continue;
          const colors = entry.colors;
          const baseTx = cx * CHUNK_SIZE;
          const startLx = Math.max(0, minTx - baseTx);
          const endLx = Math.min(CHUNK_SIZE - 1, maxTx - baseTx);

          for (let ly = startLy; ly <= endLy; ly++) {
            const dstRow = (baseTy + ly - minTy) * tilesSpan;
            const srcRow = ly * CHUNK_SIZE;
            for (let lx = startLx; lx <= endLx; lx++) {
              const col = colors[srcRow + lx];
              if (col !== 0) {
                pixels[dstRow + (baseTx + lx - minTx)] = col;
              }
            }
          }
        }
      }

      this.minimapOffCtx.putImageData(this.minimapImageData, 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(this.minimapOffscreen, 0, 0, size, size);
    } else {
      ctx.fillStyle = '#090b10';
      ctx.fillRect(0, 0, size, size);
    }

    for (const e of enemies) {
      if (e.state === 'dying') continue;
      const ex = (Math.floor(e.x) - ptx + tilesHalf) * scale;
      const ey = (Math.floor(e.y) - pty + tilesHalf) * scale;
      if (ex >= 0 && ex < size && ey >= 0 && ey < size) {
        ctx.fillStyle = e.isBoss ? '#f43f5e' : '#fb7185';
        const s = e.isBoss ? 5 : 3;
        ctx.fillRect(ex - 1, ey - 1, s, s);
      }
    }

    for (const ally of allies) {
      const ax = (Math.floor(ally.x) - ptx + tilesHalf) * scale;
      const ay = (Math.floor(ally.y) - pty + tilesHalf) * scale;
      if (ax >= 0 && ax < size && ay >= 0 && ay < size) {
        ctx.fillStyle = ally.dead ? '#ef4444' : ally.color || '#38bdf8';
        ctx.fillRect(ax - 2, ay - 2, 5, 5);
        ctx.strokeStyle = '#090b10';
        ctx.lineWidth = 1;
        ctx.strokeRect(ax - 2, ay - 2, 5, 5);
      }
    }

    const coreDx = (0 - ptx + tilesHalf) * scale;
    const coreDy = (0 - pty + tilesHalf) * scale;
    if (coreDx >= 0 && coreDx < size && coreDy >= 0 && coreDy < size) {
      ctx.fillStyle = '#38bdf8';
      ctx.fillRect(coreDx - 1, coreDy - 1, 4, 4);
    }

    ctx.fillStyle = '#fef08a';
    ctx.fillRect(half - 2, half - 2, 4, 4);
  }
}
