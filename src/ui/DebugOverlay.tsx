import React, { useMemo } from 'react';
import { BossStatusSummary, DebugMetrics } from '../types/entity';
import type { PlayMode } from './uiGuards';

interface DebugOverlayProps {
  playMode?: PlayMode;
  metrics: DebugMetrics;
  bossSummaries: BossStatusSummary[];
  onSetTimeScale: (scale: number) => void;
  onTeleport: (tx: number, ty: number) => void;
  onGrantCombatKit: () => void;
  onGrantAutomationKit: () => void;
  onBuildDemoFactory: () => void;
  onSimulateOfflineHour: () => void;
  onBuildDemoRanch: () => void;
  onGrantPhase5Kit: () => void;
  onClose: () => void;
}

const ARC1_BOSS_SLOTS: { id: string; label: string; fallbackX: number; fallbackY: number }[] = [
  { id: 'boss_glurch_slime', label: 'ボス1: ゲルモナス', fallbackX: 0, fallbackY: -56 },
  { id: 'boss_ghorm_worm', label: 'ボス2: ヴォルモース', fallbackX: 165, fallbackY: 22 },
  { id: 'boss_malugaz_mage', label: 'ボス3: アルカノン', fallbackX: -250, fallbackY: -10 },
];

/**
 * F3 Developer & Performance Debug Overlay (Hidden by default per Section 9).
 */
export const DebugOverlay: React.FC<DebugOverlayProps> = ({
  playMode = 'local',
  metrics,
  bossSummaries,
  onSetTimeScale,
  onTeleport,
  onGrantCombatKit,
  onGrantAutomationKit,
  onBuildDemoFactory,
  onSimulateOfflineHour,
  onBuildDemoRanch,
  onGrantPhase5Kit,
  onClose,
}) => {
  const isOnline = playMode === 'online';
  const teleportPresets = useMemo(() => {
    const summaryById = new Map<string, BossStatusSummary>();
    for (const b of bossSummaries) {
      summaryById.set(b.id, b);
    }
    const bossButtons = ARC1_BOSS_SLOTS.map((slot) => {
      const summary = summaryById.get(slot.id);
      const x = summary ? Math.round(summary.anchorX) : slot.fallbackX;
      const y = summary ? Math.round(summary.anchorY + 8) : slot.fallbackY;
      return {
        key: slot.id,
        label: `${slot.label} (${x},${y})`,
        x,
        y,
      };
    });
    return [
      { key: 'core', label: 'コア聖域 (0, 3)', x: 0, y: 3 },
      ...bossButtons,
      { key: 'barrier', label: '大障壁 (460, 0)', x: 460, y: 0 },
      { key: 'void', label: '虚無領域 (1380, 0)', x: 1380, y: 0 },
    ];
  }, [bossSummaries]);

  return (
    <div className="fixed top-4 left-[284px] z-40 abyss-panel rounded-md p-3 w-[320px] text-xs space-y-2.5 pointer-events-auto">
      <div className="flex items-center justify-between border-b border-[#c89a4b]/25 pb-1.5">
        <span className="font-display font-semibold text-[#f0be67]">F3 デバッグ検証パネル</span>
        <button
          type="button"
          onClick={onClose}
          className="text-[#a9a08d] hover:text-white px-1 cursor-pointer"
          aria-label="デバッグパネルを閉じる"
        >
          ×
        </button>
      </div>

      <div className="grid grid-cols-2 gap-x-3 gap-y-1 font-mono-num text-[11px] text-[#d6ceb9]">
        <div>FPS: {metrics.fps}</div>
        <div>Frame: {metrics.frameMs} ms</div>
        <div>DrawCalls: {metrics.drawCalls}</div>
        <div>Chunks: {metrics.loadedChunks}</div>
        <div>Enemies: {metrics.activeEnemies}</div>
        <div>Storage: {metrics.storageUsedKb} KB</div>
        <div>DPR: {metrics.dpr.toFixed(2)}</div>
        <div>
          G/W: {metrics.renderedGroundInstances}/{metrics.renderedWallInstances}
        </div>
        <div className="col-span-2">
          Pos: ({metrics.playerX}, {metrics.playerY}) · {metrics.biomeName}
        </div>
        <div className="col-span-2 text-[#9ca3af]">
          Renderer: {metrics.isSoftwareGl ? 'Software WebGL2' : 'Hardware WebGL2'}
        </div>
      </div>

      {isOnline ? (
        <div
          data-testid="debug-online-readonly"
          className="pt-1.5 border-t border-[#c89a4b]/20 text-[11px] text-[#7dd3fc]"
        >
          オンラインモード: 読み取り専用（チート・時間倍率・テレポートは無効）
        </div>
      ) : (
        <>
          <div className="space-y-1.5 pt-1 border-t border-[#c89a4b]/20">
            <div className="text-[11px] text-[#b0a794]">時間倍率</div>
            <div className="flex gap-1.5">
              {[1, 10, 100].map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => onSetTimeScale(s)}
                  className={`px-2.5 py-1 rounded text-[11px] font-mono-num cursor-pointer ${
                    metrics.timeScale === s
                      ? 'bg-[#e2a94b] text-[#13110d] font-bold'
                      : 'bg-[#1a202b] text-[#d6ceb9] hover:bg-[#252d3c]'
                  }`}
                >
                  {s}x
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5 pt-1 border-t border-[#c89a4b]/20">
            <div className="text-[11px] text-[#b0a794]">ボス・バイオーム検証テレポート</div>
            <div className="grid grid-cols-2 gap-1">
              {teleportPresets.map((tp) => (
                <button
                  key={tp.key}
                  type="button"
                  data-testid={`debug-tp-${tp.key}`}
                  title={`${tp.label}`}
                  onClick={() => onTeleport(tp.x, tp.y)}
                  className="text-left px-2 py-1 rounded text-[11px] bg-[#161b24] hover:bg-[#232b3a] text-[#d9d2c2] truncate cursor-pointer"
                >
                  {tp.label}
                </button>
              ))}
            </div>
          </div>

          <div className="pt-1 border-t border-[#c89a4b]/20 space-y-1.5">
            <button
              type="button"
              onClick={onGrantCombatKit}
              className="w-full py-1.5 px-2 rounded text-[11px] font-semibold bg-[#1b3328] hover:bg-[#244536] border border-[#34d399]/40 text-[#a7f3d0] cursor-pointer"
            >
              戦闘テスト装備一式を付与
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                data-testid="debug-build-factory-btn"
                onClick={onBuildDemoFactory}
                className="py-1.5 px-2 rounded text-[11px] font-semibold bg-[#132a3c] hover:bg-[#1a3952] border border-[#38bdf8]/45 text-[#bae6fd] cursor-pointer"
              >
                サンプル工場構築
              </button>
              <button
                type="button"
                data-testid="debug-settle-1h-btn"
                onClick={onSimulateOfflineHour}
                className="py-1.5 px-2 rounded text-[11px] font-semibold bg-[#2c2112] hover:bg-[#3d2d18] border border-[#f59e0b]/45 text-[#fde68a] cursor-pointer"
              >
                +1時間オフライン精算
              </button>
            </div>
            <button
              type="button"
              onClick={onGrantAutomationKit}
              className="w-full py-1.5 px-2 rounded text-[11px] font-semibold bg-[#221938] hover:bg-[#2d214a] border border-[#a855f7]/45 text-[#e9d5ff] cursor-pointer"
            >
              Phase 4 自動化・論理回路キット付与
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                type="button"
                onClick={onBuildDemoRanch}
                className="py-1.5 px-2 rounded text-[11px] font-semibold bg-[#241630] hover:bg-[#332044] border border-[#c084fc]/45 text-[#e9d5ff] cursor-pointer"
              >
                全7種デモ牧場
              </button>
              <button
                type="button"
                onClick={onGrantPhase5Kit}
                className="py-1.5 px-2 rounded text-[11px] font-semibold bg-[#2d1818] hover:bg-[#3f2222] border border-[#f87171]/45 text-[#fecaca] cursor-pointer"
              >
                Phase 5 キット
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
};
