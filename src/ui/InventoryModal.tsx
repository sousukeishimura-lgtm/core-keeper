import React, { useState } from 'react';
import { getItemDef } from '../data/registry';
import { SlotLocationRef } from '../engine/GameEngine';
import { HudSnapshot } from '../types/entity';
import { EquipSlotKey, InventorySlot } from '../types/item';

interface InventoryModalProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  onClose: () => void;
  onSwitchLoadout: (idx: number) => void;
  onSwapSlots: (a: SlotLocationRef, b: SlotLocationRef) => void;
  onQuickAction: (ref: SlotLocationRef) => void;
  onRenameChest: (chestId: string, label: string) => void;
  onDepositAll: () => void;
}

const EQUIP_LABELS: { key: EquipSlotKey; label: string }[] = [
  { key: 'helmet', label: '兜' },
  { key: 'chest', label: '鎧' },
  { key: 'legs', label: '脚' },
  { key: 'offhand', label: '盾' },
  { key: 'ring1', label: '指輪1' },
  { key: 'ring2', label: '指輪2' },
];

function refsEqual(a: SlotLocationRef | null, b: SlotLocationRef): boolean {
  if (!a || a.container !== b.container) return false;
  if (a.container === 'equip' && b.container === 'equip') return a.slotKey === b.slotKey;
  if (a.container === 'chest' && b.container === 'chest') {
    return a.chestId === b.chestId && a.index === b.index;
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
}) => {
  const [selectedRef, setSelectedRef] = useState<SlotLocationRef | null>(null);
  const [hoveredSlot, setHoveredSlot] = useState<InventorySlot | null>(null);

  const activeLoadout = hud.loadouts[hud.activeLoadoutIndex] ?? hud.loadouts[0];
  const openChest = hud.openChestId
    ? hud.chests.find((c) => c.id === hud.openChestId) ?? null
    : null;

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
    const durRatio =
      slot && slot.durability !== undefined && slot.maxDurability
        ? Math.min(1, slot.durability / (slot.maxDurability * (slot.reinforced ? 2 : 1)))
        : null;

    return (
      <button
        key={
          ref.container === 'equip'
            ? `eq-${ref.slotKey}`
            : ref.container === 'chest'
              ? `ch-${ref.chestId}-${ref.index}`
              : `${ref.container}-${ref.index}`
        }
        type="button"
        onClick={() => handleSlotClick(ref)}
        onDoubleClick={() => {
          setSelectedRef(null);
          onQuickAction(ref);
        }}
        onMouseEnter={() => setHoveredSlot(slot)}
        className={`relative w-12 h-12 sm:w-12 sm:h-12 rounded-sm flex items-center justify-center cursor-pointer transition-colors ${
          isSelected ? 'abyss-slot-active' : 'abyss-slot hover:border-[#c89a4b]/70'
        }`}
        title={def ? `${def.name} (${def.roleHint})` : cornerLabel ?? '空きスロット'}
      >
        {cornerLabel && (
          <span className="absolute top-0.5 left-1 text-[9px] font-mono-num text-[#968c7a] leading-none">
            {cornerLabel}
          </span>
        )}
        {slot?.reinforced && (
          <span className="absolute top-0.5 right-0.5 text-[9px] font-mono-num font-bold text-[#34d399] leading-none">
            +15%
          </span>
        )}
        {icon && (
          <img
            src={icon}
            alt={def?.name ?? ''}
            className="w-8 h-8 pixelated pointer-events-none"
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
              className={`h-full ${slot?.reinforced ? 'bg-[#34d399]' : durRatio < 0.25 ? 'bg-[#ef4444]' : 'bg-[#e2a94b]'}`}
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
    return activeLoadout[selectedRef.slotKey];
  })() : null);
  const inspectDef = inspectSlot ? getItemDef(inspectSlot.itemId) : undefined;

  return (
    <div
      className="fixed inset-0 z-30 flex items-center justify-center p-2 sm:p-4"
      style={{ backgroundColor: 'rgba(7, 9, 14, 0.78)' }}
      role="dialog"
      aria-modal="true"
      aria-labelledby="inv-modal-title"
    >
      <div className="abyss-panel rounded-lg w-full max-w-5xl p-3.5 sm:p-5 space-y-3.5 sm:space-y-4 max-h-[94dvh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-[#c89a4b]/25 pb-2.5 sm:pb-3">
          <div className="min-w-0">
            <h2 id="inv-modal-title" className="font-display text-lg sm:text-xl font-bold text-[#f5ecd7] truncate">
              インベントリ · 装備ロードアウト
            </h2>
            <p className="text-[11px] sm:text-xs text-[#a9a08d]">
              タップで選択・入替 / ダブルタップで即時装備・使用・格納
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-xs font-medium text-[#e7e2d5] bg-[#1a202b] hover:bg-[#252e3e] border border-[#8c7e66]/35 rounded cursor-pointer shrink-0"
          >
            閉じる (Esc)
          </button>
        </div>

        {/* Main Columns */}
        <div className={`grid gap-4 sm:gap-5 ${openChest ? 'grid-cols-1 lg:grid-cols-[240px_1fr_250px]' : 'grid-cols-1 lg:grid-cols-[250px_1fr]'}`}>
          {/* Left: 3 Switchable Equipment Loadouts & Combat Stats */}
          <div className="space-y-3 border-b lg:border-b-0 lg:border-r border-[#c89a4b]/15 pb-3 lg:pb-0 lg:pr-4">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-[#e6d9bf]">装備セット (Q切替)</span>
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
              <div className="text-xs font-semibold text-[#d6be8a]">ホットバー (10枠)</div>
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
              <div className="text-xs font-semibold text-[#c7beab]">メインバッグ (30枠)</div>
              <div className="grid grid-cols-5 sm:grid-cols-10 gap-1.5 sm:gap-1 justify-items-center">
                {hud.inventory.map((slot, idx) =>
                  renderSlotCell(slot, { container: 'inventory', index: idx }),
                )}
              </div>
            </div>

            {/* Selected / Hovered Item Inspector */}
            <div className="bg-[#0d1017] border border-[#8c7e66]/25 rounded p-2.5 min-h-[62px] flex items-center justify-between gap-3">
              {inspectDef && inspectSlot ? (
                <>
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold text-[#f5ecd7]">
                        {inspectSlot.cookedData ? inspectSlot.cookedData.dishName : inspectDef.name}
                      </span>
                      {inspectSlot.reinforced && (
                        <span className="text-xs font-mono-num font-bold text-[#34d399]">
                          補強済 +15%
                        </span>
                      )}
                      {inspectSlot.durability !== undefined && inspectSlot.maxDurability && (
                        <span className="text-xs font-mono-num text-[#a9a08d]">
                          耐久 {inspectSlot.durability}/{inspectSlot.maxDurability}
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
                <label className="block text-xs font-semibold text-[#e2a94b]">
                  チェスト名 (座標 {openChest.tx}, {openChest.ty})
                </label>
                <input
                  type="text"
                  value={openChest.label}
                  onChange={(e) => onRenameChest(openChest.id, e.target.value)}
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
      </div>
    </div>
  );
};
