import React, { useMemo, useRef } from 'react';
import {
  ALL_CATTLE_SPECIES,
  CATTLE_CONFIG,
  getCattleSpeciesDef,
  getItemDef,
} from '../data/registry';
import { CattleColorGene, CattleFeedType, HudSnapshot } from '../types/entity';
import { useModalFocusTrap } from './useModalFocusTrap';

interface RanchModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onBuildDemoRanch: () => void;
  onSimulateTime: (minutes: number) => void;
  onHandFeed: (cattleId: string) => void;
  onToggleBreeding: (cattleId: string) => void;
  onStockTrough: (troughKey: string, itemId: string, amount?: number) => void;
  onGrantPhase5Kit: () => void;
}

const FEED_TYPE_LABEL: Record<CattleFeedType, { label: string; color: string }> = {
  crop: { label: '作物・キノコ食', color: 'text-[#86efac] border-[#34d399]/40 bg-[#10241d]' },
  bug: { label: '生きた虫食', color: 'text-[#fde68a] border-[#f59e0b]/40 bg-[#261e11]' },
  kelp: { label: 'ケルプ食', color: 'text-[#7dd3fc] border-[#38bdf8]/40 bg-[#102232]' },
};

const GENE_META: Record<CattleColorGene, { label: string; cls: string }> = {
  standard: { label: '通常色', cls: 'text-[#c7beab] bg-[#1a1f29] border-[#8c7e66]/30' },
  golden: { label: '黄金変異', cls: 'text-[#fef08a] bg-[#2e240f] border-[#eab308]/55' },
  prism: { label: 'プリズム変異', cls: 'text-[#e9d5ff] bg-[#261838] border-[#c084fc]/55' },
  abyssal: { label: '深淵変異', cls: 'text-[#93c5fd] bg-[#111d36] border-[#60a5fa]/55' },
};

export const RanchModal: React.FC<RanchModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onBuildDemoRanch,
  onSimulateTime,
  onHandFeed,
  onToggleBreeding,
  onStockTrough,
  onGrantPhase5Kit,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const speciesCoverage = useMemo(() => {
    const owned = new Set(hud.cattle.map((c) => c.speciesId));
    return owned;
  }, [hud.cattle]);

  const babyCount = useMemo(() => hud.cattle.filter((c) => c.isBaby).length, [hud.cattle]);
  const totalProduced = useMemo(
    () => hud.cattle.reduce((sum, c) => sum + (c.totalProduced ?? 0), 0),
    [hud.cattle],
  );

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex items-center justify-center p-2.5 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.80)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="ranch-modal-title"
      data-testid="ranch-modal"
    >
      <div className="abyss-panel rounded-lg w-full max-w-5xl p-3.5 sm:p-5 space-y-4 max-h-[92dvh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#c89a4b]/25 pb-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="ranch-modal-title"
              className="font-display text-base sm:text-xl font-bold text-[#f5ecd7] truncate"
            >
              牧場管理 · 全7種家畜<span className="hidden sm:inline">システム (V)</span>
            </h2>
            <p className="text-[11px] sm:text-xs text-[#a9a08d] mt-0.5">
              成体は10分毎2食で産物生産 / 幼体は20分毎1食×8回で成長 / 同種成体ペア+累計30食以上で繁殖・色遺伝
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer whitespace-nowrap shrink-0"
          >
            閉じる (Esc)
          </button>
        </div>

        {/* Summary KPI Strip + Quick Actions */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 shrink-0">
          <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded px-3 py-2">
            <div className="text-[10px] text-[#a9a08d]">飼育頭数 (幼体)</div>
            <div className="font-mono-num text-base sm:text-lg font-bold text-[#f5ecd7]">
              {hud.cattle.length}頭{' '}
              <span className="text-xs font-normal text-[#86efac]">(幼体 {babyCount})</span>
            </div>
          </div>
          <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded px-3 py-2">
            <div className="text-[10px] text-[#a9a08d]">図鑑・種コンプリート</div>
            <div className="font-mono-num text-base sm:text-lg font-bold text-[#fde68a]">
              {speciesCoverage.size} / {ALL_CATTLE_SPECIES.length}種
            </div>
          </div>
          <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded px-3 py-2">
            <div className="text-[10px] text-[#a9a08d]">給餌トラフ / 硬化樹液</div>
            <div className="font-mono-num text-base sm:text-lg font-bold text-[#7dd3fc]">
              {hud.troughs.length}台 / {hud.saps.length}個
            </div>
          </div>
          <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded px-3 py-2">
            <div className="text-[10px] text-[#a9a08d]">累計生産数</div>
            <div className="font-mono-num text-base sm:text-lg font-bold text-[#34d399]">
              {totalProduced}個
            </div>
          </div>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            data-testid="ranch-build-demo-btn"
            onClick={onBuildDemoRanch}
            className="px-3 py-1.5 text-xs font-bold rounded bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer"
          >
            聖域横に全7種デモ牧場を構築
          </button>
          <button
            type="button"
            data-testid="ranch-sim-20m-btn"
            onClick={() => onSimulateTime(20)}
            disabled={hud.cattle.length === 0}
            className={`px-3 py-1.5 text-xs font-semibold rounded border ${
              hud.cattle.length > 0
                ? 'bg-[#122638] hover:bg-[#1a3750] border-[#38bdf8]/55 text-[#bae6fd] cursor-pointer'
                : 'bg-[#161a24] border-[#8c7e66]/20 text-[#6d6658] cursor-not-allowed'
            }`}
          >
            +20分 牧場精算
          </button>
          <button
            type="button"
            data-testid="ranch-sim-60m-btn"
            onClick={() => onSimulateTime(60)}
            disabled={hud.cattle.length === 0}
            className={`px-3 py-1.5 text-xs font-semibold rounded border ${
              hud.cattle.length > 0
                ? 'bg-[#10241d] hover:bg-[#17352b] border-[#34d399]/55 text-[#a7f3d0] cursor-pointer'
                : 'bg-[#161a24] border-[#8c7e66]/20 text-[#6d6658] cursor-not-allowed'
            }`}
          >
            +1時間 牧場精算
          </button>
          <button
            type="button"
            data-testid="ranch-grant-kit-btn"
            onClick={onGrantPhase5Kit}
            className="px-3 py-1.5 text-xs font-semibold rounded bg-[#231936] hover:bg-[#2f2249] border border-[#c084fc]/45 text-[#e9d5ff] cursor-pointer"
          >
            Phase 5 牧場・爆弾キット付与
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto pr-1 space-y-4 min-h-0">
          {/* Active Livestock Section */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs sm:text-sm font-bold text-[#f5e7c9]">
                飼育中の家畜 ({hud.cattle.length})
              </h3>
              <span className="text-[11px] text-[#9e9684]">
                手渡し給餌はバッグ・ポーチの該当エサを1個消費します
              </span>
            </div>

            {hud.cattle.length === 0 ? (
              <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-5 text-center space-y-2">
                <p className="text-xs sm:text-sm text-[#d6ceb9]">
                  まだ家畜が登録されていません。
                </p>
                <p className="text-[11px] text-[#9e9684]">
                  上の「聖域横に全7種デモ牧場を構築」を押すと、全7種（作物食3・虫食3・ケルプ食1）と給餌トラフ・硬化樹液がすぐ稼働します。
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {hud.cattle.map((c) => {
                  const sp = getCattleSpeciesDef(c.speciesId);
                  if (!sp) return null;
                  const produceDef = getItemDef(sp.produceItemId);
                  const produceIcon = iconUrls.get(sp.produceItemId);
                  const maxMeals = c.isBaby
                    ? CATTLE_CONFIG.babyMaxMeals
                    : CATTLE_CONFIG.adultMaxMeals;
                  const mealPct = Math.min(100, Math.round((c.hungerMeals / maxMeals) * 100));
                  const feedBadge = FEED_TYPE_LABEL[sp.feedType];
                  const geneBadge = GENE_META[c.colorGene];

                  return (
                    <div
                      key={c.id}
                      data-testid={`cattle-card-${c.speciesId}`}
                      className="bg-[#121620] border border-[#8c7e66]/30 rounded p-3 space-y-2"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div
                            className="w-9 h-9 rounded-sm border border-[#c89a4b]/40 flex items-center justify-center shrink-0"
                            style={{ backgroundColor: '#0c0f16' }}
                          >
                            {produceIcon ? (
                              <img
                                src={produceIcon}
                                alt={produceDef?.name ?? sp.name}
                                className="w-7 h-7 pixelated"
                                draggable={false}
                              />
                            ) : (
                              <span
                                className="w-4 h-4 rounded-sm"
                                style={{ backgroundColor: sp.primaryHex }}
                              />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="text-xs sm:text-sm font-bold text-[#f5ecd7] truncate">
                                {c.name}
                              </span>
                              {c.isBaby && (
                                <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-xs bg-[#142c24] text-[#86efac] border border-[#34d399]/40">
                                  幼体 {c.babyMealsDigested}/{CATTLE_CONFIG.babyMealsToGrow}食
                                </span>
                              )}
                              {sp.isV13New && (
                                <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-xs bg-[#261838] text-[#e9d5ff] border border-[#c084fc]/45">
                                  v1.3新種
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5 mt-0.5 text-[10px]">
                              <span className={`px-1.5 py-0.2 rounded-xs border ${feedBadge.color}`}>
                                {feedBadge.label}
                              </span>
                              <span className={`px-1.5 py-0.2 rounded-xs border ${geneBadge.cls}`}>
                                {geneBadge.label}
                              </span>
                              <span className="text-[#9e9684] font-mono-num">
                                産物: {produceDef?.name ?? sp.produceItemId}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            onClick={() => onHandFeed(c.id)}
                            className="px-2 py-1 text-[11px] font-bold rounded bg-[#272013] hover:bg-[#382d1a] border border-[#e2a94b]/55 text-[#fde68a] cursor-pointer"
                          >
                            給餌
                          </button>
                          {!c.isBaby && (
                            <button
                              type="button"
                              onClick={() => onToggleBreeding(c.id)}
                              className={`px-2 py-1 text-[11px] font-semibold rounded border cursor-pointer ${
                                c.breedingEnabled
                                  ? 'bg-[#10241d] border-[#34d399]/55 text-[#86efac]'
                                  : 'bg-[#1a1f29] border-[#8c7e66]/30 text-[#9c9382]'
                              }`}
                            >
                              繁殖{c.breedingEnabled ? 'ON' : 'OFF'}
                            </button>
                          )}
                        </div>
                      </div>

                      {/* Meal Capacity & Breeding Progress */}
                      <div className="space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-[#bdb4a0]">
                          <span>
                            満腹ストック:{' '}
                            <strong className="font-mono-num text-[#f5ecd7]">
                              {c.hungerMeals}/{maxMeals}食
                            </strong>
                          </span>
                          <span className="font-mono-num text-[#a9a08d]">
                            累計給餌 {c.cumulativeFeedings}/{CATTLE_CONFIG.breedingMinFeedings} · 生産 {c.totalProduced}
                          </span>
                        </div>
                        <div className="h-1.5 bg-[#0b0e14] rounded-xs overflow-hidden border border-[#8c7e66]/20">
                          <div
                            className="h-full bg-[#e2a94b] transition-all"
                            style={{ width: `${mealPct}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Troughs & Hardened Sap Facilities */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {/* Feeding Troughs */}
            <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#fde68a]">
                  給餌トラフ ({hud.troughs.length}台)
                </h3>
                <span className="text-[10px] text-[#9e9684]">周囲の家畜が自動摂食</span>
              </div>
              {hud.troughs.length === 0 ? (
                <p className="text-[11px] text-[#8f8776]">
                  給餌トラフを床に設置するとここから餌を補充できます。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {hud.troughs.map((t) => {
                    const feedName = t.feedItemId
                      ? getItemDef(t.feedItemId)?.name ?? t.feedItemId
                      : '空';
                    return (
                      <div
                        key={t.key}
                        className="bg-[#0d1017] border border-[#8c7e66]/20 rounded px-2.5 py-2 flex flex-wrap items-center justify-between gap-2"
                      >
                        <div className="text-[11px] text-[#d6ceb9]">
                          <span className="font-mono-num text-[#9e9684]">
                            ({t.tx}, {t.ty})
                          </span>{' '}
                          <strong className="text-[#f5ecd7]">{feedName}</strong>{' '}
                          <span className="font-mono-num text-[#e2a94b]">×{t.count}</span>
                        </div>
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onStockTrough(t.key, 'cave_berry', 5)}
                            className="px-2 py-0.5 text-[10px] rounded bg-[#14251d] hover:bg-[#1c3529] border border-[#34d399]/40 text-[#86efac] cursor-pointer"
                          >
                            +5ベリー
                          </button>
                          <button
                            type="button"
                            onClick={() => onStockTrough(t.key, 'live_bug', 5)}
                            className="px-2 py-0.5 text-[10px] rounded bg-[#271e10] hover:bg-[#382b17] border border-[#f59e0b]/40 text-[#fde68a] cursor-pointer"
                          >
                            +5生虫
                          </button>
                          <button
                            type="button"
                            onClick={() => onStockTrough(t.key, 'glow_kelp', 5)}
                            className="px-2 py-0.5 text-[10px] rounded bg-[#102232] hover:bg-[#17324a] border border-[#38bdf8]/40 text-[#7dd3fc] cursor-pointer"
                          >
                            +5ケルプ
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Hardened Sap Bug Generators */}
            <div className="bg-[#11151f] border border-[#8c7e66]/25 rounded p-3 space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold text-[#fbbf24]">
                  硬化樹液 ({hud.saps.length}個)
                </h3>
                <span className="text-[10px] text-[#9e9684]">虫食家畜3種へ自動で虫供給</span>
              </div>
              {hud.saps.length === 0 ? (
                <p className="text-[11px] text-[#8f8776]">
                  硬化樹液を設置すると、ドード・スネール・プリズムモスへ生きた虫を自動供給します（最大{CATTLE_CONFIG.sapInitialCharges}回）。
                </p>
              ) : (
                <div className="space-y-1.5">
                  {hud.saps.map((s) => (
                    <div
                      key={s.key}
                      className="bg-[#0d1017] border border-[#8c7e66]/20 rounded px-2.5 py-2 flex items-center justify-between text-[11px]"
                    >
                      <span className="font-mono-num text-[#9e9684]">
                        座標 ({s.tx}, {s.ty})
                      </span>
                      <span className="font-mono-num text-[#fde68a]">
                        残チャージ {s.charges}/{CATTLE_CONFIG.sapInitialCharges}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* 7-Species Reference Catalog */}
          <div className="space-y-1.5">
            <h3 className="text-xs font-bold text-[#c7beab]">
              全7種 家畜カタログ（食性・産物）
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
              {ALL_CATTLE_SPECIES.map((sp) => {
                const owned = speciesCoverage.has(sp.id);
                const produceDef = getItemDef(sp.produceItemId);
                const feedBadge = FEED_TYPE_LABEL[sp.feedType];
                return (
                  <div
                    key={sp.id}
                    className={`rounded p-2.5 border text-[11px] space-y-1 ${
                      owned
                        ? 'bg-[#121922] border-[#c89a4b]/45'
                        : 'bg-[#0e1118] border-[#8c7e66]/20 opacity-80'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-1">
                      <span className="font-semibold text-[#f5ecd7] truncate">{sp.name}</span>
                      <span
                        className={`text-[9px] font-mono-num ${
                          owned ? 'text-[#34d399]' : 'text-[#8f8776]'
                        }`}
                      >
                        {owned ? '飼育中' : '未飼育'}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className={`px-1 py-0.2 text-[9px] rounded-xs border ${feedBadge.color}`}>
                        {feedBadge.label}
                      </span>
                      <span className="text-[10px] text-[#bdb4a0] truncate">
                        → {produceDef?.name ?? sp.produceItemId}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
