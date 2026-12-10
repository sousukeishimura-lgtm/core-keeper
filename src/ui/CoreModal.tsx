import React from 'react';
import { getItemDef } from '../data/registry';
import { HudSnapshot } from '../types/entity';

interface CoreModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSocketCore: (coreItemId: string) => void;
}

export const CoreModal: React.FC<CoreModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onSocketCore,
}) => {
  const heldCoreIds = new Set<string>();
  for (const s of [...hud.hotbar, ...hud.inventory]) {
    if (s) heldCoreIds.add(s.itemId);
  }

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.78)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="core-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-2xl p-5 space-y-4">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#c89a4b]/25 pb-3">
          <div>
            <h2 id="core-modal-title" className="font-display text-xl font-bold text-[#f5ecd7]">
              アビサル・コア覚醒 · 第1幕ボス追跡
            </h2>
            <p className="text-xs text-[#a9a08d]">
              3体の初期ボスを撃破して核を奉納すると、距離450〜470の「封印の大障壁」が解除されます
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer"
          >
            閉じる (Esc)
          </button>
        </div>

        {/* Core Awakening Progress Banner */}
        <div className="bg-[#0e1520] border border-[#38bdf8]/35 rounded p-3.5 flex items-center justify-between gap-3">
          <div>
            <div className="text-xs text-[#7dd3fc] font-semibold">封印の大障壁 (半径 450〜470)</div>
            <div className="text-sm font-bold text-[#f5ecd7] mt-0.5">
              {hud.greatBarrierUnlocked
                ? '封印解除済み — 外周バイオームへの採掘突破が可能!'
                : `封印中 — コア奉納 ${hud.socketedCores.length} / 3`}
            </div>
          </div>
          <div className="font-mono-num text-2xl font-bold text-[#38bdf8]">
            {hud.socketedCores.length}/3
          </div>
        </div>

        {/* 3 Arc 1 Bosses */}
        <div className="space-y-2.5">
          {hud.bossSummaries.map((boss) => {
            const coreDef = getItemDef(boss.coreItemId);
            const icon = iconUrls.get(boss.coreItemId);
            const playerHasCore = heldCoreIds.has(boss.coreItemId);

            return (
              <div
                key={boss.id}
                className="bg-[#12161f] border border-[#8c7e66]/25 rounded p-3.5 flex flex-wrap items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3">
                  <div className="abyss-slot w-11 h-11 rounded-sm flex items-center justify-center shrink-0">
                    {icon && (
                      <img
                        src={icon}
                        alt={coreDef?.name ?? ''}
                        className={`w-8 h-8 pixelated ${boss.coreSocketed ? '' : 'opacity-65'}`}
                        draggable={false}
                      />
                    )}
                  </div>
                  <div>
                    <div className="text-sm font-bold text-[#f5ecd7]">{boss.name}</div>
                    <div className="text-xs text-[#b5ac9a]">
                      {boss.biomeName} · 座標{' '}
                      <span className="font-mono-num">
                        ({boss.anchorX}, {boss.anchorY})
                      </span>{' '}
                      · 現在地から <span className="font-mono-num text-[#e2a94b]">{boss.distance}</span>{' '}
                      タイル
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2">
                  {boss.coreSocketed ? (
                    <span className="text-xs font-semibold text-[#34d399] px-2.5 py-1 bg-[#10241d] border border-[#34d399]/40 rounded">
                      奉納完了
                    </span>
                  ) : playerHasCore ? (
                    <button
                      type="button"
                      onClick={() => onSocketCore(boss.coreItemId)}
                      className="px-3 py-1.5 text-xs font-bold bg-[#38bdf8] hover:bg-[#7dd3fc] text-[#0b1320] rounded cursor-pointer"
                    >
                      {coreDef?.name ?? '核'}を奉納する
                    </button>
                  ) : (
                    <span className="text-xs text-[#a9a08d] px-2.5 py-1 bg-[#181d27] border border-[#8c7e66]/25 rounded">
                      {boss.defeated ? '撃破済 (核未所持)' : '未撃破'}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <div className="text-[11px] text-[#9c9382] flex items-center justify-between pt-1">
          <span>ヒント: Space長押しで360°盾ガード（防具75%上限を超過軽減）</span>
          <span>撃破数: <strong className="font-mono-num text-[#e7e2d5]">{hud.enemiesDefeated}</strong></span>
        </div>
      </div>
    </div>
  );
};
