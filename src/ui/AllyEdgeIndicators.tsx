import React from 'react';
import type { AllyMapMarker } from '../../shared/protocol';

interface AllyEdgeIndicatorsProps {
  allies: AllyMapMarker[];
  selfX: number;
  selfY: number;
}

export const AllyEdgeIndicators: React.FC<AllyEdgeIndicatorsProps> = ({
  allies,
  selfX,
  selfY,
}) => {
  if (allies.length === 0) return null;

  const VIEW_RADIUS_TILES = 9.5;
  const offscreen = allies
    .map((ally) => {
      const dx = ally.x - selfX;
      const dy = ally.y - selfY;
      const dist = Math.hypot(dx, dy);
      return { ally, dx, dy, dist, angle: Math.atan2(dy, dx) };
    })
    .filter((entry) => entry.dist > VIEW_RADIUS_TILES);

  if (offscreen.length === 0) return null;

  return (
    <div
      className="fixed inset-0 z-10 pointer-events-none overflow-hidden"
      aria-label="画面外の味方位置"
    >
      {offscreen.map(({ ally, dx, dy, dist, angle }) => {
        const absX = Math.max(0.001, Math.abs(dx));
        const absY = Math.max(0.001, Math.abs(dy));
        const maxExtent = 42;
        const scale = Math.min(maxExtent / absX, maxExtent / absY);
        const leftPct = 50 + dx * scale;
        const topPct = 50 + dy * scale;
        const deg = (angle * 180) / Math.PI;
        const color = ally.dead ? '#ef4444' : ally.color || '#38bdf8';

        return (
          <div
            key={ally.playerId}
            data-testid={`ally-edge-${ally.playerId}`}
            className="absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1.5 px-2 py-1 rounded-full border text-[11px] font-semibold shadow-lg"
            style={{
              left: `${leftPct}%`,
              top: `${topPct}%`,
              backgroundColor: 'rgba(11, 14, 21, 0.86)',
              borderColor: color,
              color: '#f8f3e6',
            }}
          >
            <svg
              viewBox="0 0 12 12"
              className="w-3 h-3 shrink-0"
              style={{ transform: `rotate(${deg}deg)` }}
              aria-hidden="true"
            >
              <polygon points="11,6 2,1.5 4.2,6 2,10.5" fill={color} />
            </svg>
            <span className="max-w-[84px] truncate">{ally.nickname}</span>
            <span className="font-mono-num text-[10px] text-[#cbd5e1]">
              {Math.round(dist)}m
            </span>
          </div>
        );
      })}
    </div>
  );
};
