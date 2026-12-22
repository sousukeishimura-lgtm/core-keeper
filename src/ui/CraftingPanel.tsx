import React, { useMemo, useState } from 'react';
import { ALL_RECIPES, MINING_CONFIG, getItemDef } from '../data/registry';
import { SlotLocationRef } from '../engine/GameEngine';
import {
  EQUIP_SLOT_KEYS,
  canCraftRecipe,
  countAvailableMaterials,
  findNearbyEligibleChests,
  getAvailableRecipes,
  getMaxCraftableCount,
  isIngotRecipe,
} from '../simulation/InventorySystem';
import { HudSnapshot } from '../types/entity';
import { InventorySlot } from '../types/item';

interface CraftingPanelProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onCraft: (recipeId: string, count?: number) => void;
  onCraftAllIngots: () => void;
  onReinforce: (ref: SlotLocationRef) => void;
}

const STATION_TITLE: Record<HudSnapshot['craftStationKind'], string> = {
  hand: '手元製作 (Tier 0)',
  workbench: '作業台',
  furnace: '精錬炉',
  reinforce: '修理・補強作業台',
};

const TIER_NAMES = [
  '手元',
  '基本 (Tier 1)',
  '銅 (Tier 2)',
  'スズ (Tier 3)',
  '鉄 (Tier 4)',
  '真紅石 (Tier 5)',
  '蒼海石 (Tier 6)',
  '星屑石 (Tier 7)',
  '太陽石 (Tier 8)',
];

export const CraftingPanel: React.FC<CraftingPanelProps> = React.memo(({
  hud,
  iconUrls,
  onClose,
  onCraft,
  onCraftAllIngots,
  onReinforce,
}) => {
  const canReinforceHere = Boolean(hud.nearbyHasReinforce);
  const canSmeltHere = Boolean(hud.nearbyHasFurnace);
  const [tab, setTab] = useState<'craft' | 'reinforce'>(
    hud.craftStationKind === 'reinforce' && canReinforceHere ? 'reinforce' : 'craft',
  );
  const [categoryFilter, setCategoryFilter] = useState<string>('all');

  const originX = hud.craftStationCoords?.x ?? hud.playerX;
  const originY = hud.craftStationCoords?.y ?? hud.playerY;

  const isOnline = hud.playMode === 'online';

  const nearbyChests = useMemo(
    () => (isOnline ? [] : findNearbyEligibleChests(originX, originY, hud.chests)),
    [isOnline, originX, originY, hud.chests],
  );

  const availableMap = useMemo(
    () =>
      countAvailableMaterials(
        hud.hotbar,
        hud.inventory,
        nearbyChests,
        isOnline ? undefined : hud.pouches,
      ),
    [hud.hotbar, hud.inventory, nearbyChests, hud.pouches, isOnline],
  );

  const craftableIngotTotal = useMemo(() => {
    let total = 0;
    for (const r of ALL_RECIPES) {
      if (!isIngotRecipe(r)) continue;
      total += getMaxCraftableCount(r, availableMap) * r.outputCount;
    }
    return total;
  }, [availableMap]);

  const recipes = useMemo(() => {
    const base = getAvailableRecipes(
      hud.craftStationKind === 'reinforce' ? 'hand' : hud.craftStationKind,
      hud.craftStationTier,
    );
    if (categoryFilter === 'all') return base;
    if (categoryFilter === 'ranch') {
      return base.filter(
        (r) => r.category === 'ranch' || getItemDef(r.outputItemId)?.category === 'bomb',
      );
    }
    if (categoryFilter === 'build') {
      return base.filter(
        (r) =>
          r.category === 'build' || r.outputItemId === 'slime_potion' || r.category === 'material',
      );
    }
    return base.filter((r) => r.category === categoryFilter);
  }, [hud.craftStationKind, hud.craftStationTier, categoryFilter]);

  // Collect all reinforceable gear across active loadout, hotbar, and main inventory
  const reinforceTargets = useMemo(() => {
    const list: { ref: SlotLocationRef; slot: InventorySlot; where: string }[] = [];
    const loadout = hud.loadouts[hud.activeLoadoutIndex] ?? hud.loadouts[0];

    for (const key of EQUIP_SLOT_KEYS) {
      const s = loadout[key];
      if (s && getItemDef(s.itemId)?.reinforceMaterialId) {
        list.push({ ref: { container: 'equip', slotKey: key }, slot: s, where: '装備中' });
      }
    }
    hud.hotbar.forEach((s, index) => {
      if (s && getItemDef(s.itemId)?.reinforceMaterialId) {
        list.push({ ref: { container: 'hotbar', index }, slot: s, where: `バー${index + 1}` });
      }
    });
    hud.inventory.forEach((s, index) => {
      if (s && getItemDef(s.itemId)?.reinforceMaterialId) {
        list.push({ ref: { container: 'inventory', index }, slot: s, where: 'バッグ' });
      }
    });
    return list;
  }, [hud.loadouts, hud.activeLoadoutIndex, hud.hotbar, hud.inventory]);

  const stationHeader =
    hud.craftStationKind === 'workbench'
      ? `作業台 · ${TIER_NAMES[hud.craftStationTier] ?? `Tier ${hud.craftStationTier}`}`
      : STATION_TITLE[hud.craftStationKind];

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.78)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="craft-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-4xl p-5 space-y-4 max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-start justify-between gap-4 border-b border-[#c89a4b]/25 pb-3">
          <div className="space-y-1">
            <h2 id="craft-modal-title" className="font-display text-xl font-bold text-[#f5ecd7]">
              {stationHeader}
            </h2>
            <p className="text-xs text-[#b5ac9a]">
              {isOnline ? (
                <span className="text-[#cbd5e1]">
                  オンライン時は所持品・ポーチ内素材を使用して製作します
                </span>
              ) : (
                <>
                  周囲{MINING_CONFIG.chestCraftRadius}タイル自動参照チェスト:{' '}
                  <span className="font-mono-num text-[#e2a94b] font-semibold">
                    {nearbyChests.length} / {MINING_CONFIG.chestCraftMaxCount}
                  </span>
                </>
              )}
              {hud.craftStationKind === 'workbench' && hud.craftStationTier >= 2 && (
                <span className="ml-3 text-[#7dd3fc]">下位ティア全レシピ内包</span>
              )}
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

        {/* Mode Tabs & Category Filter */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex gap-1.5">
            <button
              type="button"
              onClick={() => setTab('craft')}
              className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                tab === 'craft'
                  ? 'bg-[#e2a94b] text-[#13110d]'
                  : 'bg-[#1a202b] text-[#d6ceb9] hover:bg-[#242d3d]'
              }`}
            >
              アイテム製作 ({recipes.length})
            </button>
            <button
              type="button"
              data-testid="craft-tab-reinforce"
              onClick={() => setTab('reinforce')}
              className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer ${
                tab === 'reinforce'
                  ? canReinforceHere
                    ? 'bg-[#34d399] text-[#0c1411]'
                    : 'bg-[#2c3340] text-[#cbd5e1] border border-[#f59e0b]/45'
                  : canReinforceHere
                    ? 'bg-[#1a202b] text-[#d6ceb9] hover:bg-[#242d3d]'
                    : 'bg-[#141821] text-[#8d8575] hover:bg-[#1c2230]'
              }`}
            >
              {canReinforceHere
                ? '装備補強 (+15% / 耐久200%)'
                : '装備補強 (要: 修理・補強作業台)'}
            </button>
          </div>

          {tab === 'craft' && (hud.craftStationKind === 'furnace' || canSmeltHere) && (
            <button
              type="button"
              data-testid="craft-all-ingots-btn"
              disabled={!canSmeltHere || craftableIngotTotal <= 0}
              onClick={onCraftAllIngots}
              className={`px-3 py-1.5 text-xs font-bold rounded transition-colors shrink-0 ${
                canSmeltHere && craftableIngotTotal > 0
                  ? 'bg-[#f59e0b] hover:bg-[#fbbf24] text-[#13110d] cursor-pointer'
                  : 'bg-[#1a1f29] text-[#6d6658] cursor-not-allowed'
              }`}
            >
              {!canSmeltHere
                ? 'インゴット一括精錬 (精錬炉が必要)'
                : craftableIngotTotal > 0
                  ? `手持ち鉱石を一括精錬 (×${craftableIngotTotal})`
                  : '手持ち鉱石を一括精錬 (鉱石なし)'}
            </button>
          )}

          {tab === 'craft' && hud.craftStationKind !== 'furnace' && (
            <div className="flex flex-wrap gap-1">
              {[
                ['all', '全て'],
                ['station', '設備'],
                ['automation', '電力・自動化'],
                ['ranch', '牧場・爆弾'],
                ['tool', 'ツール'],
                ['weapon', '武器'],
                ['armor', '防具・盾'],
                ['build', '建築・回復・素材'],
              ].map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setCategoryFilter(key)}
                  className={`px-2 py-1 text-[11px] rounded cursor-pointer ${
                    categoryFilter === key
                      ? 'bg-[#2c3648] text-[#f5ecd7] border border-[#c89a4b]/60'
                      : 'bg-[#131720] text-[#9c9382] hover:text-[#e7e2d5]'
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {/* Content Scroll Area */}
        <div className="flex-1 overflow-y-auto pr-1 space-y-2">
          {tab === 'craft' ? (
            recipes.length === 0 ? (
              <div className="text-xs text-[#9c9382] py-8 text-center">
                該当するレシピがありません。上位の作業台を設置して右クリック(E)してください。
              </div>
            ) : (
              recipes.map((recipe) => {
                const outDef = getItemDef(recipe.outputItemId);
                const icon = iconUrls.get(recipe.outputItemId);
                const stationReady = recipe.station !== 'furnace' || canSmeltHere;
                const craftable = stationReady && canCraftRecipe(recipe, availableMap);
                const maxCraft = stationReady ? getMaxCraftableCount(recipe, availableMap) : 0;
                const supportsBatch =
                  isIngotRecipe(recipe) ||
                  ((recipe.category === 'material' || recipe.category === 'build') &&
                    (outDef?.maxStack ?? 1) > 1);

                return (
                  <div
                    key={recipe.id}
                    className="bg-[#12161f] border border-[#8c7e66]/25 rounded p-3 flex flex-wrap items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3 min-w-[220px]">
                      <div className="abyss-slot w-11 h-11 rounded-sm flex items-center justify-center shrink-0">
                        {icon && (
                          <img
                            src={icon}
                            alt={outDef?.name ?? ''}
                            className="w-8 h-8 pixelated"
                            draggable={false}
                          />
                        )}
                      </div>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-[#f5ecd7]">
                            {outDef?.name ?? recipe.outputItemId}
                          </span>
                          {recipe.outputCount > 1 && (
                            <span className="font-mono-num text-xs text-[#e2a94b]">
                              ×{recipe.outputCount}
                            </span>
                          )}
                          {recipe.station === 'workbench' && (
                            <span className="text-[10px] font-mono-num text-[#94a3b8]">
                              T{recipe.minTier}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#9e9584]">{outDef?.roleHint}</div>
                      </div>
                    </div>

                    {/* Ingredients */}
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      {recipe.ingredients.map((ing) => {
                        const ingDef = getItemDef(ing.itemId);
                        const have = availableMap.get(ing.itemId) ?? 0;
                        const enough = have >= ing.count;
                        return (
                          <span
                            key={ing.itemId}
                            className={`px-2 py-0.5 rounded bg-[#0c0e13] border font-mono-num ${
                              enough
                                ? 'border-[#5c7864]/45 text-[#d6ceb9]'
                                : 'border-[#8f3d38]/55 text-[#f09d97]'
                            }`}
                          >
                            {ingDef?.name ?? ing.itemId} {have}/{ing.count}
                          </span>
                        );
                      })}
                    </div>

                    <div className="flex items-center gap-1.5">
                      {supportsBatch && maxCraft > 1 && (
                        <button
                          type="button"
                          data-testid={`craft-batch-${recipe.id}`}
                          onClick={() => onCraft(recipe.id, maxCraft)}
                          className="px-2.5 py-1.5 text-xs font-bold rounded bg-[#f59e0b]/20 hover:bg-[#f59e0b]/35 border border-[#f59e0b]/60 text-[#fde68a] cursor-pointer font-mono-num transition-colors"
                        >
                          一括 ×{maxCraft * recipe.outputCount}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={!craftable}
                        onClick={() => onCraft(recipe.id, 1)}
                        className={`px-3.5 py-1.5 text-xs font-bold rounded transition-colors ${
                          craftable
                            ? 'bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer'
                            : 'bg-[#1a1f29] text-[#6d6658] cursor-not-allowed'
                        }`}
                      >
                        製作
                      </button>
                    </div>
                  </div>
                );
              })
            )
          ) : (
            <div className="space-y-2">
              {!canReinforceHere ? (
                <div
                  data-testid="reinforce-station-required"
                  className="text-xs text-[#fde68a] bg-[#2a1f10] border border-[#f59e0b]/45 rounded px-3 py-2.5 space-y-1"
                >
                  <div className="font-bold">修理・補強作業台が近くにありません</div>
                  <p className="text-[#e2cfa2]">
                    銅の作業台 (Tier 2) で「修理・補強作業台」を製作・設置し、その近くで使用すると装備の修理・補強 (+15% / 耐久200%) が解放されます。
                  </p>
                </div>
              ) : (
                <p className="text-xs text-[#a7f3d0] bg-[#10241d] border border-[#34d399]/35 rounded px-3 py-2">
                  補強すると攻撃速度を除く全ステータスが <strong>+15%</strong> 上昇し、耐久値が{' '}
                  <strong>200%</strong> に超過修復されます（耐久100%以下で補強解除・再補強可）。
                </p>
              )}

              {reinforceTargets.length === 0 ? (
                <div className="text-xs text-[#9c9382] py-6 text-center">
                  補強可能な装備・ツールがありません。
                </div>
              ) : (
                reinforceTargets.map(({ ref, slot, where }, idx) => {
                  const def = getItemDef(slot.itemId);
                  if (!def || !def.reinforceMaterialId || !def.reinforceCost) return null;
                  const matDef = getItemDef(def.reinforceMaterialId);
                  const have = availableMap.get(def.reinforceMaterialId) ?? 0;
                  const canAfford = have >= def.reinforceCost;
                  const icon = iconUrls.get(slot.itemId);

                  return (
                    <div
                      key={`${slot.itemId}-${idx}`}
                      className="bg-[#12161f] border border-[#8c7e66]/25 rounded p-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="flex items-center gap-3">
                        <div className="abyss-slot w-11 h-11 rounded-sm flex items-center justify-center shrink-0">
                          {icon && (
                            <img src={icon} alt={def.name} className="w-8 h-8 pixelated" draggable={false} />
                          )}
                        </div>
                        <div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-[#f5ecd7]">{def.name}</span>
                            <span className="text-[11px] text-[#94a3b8]">[{where}]</span>
                            {slot.reinforced && (
                              <span className="text-xs font-mono-num font-bold text-[#34d399]">
                                補強中 +15%
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-mono-num text-[#bdb4a0]">
                            耐久 {slot.durability ?? def.maxDurability}/{def.maxDurability} →{' '}
                            <span className="text-[#34d399]">
                              {(def.maxDurability ?? 100) * 2} (200%)
                            </span>
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-3">
                        <span
                          className={`px-2 py-0.5 rounded bg-[#0c0e13] border text-xs font-mono-num ${
                            canAfford
                              ? 'border-[#34d399]/40 text-[#d6ceb9]'
                              : 'border-[#8f3d38]/55 text-[#f09d97]'
                          }`}
                        >
                          {matDef?.name ?? def.reinforceMaterialId} {have}/{def.reinforceCost}
                        </span>
                        <button
                          type="button"
                          disabled={!canReinforceHere || !canAfford}
                          onClick={() => onReinforce(ref)}
                          className={`px-3.5 py-1.5 text-xs font-bold rounded transition-colors ${
                            canReinforceHere && canAfford
                              ? 'bg-[#34d399] hover:bg-[#6ee7b7] text-[#0c1411] cursor-pointer'
                              : 'bg-[#1a1f29] text-[#6d6658] cursor-not-allowed'
                          }`}
                        >
                          {canReinforceHere ? '補強・修復' : '作業台が必要'}
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
CraftingPanel.displayName = 'CraftingPanel';
