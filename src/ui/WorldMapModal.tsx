import React, { useCallback, useEffect, useRef, useState } from 'react';
import { computePinchZoom } from '../simulation/TouchControlMath';
import { getBiomeAt } from '../simulation/WorldGenerator';
import { BossStatusSummary, WorldMapMarker } from '../types/entity';
import { CHUNK_SIZE, WorldConfig } from '../types/world';

export interface WorldMapData {
  revision: number;
  exploredChunks: Array<{ cx: number; cy: number; colors: Uint32Array }>;
  markers: WorldMapMarker[];
  playerX: number;
  playerY: number;
  bossSummaries: BossStatusSummary[];
  seed: number;
  worldConfig: WorldConfig;
}

interface WorldMapModalProps {
  data: WorldMapData;
  onClose: () => void;
}

const DISTANCE_RINGS: { radius: number; label: string; color: string; dashed?: boolean }[] = [
  { radius: 65, label: '65: スライム領', color: 'rgba(74, 222, 128, 0.55)' },
  { radius: 140, label: '140: ワーム軌道', color: 'rgba(251, 146, 60, 0.55)' },
  { radius: 190, label: '190: 魔術師神殿', color: 'rgba(192, 132, 252, 0.55)' },
  { radius: 300, label: '300: 大障壁 (外周)', color: 'rgba(248, 113, 113, 0.72)' },
  { radius: 460, label: '450–470: 沈没の海', color: 'rgba(56, 189, 248, 0.45)', dashed: true },
  { radius: 1000, label: '1000: 輝晶の境', color: 'rgba(129, 140, 248, 0.40)', dashed: true },
  { radius: 1200, label: '1200: 溶岩深淵', color: 'rgba(249, 115, 22, 0.40)', dashed: true },
  { radius: 1320, label: '1320: 最果ての通路', color: 'rgba(232, 121, 249, 0.40)', dashed: true },
  { radius: 1460, label: '1460: 虚無領域', color: 'rgba(192, 132, 252, 0.50)', dashed: true },
];

export const WorldMapModal: React.FC<WorldMapModalProps> = ({ data, onClose }) => {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const chunkBitmapCacheRef = useRef<Map<string, HTMLCanvasElement>>(new Map());

  // Camera state in world tile coordinates + pixels-per-tile zoom
  const [centerX, setCenterX] = useState<number>(data.playerX);
  const [centerY, setCenterY] = useState<number>(data.playerY);
  const [zoom, setZoom] = useState<number>(2.5); // px per tile

  // Explicit Phase 3 overlay toggles
  const [showChunkGrid, setShowChunkGrid] = useState<boolean>(true);
  const [showMobGrid, setShowMobGrid] = useState<boolean>(false);
  const [showBossRings, setShowBossRings] = useState<boolean>(true);

  const [hoverInfo, setHoverInfo] = useState<{
    tx: number;
    ty: number;
    dist: number;
    biomeName: string;
  } | null>(null);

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

  const lastBuiltKeyRef = useRef<string>('');

  // Build or refresh 64x64 offscreen chunk bitmaps ONLY when map revision or seed changes
  useEffect(() => {
    const buildKey = `${data.seed}:${data.revision}`;
    if (lastBuiltKeyRef.current === buildKey) return;
    lastBuiltKeyRef.current = buildKey;

    const existing = chunkBitmapCacheRef.current;
    const activeKeys = new Set<string>();
    for (const chunk of data.exploredChunks) {
      const key = `${chunk.cx},${chunk.cy}`;
      activeKeys.add(key);
      let off = existing.get(key);
      if (!off) {
        off = document.createElement('canvas');
        off.width = CHUNK_SIZE;
        off.height = CHUNK_SIZE;
        existing.set(key, off);
      }
      const octx = off.getContext('2d');
      if (!octx) continue;
      const imgData = octx.createImageData(CHUNK_SIZE, CHUNK_SIZE);
      const view32 = new Uint32Array(imgData.data.buffer);
      view32.set(chunk.colors);
      octx.putImageData(imgData, 0, 0);
    }
    for (const key of Array.from(existing.keys())) {
      if (!activeKeys.has(key)) {
        existing.delete(key);
      }
    }
  }, [data.revision, data.seed, data.exploredChunks]);

  const drawMap = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const width = canvas.width;
    const height = canvas.height;
    const halfW = width / 2;
    const halfH = height / 2;

    const toScreenX = (wx: number) => halfW + (wx - centerX) * zoom;
    const toScreenY = (wy: number) => halfH + (wy - centerY) * zoom;

    // Deep subterranean slate background (unexplored fog)
    ctx.fillStyle = '#080a0f';
    ctx.fillRect(0, 0, width, height);

    // 1. Stamp explored 64x64 chunk bitmaps
    ctx.imageSmoothingEnabled = false;
    const chunkPx = CHUNK_SIZE * zoom;
    for (const chunk of data.exploredChunks) {
      const bmp = chunkBitmapCacheRef.current.get(`${chunk.cx},${chunk.cy}`);
      if (!bmp) continue;
      const sx = toScreenX(chunk.cx * CHUNK_SIZE);
      const sy = toScreenY(chunk.cy * CHUNK_SIZE);
      if (sx + chunkPx < 0 || sy + chunkPx < 0 || sx > width || sy > height) continue;
      ctx.drawImage(bmp, sx, sy, chunkPx, chunkPx);
    }

    const minWorldX = centerX - halfW / zoom;
    const maxWorldX = centerX + halfW / zoom;
    const minWorldY = centerY - halfH / zoom;
    const maxWorldY = centerY + halfH / zoom;

    // 2. 16x16 Mob Spawn Grid + 208-tile active spawn radius
    if (showMobGrid) {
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
    if (showChunkGrid && CHUNK_SIZE * zoom >= 12) {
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

    // 4. Concentric Boss & Biome Distance Rings (65, 140, 190, 300, 450-470, 1000, 1200, 1320)
    if (showBossRings) {
      const originX = toScreenX(0.5);
      const originY = toScreenY(0.5);

      for (const ring of DISTANCE_RINGS) {
        const rPx = ring.radius * zoom;
        if (rPx < 8 || rPx > 5000) continue;
        ctx.save();
        ctx.strokeStyle = ring.color;
        ctx.lineWidth = ring.radius === 300 ? 2 : 1.25;
        if (ring.dashed) ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.arc(originX, originY, rPx, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();

        // Ring label along upper-left diagonal (-135°) with dark halo so it never overlaps N-axis bosses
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

    // 6. All 20 Boss Anchor Markers (Arc 1-5; tidy labels so zoomed-out wide map stays legible)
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

      const showLabel = boss.arc === 1 || zoom >= 0.65 || boss.id === 'abyssal_eclipse';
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
  }, [centerX, centerY, zoom, showChunkGrid, showMobGrid, showBossRings, data]);

  useEffect(() => {
    drawMap();
  }, [drawMap]);

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    e.preventDefault();
    const factor = e.deltaY < 0 ? 1.25 : 0.8;
    setZoom((z) => Math.max(0.25, Math.min(12, Number((z * factor).toFixed(3)))));
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (activePointersRef.current.size === 2) {
      const pts = Array.from(activePointersRef.current.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      pinchRef.current = { initialDist: Math.max(10, dist), initialZoom: zoom };
      dragRef.current = null;
      return;
    }

    if (activePointersRef.current.size === 1) {
      dragRef.current = {
        active: true,
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origCenterX: centerX,
        origCenterY: centerY,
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
        pinchRef.current.initialZoom,
        pinchRef.current.initialDist,
        currentDist,
        0.25,
        12,
      );
      setZoom(Number(nextZoom.toFixed(3)));
      return;
    }

    const canvas = canvasRef.current;
    if (canvas) {
      const rect = canvas.getBoundingClientRect();
      const px = ((e.clientX - rect.left) / rect.width) * canvas.width;
      const py = ((e.clientY - rect.top) / rect.height) * canvas.height;
      const tx = Math.floor(centerX + (px - canvas.width / 2) / zoom);
      const ty = Math.floor(centerY + (py - canvas.height / 2) / zoom);
      const biome = getBiomeAt(tx, ty, data.worldConfig);
      setHoverInfo({
        tx,
        ty,
        dist: Math.round(Math.hypot(tx, ty)),
        biomeName: biome.name,
      });
    }

    const drag = dragRef.current;
    if (!drag || !drag.active || drag.pointerId !== e.pointerId || !canvas) return;
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    const dx = ((e.clientX - drag.startX) * scaleX) / zoom;
    const dy = ((e.clientY - drag.startY) * scaleY) / zoom;
    setCenterX(drag.origCenterX - dx);
    setCenterY(drag.origCenterY - dy);
  };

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
              1本指ドラッグ移動 · ピンチ/ホイールでズーム · シード <span className="font-mono-num">{data.seed}</span>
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
            onWheel={handleWheel}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onPointerLeave={() => {
              if (activePointersRef.current.size === 0) {
                dragRef.current = null;
                setHoverInfo(null);
              }
            }}
            className="w-full h-full block cursor-grab active:cursor-grabbing touch-none-strict"
          />

          {/* Top-right Zoom & Recenter Controls */}
          <div className="absolute top-3 right-3 flex flex-col gap-1.5">
            <div className="flex items-center gap-1">
              <button
                type="button"
                aria-label="ズームイン"
                onClick={() => setZoom((z) => Math.min(12, Number((z * 1.4).toFixed(2))))}
                className="abyss-panel w-8 h-8 rounded text-sm font-mono-num text-[#f5ecd7] hover:border-[#e2a94b] cursor-pointer"
              >
                +
              </button>
              <button
                type="button"
                aria-label="ズームアウト"
                onClick={() => setZoom((z) => Math.max(0.25, Number((z * 0.7).toFixed(2))))}
                className="abyss-panel w-8 h-8 rounded text-sm font-mono-num text-[#f5ecd7] hover:border-[#e2a94b] cursor-pointer"
              >
                -
              </button>
            </div>
            <button
              type="button"
              onClick={() => {
                setCenterX(data.playerX);
                setCenterY(data.playerY);
              }}
              className="abyss-panel px-2.5 py-1 rounded text-[11px] text-[#fef08a] hover:border-[#e2a94b] cursor-pointer"
            >
              現在地
            </button>
            <button
              type="button"
              onClick={() => {
                setCenterX(0.5);
                setCenterY(0.5);
              }}
              className="abyss-panel px-2.5 py-1 rounded text-[11px] text-[#7dd3fc] hover:border-[#38bdf8] cursor-pointer"
            >
              コア (0,0)
            </button>
            <button
              type="button"
              onClick={() => {
                setCenterX(0.5);
                setCenterY(0.5);
                setZoom(0.65);
              }}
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
            {hoverInfo ? (
              <span>
                座標 ({hoverInfo.tx}, {hoverInfo.ty}) · コア距離 {hoverInfo.dist} ·{' '}
                {hoverInfo.biomeName}
              </span>
            ) : (
              <span>
                探索済チャンク {data.exploredChunks.length} · ズーム {zoom.toFixed(2)}x
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
