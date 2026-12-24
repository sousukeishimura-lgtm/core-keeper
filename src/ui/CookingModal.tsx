import React, { useMemo, useRef, useState } from 'react';
import { ALL_ITEMS, SKILL_CONFIG, getItemDef } from '../data/registry';
import { countAvailableMaterials, findNearbyEligibleChests } from '../simulation/InventorySystem';
import { computeSkillBonuses, synthesizeCookedDish } from '../simulation/SurvivalSystem';
import { HudSnapshot } from '../types/entity';
import { CookedDishData, FoodQuality, ItemDef } from '../types/item';
import { useModalFocusTrap } from './useModalFocusTrap';

interface CookingModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSetInput: (slotIndex: 1 | 2, itemId: string | null) => void;
  onCook: () => void;
  onTakeOutput: () => void;
}

const QUALITY_LABELS: Record<FoodQuality, { label: string; color: string; mult: string }> = {
  normal: { label: '通常', color: '#e7e2d5', mult: '×1.00' },
  rare: { label: '上質 (Rare)', color: '#38bdf8', mult: '×1.25' },
  epic: { label: '極上 (Epic)', color: '#c084fc', mult: '×1.50' },
};

function formatBuffLines(dish: CookedDishData): string[] {
  const lines: string[] = [];
  const b = dish.buffs;
  if (b.damagePct) lines.push(`攻撃力 +${Math.round(b.damagePct * 100)}%`);
  if (b.miningPct) lines.push(`採掘ダメージ +${Math.round(b.miningPct * 100)}%`);
  if (b.armorFlat) lines.push(`防御力 +${b.armorFlat}`);
  if (b.moveSpeedPct) lines.push(`移動速度 +${Math.round(b.moveSpeedPct * 100)}%`);
  if (b.critPct) lines.push(`クリティカル率 +${Math.round(b.critPct * 100)}%`);
  if (b.hpRegenPerSec) lines.push(`HP自動回復 +${b.hpRegenPerSec}/秒`);
  return lines;
}

export const CookingModal: React.FC<CookingModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onSetInput,
  onCook,
  onTakeOutput,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const [tab, setTab] = useState<'pot' | 'codex'>('pot');
  const [activeSlot, setActiveSlot] = useState<1 | 2>(1);
  const [previewQuality, setPreviewQuality] = useState<FoodQuality>('normal');

  const cookableItems = useMemo<ItemDef[]>(
    () => ALL_ITEMS.filter((i) => i.isCookable),
    [],
  );

  // Count cookable items across player hotbar + bag + eligible nearby chests (exact same rule as GameEngine)
  const ownedCounts = useMemo(() => {
    const nearbyChests = findNearbyEligibleChests(
      Math.floor(hud.playerX),
      Math.floor(hud.playerY),
      hud.chests,
    );
    return countAvailableMaterials(hud.hotbar, hud.inventory, nearbyChests, hud.pouches);
  }, [hud.hotbar, hud.inventory, hud.chests, hud.pouches, hud.playerX, hud.playerY]);

  const cookingProg = hud.skills.cooking;
  const skillBonuses = useMemo(() => computeSkillBonuses(hud.skills), [hud.skills]);

  const input1Def = hud.cookingPot.input1 ? getItemDef(hud.cookingPot.input1) : undefined;
  const input2Def = hud.cookingPot.input2 ? getItemDef(hud.cookingPot.input2) : undefined;

  const previewDish = useMemo(() => {
    if (!hud.cookingPot.input1 || !hud.cookingPot.input2) return null;
    return synthesizeCookedDish(
      hud.cookingPot.input1,
      hud.cookingPot.input2,
      previewQuality,
      skillBonuses.foodDurationPct,
    );
  }, [hud.cookingPot.input1, hud.cookingPot.input2, previewQuality, skillBonuses.foodDurationPct]);

  const hasEnoughInputs = (() => {
    const id1 = hud.cookingPot.input1;
    const id2 = hud.cookingPot.input2;
    if (!id1 || !id2) return false;
    if (id1 === id2) return (ownedCounts.get(id1) ?? 0) >= 2;
    return (ownedCounts.get(id1) ?? 0) >= 1 && (ownedCounts.get(id2) ?? 0) >= 1;
  })();

  const hasCookingPot = Boolean(hud.nearbyHasCookingPot);
  const hasOutput = Boolean(hud.cookingPot.outputDish && hud.cookingPot.outputCount > 0);
  const canCook = hasCookingPot && hasEnoughInputs && !hasOutput;

  const handlePickIngredient = (itemId: string) => {
    onSetInput(activeSlot, itemId);
    if (activeSlot === 1 && !hud.cookingPot.input2) {
      setActiveSlot(2);
    }
  };

  return (
    <div
      ref={dialogRef}
      tabIndex={-1}
      className="fixed inset-0 z-30 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.80)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="cooking-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-5xl p-3.5 sm:p-5 flex flex-col gap-3.5 sm:gap-4 max-h-[94dvh] overflow-y-auto">
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3 border-b border-[#c89a4b]/25 pb-2.5 sm:pb-3">
          <div>
            <h2 id="cooking-modal-title" className="font-display text-lg sm:text-xl font-bold text-[#f5ecd7]">
              調理鍋 · 2スロット料理合成
            </h2>
            <p className="text-xs text-[#a9a08d]">
              順序無関係合成 · 同種バフは最大値適用 · 手動で料理を取り出すたびに調理XP +1 (Lv100まで累計5,000回)
            </p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-xs font-mono-num text-[#fb923c] bg-[#0e1118] border border-[#fb923c]/35 px-2.5 py-1.5 rounded">
              調理 Lv.{cookingProg.level} · {cookingProg.totalXp} / 5,000 XP
            </span>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer"
            >
              閉じる (Esc)
            </button>
          </div>
        </div>

        {/* Mode Switcher */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setTab('pot')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
              tab === 'pot'
                ? 'bg-[#e2a94b] text-[#13110d]'
                : 'bg-[#151a24] text-[#c7beab] hover:bg-[#1f2636]'
            }`}
          >
            調理鍋 (2スロット)
          </button>
          <button
            type="button"
            onClick={() => setTab('codex')}
            className={`px-3.5 py-1.5 text-xs font-semibold rounded cursor-pointer transition-colors ${
              tab === 'codex'
                ? 'bg-[#e2a94b] text-[#13110d]'
                : 'bg-[#151a24] text-[#c7beab] hover:bg-[#1f2636]'
            }`}
          >
            料理図鑑 ({hud.cookingCodex.length}種発見済)
          </button>
        </div>

        {tab === 'pot' ? (
          <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-5">
            {/* Left: 2-Slot Pot + Live Preview + Output Slot */}
            <div className="space-y-4">
              {!hasCookingPot && (
                <div
                  data-testid="cooking-station-required"
                  className="text-xs text-[#fde68a] bg-[#2a1f10] border border-[#f59e0b]/45 rounded px-3 py-2.5 space-y-1"
                >
                  <div className="font-bold">調理鍋が近くにありません</div>
                  <p className="text-[#e2cfa2]">
                    基本の作業台 (Tier 1) で「調理鍋」を製作・設置して近づくと調理できます（料理図鑑はどこでも閲覧可能です）。
                  </p>
                </div>
              )}
              {/* Pot Workbench Row */}
              <div className="bg-[#0e121a] border border-[#c89a4b]/25 rounded-md p-4 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  {/* Input Slot 1 */}
                  <div className="flex flex-col items-center gap-1.5 flex-1">
                    <span className="text-[11px] font-semibold text-[#d6be8a]">食材スロット 1</span>
                    <button
                      type="button"
                      data-testid="cooking-slot-1"
                      onClick={() => setActiveSlot(1)}
                      className={`w-16 h-16 rounded flex items-center justify-center relative cursor-pointer ${
                        activeSlot === 1 ? 'abyss-slot-active' : 'abyss-slot hover:border-[#c89a4b]/70'
                      }`}
                    >
                      {input1Def && iconUrls.get(input1Def.id) ? (
                        <img
                          src={iconUrls.get(input1Def.id)}
                          alt={input1Def.name}
                          className="w-10 h-10 pixelated"
                          draggable={false}
                        />
                      ) : (
                        <span className="text-xs text-[#7c7465]">選択</span>
                      )}
                    </button>
                    <div className="text-xs text-[#f5ecd7] truncate max-w-[120px] text-center">
                      {input1Def ? input1Def.name : '未セット'}
                    </div>
                    {input1Def && (
                      <button
                        type="button"
                        onClick={() => onSetInput(1, null)}
                        className="text-[10px] text-[#9c9382] hover:text-[#fca5a5] cursor-pointer"
                      >
                        外す
                      </button>
                    )}
                  </div>

                  <span className="font-display text-xl text-[#c89a4b]">+</span>

                  {/* Input Slot 2 */}
                  <div className="flex flex-col items-center gap-1.5 flex-1">
                    <span className="text-[11px] font-semibold text-[#d6be8a]">食材スロット 2</span>
                    <button
                      type="button"
                      data-testid="cooking-slot-2"
                      onClick={() => setActiveSlot(2)}
                      className={`w-16 h-16 rounded flex items-center justify-center relative cursor-pointer ${
                        activeSlot === 2 ? 'abyss-slot-active' : 'abyss-slot hover:border-[#c89a4b]/70'
                      }`}
                    >
                      {input2Def && iconUrls.get(input2Def.id) ? (
                        <img
                          src={iconUrls.get(input2Def.id)}
                          alt={input2Def.name}
                          className="w-10 h-10 pixelated"
                          draggable={false}
                        />
                      ) : (
                        <span className="text-xs text-[#7c7465]">選択</span>
                      )}
                    </button>
                    <div className="text-xs text-[#f5ecd7] truncate max-w-[120px] text-center">
                      {input2Def ? input2Def.name : '未セット'}
                    </div>
                    {input2Def && (
                      <button
                        type="button"
                        onClick={() => onSetInput(2, null)}
                        className="text-[10px] text-[#9c9382] hover:text-[#fca5a5] cursor-pointer"
                      >
                        外す
                      </button>
                    )}
                  </div>

                  <span className="font-display text-xl text-[#c89a4b]">→</span>

                  {/* Output Pot Slot */}
                  <div className="flex flex-col items-center gap-1.5 flex-1">
                    <span className="text-[11px] font-semibold text-[#fb923c]">完成品スロット</span>
                    <div
                      data-testid="cooking-output-slot"
                      className={`w-16 h-16 rounded flex items-center justify-center relative ${
                        hasOutput ? 'abyss-slot-active' : 'abyss-slot'
                      }`}
                    >
                      {hasOutput && iconUrls.get('cooked_meal') ? (
                        <>
                          <img
                            src={iconUrls.get('cooked_meal')}
                            alt={hud.cookingPot.outputDish?.dishName ?? '料理'}
                            className="w-10 h-10 pixelated"
                            draggable={false}
                          />
                          <span className="absolute bottom-0.5 right-1 text-[11px] font-mono-num font-bold text-[#f8f3e6]">
                            ×{hud.cookingPot.outputCount}
                          </span>
                        </>
                      ) : (
                        <span className="text-xs text-[#696255]">空</span>
                      )}
                    </div>
                    <div className="text-xs text-center max-w-[140px] truncate font-semibold text-[#fde68a]">
                      {hud.cookingPot.outputDish ? hud.cookingPot.outputDish.dishName : '調理待ち'}
                    </div>
                  </div>
                </div>

                {/* Primary Actions */}
                <div className="grid grid-cols-2 gap-2.5 pt-2 border-t border-[#c89a4b]/15">
                  <button
                    type="button"
                    data-testid="cook-action-btn"
                    disabled={!canCook}
                    onClick={onCook}
                    className={`py-2 px-4 text-xs font-bold rounded transition-colors ${
                      canCook
                        ? 'bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer'
                        : 'bg-[#1a1f2b] text-[#6d675b] cursor-not-allowed'
                    }`}
                  >
                    {hasCookingPot ? '調理する' : '調理鍋が必要'}
                  </button>
                  <button
                    type="button"
                    data-testid="take-cooked-btn"
                    disabled={!hasOutput}
                    onClick={onTakeOutput}
                    className={`py-2 px-4 text-xs font-bold rounded transition-colors ${
                      hasOutput
                        ? 'bg-[#34d399] hover:bg-[#4ade80] text-[#0b1611] cursor-pointer'
                        : 'bg-[#1a1f2b] text-[#6d675b] cursor-not-allowed'
                    }`}
                  >
                    手動で取り出す (+1 調理XP)
                  </button>
                </div>
              </div>

              {/* Synthesis Preview Panel */}
              <div className="bg-[#0e121a] border border-[#8c7e66]/25 rounded-md p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#e6d9bf]">
                    合成プレビュー (端数処理前に倍率適用)
                  </span>
                  <div className="flex items-center gap-1">
                    {(['normal', 'rare', 'epic'] as FoodQuality[]).map((q) => (
                      <button
                        key={q}
                        type="button"
                        onClick={() => setPreviewQuality(q)}
                        className={`px-2 py-0.5 text-[11px] font-mono-num rounded-sm cursor-pointer ${
                          previewQuality === q
                            ? 'bg-[#2a3347] text-[#f8f3e6] border border-[#e2a94b]/70'
                            : 'bg-[#131823] text-[#9c9382] hover:text-[#e7dec9]'
                        }`}
                      >
                        {QUALITY_LABELS[q].label} {QUALITY_LABELS[q].mult}
                      </button>
                    ))}
                  </div>
                </div>

                {previewDish ? (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <span
                        className="font-display text-base font-bold"
                        style={{ color: QUALITY_LABELS[previewDish.quality].color }}
                      >
                        {previewDish.dishName}
                      </span>
                      {previewDish.dualGoldenBonus && (
                        <span className="font-mono-num text-[11px] font-bold text-[#fbbf24]">
                          両方黄金/伝説ボーナス ×{SKILL_CONFIG.cookingDualGoldenMultiplier}
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-3 gap-2 py-2 border-y border-[#c89a4b]/15 font-mono-num">
                      <div>
                        <div className="text-[10px] text-[#9c9382]">満腹回復</div>
                        <div className="text-sm font-semibold text-[#f5ecd7]">
                          +{previewDish.hungerRestore}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#9c9382]">HP回復</div>
                        <div className="text-sm font-semibold text-[#fca5a5]">
                          +{previewDish.hpRestore}
                        </div>
                      </div>
                      <div>
                        <div className="text-[10px] text-[#9c9382]">バフ持続</div>
                        <div className="text-sm font-semibold text-[#7dd3fc]">
                          {previewDish.buffs.durationSec ?? 0}秒
                        </div>
                      </div>
                    </div>

                    {previewDish.permanentMaxHpBonus > 0 && (
                      <div className="text-xs text-[#fde68a] bg-[#241d11] border border-[#eab308]/40 rounded px-2.5 py-1.5">
                        初回限定 永続最大HP <strong className="font-mono-num">+{previewDish.permanentMaxHpBonus}</strong>
                        <span className="text-[#bdb4a0] ml-1.5">
                          (各食材につき生涯1回・品質/黄金倍率の対象外)
                        </span>
                      </div>
                    )}

                    <div className="space-y-1">
                      <div className="text-[11px] text-[#a9a08d]">合成バフ (同種は最大値のみ採用)</div>
                      {formatBuffLines(previewDish).length > 0 ? (
                        <div className="flex flex-wrap gap-x-4 gap-y-1 text-[#d6ceb9]">
                          {formatBuffLines(previewDish).map((line) => (
                            <span key={line} className="font-mono-num text-[#34d399]">
                              · {line}
                            </span>
                          ))}
                        </div>
                      ) : (
                        <span className="text-[#8f8778]">特殊バフなし</span>
                      )}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-[#8f8778]">
                    右の一覧から2つの食材を選ぶと、合成結果と倍率計算がリアルタイム表示されます。
                  </p>
                )}
              </div>
            </div>

            {/* Right: Cookable Ingredients Picker */}
            <div className="bg-[#0e121a] border border-[#8c7e66]/25 rounded-md p-4 flex flex-col gap-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#e6d9bf]">
                  所持食材 (スロット {activeSlot} にセット)
                </span>
                <span className="text-[11px] text-[#9c9382]">
                  近接チェスト(10タイル以内)も参照
                </span>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 overflow-y-auto max-h-[380px] pr-1">
                {cookableItems.map((item) => {
                  const count = ownedCounts.get(item.id) ?? 0;
                  const icon = iconUrls.get(item.id);
                  return (
                    <button
                      key={item.id}
                      type="button"
                      data-ingredient-id={item.id}
                      onClick={() => handlePickIngredient(item.id)}
                      className={`p-2.5 rounded border text-left flex items-center gap-2.5 transition-colors cursor-pointer ${
                        count > 0
                          ? 'bg-[#141925] border-[#8c7e66]/30 hover:border-[#e2a94b]/75'
                          : 'bg-[#10131b] border-[#8c7e66]/15 opacity-55 hover:opacity-80'
                      }`}
                    >
                      <div className="w-10 h-10 abyss-slot rounded-sm flex items-center justify-center shrink-0">
                        {icon && (
                          <img src={icon} alt={item.name} className="w-7 h-7 pixelated" draggable={false} />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-baseline justify-between gap-1">
                          <span className="text-xs font-semibold text-[#f5ecd7] truncate">
                            {item.name}
                          </span>
                          <span
                            className={`font-mono-num text-xs shrink-0 ${
                              count > 0 ? 'text-[#e2a94b]' : 'text-[#736c5e]'
                            }`}
                          >
                            ×{count}
                          </span>
                        </div>
                        <div className="text-[10px] text-[#a9a08d] truncate">
                          {item.isLegendary
                            ? '伝説食材 · '
                            : item.isGolden
                              ? '黄金食材 · '
                              : ''}
                          {item.permanentMaxHpOnce ? `永続HP+${item.permanentMaxHpOnce} · ` : ''}
                          満腹+{item.hungerRestore ?? 0}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        ) : (
          /* Cooking Codex Tab */
          <div className="bg-[#0e121a] border border-[#8c7e66]/25 rounded-md p-4 space-y-3 min-h-[300px]">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#e6d9bf]">
                発見済みレシピ一覧 (手動取り出し時に図鑑へ登録)
              </span>
              <span className="font-mono-num text-xs text-[#a9a08d]">
                登録数 {hud.cookingCodex.length}
              </span>
            </div>

            {hud.cookingCodex.length === 0 ? (
              <div className="py-12 text-center text-xs text-[#8f8778]">
                まだ登録された料理がありません。2つの食材を調理し、手動で取り出すと図鑑に記録されます。
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {hud.cookingCodex.map((entry) => {
                  const i1 = getItemDef(entry.ingredientIds[0]);
                  const i2 = getItemDef(entry.ingredientIds[1]);
                  const qMeta = QUALITY_LABELS[entry.bestQuality];
                  return (
                    <div
                      key={entry.pairKey}
                      className="p-3 rounded bg-[#141925] border border-[#c89a4b]/25 space-y-1.5"
                    >
                      <div className="flex items-baseline justify-between gap-2">
                        <span
                          className="text-sm font-semibold truncate"
                          style={{ color: qMeta.color }}
                        >
                          {entry.dishName}
                        </span>
                        <span className="font-mono-num text-[11px] text-[#a9a08d] shrink-0">
                          {entry.timesCooked}回
                        </span>
                      </div>
                      <div className="text-[11px] text-[#bdb4a0]">
                        {i1?.name ?? entry.ingredientIds[0]} + {i2?.name ?? entry.ingredientIds[1]}
                      </div>
                      <div className="text-[10px] font-mono-num" style={{ color: qMeta.color }}>
                        最高品質: {qMeta.label} ({qMeta.mult})
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
