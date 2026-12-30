import React, { useMemo, useRef, useState } from 'react';
import { getItemDef } from '../data/registry';
import {
  MERCHANT_CATALOG,
  MERCHANT_GEM_SELL_PRICE,
  isMerchantOfferUnlocked,
} from '../simulation/MerchantSystem';
import { HudSnapshot } from '../types/entity';
import { useModalFocusTrap } from './useModalFocusTrap';

interface CoreModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSocketCore: (coreItemId: string) => void;
  onToggleSoul: (soulId: string) => void;
  onTeleportBoss: (bossId: string, tx: number, ty: number) => void;
  onBuyMerchantOffer?: (offerId: string) => void;
  onSellAncientGem?: () => void;
}

const ARC_TABS: { arc: number; label: string; subtitle: string }[] = [
  { arc: 1, label: '第1幕 (3体)', subtitle: 'コア3種を奉納し大障壁を解除' },
  { arc: 2, label: '第2幕 (3体)', subtitle: '外周3巨神 · タイタンソウル解放' },
  { arc: 3, label: '第3幕 (3体)', subtitle: 'ヒドラ三連戦 · 龍魂解放' },
  { arc: 4, label: '第4幕 (1体)', subtitle: 'コア・コマンダー · 統御魂' },
  { arc: 5, label: '第5幕 (10体)', subtitle: '終盤・隠し・虚無領域 (全20体完走)' },
];

const MERCHANT_TIER_LABELS = {
  starter: '基礎',
  barrier: '大障壁後',
  endgame: '終盤 (6体討伐)',
} as const;

export const CoreModal: React.FC<CoreModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onSocketCore,
  onToggleSoul,
  onTeleportBoss,
  onBuyMerchantOffer,
  onSellAncientGem,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const [activeMode, setActiveMode] = useState<'bosses' | 'merchant'>('bosses');
  const [activeArc, setActiveArc] = useState<number>(1);
  const isOnline = hud.playMode === 'online';

  const heldCoreIds = useMemo(() => {
    const set = new Set<string>();
    for (const s of [...hud.hotbar, ...hud.inventory]) {
      if (s) set.add(s.itemId);
    }
    for (const p of Object.values(hud.pouches)) {
      for (const s of p.slots) {
        if (s) set.add(s.itemId);
      }
    }
    return set;
  }, [hud.hotbar, hud.inventory, hud.pouches]);

  const heldGemCount = useMemo(() => {
    let total = 0;
    for (const s of [...hud.hotbar, ...hud.inventory]) {
      if (s?.itemId === 'ancient_gem') total += s.count;
    }
    for (const p of Object.values(hud.pouches)) {
      for (const s of p.slots) {
        if (s?.itemId === 'ancient_gem') total += s.count;
      }
    }
    return total;
  }, [hud.hotbar, hud.inventory, hud.pouches]);

  const totalDefeated = useMemo(
    () => hud.bossSummaries.filter((b) => b.defeated).length,
    [hud.bossSummaries],
  );

  const arcBosses = useMemo(
    () => hud.bossSummaries.filter((b) => b.arc === activeArc),
    [hud.bossSummaries, activeArc],
  );

  const soulBosses = useMemo(
    () => hud.bossSummaries.filter((b) => Boolean(b.soulId)),
    [hud.bossSummaries],
  );

  const activeTabMeta = ARC_TABS.find((t) => t.arc === activeArc) ?? ARC_TABS[0];

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="abyss-backdrop fixed inset-0 z-30 flex items-center justify-center p-2.5 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="core-modal-title"
      data-testid="core-modal"
    >
      <div className="abyss-panel rounded-lg w-full max-w-4xl p-3.5 sm:p-5 space-y-3.5 max-h-[92dvh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#c89a4b]/25 pb-2.5 sm:pb-3 shrink-0">
          <div className="min-w-0">
            <h2
              id="core-modal-title"
              className="font-display text-base sm:text-xl font-bold text-[#f5ecd7] truncate"
            >
              アビサル・コア · 全20体ボス討伐録 &amp; 魂トグル (B)
            </h2>
            <p className="text-[11px] sm:text-xs text-[#a9a08d]">
              第1幕〜第5幕（虚無領域含む全{hud.bossSummaries.length}体）の討伐状況・座標・タイタンソウル・古代の交易を管理
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="abyss-btn-close cursor-pointer whitespace-nowrap shrink-0"
          >
            <span>閉じる</span>
            <span className="abyss-kbd">Esc</span>
          </button>
        </div>

        {/* Mode Switch: Boss Ledger / Ancient Coin Merchant */}
        <div className="flex flex-wrap items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-1.5" role="tablist" aria-label="コア機能切替">
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'bosses'}
              data-testid="core-mode-bosses"
              onClick={() => setActiveMode('bosses')}
              className={`px-3 py-1.5 rounded text-xs font-semibold border whitespace-nowrap cursor-pointer transition-colors ${
                activeMode === 'bosses'
                  ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                  : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7]'
              }`}
            >
              ボス討伐録 &amp; 魂
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeMode === 'merchant'}
              data-testid="core-mode-merchant"
              onClick={() => setActiveMode('merchant')}
              className={`px-3 py-1.5 rounded text-xs font-semibold border whitespace-nowrap cursor-pointer transition-colors ${
                activeMode === 'merchant'
                  ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                  : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7]'
              }`}
            >
              古代の交易商
            </button>
          </div>
          <div className="flex items-center gap-2 text-xs text-[#fde68a] bg-[#17140d] border border-[#facc15]/30 rounded px-2.5 py-1">
            {iconUrls.get('ancient_coin') && (
              <img
                src={iconUrls.get('ancient_coin')}
                alt="古代コイン"
                className="w-4 h-4 pixelated"
                draggable={false}
              />
            )}
            <span>所持コイン</span>
            <strong className="font-mono-num">{hud.ancientCoins.toLocaleString()}</strong>
          </div>
        </div>

        {/* Top Progress Strip: Great Barrier + Total 20 Bosses + Active Souls */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 shrink-0">
          <div className="bg-[#0e1520] border border-[#38bdf8]/35 rounded px-3 py-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] text-[#7dd3fc] font-semibold">封印の大障壁 (450〜470)</div>
              <div className="text-xs font-bold text-[#f5ecd7]">
                {hud.greatBarrierUnlocked ? '封印解除済' : `コア奉納 ${hud.socketedCores.length}/3`}
              </div>
            </div>
            <span className="font-mono-num text-lg font-bold text-[#38bdf8]">
              {hud.socketedCores.length}/3
            </span>
          </div>
          <div className="bg-[#15121e] border border-[#f43f5e]/35 rounded px-3 py-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] text-[#fda4af] font-semibold">全ボス討伐進捗</div>
              <div className="text-xs font-bold text-[#f5ecd7]">Arc 1〜5 総合</div>
            </div>
            <span className="font-mono-num text-lg font-bold text-[#fda4af]">
              {totalDefeated}/{hud.bossSummaries.length}
            </span>
          </div>
          <div className="bg-[#181426] border border-[#c084fc]/35 rounded px-3 py-2 flex items-center justify-between gap-2">
            <div>
              <div className="text-[10px] text-[#e9d5ff] font-semibold">タイタンソウル</div>
              <div className="text-xs font-bold text-[#f5ecd7]">
                有効 {hud.activeSoulIds.length} / 解放 {hud.unlockedSoulIds.length}
              </div>
            </div>
            <span className="font-mono-num text-lg font-bold text-[#c084fc]">
              {hud.activeSoulIds.length}/{soulBosses.length}
            </span>
          </div>
        </div>

        {activeMode === 'merchant' ? (
          <>
            <div className="bg-[#12161f] border border-[#c89a4b]/25 rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2 shrink-0">
              <div className="text-[11px] text-[#d6ceb9]">
                {isOnline
                  ? '古代の交易商は現在ローカルモード専用です（ボス撃破・遺跡の宝箱で古代コインを集めて交換できます）。'
                  : '古代コインで探索物資や希少素材を交換できます。大障壁解除・6体討伐で品揃えが拡張されます。'}
              </div>
              {onSellAncientGem && (
                <button
                  type="button"
                  data-testid="merchant-sell-gem"
                  disabled={isOnline || heldGemCount < 1}
                  onClick={onSellAncientGem}
                  className={`px-3 py-1.5 text-xs font-bold rounded border whitespace-nowrap transition-colors ${
                    !isOnline && heldGemCount >= 1
                      ? 'bg-[#3b1d5a] hover:bg-[#4c2573] border-[#c084fc] text-[#f3e8ff] cursor-pointer'
                      : 'bg-[#161a24] border-[#8c7e66]/20 text-[#756e60] cursor-not-allowed'
                  }`}
                >
                  古代ジェム売却 (+{MERCHANT_GEM_SELL_PRICE}コイン · 所持{heldGemCount})
                </button>
              )}
            </div>

            <div className="flex-1 overflow-y-auto pr-1 grid grid-cols-1 sm:grid-cols-2 gap-2 min-h-0">
              {MERCHANT_CATALOG.map((offer) => {
                const def = getItemDef(offer.itemId);
                const icon = iconUrls.get(offer.itemId);
                const unlocked = isMerchantOfferUnlocked(offer, {
                  greatBarrierUnlocked: hud.greatBarrierUnlocked,
                  defeatedBossCount: totalDefeated,
                });
                const canAfford = hud.ancientCoins >= offer.costCoins;
                const canBuy = !isOnline && unlocked && canAfford && Boolean(onBuyMerchantOffer);
                return (
                  <div
                    key={offer.id}
                    data-testid={`merchant-offer-${offer.id}`}
                    className={`bg-[#12161f] border rounded p-2.5 flex items-center justify-between gap-2.5 ${
                      unlocked ? 'border-[#8c7e66]/30' : 'border-[#8c7e66]/15 opacity-70'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="abyss-slot w-10 h-10 rounded-sm flex items-center justify-center shrink-0">
                        {icon ? (
                          <img
                            src={icon}
                            alt={def?.name ?? offer.itemId}
                            className="w-7 h-7 pixelated"
                            draggable={false}
                          />
                        ) : (
                          <span
                            className="w-4 h-4 rounded-sm"
                            style={{ backgroundColor: def?.accentHex ?? '#facc15' }}
                          />
                        )}
                      </div>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-xs font-bold text-[#f5ecd7] truncate">
                            {def?.name ?? offer.itemId} ×{offer.count}
                          </span>
                          <span className="px-1.5 py-0.5 text-[9px] rounded-xs bg-[#1b2230] border border-[#8c7e66]/30 text-[#cbd5e1] shrink-0">
                            {MERCHANT_TIER_LABELS[offer.tier]}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#a9a08d] truncate">{offer.note}</div>
                      </div>
                    </div>
                    <button
                      type="button"
                      data-testid={`merchant-buy-${offer.id}`}
                      disabled={!canBuy}
                      onClick={() => onBuyMerchantOffer?.(offer.id)}
                      className={`px-2.5 py-1.5 text-xs font-bold rounded whitespace-nowrap shrink-0 transition-colors ${
                        canBuy
                          ? 'bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer'
                          : 'bg-[#1a1f29] border border-[#8c7e66]/25 text-[#7c7566] cursor-not-allowed'
                      }`}
                    >
                      {!unlocked ? '未解放' : `${offer.costCoins}枚`}
                    </button>
                  </div>
                );
              })}
            </div>
          </>
        ) : (
          <>
            {/* Arc 1-5 Tabs */}
            <div
              className="flex items-center gap-1.5 overflow-x-auto pb-1 shrink-0"
              role="tablist"
              aria-label="ボス幕別タブ"
            >
              {ARC_TABS.map((tab) => {
                const active = activeArc === tab.arc;
                return (
                  <button
                    key={tab.arc}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-testid={`core-arc-tab-${tab.arc}`}
                    onClick={() => setActiveArc(tab.arc)}
                    className={`px-3 py-1.5 rounded text-xs font-semibold border whitespace-nowrap shrink-0 cursor-pointer transition-colors ${
                      active
                        ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                        : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7]'
                    }`}
                  >
                    {tab.label}
                  </button>
                );
              })}
            </div>

            <div className="text-[11px] text-[#bdb4a0] shrink-0">{activeTabMeta.subtitle}</div>

            {/* Scrollable Boss List */}
            <div className="flex-1 overflow-y-auto pr-1 space-y-2 min-h-0">
          {arcBosses.map((boss) => {
            const coreDef = getItemDef(boss.coreItemId);
            const icon = iconUrls.get(boss.coreItemId);
            const playerHasCore = heldCoreIds.has(boss.coreItemId);

            return (
              <div
                key={boss.id}
                data-testid={`boss-row-${boss.id}`}
                className="bg-[#12161f] border border-[#8c7e66]/25 rounded p-3 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-[220px] flex-1">
                  <div
                    className="abyss-slot w-11 h-11 rounded-sm flex items-center justify-center shrink-0 border"
                    style={{ borderColor: `${boss.primaryHex}66` }}
                  >
                    {icon ? (
                      <img
                        src={icon}
                        alt={coreDef?.name ?? boss.name}
                        className={`w-8 h-8 pixelated ${boss.defeated ? '' : 'opacity-70'}`}
                        draggable={false}
                      />
                    ) : (
                      <span
                        className="w-4 h-4 rounded-full"
                        style={{ backgroundColor: boss.primaryHex }}
                      />
                    )}
                  </div>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-bold text-[#f5ecd7]">{boss.name}</span>
                      <span className="font-mono-num text-[11px] text-[#fca5a5]">
                        HP {boss.maxHp.toLocaleString()}
                      </span>
                      {boss.defeated && (
                        <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-xs bg-[#10241d] text-[#34d399] border border-[#34d399]/35">
                          討伐済
                        </span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#b5ac9a] mt-0.5">
                      {boss.biomeName} · 座標{' '}
                      <span className="font-mono-num">
                        ({boss.anchorX}, {boss.anchorY})
                      </span>{' '}
                      · 距離 <span className="font-mono-num text-[#e2a94b]">{boss.distance}</span>
                    </div>
                    {boss.soulId && boss.soulName && (
                      <div className="text-[11px] text-[#d8b4fe] mt-0.5">
                        魂: <strong>{boss.soulName}</strong> — {boss.soulDescription}
                      </div>
                    )}
                  </div>
                </div>

                {/* Right Controls: Core Socket (Arc 1) / Soul Toggle (Soul bosses) / Teleport */}
                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {boss.arc === 1 &&
                    (boss.coreSocketed ? (
                      <span className="text-[11px] font-semibold text-[#34d399] px-2 py-1 bg-[#10241d] border border-[#34d399]/40 rounded">
                        奉納完了
                      </span>
                    ) : playerHasCore ? (
                      <button
                        type="button"
                        onClick={() => onSocketCore(boss.coreItemId)}
                        className="px-2.5 py-1.5 text-xs font-bold bg-[#38bdf8] hover:bg-[#7dd3fc] text-[#0b1320] rounded cursor-pointer"
                      >
                        {coreDef?.name ?? '核'}を奉納
                      </button>
                    ) : null)}

                  {boss.soulId && (
                    <button
                      type="button"
                      data-testid={`soul-toggle-${boss.soulId}`}
                      disabled={!boss.soulUnlocked}
                      onClick={() => onToggleSoul(boss.soulId!)}
                      className={`px-2.5 py-1.5 text-xs font-bold rounded border transition-colors ${
                        !boss.soulUnlocked
                          ? 'bg-[#161a24] border-[#8c7e66]/20 text-[#756e60] cursor-not-allowed'
                          : boss.soulActive
                            ? 'bg-[#3b1d5a] hover:bg-[#4c2573] border-[#c084fc] text-[#f3e8ff] cursor-pointer'
                            : 'bg-[#1a1f2b] hover:bg-[#252d3f] border-[#8c7e66]/45 text-[#d6ceb9] cursor-pointer'
                      }`}
                    >
                      {!boss.soulUnlocked
                        ? '魂 未解放'
                        : boss.soulActive
                          ? '魂 ON'
                          : '魂 OFF'}
                    </button>
                  )}

                  {(() => {
                    const barrierLocked =
                      !hud.greatBarrierUnlocked &&
                      (boss.arc >= 2 || Math.hypot(boss.anchorX, boss.anchorY) >= 450);
                    return (
                      <button
                        type="button"
                        disabled={barrierLocked}
                        data-testid={`boss-teleport-${boss.id}`}
                        onClick={() => {
                          if (barrierLocked) return;
                          onTeleportBoss(boss.id, boss.anchorX, boss.anchorY + 8);
                          onClose();
                        }}
                        className={`px-2.5 py-1.5 text-xs font-semibold rounded border transition-colors ${
                          barrierLocked
                            ? 'bg-[#161a24] border-[#8c7e66]/20 text-[#756e60] cursor-not-allowed'
                            : 'bg-[#1d2535] hover:bg-[#283347] border-[#c89a4b]/40 text-[#f5e7c9] cursor-pointer'
                        }`}
                      >
                        {barrierLocked ? '大障壁 封印中' : 'アリーナへ移動'}
                      </button>
                    );
                  })()}
                </div>
              </div>
            );
          })}
            </div>
          </>
        )}

        <div className="text-[11px] text-[#9c9382] flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-[#c89a4b]/15 shrink-0">
          <span>ヒント: Space長押しで360°盾ガード / 爆弾で壁破壊＆広範囲ダメージ</span>
          <span>
            総討伐数: <strong className="font-mono-num text-[#e7e2d5]">{hud.enemiesDefeated}</strong>
          </span>
        </div>
      </div>
    </div>
  );
};
