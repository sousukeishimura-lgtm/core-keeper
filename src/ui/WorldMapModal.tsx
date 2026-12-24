import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { AllyMapMarker } from '../../shared/protocol';
import { computePinchZoom } from '../simulation/TouchControlMath';
import { getBiomeAt } from '../simulation/WorldGenerator';
import { BossStatusSummary, WorldMapMarker } from '../types/entity';
import { CHUNK_SIZE, WorldConfig } from '../types/world';
import { computeMapCanvasMetrics, mapClientToWorldTile } from './uiGuards';
import { useModalFocusTrap } from './useModalFocusTrap';

export interface WorldMapExploredChunk {
  cx: number;
  cy: number;
  colors: Uint32Array;
  revision: number;
}

export interface WorldMapData {
  revision: number;
  exploredChunks: WorldMapExploredChunk[];
  markers: WorldMapMarker[];
  playerX: number;
  playerY: number;
  bossSummaries: BossStatusSummary[];
  seed: number;
  worldConfig: WorldConfig;
  allies?: AllyMapMarker[];
}

export type WarpAllyResult = boolean | { ok: boolean; error?: string } | void;

interface WorldMapModalProps {
  getWorldMapData: () => WorldMapData | null;
  getWorldMapRevision: () => number;
  onWarpAlly?: (playerId: string) => WarpAllyResult;
  onClose: () => void;
}

type ChunkBitmapSurface = OffscreenCanvas | HTMLCanvasElement;

interface CachedChunkBitmap {
  surface: ChunkBitmapSurface;
  revision: number;
  seed: number;
}

function createChunkBitmapSurface(): ChunkBitmapSurface {
  if (typeof OffscreenCanvas !== 'undefined') {
    return new OffscreenCanvas(CHUNK_SIZE, CHUNK_SIZE);
  }
  const c = document.createElement('canvas');
  c.width = CHUNK_SIZE;
  c.height = CHUNK_SIZE;
  return c;
}

function uploadChunkColorsToSurface(surface: ChunkBitmapSurface, colors: Uint32Array): void {
  const ctx = surface.getContext('2d') as
    | OffscreenCanvasRenderingContext2D
    | CanvasRenderingContext2D
    | null;
  if (!ctx) return;
  const imgData = ctx.createImageData(CHUNK_SIZE, CHUNK_SIZE);
  const view32 = new Uint32Array(imgData.data.buffer);
  view32.set(colors);
  ctx.putImageData(imgData, 0, 0);
}

const DISTANCE_RINGS: { radius: number; label: string; color: string; dashed?: boolean }[] = [
  { radius: 65, label: '65: スライム領', color: 'rgba(74, 222, 128, 0.55)' },
  { radius: 145, label: '145: 内周渓谷', color: 'rgba(251, 146, 60, 0.55)' },
  { radius: 265, label: '265: 中間ボス圏', color: 'rgba(192, 132, 252, 0.55)' },
  { radius: 460, label: '450–470: 封印の大障壁', color: 'rgba(248, 113, 113, 0.80)' },
  { radius: 750, label: '470–1000: 外周3領域（原生林・沈没海・砂海）', color: 'rgba(56, 189, 248, 0.45)', dashed: true },
  { radius: 1000, label: '1000: 星晶の辺境', color: 'rgba(129, 140, 248, 0.42)', dashed: true },
  { radius: 1200, label: '1200: 古化石の回廊', color: 'rgba(249, 115, 22, 0.42)', dashed: true },
  { radius: 1320, label: '1320: 虚無領域', color: 'rgba(192, 132, 252, 0.55)', dashed: true },
];

export const WorldMapModal: React.FC<WorldMapModalProps> = ({
  getWorldMapData,
  getWorldMapRevision,
  onWarpAlly,
  onClose,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chunkBitmapCacheRef = useRef<Map<string, CachedChunkBitmap>>(new Map());
  const dataRef = useRef<WorldMapData | null>(null);
  const lastPulledRevRef = useRef<number>(-1);
  const rafHandleRef = useRef<number>(0);
  const [warpError, setWarpError] = useState<string | null>(null);

  // Pull initial world map snapshot once on mount
  const [mapMeta, setMapMeta] = useState<{
    seed: number;
    chunkCount: number;
    playerX: number;
    playerY: number;
    allies: AllyMapMarker[];
  }>(() => {
    const initial = getWorldMapData();
    dataRef.current = initial;
    lastPulledRevRef.current = initial?.revision ?? -1;
    return {
      seed: initial?.seed ?? 0,
      chunkCount: initial?.exploredChunks.length ?? 0,
      playerX: initial?.playerX ?? 0.5,
      playerY: initial?.playerY ?? 0.5,
      allies: initial?.allies ? [...initial.allies] : [],
    };
  });

  // Camera state stored in refs for zero-jank 60fps drag & zoom, with display zoom state for HUD footer
  const cameraRef = useRef<{ centerX: number; centerY: number; zoom: number }>({
    centerX: mapMeta.playerX,
    centerY: mapMeta.playerY,
    zoom: 2.5,
  });
  const [displayZoom, setDisplayZoom] = useState<number>(2.5);

  // Explicit Phase 3 overlay toggles
  const [showChunkGrid, setShowChunkGrid] = useState<boolean>(true);
  const [showMobGrid, setShowMobGrid] = useState<boolean>(false);
  const [showBossRings, setShowBossRings] = useState<boolean>(true);
  const togglesRef = useRef({ showChunkGrid: true, showMobGrid: false, showBossRings: true });
  togglesRef.current.showChunkGrid = showChunkGrid;
  togglesRef.current.showMobGrid = showMobGrid;
  togglesRef.current.showBossRings = showBossRings;

  const hoverTextRef = useRef<HTMLSpanElement | null>(null);
  const lastHoverUpdateMsRef = useRef<number>(0);
  const lastHoverTileRef = useRef<{ tx: number; ty: number } | null>(null);

  const dragRef = useRef<{
    active: boolean;
    pointerId: number;
    startX: number;
    startY: number;
    origCenterX: number;
    origCenterY: number;
  } | null>(null);

  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchRef = useRef<{ initialDist: number; initialZoom: number } | null>(null);

  // Incremental per-chunk OffscreenCanvas cache refresh: ONLY updates chunks whose revision/seed changed
  const syncChunkBitmapCache = useCallback((data: WorldMapData) => {
    const cache = chunkBitmapCacheRef.current;
    const activeKeys = new Set<string>();
    for (const chunk of data.exploredChunks) {
      const key = `${chunk.cx},${chunk.cy}`;
      activeKeys.add(key);
      const existing = cache.get(key);
      if (existing && existing.revision === chunk.revision && existing.seed === data.seed) {
        continue;
      }
      const surface = existing ? existing.surface : createChunkBitmapSurface();
      uploadChunkColorsToSurface(surface, chunk.colors);
      cache.set(key, { surface, revision: chunk.revision, seed: data.seed });
    }
    if (cache.size !== activeKeys.size) {
      for (const key of Array.from(cache.keys())) {
        if (!activeKeys.has(key)) {
          cache.delete(key);
        }
      }
    }
  }, []);

  const drawMapNow = useCallback(() => {
    const canvas = canvasRef.current;
    const data = dataRef.current;
    if (!canvas || !data) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const metrics = computeMapCanvasMetrics(
      rect.width > 1 ? rect.width : 1080,
      rect.height > 1 ? rect.height : 580,
      dpr,
    );
    if (canvas.width !== metrics.width || canvas.height !== metrics.height) {
      canvas.width = metrics.width;
      canvas.height = metrics.height;
    }
    ctx.setTransform(metrics.dpr, 0, 0, metrics.dpr, 0, 0);

    const { centerX, centerY, zoom } = cameraRef.current;
    const { showChunkGrid: drawChunkGrid, showMobGrid: drawMobGrid, showBossRings: drawBossRings } =
      togglesRef.current;

    const width = metrics.cssWidth;
    const height = metrics.cssHeight;
    const halfW = width / 2;
    const halfH = height / 2;

    const toScreenX = (wx: number) => halfW + (wx - centerX) * zoom;
    const toScreenY = (wy: number) => halfH + (wy - centerY) * zoom;

    const minWorldX = centerX - halfW / zoom;
    const maxWorldX = centerX + halfW / zoom;
    const minWorldY = centerY - halfH / zoom;
    const maxWorldY = centerY + halfH / zoom;

    // Deep subterranean slate background (unexplored fog)
    ctx.fillStyle = '#080a0f';
    ctx.fillRect(0, 0, width, height);

    // 1. Viewport-culled 64x64 chunk OffscreenCanvas blitting (zero per-tile fillRect!)
    ctx.imageSmoothingEnabled = false;
    const minCx = Math.floor(minWorldX / CHUNK_SIZE);
    const maxCx = Math.floor(maxWorldX / CHUNK_SIZE);
    const minCy = Math.floor(minWorldY / CHUNK_SIZE);
    const maxCy = Math.floor(maxWorldY / CHUNK_SIZE);
    const chunkPx = CHUNK_SIZE * zoom;
    const cache = chunkBitmapCacheRef.current;

    for (const chunk of data.exploredChunks) {
      if (chunk.cx < minCx || chunk.cx > maxCx || chunk.cy < minCy || chunk.cy > maxCy) continue;
      const cached = cache.get(`${chunk.cx},${chunk.cy}`);
      if (!cached) continue;
      const sx = toScreenX(chunk.cx * CHUNK_SIZE);
      const sy = toScreenY(chunk.cy * CHUNK_SIZE);
      ctx.drawImage(cached.surface, sx, sy, chunkPx, chunkPx);
    }

    // 2. 16x16 Mob Spawn Grid + 208-tile active spawn radius
    if (drawMobGrid) {
      const cellSize = 16;
      if (cellSize * zoom >= 8) {
        ctx.strokeStyle = 'rgba(251, 191, 36, 0.20)';
        ctx.lineWidth = 1;
        const startX = Math.floor(minWorldX / cellSize) * cellSize;
        const startY = Math.floor(minWorldY / cellSize) * cellSize;
        ctx.beginPath();
        for (let wx = startX; wx <= maxWorldX; wx += cellSize) {
          const sx = Math.round(toScreenX(wx)) + 0.5;
          ctx.moveTo(sx, 0);
          ctx.lineTo(sx, height);
        }
        for (let wy = startY; wy <= maxWorldY; wy += cellSize) {
          const sy = Math.round(toScreenY(wy)) + 0.5;
          ctx.moveTo(0, sy);
          ctx.lineTo(width, sy);
        }
        ctx.stroke();
      }

      // 208-tile active Mob Spawn radius around Player
      ctx.save();
      ctx.strokeStyle = 'rgba(251, 191, 36, 0.55)';
      ctx.setLineDash([6, 4]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(toScreenX(data.playerX), toScreenY(data.playerY), 208 * zoom, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // 3. 64x64 Chunk Grid
    if (drawChunkGrid && CHUNK_SIZE * zoom >= 12) {
      ctx.strokeStyle = 'rgba(56, 189, 248, 0.28)';
      ctx.lineWidth = 1;
      const startCx = Math.floor(minWorldX / CHUNK_SIZE);
      const endCx = Math.ceil(maxWorldX / CHUNK_SIZE);
      const startCy = Math.floor(minWorldY / CHUNK_SIZE);
      const endCy = Math.ceil(maxWorldY / CHUNK_SIZE);

      ctx.beginPath();
      for (let cx = startCx; cx <= endCx; cx++) {
        const sx = Math.round(toScreenX(cx * CHUNK_SIZE)) + 0.5;
        ctx.moveTo(sx, 0);
        ctx.lineTo(sx, height);
      }
      for (let cy = startCy; cy <= endCy; cy++) {
        const sy = Math.round(toScreenY(cy * CHUNK_SIZE)) + 0.5;
        ctx.moveTo(0, sy);
        ctx.lineTo(width, sy);
      }
      ctx.stroke();

      if (CHUNK_SIZE * zoom >= 56) {
        ctx.fillStyle = 'rgba(125, 211, 252, 0.55)';
        ctx.font = '10px "JetBrains Mono", monospace';
        for (let cy = startCy; cy < endCy; cy++) {
          for (let cx = startCx; cx < endCx; cx++) {
            const sx = toScreenX(cx * CHUNK_SIZE) + 4;
            const sy = toScreenY(cy * CHUNK_SIZE) + 12;
            ctx.fillText(`(${cx},${cy})`, sx, sy);
          }
        }
      }
    }

    // 4. Concentric Boss & Biome Distance Rings
    if (drawBossRings) {
      const originX = toScreenX(0.5);
      const originY = toScreenY(0.5);

      for (const ring of DISTANCE_RINGS) {
        const rPx = ring.radius * zoom;
        if (rPx < 8 || rPx > 5000) continue;
        ctx.save();
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.radius === 460 ? 2.25 : 1.25;
        if (ring.dashed) ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(originX, originY, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        const lx = originX - rPx * 0.7071;
        const ly = originY - rPx * 0.7071 - 4;
        if (ly > 14 && ly < height - 10 && lx > 40 && lx < width - 40) {
          ctx.font = '11px "JetBrains Mono", "Noto Sans JP", sans-serif';
          ctx.textAlign = 'center';
          ctx.strokeStyle = 'rgba(8, 10, 15, 0.92)';
          ctx.lineWidth = 3;
          ctx.strokeText(ring.label, lx, ly);
          ctx.fillStyle = ring.color.replace(/[\d.]+\)$/, '0.98)');
          ctx.fillText(ring.label, lx, ly);
          ctx.textAlign = 'left';
        }
      }
    }

    // 5. Placed Structure Markers (Chests, Cooking Pots, Workbenches, Ranch)
    for (const m of data.markers) {
      const sx = toScreenX(m.tx + 0.5);
      const sy = toScreenY(m.ty + 0.5);
      if (sx < -12 || sy < -12 || sx > width + 12 || sy > height + 12) continue;
      ctx.fillStyle =
        m.kind === 'cooking_pot'
          ? '#fb923c'
          : m.kind === 'chest'
            ? '#f59e0b'
            : m.kind === 'ranch'
              ? '#c084fc'
              : '#34d399';
      ctx.fillRect(sx - 3, sy - 3, 6, 6);
      ctx.strokeStyle = '#090b10';
      ctx.lineWidth = 1;
      ctx.strokeRect(sx - 3, sy - 3, 6, 6);
    }

    // 6. All 20 Boss Anchor Markers
    for (const boss of data.bossSummaries) {
      const sx = toScreenX(boss.anchorX + 0.5);
      const sy = toScreenY(boss.anchorY + 0.5);
      if (sx < -40 || sy < -40 || sx > width + 40 || sy > height + 40) continue;
      const r = boss.arc === 1 || boss.arc === 4 ? 6 : 5;
      ctx.beginPath();
      ctx.arc(sx, sy, r, 0, Math.PI * 2);
      ctx.fillStyle = boss.defeated ? '#475569' : boss.primaryHex || '#f43f5e';
      ctx.fill();
      ctx.strokeStyle = boss.soulId ? '#e9d5ff' : '#fef08a';
      ctx.lineWidth = 1.5;
      ctx.stroke();

      const showLabel = boss.arc === 1 || zoom >= 0.65 || boss.id === 'boss_abyssal_eclipse';
      if (showLabel) {
        const bossLabel = `${boss.name}${boss.defeated ? ' (撃破)' : ''}`;
        ctx.font = '11px "Noto Sans JP", sans-serif';
        ctx.strokeStyle = 'rgba(8, 10, 15, 0.95)';
        ctx.lineWidth = 3;
        ctx.strokeText(bossLabel, sx + 8, sy + 4);
        ctx.fillStyle = boss.defeated ? '#94a3b8' : '#fecdd3';
        ctx.fillText(bossLabel, sx + 8, sy + 4);
      }
    }

    // 7. Core Sanctuary (0, 0) Marker
    const coreSx = toScreenX(0.5);
    const coreSy = toScreenY(0.5);
    ctx.beginPath();
    ctx.arc(coreSx, coreSy, 6, 0, Math.PI * 2);
    ctx.fillStyle = '#38bdf8';
    ctx.fill();
    ctx.strokeStyle = '#e0f2fe';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 7.5 Online Ally Markers (including players outside AOI)
    if (data.allies) {
      for (const ally of data.allies) {
        const ax = toScreenX(ally.x);
        const ay = toScreenY(ally.y);
        if (ax < -40 || ay < -40 || ax > width + 40 || ay > height + 40) continue;
        ctx.beginPath();
        ctx.arc(ax, ay, 5, 0, Math.PI * 2);
        ctx.fillStyle = ally.dead ? '#ef4444' : ally.color || '#38bdf8';
        ctx.fill();
        ctx.strokeStyle = '#0c0e13';
        ctx.lineWidth = 1.8;
        ctx.stroke();

        ctx.font = '11px "Noto Sans JP", sans-serif';
        ctx.strokeStyle = 'rgba(8, 10, 15, 0.95)';
        ctx.lineWidth = 3;
        ctx.strokeText(ally.nickname, ax + 8, ay + 4);
        ctx.fillStyle = ally.color || '#bae6fd';
        ctx.fillText(ally.nickname, ax + 8, ay + 4);
      }
    }

    // 8. Player Marker
    const playerSx = toScreenX(data.playerX);
    const playerSy = toScreenY(data.playerY);
    ctx.beginPath();
    ctx.arc(playerSx, playerSy, 5.5, 0, Math.PI * 2);
    ctx.fillStyle = '#fef08a';
    ctx.fill();
    ctx.strokeStyle = '#0c0e13';
    ctx.lineWidth = 2;
    ctx.stroke();
  }, []);

  const scheduleDraw = useCallback(() => {
    if (rafHandleRef.current) return;
    rafHandleRef.current = requestAnimationFrame(() => {
      rafHandleRef.current = 0;
      drawMapNow();
    });
  }, [drawMapNow]);

  // Initial bitmap build + low-frequency revision polling ONLY while WorldMapModal is open
  useEffect(() => {
    if (dataRef.current) {
      syncChunkBitmapCache(dataRef.current);
      drawMapNow();
    }

    const timer = window.setInterval(() => {
      const nextRev = getWorldMapRevision();
      if (nextRev !== lastPulledRevRef.current) {
        const latest = getWorldMapData();
        if (latest) {
          dataRef.current = latest;
          lastPulledRevRef.current = latest.revision;
          syncChunkBitmapCache(latest);
          setMapMeta((prev) => {
            const nextAllies = latest.allies ?? [];
            const alliesSame =
              prev.allies.length === nextAllies.length &&
              prev.allies.every(
                (a, i) =>
                  a.playerId === nextAllies[i].playerId &&
                  Math.round(a.x) === Math.round(nextAllies[i].x) &&
                  Math.round(a.y) === Math.round(nextAllies[i].y) &&
                  a.dead === nextAllies[i].dead &&
                  a.nickname === nextAllies[i].nickname,
              );
            if (
              prev.seed === latest.seed &&
              prev.chunkCount === latest.exploredChunks.length &&
              prev.playerX === latest.playerX &&
              prev.playerY === latest.playerY &&
              alliesSame
            ) {
              return prev;
            }
            return {
              seed: latest.seed,
              chunkCount: latest.exploredChunks.length,
              playerX: latest.playerX,
              playerY: latest.playerY,
              allies: [...nextAllies],
            };
          });
          scheduleDraw();
        }
      }
    }, 400);

    return () => {
      window.clearInterval(timer);
      if (rafHandleRef.current) {
        cancelAnimationFrame(rafHandleRef.current);
        rafHandleRef.current = 0;
      }
    };
  }, [getWorldMapData, getWorldMapRevision, syncChunkBitmapCache, drawMapNow, scheduleDraw]);

  // Redraw immediately when overlay toggles change
  useEffect(() => {
    scheduleDraw();
  }, [showChunkGrid, showMobGrid, showBossRings, scheduleDraw]);

  const applyCamera = useCallback(
    (nextCenterX: number, nextCenterY: number, nextZoom?: number) => {
      cameraRef.current.centerX = nextCenterX;
      cameraRef.current.centerY = nextCenterY;
      if (nextZoom !== undefined) {
        const clamped = Math.max(0.25, Math.min(12, Number(nextZoom.toFixed(3))));
        cameraRef.current.zoom = clamped;
        setDisplayZoom(clamped);
      }
      scheduleDraw();
    },
    [scheduleDraw],
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onNativeWheel = (e: WheelEvent) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.25 : 0.8;
      applyCamera(
        cameraRef.current.centerX,
        cameraRef.current.centerY,
        cameraRef.current.zoom * factor,
      );
    };
    canvas.addEventListener('wheel', onNativeWheel, { passive: false });
    return () => {
      canvas.removeEventListener('wheel', onNativeWheel);
    };
  }, [applyCamera]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchRef.current = { initialDist: Math.max(10, dist), initialZoom: cameraRef.current.zoom };
      dragRef.current = null;
      return;
    }

    if (activePointersRef.current.size === 1) {
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origCenterX: cameraRef.current.centerX,
        origCenterY: cameraRef.current.centerY,
      };
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    // 2-Finger Pinch-to-Zoom
    if (activePointersRef.current.size >= 2 && pinchRef.current) {
      const pts = Array.from(activePointersRef.current.values());
      const currentDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      const nextZoom = computePinchZoom(
        pinchRef.current.initialDist,
        currentDist,
        pinchRef.current.initialZoom,
        0.25,
        12,
      );
      applyCamera(cameraRef.current.centerX, cameraRef.current.centerY, nextZoom);
      return;
    }

    const canvas = canvasRef.current;
    const drag = dragRef.current;
    if (drag && drag.active && drag.pointerId === e.pointerId && canvas) {
      const z = cameraRef.current.zoom;
      const dx = (e.clientX - drag.startX) / z;
      const dy = (e.clientY - drag.startY) / z;
      cameraRef.current.centerX = drag.origCenterX - dx;
      cameraRef.current.centerY = drag.origCenterY - dy;
      scheduleDraw();
      return;
    }

    const nowMs = performance.now();
    if (nowMs - lastHoverUpdateMsRef.current < 40) return;

    const data = dataRef.current;
    const hoverEl = hoverTextRef.current;
    if (canvas && data && hoverEl) {
      const rect = canvas.getBoundingClientRect();
      const { tx, ty } = mapClientToWorldTile(e.clientX, e.clientY, rect, cameraRef.current);
      const prev = lastHoverTileRef.current;
      if (prev && prev.tx === tx && prev.ty === ty) return;
      lastHoverUpdateMsRef.current = nowMs;
      lastHoverTileRef.current = { tx, ty };
      const biome = getBiomeAt(tx, ty, data.worldConfig);
      const dist = Math.round(Math.hypot(tx, ty));
      hoverEl.textContent = `座標 (${tx}, ${ty}) · コア距離 ${dist} · ${biome.name}`;
    }
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const handleResize = () => scheduleDraw();
    if (typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver(handleResize);
      ro.observe(canvas);
      return () => ro.disconnect();
    }
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [scheduleDraw]);

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId);
    if (activePointersRef.current.size < 2) {
      pinchRef.current = null;
    }
    if (dragRef.current?.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.82)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="worldmap-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-6xl p-2.5 sm:p-4 flex flex-col gap-2.5 sm:gap-3 max-h-[94dvh]">
        {/* Header & Layer Toggles */}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 border-b border-[#c89a4b]/25 pb-2">
          <div>
            <h2 id="worldmap-modal-title" className="font-display text-base sm:text-lg font-bold text-[#f5ecd7]">
              フルワールドマップ
            </h2>
            <p className="text-[11px] text-[#a9a08d]">
              1本指ドラッグ移動 · ピンチ/ホイールでズーム · シード <span className="font-mono-num">{mapMeta.seed}</span>
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              data-testid="toggle-chunk-grid"
              onClick={() => setShowChunkGrid((v) => !v)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded border cursor-pointer transition-colors ${
                showChunkGrid
                  ? 'bg-[#122638] border-[#38bdf8] text-[#bae6fd]'
                  : 'bg-[#141822] border-[#8c7e66]/25 text-[#9c9382]'
              }`}
            >
              64×64 チャンク
            </button>
            <button
              type="button"
              data-testid="toggle-mob-grid"
              onClick={() => setShowMobGrid((v) => !v)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded border cursor-pointer transition-colors ${
                showMobGrid
                  ? 'bg-[#2a2210] border-[#fbbf24] text-[#fde68a]'
                  : 'bg-[#141822] border-[#8c7e66]/25 text-[#9c9382]'
              }`}
            >
              16×16 スポーン
            </button>
            <button
              type="button"
              data-testid="toggle-boss-rings"
              onClick={() => setShowBossRings((v) => !v)}
              className={`px-2.5 py-1.5 text-xs font-medium rounded border cursor-pointer transition-colors ${
                showBossRings
                  ? 'bg-[#2c151c] border-[#f43f5e] text-[#fecdd3]'
                  : 'bg-[#141822] border-[#8c7e66]/25 text-[#9c9382]'
              }`}
            >
              ボス距離リング
            </button>
            <button
              type="button"
              onClick={onClose}
              className="ml-1 px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer"
            >
              閉じる (Esc)
            </button>
          </div>
        </div>

        {/* Interactive Map Canvas */}
        <div className="relative flex-1 min-h-[220px] sm:min-h-[400px] bg-[#080a0f] border border-[#c89a4b]/25 rounded overflow-hidden">
          <canvas
            ref={canvasRef}
            width={1080}
            height={580}
            data-testid="worldmap-canvas"
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={() => {
              if (activePointersRef.current.size === 0) {
                dragRef.current = null;
                lastHoverTileRef.current = null;
                if (hoverTextRef.current) {
                  hoverTextRef.current.textContent = `探索済チャンク ${dataRef.current?.exploredChunks.length ?? mapMeta.chunkCount} · ズーム ${cameraRef.current.zoom.toFixed(2)}x`;
                }
              }
            }}
            className="w-full h-full block cursor-grab active:cursor-grabbing touch-none-strict"
          />

          {/* Top-left Online Allies Quick Warp Card */}
          {mapMeta.allies.length > 0 && (
            <div
              data-testid="worldmap-allies-panel"
              className="abyss-panel absolute top-3 left-3 max-w-[220px] rounded p-2 space-y-1.5"
            >
              <div className="text-[10px] font-semibold text-[#7dd3fc] px-0.5">
                オンライン味方 ({mapMeta.allies.length})
              </div>
              {warpError && (
                <div
                  role="alert"
                  data-testid="worldmap-warp-error"
                  className="px-2 py-1 rounded text-[10px] bg-[#361518] border border-[#ef4444]/60 text-[#fecaca]"
                >
                  {warpError}
                </div>
              )}
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {mapMeta.allies.map((ally) => {
                  const dist = Math.round(
                    Math.hypot(ally.x - mapMeta.playerX, ally.y - mapMeta.playerY),
                  );
                  return (
                    <div
                      key={ally.playerId}
                      className="flex items-center justify-between gap-1.5 bg-[#0e1520]/90 border border-[#38bdf8]/25 rounded px-1.5 py-1"
                    >
                      <button
                        type="button"
                        onClick={() => applyCamera(ally.x, ally.y)}
                        title="マップを味方の位置へ移動"
                        className="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer hover:opacity-85"
                      >
                        <span
                          className="w-2.5 h-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: ally.dead ? '#ef4444' : ally.color || '#38bdf8' }}
                        />
                        <span className="truncate text-[11px] font-semibold text-[#e7e2d5]">
                          {ally.nickname}
                        </span>
                        <span className="font-mono-num text-[10px] text-[#94a3b8] shrink-0">
                          {dist}m
                        </span>
                      </button>
                      {onWarpAlly && (
                        <button
                          type="button"
                          data-testid={`map-warp-ally-${ally.playerId}`}
                          onClick={() => {
                            const res = onWarpAlly(ally.playerId);
                            if (res === false) {
                              setWarpError('ワープに失敗しました');
                              return;
                            }
                            if (typeof res === 'object' && res !== null && !res.ok) {
                              setWarpError(res.error ?? 'ワープに失敗しました');
                              return;
                            }
                            setWarpError(null);
                            onClose();
                          }}
                          className="px-1.5 py-0.5 text-[10px] font-semibold rounded bg-[#143047] hover:bg-[#1c4464] border border-[#38bdf8]/45 text-[#bae6fd] shrink-0 cursor-pointer"
                        >
                          ワープ
                        </button>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* Top-right Zoom & Recenter Controls */}
          <div className="absolute top-3 right-3 flex flex-col gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="ズームイン"
                onClick={() =>
                  applyCamera(
                    cameraRef.current.centerX,
                    cameraRef.current.centerY,
                    cameraRef.current.zoom * 1.4,
                  )
                }
                className="abyss-panel w-8 h-8 rounded text-sm font-mono-num text-[#f5ecd7] hover:border-[#e2a94b] cursor-pointer"
              >
                +
              </button>
              <button
                type="button"
                aria-label="ズームアウト"
                onClick={() =>
                  applyCamera(
                    cameraRef.current.centerX,
                    cameraRef.current.centerY,
                    cameraRef.current.zoom * 0.7,
                  )
                }
                className="abyss-panel w-8 h-8 rounded text-sm font-mono-num text-[#f5ecd7] hover:border-[#e2a94b] cursor-pointer"
              >
                -
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                const d = dataRef.current;
                applyCamera(d?.playerX ?? mapMeta.playerX, d?.playerY ?? mapMeta.playerY);
              }}
              className="abyss-panel px-2.5 py-1 rounded text-[11px] text-[#fef08a] hover:border-[#e2a94b] cursor-pointer"
            >
              現在地
            </button>
            <button
              type="button"
              onClick={() => applyCamera(0.5, 0.5)}
              className="abyss-panel px-2.5 py-1 rounded text-[11px] text-[#7dd3fc] hover:border-[#38bdf8] cursor-pointer"
            >
              コア (0,0)
            </button>
            <button
              type="button"
              onClick={() => applyCamera(0.5, 0.5, 0.65)}
              className="abyss-panel px-2.5 py-1 rounded text-[11px] text-[#d6ceb9] hover:border-[#c89a4b] cursor-pointer"
            >
              広域表示
            </button>
          </div>
        </div>

        {/* Footer Legend & Hover Coordinates */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#bdb4a0]">
          <div className="flex flex-wrap items-center gap-3">
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#fef08a] inline-block" /> プレイヤー
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#38bdf8] inline-block" /> コア (0,0)
            </span>
            {mapMeta.allies.length > 0 && (
              <span className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-full bg-[#67e8f9] inline-block" /> 味方
              </span>
            )}
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 rounded-full bg-[#f43f5e] inline-block" /> ボス拠点
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[#fb923c] inline-block" /> 調理鍋
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[#34d399] inline-block" /> 作業台
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[#f59e0b] inline-block" /> チェスト
            </span>
            <span className="flex items-center gap-1.5">
              <span className="w-2.5 h-2.5 bg-[#c084fc] inline-block" /> 牧場
            </span>
          </div>

          <div className="font-mono-num text-[11px] text-[#e7dec9]">
            <span ref={hoverTextRef} data-testid="worldmap-hover-readout">
              探索済チャンク {mapMeta.chunkCount} · ズーム {displayZoom.toFixed(2)}x
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
