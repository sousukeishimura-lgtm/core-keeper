import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ALL_RECIPES, getItemDef } from '../data/registry';
import { SlotLocationRef } from '../engine/GameEngine';
import {
  POUCH_KINDS,
  POUCH_LABELS,
  countAvailableMaterials,
  getMaxCraftableCount,
  getPouchUpgradeCost,
  isIngotRecipe,
} from '../simulation/InventorySystem';
import { HudSnapshot } from '../types/entity';
import { EquipSlotKey, InventorySlot, PouchKind } from '../types/item';
import { isSlotBroken, summarizeChestSlots } from './uiGuards';
import { useModalFocusTrap } from './useModalFocusTrap';

interface InventoryModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSwitchLoadout: (idx: number) => void;
  onSwapSlots: (a: SlotLocationRef, b: SlotLocationRef) => void;
  onQuickAction: (ref: SlotLocationRef) => void;
  onRenameChest: (chestId: string, label: string) => void;
  onDepositAll: () => void;
  onStoreToPouches: () => void;
  onUpgradePouch: (kind: PouchKind) => void;
  onCraftAllIngots: () => void;
  onQuickStackNearby?: () => void;
  onSortInventory?: () => void;
}

const EQUIP_LABELS: { key: EquipSlotKey; label: string }[] = [
  { key: 'helmet', label: '兜' },
  { key: 'chest', label: '鎧' },
  { key: 'legs', label: '脚' },
  { key: 'offhand', label: '盾' },
  { key: 'ring1', label: '指輪1' },
  { key: 'ring2', label: '指輪2' },
];

const POUCH_TIER_LABEL = {
  small: '小 (5枠)',
  medium: '中 (8枠)',
  large: '大 (10枠)',
} as const;

function refsEqual(a: SlotLocationRef | null, b: SlotLocationRef): boolean {
  if (!a || a.container !== b.container) return false;
  if (a.container === 'equip' && b.container === 'equip') return a.slotKey === b.slotKey;
  if (a.container === 'chest' && b.container === 'chest') {
    return a.chestId === b.chestId && a.index === b.index;
  }
  if (a.container === 'pouch' && b.container === 'pouch') {
    return a.pouchKind === b.pouchKind && a.index === b.index;
  }
  if ('index' in a && 'index' in b) return a.index === b.index;
  return false;
}

export const InventoryModal: React.FC<InventoryModalProps> = ({
  hud,
  iconUrls,
  onClose,
  onSwitchLoadout,
  onSwapSlots,
  onQuickAction,
  onRenameChest,
  onDepositAll,
  onStoreToPouches,
  onUpgradePouch,
  onCraftAllIngots,
  onQuickStackNearby,
  onSortInventory,
}) => {
  const dialogRef = useRef<HTMLDivElement>(null);
  useModalFocusTrap(dialogRef, onClose);
  const [selectedRef, setSelectedRef] = useState<SlotLocationRef | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<InventorySlot | null>(null);
  const [pouchFilter, setPouchFilter] = useState<'all' | PouchKind>('all');

  const isOnline = hud.playMode === 'online';
  const canSmeltHere = Boolean(hud.nearbyHasFurnace);
  const craftableIngotTotal = useMemo(() => {
    const avail = countAvailableMaterials(
      hud.hotbar,
      hud.inventory,
      [],
      isOnline ? undefined : hud.pouches,
    );
    let total = 0;
    for (const r of ALL_RECIPES) {
      if (!isIngotRecipe(r)) continue;
      total += getMaxCraftableCount(r, avail) * r.outputCount;
    }
    return total;
  }, [hud.hotbar, hud.inventory, hud.pouches, isOnline]);

  const activeLoadout = hud.loadouts[hud.activeLoadoutIndex] ?? hud.loadouts[0];
  const openChest = hud.openChestId
    ? hud.chests.find((c) => c.id === hud.openChestId) ?? null
    : null;
  const openChestSummary = useMemo(
    () => (openChest ? summarizeChestSlots(openChest.slots) : null),
    [openChest],
  );

  useEffect(() => {
    setHoveredSlot(null);
  }, [
    hud.openChestId,
    hud.activeModal,
    hud.hotbar,
    hud.inventory,
    hud.chests,
    hud.loadouts,
    hud.activeLoadoutIndex,
  ]);

  const [draftLabel, setDraftLabel] = useState<string>(openChest?.label ?? '');
  const renameDebounceRef = useRef<number | null>(null);
  const pendingRenameRef = useRef<{ chestId: string; label: string } | null>(null);
  const onRenameChestRef = useRef(onRenameChest);
  onRenameChestRef.current = onRenameChest;

  useEffect(() => {
    setDraftLabel(openChest?.label ?? '');
  }, [openChest?.id, openChest?.label]);

  useEffect(() => {
    return () => {
      if (renameDebounceRef.current !== null) {
        window.clearTimeout(renameDebounceRef.current);
        renameDebounceRef.current = null;
      }
      if (pendingRenameRef.current) {
        const { chestId, label } = pendingRenameRef.current;
        pendingRenameRef.current = null;
        onRenameChestRef.current(chestId, label);
      }
    };
  }, []);

  const commitChestRename = (chestId: string, nextLabel: string) => {
    if (renameDebounceRef.current !== null) {
      window.clearTimeout(renameDebounceRef.current);
      renameDebounceRef.current = null;
    }
    pendingRenameRef.current = null;
    if (openChest && openChest.id === chestId && nextLabel !== openChest.label) {
      onRenameChest(chestId, nextLabel);
    }
  };

  const handleSlotClick = (ref: SlotLocationRef) => {
    if (!selectedRef) {
      setSelectedRef(ref);
      return;
    }
    if (refsEqual(selectedRef, ref)) {
      setSelectedRef(null);
      return;
    }
    onSwapSlots(selectedRef, ref);
    setSelectedRef(null);
  };

  const renderSlotCell = (
    slot: InventorySlot | null,
    ref: SlotLocationRef,
    cornerLabel?: string,
  ) => {
    const isSelected = refsEqual(selectedRef, ref);
    const def = slot ? getItemDef(slot.itemId) : undefined;
    const icon = slot ? iconUrls.get(slot.itemId) : undefined;
    const broken = isSlotBroken(slot);
    const durRatio =
      slot && slot.durability !== undefined && slot.maxDurability
        ? Math.min(1, slot.durability / (slot.maxDurability * (slot.reinforced ? 2 : 1)))
        : null;
    const pouchDisabled = isOnline && ref.container === 'pouch';

    return (
      <button
        key={
          ref.container === 'equip'
            ? `eq-${ref.slotKey}`
            : ref.container === 'chest'
              ? `ch-${ref.chestId}-${ref.index}`
              : ref.container === 'pouch'
                ? `po-${ref.pouchKind}-${ref.index}`
                : `${ref.container}-${ref.index}`
        }
        type="button"
        disabled={pouchDisabled}
        onClick={() => {
          if (pouchDisabled) return;
          handleSlotClick(ref);
        }}
        onDoubleClick={() => {
          if (pouchDisabled) return;
          setSelectedRef(null);
          onQuickAction(ref);
        }}
        onMouseEnter={() => setHoveredSlot(slot)}
        onMouseLeave={() => setHoveredSlot(null)}
        className={`relative w-12 h-12 sm:w-12 sm:h-12 rounded-sm flex items-center justify-center transition-colors shrink-0 ${
          pouchDisabled
            ? 'abyss-slot opacity-50 cursor-not-allowed'
            : broken
              ? 'abyss-slot border-[#ef4444]/80 bg-[#2a1215] cursor-pointer'
              : isSelected
                ? 'abyss-slot-active cursor-pointer'
                : 'abyss-slot hover:border-[#c89a4b]/70 cursor-pointer'
        }`}
        title={
          slot?.cookedData
            ? `${slot.cookedData.dishName} (満腹+${slot.cookedData.hungerRestore} · HP+${slot.cookedData.hpRestore})`
            : def
              ? `${def.name}${broken ? ' [破損]' : ''} (${def.roleHint})`
              : cornerLabel ?? '空きスロット'
        }
      >
        {cornerLabel && (
          <span className="absolute top-0.5 left-1 text-[9px] font-mono-num text-[#968c7a] leading-none">
            {cornerLabel}
          </span>
        )}
        {broken ? (
          <span
            data-testid="broken-slot-badge"
            className="absolute top-0.5 right-0.5 px-1 py-px rounded text-[8px] font-bold bg-[#991b1b] text-[#fecaca] leading-none z-10"
          >
            破損
          </span>
        ) : (
          slot?.reinforced && (
            <span className="absolute top-0.5 right-0.5 text-[9px] font-mono-num font-bold text-[#34d399] leading-none">
              +15%
            </span>
          )
        )}
        {icon && (
          <img
            src={icon}
            alt={slot?.cookedData ? slot.cookedData.dishName : def?.name ?? ''}
            className={`w-8 h-8 pixelated pointer-events-none ${broken ? 'opacity-55 grayscale' : ''}`}
            draggable={false}
          />
        )}
        {slot && slot.count > 1 && (
          <span className="absolute bottom-0.5 right-1 text-[10px] font-mono-num font-semibold text-[#f8f3e6] drop-shadow-[0_1px_1px_rgba(0,0,0,0.95)]">
            {slot.count}
          </span>
        )}
        {durRatio !== null && (
          <div className="absolute bottom-0.5 left-1 right-1 h-1 bg-[#0b0e14] overflow-hidden">
            <div
              className={`h-full ${broken ? 'bg-[#ef4444]' : slot?.reinforced ? 'bg-[#34d399]' : durRatio < 0.25 ? 'bg-[#ef4444]' : 'bg-[#e2a94b]'}`}
              style={{ width: `${Math.round(durRatio * 100)}%` }}
            />
          </div>
        )}
      </button>
    );
  };

  const inspectSlot = hoveredSlot ?? (selectedRef ? (() => {
    if (selectedRef.container === 'hotbar') return hud.hotbar[selectedRef.index];
    if (selectedRef.container === 'inventory') return hud.inventory[selectedRef.index];
    if (selectedRef.container === 'chest') {
      return openChest?.slots[selectedRef.index] ?? null;
    }
    if (selectedRef.container === 'pouch') {
      return hud.pouches[selectedRef.pouchKind]?.slots[selectedRef.index] ?? null;
    }
    return activeLoadout[selectedRef.slotKey];
  })() : null);
  const inspectDef = inspectSlot ? getItemDef(inspectSlot.itemId) : undefined;

  return (
    <div
      className="abyss-backdrop fixed inset-0 z-30 flex items-center justify-center p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="inv-modal-title"
      data-testid="inventory-modal"
      ref={dialogRef}
      tabIndex={-1}
    >
      <div className="abyss-panel rounded-lg w-full max-w-5xl p-3.5 sm:p-5 space-y-3.5 sm:space-y-4 max-h-[92dvh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#c89a4b]/25 pb-2.5 sm:pb-3">
          <div className="min-w-0">
            <h2 id="inv-modal-title" className="font-display text-lg sm:text-xl font-bold text-[#f5ecd7] truncate">
              インベントリ · 装備 · 4種専用ポーチ
            </h2>
            <p className="text-[11px] sm:text-xs text-[#a9a08d]">
              タップで選択・入替 / ダブルタップで即時装備・使用・格納
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="abyss-btn-close cursor-pointer shrink-0 whitespace-nowrap"
          >
            <span>閉じる</span>
            <span className="abyss-kbd">Esc</span>
          </button>
        </div>

        {/* Main Columns */}
        <div className={`grid gap-4 sm:gap-5 ${openChest ? 'grid-cols-1 lg:grid-cols-[240px_1fr_250px]' : 'grid-cols-1 lg:grid-cols-[250px_1fr]'}`}>
          {/* Left: 3 Switchable Equipment Loadouts & Combat Stats */}
          <div className="space-y-3 border-b lg:border-b-0 lg:border-r border-[#c89a4b]/15 pb-3 lg:pb-0 lg:pr-4">
            <div className="flex items-center justify-between">
              <span className="abyss-section-label">装備セット (Q切替)</span>
              <div className="flex gap-1">
                {[0, 1, 2].map((idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onSwitchLoadout(idx)}
                    className={`px-2 py-0.5 text-xs font-mono-num rounded-sm cursor-pointer ${
                      hud.activeLoadoutIndex === idx
                        ? 'bg-[#e2a94b] text-[#13110d] font-bold'
                        : 'bg-[#1a202b] text-[#c7beab] hover:bg-[#252d3c]'
                    }`}
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              {EQUIP_LABELS.map(({ key, label }) => (
                <div key={key} className="flex items-center gap-2">
                  {renderSlotCell(activeLoadout[key], { container: 'equip', slotKey: key }, label)}
                  <span className="text-[11px] text-[#bdb4a0] truncate">
                    {activeLoadout[key] ? getItemDef(activeLoadout[key]!.itemId)?.name : label}
                  </span>
                </div>
              ))}
            </div>

            {/* Combat & Mining Stat Readout */}
            <div className="pt-2.5 border-t border-[#c89a4b]/20 space-y-1.5 text-xs">
              <div className="flex justify-between text-[#d6ceb9]">
                <span>最大HP</span>
                <span className="font-mono-num text-[#f5ecd7]">{hud.maxHp}</span>
              </div>
              <div className="flex justify-between text-[#d6ceb9]">
                <span>防具合計 (最大75%軽減)</span>
                <span className="font-mono-num text-[#f5ecd7]">{hud.armorTotal}</span>
              </div>
              <div className="flex justify-between text-[#d6ceb9]">
                <span>攻撃力</span>
                <span className="font-mono-num text-[#e2a94b]">{hud.attackTotal}</span>
              </div>
              <div className="flex justify-between text-[#d6ceb9]">
                <span>採掘力</span>
                <span className="font-mono-num text-[#38bdf8]">{hud.miningPowerTotal}</span>
              </div>
              <div className="flex justify-between text-[#d6ceb9]">
                <span>360°盾ガード (Space)</span>
                <span className="font-mono-num text-[#7dd3fc]">
                  {hud.blockReductionPct > 0 ? `${hud.blockReductionPct}%軽減` : '盾未装備'}
                </span>
              </div>
            </div>
          </div>

          {/* Center: 10-slot Hotbar + 30-slot Main Bag */}
          <div className="space-y-3">
            <div className="space-y-1.5">
              <div className="abyss-section-label">ホットバー (10枠)</div>
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 sm:gap-1 justify-items-center">
                {hud.hotbar.map((slot, idx) =>
                  renderSlotCell(
                    slot,
                    { container: 'hotbar', index: idx },
                    idx === 9 ? '0' : String(idx + 1),
                  ),
                )}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="abyss-section-label">メインバッグ (30枠)</div>
                <div className="flex items-center gap-1.5">
                  {onQuickStackNearby && (
                    <button
                      type="button"
                      data-testid="inventory-quick-stack-btn"
                      disabled={isOnline || hud.nearbyChestCount <= 0}
                      onClick={onQuickStackNearby}
                      title={
                        isOnline
                          ? 'オンラインモードでは利用できません'
                          : hud.nearbyChestCount > 0
                            ? '周囲10マス以内のチェストに既存アイテムと同種をまとめて格納します（ホットバー・コイン・装備は除外）'
                            : '周囲10マス以内にチェストがありません'
                      }
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${
                        !isOnline && hud.nearbyChestCount > 0
                          ? 'bg-[#1a2230] hover:bg-[#243044] border-[#c89a4b]/45 text-[#fde68a] cursor-pointer'
                          : 'bg-[#14171f] border-[#8c7e66]/20 text-[#736c5f] cursor-not-allowed'
                      }`}
                    >
                      {hud.nearbyChestCount > 0
                        ? `周辺チェストへ整理 (${hud.nearbyChestCount})`
                        : '周辺チェストへ整理'}
                    </button>
                  )}
                  {onSortInventory && (
                    <button
                      type="button"
                      data-testid="inventory-sort-btn"
                      disabled={isOnline}
                      onClick={onSortInventory}
                      title={
                        isOnline
                          ? 'オンラインモードでは利用できません'
                          : 'メインバッグのアイテムを自動で統合・カテゴリ整頓します'
                      }
                      className={`px-2 py-0.5 text-[11px] font-medium rounded border transition-colors ${
                        !isOnline
                          ? 'bg-[#1a202b] hover:bg-[#252e3e] border-[#8c7e66]/40 text-[#e7e2d5] cursor-pointer'
                          : 'bg-[#14171f] border-[#8c7e66]/20 text-[#736c5f] cursor-not-allowed'
                      }`}
                    >
                      バッグ整頓
                    </button>
                  )}
                </div>
              </div>
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 sm:gap-1 justify-items-center">
                {hud.inventory.map((slot, idx) =>
                  renderSlotCell(slot, { container: 'inventory', index: idx }),
                )}
              </div>
            </div>

            {/* Selected / Hovered Item Inspector */}
            <div className="abyss-panel-subtle rounded p-2.5 min-h-[60px] flex items-center justify-between gap-3">
              {inspectDef && inspectSlot ? (
                <>
                  <div className="space-y-0.5 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[#f5ecd7]">
                        {inspectSlot.cookedData ? inspectSlot.cookedData.dishName : inspectDef.name}
                      </span>
                      {inspectSlot.reinforced && (
                        <span className="text-xs font-mono-num font-bold text-[#34d399]">
                          補強済 +15%
                        </span>
                      )}
                      {inspectSlot.durability !== undefined && inspectSlot.maxDurability && (
                        <span
                          className={`text-xs font-mono-num ${
                            isSlotBroken(inspectSlot) ? 'font-bold text-[#f87171]' : 'text-[#a9a08d]'
                          }`}
                        >
                          {isSlotBroken(inspectSlot)
                            ? `破損 0/${inspectSlot.maxDurability} (修理が必要)`
                            : `耐久 ${inspectSlot.durability}/${inspectSlot.maxDurability}`}
                        </span>
                      )}
                    </div>
                    <div className="text-xs text-[#b5ac9a]">
                      {inspectSlot.cookedData
                        ? `満腹+${inspectSlot.cookedData.hungerRestore} · HP+${inspectSlot.cookedData.hpRestore}${inspectSlot.cookedData.permanentMaxHpBonus > 0 ? ` · 永続最大HP+${inspectSlot.cookedData.permanentMaxHpBonus}` : ''}`
                        : inspectDef.roleHint}
                    </div>
                  </div>
                  {selectedRef && (
                    <button
                      type="button"
                      onClick={() => {
                        onQuickAction(selectedRef);
                        setSelectedRef(null);
                      }}
                      className="px-3 py-1.5 text-xs font-bold text-[#13110d] bg-[#e2a94b] hover:bg-[#f0be67] rounded cursor-pointer shrink-0"
                    >
                      {inspectDef.equipSlot
                        ? '装備/解除'
                        : inspectSlot.cookedData || inspectDef.hpRestore || inspectDef.hungerRestore || inspectDef.permanentMaxHpOnce
                          ? '使用'
                          : openChest
                            ? '格納/取出'
                            : '選択解除'}
                    </button>
                  )}
                </>
              ) : (
                <span className="text-xs text-[#8f8778]">
                  アイテムにカーソルを合わせると詳細が表示されます
                </span>
              )}
            </div>
          </div>

          {/* Right: Open 18-Slot Wooden Chest */}
          {openChest && (
            <div className="space-y-3 border-t lg:border-t-0 lg:border-l border-[#c89a4b]/15 pt-3 lg:pt-0 lg:pl-4">
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="abyss-section-label">
                    チェスト ({openChest.tx}, {openChest.ty})
                  </label>
                  {openChestSummary && (
                    <span
                      data-testid="chest-summary-label"
                      className="text-[11px] font-mono-num text-[#b5ac9a] shrink-0"
                    >
                      {openChestSummary.usedSlots}/{openChestSummary.totalSlots}枠 · 計{openChestSummary.totalItems}個
                    </span>
                  )}
                </div>
                <input
                  type="text"
                  value={draftLabel}
                  onChange={(e) => {
                    const nextVal = e.target.value;
                    setDraftLabel(nextVal);
                    if (renameDebounceRef.current !== null) {
                      window.clearTimeout(renameDebounceRef.current);
                    }
                    const targetId = openChest.id;
                    pendingRenameRef.current = { chestId: targetId, label: nextVal };
                    renameDebounceRef.current = window.setTimeout(() => {
                      renameDebounceRef.current = null;
                      pendingRenameRef.current = null;
                      onRenameChestRef.current(targetId, nextVal);
                    }, 300);
                  }}
                  onBlur={() => commitChestRename(openChest.id, draftLabel)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      commitChestRename(openChest.id, draftLabel);
                      e.currentTarget.blur();
                    }
                  }}
                  maxLength={20}
                  className="w-full px-2.5 py-1 text-xs text-[#f5ecd7] bg-[#0c0e13] border border-[#c89a4b]/40 rounded focus:outline-none focus:border-[#e2a94b]"
                />
              </div>

              <div className="grid grid-cols-3 sm:grid-cols-6 lg:grid-cols-3 gap-1.5">
                {openChest.slots.map((slot, idx) =>
                  renderSlotCell(slot, { container: 'chest', chestId: openChest.id, index: idx }),
                )}
              </div>

              <button
                type="button"
                onClick={onDepositAll}
                className="w-full py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer"
              >
                バッグから全て格納
              </button>
              <p className="text-[11px] text-[#9c9382]">
                作業台から10タイル以内なら自動的に素材参照されます
              </p>
            </div>
          )}
        </div>

        {/* Dedicated Pouches Section */}
        <div
          data-testid="inventory-pouches-section"
          className="border-t border-[#c89a4b]/25 pt-3 space-y-2.5"
        >
          {isOnline ? (
            <div className="abyss-panel-subtle rounded px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span className="abyss-section-label shrink-0">専用ポーチ</span>
                <span className="text-xs text-[#9fb3c8]">
                  専用ポーチはローカル専用です（オンラインではバッグとチェストを利用）
                </span>
              </div>
              <button
                type="button"
                data-testid="inventory-craft-all-ingots-btn"
                disabled={!canSmeltHere || craftableIngotTotal <= 0}
                onClick={onCraftAllIngots}
                title={
                  canSmeltHere
                    ? 'インベントリ内の鉱石をまとめてインゴットに精錬します'
                    : '精錬炉を設置し、その近くで使用できます'
                }
                className={`px-3 py-1 text-xs font-bold rounded shrink-0 transition-colors ${
                  canSmeltHere && craftableIngotTotal > 0
                    ? 'bg-[#f59e0b] hover:bg-[#fbbf24] text-[#13110d] cursor-pointer'
                    : 'bg-[#1a1f29] text-[#7a7364] border border-[#8c7e66]/25 cursor-not-allowed'
                }`}
              >
                {!canSmeltHere
                  ? '一括精錬 (精錬炉が必要)'
                  : craftableIngotTotal > 0
                    ? `一括精錬 (×${craftableIngotTotal})`
                    : '一括精錬 (鉱石なし)'}
              </button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="abyss-section-label">専用ポーチ (5→8→10枠)</span>
                  <div className="flex items-center gap-1" role="tablist" aria-label="ポーチ表示フィルタ">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={pouchFilter === 'all'}
                      onClick={() => setPouchFilter('all')}
                      className={`px-2 py-0.5 text-[10px] font-semibold rounded border cursor-pointer transition-colors ${
                        pouchFilter === 'all'
                          ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                          : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7]'
                      }`}
                    >
                      全て
                    </button>
                    {POUCH_KINDS.map((kind) => {
                      const active = pouchFilter === kind;
                      return (
                        <button
                          key={kind}
                          type="button"
                          role="tab"
                          aria-selected={active}
                          onClick={() => setPouchFilter(kind)}
                          className={`px-2 py-0.5 text-[10px] font-semibold rounded border cursor-pointer transition-colors ${
                            active
                              ? 'bg-[#2a2215] text-[#fde68a] border-[#e2a94b]/65'
                              : 'bg-[#121620] text-[#b5ac9a] border-[#8c7e66]/25 hover:text-[#f5ecd7]'
                          }`}
                        >
                          {POUCH_LABELS[kind].name.replace('ポーチ', '')}
                        </button>
                      );
                    })}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="inventory-craft-all-ingots-btn"
                    disabled={!canSmeltHere || craftableIngotTotal <= 0}
                    onClick={onCraftAllIngots}
                    title={
                      canSmeltHere
                        ? 'インベントリと鉱石ポーチ内の鉱石をまとめてインゴットに精錬します'
                        : '精錬炉を設置し、その近くで使用できます'
                    }
                    className={`px-2.5 py-1 text-xs font-bold rounded shrink-0 transition-colors ${
                      canSmeltHere && craftableIngotTotal > 0
                        ? 'bg-[#f59e0b] hover:bg-[#fbbf24] text-[#13110d] cursor-pointer'
                        : 'bg-[#1a1f29] text-[#7a7364] border border-[#8c7e66]/25 cursor-not-allowed'
                    }`}
                  >
                    {!canSmeltHere
                      ? '一括精錬 (精錬炉が必要)'
                      : craftableIngotTotal > 0
                        ? `一括精錬 (×${craftableIngotTotal})`
                        : '一括精錬 (鉱石なし)'}
                  </button>
                  <button
                    type="button"
                    data-testid="pouch-autostore-btn"
                    onClick={onStoreToPouches}
                    className="px-2.5 py-1 text-xs font-bold rounded shrink-0 bg-[#e2a94b] hover:bg-[#f0be67] text-[#13110d] cursor-pointer"
                  >
                    自動収納
                  </button>
                </div>
              </div>

              <div className={`grid gap-2.5 ${pouchFilter === 'all' ? 'grid-cols-1 md:grid-cols-2' : 'grid-cols-1'}`}>
                {POUCH_KINDS.filter((kind) => pouchFilter === 'all' || pouchFilter === kind).map((kind) => {
                  const pouch = hud.pouches[kind];
                  const used = pouch.slots.filter((s) => s !== null).length;
                  const upgrade = getPouchUpgradeCost(pouch.tier);

                  return (
                    <div
                      key={kind}
                      data-testid={`pouch-panel-${kind}`}
                      className="abyss-panel-subtle rounded p-2.5 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span
                            className="text-xs font-bold truncate"
                            style={{ color: POUCH_LABELS[kind].accentHex }}
                          >
                            {POUCH_LABELS[kind].name}
                          </span>
                          <span className="text-[10px] font-mono-num text-[#a9a08d]">
                            {POUCH_TIER_LABEL[pouch.tier]} · {used}/{pouch.slots.length}
                          </span>
                        </div>
                        {upgrade ? (
                          <button
                            type="button"
                            data-testid={`pouch-upgrade-${kind}`}
                            onClick={() => onUpgradePouch(kind)}
                            title={upgrade.ingredients
                              .map((i) => `${getItemDef(i.itemId)?.name ?? i.itemId}×${i.count}`)
                              .join(' + ')}
                            className="px-2 py-0.5 text-[10px] font-semibold rounded border shrink-0 whitespace-nowrap bg-[#182534] hover:bg-[#22354a] border-[#38bdf8]/45 text-[#bae6fd] cursor-pointer"
                          >
                            拡張→{upgrade.nextSlots}枠 (
                            {upgrade.ingredients
                              .map((i) => {
                                const shortNames: Record<string, string> = {
                                  copper_ingot: '銅塊',
                                  slime_gel: 'ジェル',
                                  iron_ingot: '鉄塊',
                                  ranch_wool: 'ウール',
                                };
                                const label =
                                  shortNames[i.itemId] ?? getItemDef(i.itemId)?.name ?? i.itemId;
                                return `${label}${i.count}`;
                              })
                              .join('+')}
                            )
                          </button>
                        ) : (
                          <span className="text-[10px] font-mono-num text-[#34d399] shrink-0">
                            最大拡張済
                          </span>
                        )}
                      </div>

                      {/* Horizontally scrollable pouch slots */}
                      <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                        {pouch.slots.map((slot, idx) =>
                          renderSlotCell(slot, { container: 'pouch', pouchKind: kind, index: idx }),
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
