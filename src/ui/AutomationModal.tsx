import React, { useRef } from 'react';
import { getItemDef } from '../data/registry';
import { DIR_LABELS } from '../simulation/AutomationSystem';
import { HudSnapshot } from '../types/entity';
import { useModalFocusTrap } from './useModalFocusTrap';

interface AutomationModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSetArmFilter: (armKey: string, filterItemId: string | null) => void;
  onBuildDemoFactory: () => void;
  onSimulateOfflineHour: () => void;
  onGrantAutomationKit: () => void;
  onRotatePlacement: () => void;
}

const FILTER_OPTIONS: { id: string; label: string }[] = [
  { id: '', label: '全アイテム許可 (フィルタなし)' },
  { id: 'copper_ore', label: '銅鉱石' },
  { id: 'tin_ore', label: 'スズ鉱石' },
  { id: 'iron_ore', label: '鉄鉱石' },
  { id: 'gold_ore', label: '金鉱石' },
  { id: 'crimson_ore', label: '真紅石' },
  { id: 'copper_ingot', label: '銅インゴット' },
  { id: 'tin_ingot', label: 'スズインゴット' },
  { id: 'iron_ingot', label: '鉄インゴット' },
  { id: 'gold_ingot', label: '金インゴット' },
  { id: 'cave_fish', label: '蒼鱗の洞窟魚' },
  { id: 'amber_larva', label: '琥珀の幼体' },
  { id: 'slime_gel', label: 'スライムゲル' },
];

export const AutomationModal: React.FC<AutomationModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onSetArmFilter,
  onBuildDemoFactory,
  onSimulateOfflineHour,
  onGrantAutomationKit,
  onRotatePlacement,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const auto = hud.automationSummary;

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.8)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="automation-modal-title"
      data-testid="automation-modal"
    >
      <div className="abyss-panel rounded-lg w-full max-w-4xl p-4 sm:p-5 space-y-4 max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="space-y-1.5 border-b border-[#c89a4b]/25 pb-3">
          <div className="flex items-center justify-between gap-2">
            <h2
              id="automation-modal-title"
              className="font-display text-base sm:text-xl font-bold text-[#f5ecd7] truncate"
            >
              電力ネットワーク・自動化管理 (U)
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="px-2.5 sm:px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer shrink-0"
            >
              閉じる
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] sm:text-xs text-[#b5ac9a]">
            <span>発電機 S0=23 (18+減衰5) · レバー/感圧板 S0=11 · 論理回路: 3入力中ちょうど2通電で出力</span>
            <button
              type="button"
              data-testid="automation-rotate-dir-btn"
              onClick={onRotatePlacement}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#0c1c2c] hover:bg-[#142d45] border border-[#38bdf8]/45 text-[#7dd3fc] font-medium cursor-pointer"
            >
              設置方向: <strong>{DIR_LABELS[hud.placementDir]}</strong> (回転)
            </button>
          </div>
        </div>

        {/* Network Summary Metrics */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
          <div className="bg-[#11151f] border border-[#c89a4b]/20 rounded p-2.5">
            <div className="text-[10px] text-[#9e9684]">稼働設備</div>
            <div className="font-mono-num text-lg font-bold text-[#f5ecd7]">
              {auto.poweredDeviceCount}
              <span className="text-xs font-normal text-[#8e8575]"> / {auto.totalDevices}</span>
            </div>
          </div>
          <div className="bg-[#11151f] border border-[#38bdf8]/25 rounded p-2.5">
            <div className="text-[10px] text-[#7dd3fc]">発電機 (燃料不要)</div>
            <div className="font-mono-num text-lg font-bold text-[#38bdf8]">{auto.generatorCount}</div>
          </div>
          <div className="bg-[#11151f] border border-[#f59e0b]/25 rounded p-2.5">
            <div className="text-[10px] text-[#fbbf24]">稼働ドリル</div>
            <div className="font-mono-num text-lg font-bold text-[#fbbf24]">{auto.activeDrillCount}</div>
          </div>
          <div className="bg-[#11151f] border border-[#34d399]/25 rounded p-2.5">
            <div className="text-[10px] text-[#6ee7b7]">総自動採掘速度</div>
            <div className="font-mono-num text-lg font-bold text-[#34d399]">
              {auto.totalOrePerHour}
              <span className="text-xs font-normal text-[#8e8575]"> /時</span>
            </div>
          </div>
        </div>

        {/* Quick Factory Actions */}
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="automation-build-demo-btn"
            onClick={() => {
              onBuildDemoFactory();
              onClose();
            }}
            className="px-3 py-2 rounded text-xs font-semibold bg-[#1b3328] hover:bg-[#244536] border border-[#34d399]/50 text-[#a7f3d0] cursor-pointer"
          >
            聖域横にサンプル自動工場を構築
          </button>
          <button
            type="button"
            data-testid="automation-settle-1h-btn"
            onClick={onSimulateOfflineHour}
            className="px-3 py-2 rounded text-xs font-semibold bg-[#17283b] hover:bg-[#1f3752] border border-[#38bdf8]/50 text-[#bae6fd] cursor-pointer"
          >
            +1時間 オフライン一括精算テスト
          </button>
          <button
            type="button"
            data-testid="automation-kit-btn"
            onClick={onGrantAutomationKit}
            className="px-3 py-2 rounded text-xs font-semibold bg-[#2b2113] hover:bg-[#3a2c18] border border-[#e2a94b]/50 text-[#fde68a] cursor-pointer"
          >
            自動化・回路キット付与
          </button>
        </div>

        {/* Scrollable Content Body */}
        <div className="overflow-y-auto pr-1 space-y-4 flex-1 min-h-0">
          {/* Ore Boulders Section */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#f5e7c9]">
                巨大鉱石塊 &amp; ドリル採掘状況 ({auto.boulders.length})
              </h3>
              <span className="text-[11px] text-[#9e9684]">
                1台=27/h · 最大4台=各21.85/h (計87.4/h · 約20.6時間で1,800枯渇)
              </span>
            </div>
            {auto.boulders.length === 0 ? (
              <div className="text-xs text-[#8f8776] bg-[#11151f] border border-[#8c7e66]/20 rounded p-3">
                未発見または全て枯渇しています。
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {auto.boulders.map((b) => {
                  const pct = Math.max(0, Math.min(100, (b.remaining / Math.max(1, b.maxReserve)) * 100));
                  const icon = iconUrls.get(b.oreItemId);
                  return (
                    <div
                      key={b.key}
                      data-testid={`boulder-card-${b.key}`}
                      className="bg-[#11151f] border border-[#c89a4b]/25 rounded p-3 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          {icon && (
                            <img src={icon} alt="" className="w-6 h-6 pixelated shrink-0" draggable={false} />
                          )}
                          <div className="min-w-0">
                            <div className="text-xs font-semibold text-[#f5ecd7] truncate">
                              巨大{b.oreName}塊
                            </div>
                            <div className="font-mono-num text-[10px] text-[#9e9684]">
                              座標 ({b.tx}, {b.ty})
                            </div>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <div className="font-mono-num text-xs font-bold text-[#fbbf24]">
                            {b.remaining.toLocaleString()} / {b.maxReserve.toLocaleString()}
                          </div>
                          <div className="font-mono-num text-[10px] text-[#34d399]">
                            ドリル {b.poweredDrills}/{b.attachedDrills}台 · {b.ratePerHour}/h
                          </div>
                        </div>
                      </div>
                      <div className="h-1.5 bg-[#0a0d12] rounded-xs overflow-hidden border border-[#8c7e66]/25">
                        <div
                          className="h-full bg-[#e2a94b]"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* Robot Arms & Filters Section */}
          <section className="space-y-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <h3 className="font-display text-sm font-semibold text-[#f5e7c9]">
                ロボットアーム &amp; 抽出フィルタ ({auto.arms.length})
              </h3>
              <span className="text-[11px] text-[#9e9684]">
                後方1マスから回収→前方へ投入 (アーム真上は回収不可 · 1マス空き厳守)
              </span>
            </div>
            {auto.arms.length === 0 ? (
              <div className="text-xs text-[#8f8776] bg-[#11151f] border border-[#8c7e66]/20 rounded p-3">
                設置されているロボットアームはありません。
              </div>
            ) : (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {auto.arms.map((arm) => (
                  <div
                    key={arm.key}
                    className="bg-[#11151f] border border-[#10b981]/25 rounded p-3 flex flex-col gap-2"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#e7e2d5]">
                        アーム ({arm.tx}, {arm.ty}) · {DIR_LABELS[arm.dir]}
                      </span>
                      <span
                        className={`font-mono-num text-[11px] font-semibold ${
                          arm.power > 0 ? 'text-[#34d399]' : 'text-[#f87171]'
                        }`}
                      >
                        {arm.power > 0 ? `通電 (強度${arm.power})` : '未通電'}
                      </span>
                    </div>
                    <label className="flex items-center gap-2 text-[11px] text-[#b5ac9a]">
                      <span className="shrink-0">抽出フィルタ:</span>
                      <select
                        value={arm.filterItemId ?? ''}
                        onChange={(e) => onSetArmFilter(arm.key, e.target.value || null)}
                        className="flex-1 min-w-0 bg-[#0b0e15] border border-[#8c7e66]/40 rounded px-2 py-1 text-xs text-[#f5ecd7]"
                      >
                        {FILTER_OPTIONS.map((opt) => (
                          <option key={opt.id} value={opt.id}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Auto-Smelting Furnaces Section */}
          {auto.furnaces.length > 0 && (
            <section className="space-y-2">
              <h3 className="font-display text-sm font-semibold text-[#f5e7c9]">
                稼働中の自動精錬炉 ({auto.furnaces.length})
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {auto.furnaces.map((f) => {
                  const inName = f.inputOreId ? (getItemDef(f.inputOreId)?.name ?? f.inputOreId) : '待機中';
                  const outName = f.outputIngotId ? (getItemDef(f.outputIngotId)?.name ?? f.outputIngotId) : 'なし';
                  return (
                    <div
                      key={f.key}
                      className="bg-[#11151f] border border-[#f97316]/30 rounded p-3 space-y-1.5 text-xs"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-[#fdba74]">
                          自動精錬炉 ({f.tx}, {f.ty})
                        </span>
                        <span className="font-mono-num text-[11px] text-[#e7e2d5]">
                          進行 {f.progressPct}%
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px] text-[#c7beab]">
                        <span>
                          投入: {inName} ×{f.inputCount}
                        </span>
                        <span>
                          完成: {outName} ×{f.outputCount}
                        </span>
                      </div>
                      <div className="h-1.5 bg-[#0a0d12] rounded-xs overflow-hidden">
                        <div className="h-full bg-[#f97316]" style={{ width: `${f.progressPct}%` }} />
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
};
