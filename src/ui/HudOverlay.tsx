import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DASH_CONFIG, getItemDef } from '../data/registry';
import { DIR_LABELS } from '../simulation/AutomationSystem';
import { evaluateBeginnerGuide } from '../simulation/BeginnerGuide';
import { computeHotbarIndexFromClientX } from '../simulation/TouchControlMath';
import { HudSnapshot } from '../types/entity';

interface HudOverlayProps {
  hud: HudSnapshot;
  iconUrls: Map<string, string>;
  isTouchActive: boolean;
  onSelectHotbar: (idx: number) => void;
  onToggleInventory: () => void;
  onToggleCrafting: () => void;
  onToggleCoreModal: () => void;
  onToggleSkills: () => void;
  onToggleCooking: () => void;
  onToggleWorldMap: () => void;
  onToggleAutomation: () => void;
  onToggleRanch: () => void;
  onToggleGuide: () => void;
  onToggleMute: () => void;
  onTogglePause: () => void;
  onQuickSave: () => void;
  onWarpHome?: () => void;
  onWarpAlly?: (playerId: string) => void;
  onMinimapCanvasRef: (el: HTMLCanvasElement | null) => void;
}

export const HudOverlay: React.FC<HudOverlayProps> = React.memo(({
  hud,
  iconUrls,
  isTouchActive,
  onSelectHotbar,
  onToggleInventory,
  onToggleCrafting,
  onToggleCoreModal,
  onToggleSkills,
  onToggleCooking,
  onToggleWorldMap,
  onToggleAutomation,
  onToggleRanch,
  onToggleGuide,
  onToggleMute,
  onTogglePause,
  onQuickSave,
  onWarpHome,
  onWarpAlly,
  onMinimapCanvasRef,
}) => {
  const minimapRef = useRef<HTMLCanvasElement>(null);
  const hotbarRef = useRef<HTMLDivElement>(null);
  const hotbarPointerIdRef = useRef<number | null>(null);
  const lastHotbarScrubIdxRef = useRef<number>(-1);
  const prevSelectedHotbarRef = useRef<number>(hud.selectedHotbarIndex);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [allyMenuOpen, setAllyMenuOpen] = useState(false);
  const [goalMinimized, setGoalMinimized] = useState(false);
  const [mobileItemBannerVisible, setMobileItemBannerVisible] = useState(false);
  const guideState = useMemo(() => evaluateBeginnerGuide(hud), [hud]);
  const onlineAllies = hud.playMode === 'online' ? (hud.onlineAllies ?? []) : [];

  useEffect(() => {
    onMinimapCanvasRef(minimapRef.current);
    return () => onMinimapCanvasRef(null);
  }, [onMinimapCanvasRef]);

  // Close utility drawers when a modal opens
  useEffect(() => {
    if (hud.activeModal !== 'none') {
      setMobileMenuOpen(false);
      setAllyMenuOpen(false);
    }
  }, [hud.activeModal]);

  useEffect(() => {
    if (onlineAllies.length === 0 && allyMenuOpen) {
      setAllyMenuOpen(false);
    }
  }, [onlineAllies.length, allyMenuOpen]);

  // Briefly display selected item name above the mobile hotbar when switching items while running
  useEffect(() => {
    if (!isTouchActive) return;
    if (prevSelectedHotbarRef.current === hud.selectedHotbarIndex) return;
    prevSelectedHotbarRef.current = hud.selectedHotbarIndex;
    setMobileItemBannerVisible(true);
    const timer = window.setTimeout(() => setMobileItemBannerVisible(false), 1600);
    return () => window.clearTimeout(timer);
  }, [hud.selectedHotbarIndex, isTouchActive]);

  const selectHotbarFromClientX = (clientX: number) => {
    const bar = hotbarRef.current;
    if (!bar) return;
    const rect = bar.getBoundingClientRect();
    const idx = computeHotbarIndexFromClientX(clientX, rect.left, rect.width, hud.hotbar.length);
    if (idx !== lastHotbarScrubIdxRef.current) {
      lastHotbarScrubIdxRef.current = idx;
      onSelectHotbar(idx);
    }
  };

  const handleHotbarPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTouchActive) return;
    if (hotbarPointerIdRef.current !== null) return;
    e.stopPropagation();
    hotbarPointerIdRef.current = e.pointerId;
    lastHotbarScrubIdxRef.current = -1;
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture
    }
    selectHotbarFromClientX(e.clientX);
  };

  const handleHotbarPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!isTouchActive || hotbarPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    selectHotbarFromClientX(e.clientX);
  };

  const handleHotbarPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (hotbarPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    hotbarPointerIdRef.current = null;
    lastHotbarScrubIdxRef.current = -1;
  };

  const selectedSlot = hud.hotbar[hud.selectedHotbarIndex];
  const selectedItem = selectedSlot ? getItemDef(selectedSlot.itemId) : undefined;

  const hpPct = Math.max(0, Math.min(100, (hud.hp / Math.max(1, hud.maxHp)) * 100));
  const hungerPct = Math.max(0, Math.min(100, (hud.hunger / Math.max(1, hud.maxHunger)) * 100));
  const hungerState =
    hud.hunger >= hud.wellFedThreshold
      ? '満腹 +5%'
      : hud.hunger < 25
        ? `飢餓 ${hud.hungerDamagePct}%`
        : '良好';

  return (
    <div
      className={`fixed inset-0 z-10 pointer-events-none flex flex-col justify-between ${
        isTouchActive ? 'safe-hud-padding' : 'p-4'
      }`}
    >
      {/* Top Row: Left Vitality | Center Boss HP Bar | Right Minimap & Controls */}
      <div className="flex items-start justify-between gap-2 sm:gap-4">
        {/* Top-Left Corner Cluster */}
        <div
          className={`abyss-panel rounded-md pointer-events-auto ${
            isTouchActive
              ? 'px-2.5 py-1.5 w-[166px] sm:w-[200px] space-y-1'
              : 'px-3.5 py-2.5 w-[262px] space-y-2'
          }`}
        >
          {/* HP Bar */}
          <div className="space-y-0.5 sm:space-y-1">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-display text-[10px] sm:text-[11px] tracking-wider text-[#d9b89c]">
                HP {hud.hardMode && <span className="text-[#f87171] ml-1">HARD</span>}
              </span>
              <span className="font-mono-num text-[11px] sm:text-xs text-[#f5ecd7]">
                {hud.hp}/{hud.maxHp}
              </span>
            </div>
            <div className="h-2 sm:h-2.5 bg-[#0c0e13] border border-[#6e463e]/60 rounded-xs overflow-hidden">
              <div
                className="h-full bg-[#c9413b] transition-transform duration-150 origin-left"
                style={{ transform: `scaleX(${hpPct / 100})` }}
              />
            </div>
          </div>

          {/* Hunger Bar */}
          <div className="space-y-0.5 sm:space-y-1">
            <div className="flex items-baseline justify-between text-xs">
              <span className="font-display text-[10px] sm:text-[11px] tracking-wider text-[#d6be8a] truncate">
                {isTouchActive ? `満腹 ${hungerState}` : `満腹 · ${hungerState}`}
              </span>
              <span className="font-mono-num text-[11px] sm:text-xs text-[#e7dec9] shrink-0 ml-1">
                {hud.hunger}/{hud.maxHunger}
              </span>
            </div>
            <div className="h-1.5 sm:h-2 bg-[#0c0e13] border border-[#735c36]/60 rounded-xs overflow-hidden">
              <div
                className="h-full bg-[#d4963b] transition-transform duration-150 origin-left"
                style={{ transform: `scaleX(${hungerPct / 100})` }}
              />
            </div>
          </div>

          {/* Location & Coords */}
          <div className="pt-1 border-t border-[#c89a4b]/20 flex items-center justify-between text-[11px] sm:text-xs text-[#cbc2ae]">
            <span className="truncate font-medium text-[#efe5cf]" title={hud.biomeName}>
              {hud.biomeName}
            </span>
            <span className="font-mono-num text-[10px] sm:text-[11px] text-[#a9a08d] shrink-0 ml-1.5">
              {hud.playerX},{hud.playerY}
            </span>
          </div>

          {hud.playMode === 'online' && (
            <div
              data-testid="hud-online-status"
              data-status={hud.onlineStatus ?? 'disconnected'}
              data-count={hud.onlinePlayerCount ?? 0}
              className="pt-1 border-t border-[#38bdf8]/25 flex items-center justify-between gap-2 text-[10px] sm:text-[11px]"
            >
              <span
                className={`truncate font-medium ${
                  hud.onlineStatus === 'connected'
                    ? 'text-[#7dd3fc]'
                    : hud.onlineStatus === 'disconnected'
                      ? 'text-[#fca5a5]'
                      : 'text-[#fbbf24]'
                }`}
              >
                {hud.onlineStatus === 'connected'
                  ? `${isTouchActive ? '共有' : '共有ワールド'} · ${hud.onlineNickname || '探索者'}`
                  : hud.onlineStatus === 'reconnecting'
                    ? '再接続中...'
                    : hud.onlineStatus === 'disconnected'
                      ? '切断'
                      : '接続中...'}
              </span>
              <span className="font-mono-num text-[#bae6fd] shrink-0">
                {hud.onlineStatus === 'connected' ? `${hud.onlinePlayerCount ?? 1}人参加中` : '--'}
              </span>
            </div>
          )}

          {/* Detailed stats (hidden on short landscape mobile screens to keep playfield open) */}
          <div
            className={`flex items-center justify-between text-[11px] text-[#a9a08d] ${
              isTouchActive ? 'hidden sm:flex [@media(max-height:520px)]:hidden' : 'flex'
            }`}
          >
            <span>
              防具 <strong className="font-mono-num text-[#e7e2d5]">{hud.armorTotal}</strong> · 攻{' '}
              <strong className="font-mono-num text-[#e2a94b]">{hud.attackTotal}</strong>
            </span>
            <span className="font-mono-num">
              採掘Lv.{hud.miningLevel} · セット{hud.activeLoadoutIndex + 1}
            </span>
          </div>

          {hud.activeFoodBuff && (
            <div className="text-[10px] sm:text-[11px] text-[#34d399] border-t border-[#34d399]/25 pt-1 flex items-center justify-between gap-2">
              <span className="truncate">{hud.activeFoodBuff.dishName}</span>
              <span className="font-mono-num shrink-0">
                {Math.ceil(hud.activeFoodBuff.remainingSec)}s
              </span>
            </div>
          )}
          {hud.activeSoulIds.length > 0 && (
            <div className="text-[10px] sm:text-[11px] text-[#d8b4fe] border-t border-[#c084fc]/25 pt-1 flex items-center justify-between gap-2">
              <span className="truncate">タイタンソウル展開中</span>
              <span className="font-mono-num shrink-0">{hud.activeSoulIds.length}種</span>
            </div>
          )}
          {hud.blocking && (
            <div
              data-testid="hud-blocking-indicator"
              className="text-[10px] sm:text-[11px] font-semibold text-[#7dd3fc] border-t border-[#38bdf8]/25 pt-1"
            >
              360° 盾ガード展開中 ({hud.blockReductionPct}%軽減)
            </div>
          )}

          {/* Desktop Dodge Dash Readiness / Cooldown Bar */}
          {!isTouchActive && (
            <div
              data-testid="hud-dash-indicator"
              className="border-t border-[#c89a4b]/20 pt-1 space-y-0.5"
            >
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-[#bae6fd] font-medium">回避ダッシュ [Shift]</span>
                <span
                  className={`font-mono-num text-[10px] ${
                    (hud.dashCooldownRatio ?? 0) > 0 ? 'text-[#94a3b8]' : 'text-[#38bdf8] font-semibold'
                  }`}
                >
                  {(hud.dashCooldownRatio ?? 0) > 0
                    ? `${((hud.dashCooldownRatio ?? 0) * DASH_CONFIG.cooldownSec).toFixed(1)}s`
                    : 'READY'}
                </span>
              </div>
              <div className="h-1 bg-[#0c0e13] border border-[#38bdf8]/30 rounded-xs overflow-hidden">
                <div
                  className={`h-full transition-transform duration-75 origin-left ${
                    (hud.dashCooldownRatio ?? 0) > 0 ? 'bg-[#38bdf8]/65' : 'bg-[#38bdf8]'
                  }`}
                  style={{ transform: `scaleX(${1 - Math.max(0, Math.min(1, hud.dashCooldownRatio ?? 0))})` }}
                />
              </div>
            </div>
          )}

          {/* Live Beginner Next-Goal Strip (compact & collapsible) */}
          <div className="border-t border-[#c89a4b]/20 pt-1.5">
            {isTouchActive ? (
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-next-goal-btn"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleGuide();
                }}
                className="w-full text-left flex items-center justify-between gap-1.5 text-[10px] text-[#fde68a] hover:text-[#fef3c7] cursor-pointer"
              >
                <span className="truncate">
                  {guideState.allCompleted
                    ? 'ガイド確認 (全達成)'
                    : `目標${guideState.currentStep.order}: ${guideState.currentStep.title}`}
                </span>
                <span className="font-mono-num text-[#9e9684] shrink-0">?</span>
              </button>
            ) : (
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2 text-[11px]">
                  <button
                    type="button"
                    tabIndex={-1}
                    data-testid="hud-next-goal-btn"
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onToggleGuide();
                    }}
                    className="font-semibold text-[#fde68a] hover:text-[#fef3c7] transition-colors cursor-pointer truncate text-left"
                    title="クリックで冒険ガイド・操作マニュアルを開く (H)"
                  >
                    {guideState.allCompleted
                      ? '冒険ガイド · 全目標達成'
                      : `次の目標 (${guideState.completedCount}/${guideState.totalCount})`}
                  </button>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleGuide();
                      }}
                      className="text-[10px] text-[#7dd3fc] hover:text-[#bae6fd] cursor-pointer whitespace-nowrap"
                    >
                      詳細(H)
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={goalMinimized ? '目標を展開' : '目標を折りたたむ'}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        setGoalMinimized((v) => !v);
                      }}
                      className="text-[10px] text-[#9e9684] hover:text-[#e7e2d5] cursor-pointer px-1"
                    >
                      {goalMinimized ? '+' : '−'}
                    </button>
                  </div>
                </div>
                {!goalMinimized && (
                  <button
                    type="button"
                    tabIndex={-1}
                    onClick={(e) => {
                      e.currentTarget.blur();
                      onToggleGuide();
                    }}
                    className="w-full text-left text-[11px] leading-snug text-[#d6ceb9] hover:text-[#f5ecd7] transition-colors cursor-pointer"
                  >
                    {guideState.currentStep.shortTask}
                  </button>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Top-Center Active Boss HP Bar */}
        {hud.activeBoss && (
          <div className="abyss-panel rounded-md px-3 sm:px-4 py-1.5 sm:py-2.5 w-[220px] sm:w-[380px] max-w-[42vw] space-y-1">
            <div className="flex items-baseline justify-between gap-2">
              <span className="font-display text-xs sm:text-sm font-bold text-[#fde68a] truncate">
                {hud.activeBoss.name}
              </span>
              <span className="font-mono-num text-[11px] sm:text-xs text-[#f5ecd7] shrink-0">
                {hud.activeBoss.hp}/{hud.activeBoss.maxHp}
              </span>
            </div>
            <div className="h-2.5 sm:h-3 bg-[#0c0e13] border border-[#b91c1c]/70 rounded-xs overflow-hidden">
              <div
                className="h-full bg-[#dc2626] transition-transform duration-150 origin-left"
                style={{
                  transform: `scaleX(${Math.max(0, Math.min(1, hud.activeBoss.hp / Math.max(1, hud.activeBoss.maxHp)))})`,
                }}
              />
            </div>
          </div>
        )}

        {/* Top-Right Minimap & Controls */}
        {isTouchActive ? (
          /* Mobile/Touch Compact Top-Right Cluster: Quick strip beside compact minimap so vertical height stays <= 84px */
          <div className="relative flex flex-col items-end gap-1.5 pointer-events-auto">
            <div className="flex items-start gap-1.5">
              {/* Compact primary mobile utility row */}
              <div className="flex items-center gap-1 pt-0.5">
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-inventory-btn"
                  aria-label="インベントリ (I)"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleInventory();
                  }}
                  className="abyss-panel w-10 h-10 rounded flex items-center justify-center text-[#ded6c5] active:scale-95 transition-transform cursor-pointer"
                >
                  <span className="font-display text-xs font-bold">I</span>
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-crafting-btn"
                  aria-label="製作・補強 (C)"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    onToggleCrafting();
                  }}
                  className="abyss-panel w-10 h-10 rounded flex items-center justify-center text-[#ded6c5] active:scale-95 transition-transform cursor-pointer"
                >
                  <span className="font-display text-xs font-bold">C</span>
                </button>
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-mobile-menu-btn"
                  aria-label="メニュー一覧を開く"
                  aria-expanded={mobileMenuOpen}
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setMobileMenuOpen((v) => !v);
                  }}
                  className={`abyss-panel w-10 h-10 rounded flex items-center justify-center active:scale-95 transition-transform cursor-pointer ${
                    mobileMenuOpen ? 'border-[#e2a94b] text-[#fde68a]' : 'text-[#ded6c5]'
                  }`}
                >
                  <svg viewBox="0 0 24 24" className="w-5 h-5 fill-none stroke-current" strokeWidth="2">
                    <path d="M4 7h16M4 12h16M4 17h16" />
                  </svg>
                </button>
              </div>

              {/* Compact 72x72 Minimap (Tap opens World Map) */}
              <button
                type="button"
                tabIndex={-1}
                aria-label="フルワールドマップを開く (M)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleWorldMap();
                }}
                className="abyss-panel rounded-md p-1 relative active:scale-95 transition-transform cursor-pointer shrink-0"
              >
                <canvas
                  ref={minimapRef}
                  width={128}
                  height={128}
                  data-testid="minimap-canvas"
                  className="w-[70px] h-[70px] block pixelated rounded-xs border border-[#8c7e66]/30"
                />
                <span className="absolute top-1.5 left-1/2 -translate-x-1/2 text-[9px] font-display text-[#e2c68a] bg-[#0c0e13]/85 px-1 rounded-xs">
                  N
                </span>
              </button>
            </div>

            {/* Expandable Floating Mobile Utility Drawer (zero collision with bottom action pad) */}
            {mobileMenuOpen && (
              <div
                data-testid="hud-mobile-drawer"
                className="abyss-panel rounded-md p-2 space-y-1.5 shadow-2xl"
              >
                <button
                  type="button"
                  data-testid="hud-guide-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleGuide();
                  }}
                  className="w-full min-h-[38px] px-2.5 py-1.5 rounded bg-[#231d13] border border-[#e2a94b]/55 flex items-center justify-between gap-2 text-xs font-semibold text-[#fde68a] cursor-pointer"
                >
                  <span>冒険ガイド・操作説明</span>
                  <span className="font-mono-num text-[11px] text-[#e2a94b]">
                    {guideState.completedCount}/{guideState.totalCount}
                  </span>
                </button>
                <div className="grid grid-cols-3 gap-1.5">
                <button
                  type="button"
                  data-testid="hud-skills-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleSkills();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#fbbf24]/40 flex flex-col items-center justify-center text-[#fbbf24] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">K</span>
                  <span className="text-[9px] leading-tight">スキル</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-cooking-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleCooking();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#fb923c]/40 flex flex-col items-center justify-center text-[#fb923c] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">O</span>
                  <span className="text-[9px] leading-tight">調理</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-worldmap-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleWorldMap();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#34d399]/40 flex flex-col items-center justify-center text-[#34d399] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">M</span>
                  <span className="text-[9px] leading-tight">地図</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleCoreModal();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#38bdf8]/40 flex flex-col items-center justify-center text-[#7dd3fc] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">B</span>
                  <span className="text-[9px] leading-tight">コア</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-automation-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleAutomation();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#06b6d4]/50 flex flex-col items-center justify-center text-[#22d3ee] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">U</span>
                  <span className="text-[9px] leading-tight">自動化</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-ranch-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleRanch();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#c084fc]/50 flex flex-col items-center justify-center text-[#d8b4fe] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">V</span>
                  <span className="text-[9px] leading-tight">牧場</span>
                </button>
                <button
                  type="button"
                  data-testid="hud-arena-btn"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onToggleCoreModal();
                  }}
                  className="w-11 h-11 rounded bg-[#231622] border border-[#f43f5e]/50 flex flex-col items-center justify-center text-[#fda4af] cursor-pointer"
                >
                  <span className="font-display text-xs font-bold leading-none">B</span>
                  <span className="text-[9px] leading-tight">アリーナ</span>
                </button>
                {onWarpHome && (
                  <button
                    type="button"
                    data-testid="hud-warp-home-btn"
                    onClick={() => {
                      setMobileMenuOpen(false);
                      onWarpHome();
                    }}
                    className="w-11 h-11 rounded bg-[#0f2336] border border-[#38bdf8]/55 flex flex-col items-center justify-center text-[#7dd3fc] cursor-pointer"
                  >
                    <span className="text-[10px] font-bold">帰還</span>
                  </button>
                )}
                {onWarpAlly && onlineAllies.length > 0 && (
                  <div className="col-span-3 flex flex-col gap-1 pt-1 border-t border-[#8c7e66]/25">
                    <div className="text-[9px] font-semibold text-[#94a3b8]">味方へワープ</div>
                    {onlineAllies.map((ally) => {
                      const dist = Math.round(
                        Math.hypot(ally.x - hud.playerX, ally.y - hud.playerY),
                      );
                      return (
                        <button
                          key={ally.playerId}
                          type="button"
                          data-testid={`mobile-warp-ally-${ally.playerId}`}
                          onClick={() => {
                            setMobileMenuOpen(false);
                            onWarpAlly(ally.playerId);
                          }}
                          className="w-full h-8 px-2 rounded bg-[#102430] border border-[#38bdf8]/40 flex items-center justify-between gap-2 text-[10px] text-[#e0f2fe] cursor-pointer"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2 h-2 rounded-full shrink-0"
                              style={{ backgroundColor: ally.dead ? '#ef4444' : ally.color || '#38bdf8' }}
                            />
                            <span className="truncate font-semibold">{ally.nickname}</span>
                          </span>
                          <span className="font-mono-num text-[#7dd3fc] shrink-0">
                            {dist}m
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onQuickSave();
                  }}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#8c7e66]/35 flex flex-col items-center justify-center text-[#ded6c5] cursor-pointer"
                >
                  <span className="text-[10px] font-bold">保存</span>
                </button>
                <button
                  type="button"
                  onClick={() => onToggleMute()}
                  className="w-11 h-11 rounded bg-[#141925] border border-[#8c7e66]/35 flex flex-col items-center justify-center text-[#ded6c5] cursor-pointer"
                >
                  <span className="text-[10px] font-bold">{hud.muted ? '消音' : '音声'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onTogglePause();
                  }}
                  className="w-11 h-11 rounded bg-[#231d13] border border-[#e2a94b]/55 flex flex-col items-center justify-center text-[10px] font-bold text-[#fde68a] cursor-pointer"
                >
                  設定
                </button>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Desktop Classic Top-Right Cluster: 128x128 Minimap + 3 Neat Square Button Rows */
          <div className="flex flex-col items-end gap-2 pointer-events-auto">
            <button
              type="button"
              tabIndex={-1}
              aria-label="フルワールドマップを開く (M)"
              title="クリックでフルワールドマップ (M)"
              onClick={(e) => {
                e.currentTarget.blur();
                onToggleWorldMap();
              }}
              className="abyss-panel rounded-md p-1.5 relative hover:border-[#e2a94b]/75 transition-colors cursor-pointer"
            >
              <canvas
                ref={minimapRef}
                width={128}
                height={128}
                data-testid="minimap-canvas"
                className="w-[128px] h-[128px] block pixelated rounded-xs border border-[#8c7e66]/30"
              />
              <span className="absolute top-2 left-1/2 -translate-x-1/2 text-[10px] font-display text-[#e2c68a] bg-[#0c0e13]/85 px-1 rounded-xs">
                N
              </span>
            </button>

            {/* Panel Quick Buttons Row 1: Inventory / Craft / Core */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-inventory-btn"
                aria-label="インベントリ (I)"
                title="インベントリ・装備 (I / Tab)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleInventory();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">I</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-crafting-btn"
                aria-label="製作・補強 (C)"
                title="製作・装備補強 (C)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleCrafting();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">C</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label="ボス・コア追跡 (B)"
                title="第1幕ボス・コア奉納 (B)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleCoreModal();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#7dd3fc] hover:text-[#bae6fd] hover:border-[#38bdf8]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">B</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-guide-btn"
                aria-label="冒険ガイド・操作マニュアル (H)"
                title="冒険ガイド・操作説明 (H / ?)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleGuide();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#fde68a] hover:text-[#fef3c7] hover:border-[#e2a94b]/80 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">?</span>
              </button>
            </div>

            {/* Panel Quick Buttons Row 2: Skills / Cooking / World Map */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-skills-btn"
                aria-label="12スキル・タレント (K)"
                title="12スキル・タレント (K)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleSkills();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#fbbf24] hover:text-[#fde68a] hover:border-[#fbbf24]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">K</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-cooking-btn"
                aria-label="調理鍋・料理図鑑 (O)"
                title="2スロット調理鍋・図鑑 (O)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleCooking();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#fb923c] hover:text-[#fdba74] hover:border-[#fb923c]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">O</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-worldmap-btn"
                aria-label="フルワールドマップ (M)"
                title="フルワールドマップ (M)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleWorldMap();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#34d399] hover:text-[#6ee7b7] hover:border-[#34d399]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">M</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-automation-btn"
                aria-label="電力・自動化管理 (U)"
                title="電力ネットワーク・自動化管理 (U)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleAutomation();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#22d3ee] hover:text-[#a5f3fc] hover:border-[#22d3ee]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">U</span>
              </button>
            </div>

            {/* System Controls (Ranch / Save / Mute / Pause) */}
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-ranch-btn"
                aria-label="牧場管理・全7種家畜 (V)"
                title="牧場管理・全7種家畜 (V)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleRanch();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#d8b4fe] hover:text-[#f3e8ff] hover:border-[#c084fc]/70 transition-colors cursor-pointer"
              >
                <span className="font-display text-xs font-bold">V</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label="ワールドを保存"
                title="保存 (Ctrl+S)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onQuickSave();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                  <path d="M5 4h11l3 3v13H5z" />
                  <path d="M8 4v6h8V4" />
                  <path d="M8 20v-6h8v6" />
                </svg>
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label={hud.muted ? 'ミュート解除' : 'ミュート'}
                title="音量切替 (N)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleMute();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                {hud.muted ? (
                  <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <path d="M23 9l-6 6M17 9l6 6" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" className="w-4 h-4 fill-none stroke-current" strokeWidth="2">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                    <path d="M19 5a10 10 0 0 1 0 14" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label="ポーズメニュー"
                title="ポーズ (Esc / P)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onTogglePause();
                }}
                className="abyss-panel w-9 h-9 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <svg viewBox="0 0 24 24" className="w-4 h-4 fill-current">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              </button>
            </div>
            <div className="flex items-center gap-1.5 relative">
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-arena-btn"
                aria-label="ボスアリーナ一覧を開く (B)"
                title="ボスアリーナへ移動 (B)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setAllyMenuOpen(false);
                  onToggleCoreModal();
                }}
                className="abyss-panel px-2 h-8 rounded flex items-center gap-1 text-[11px] font-semibold text-[#fda4af] hover:text-[#ffe4e6] hover:border-[#f43f5e]/75 transition-colors cursor-pointer"
              >
                <span>アリーナ</span>
              </button>
              {hud.playMode === 'online' && onWarpAlly && onlineAllies.length > 0 && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-ally-warp-btn"
                  aria-label="味方の位置へワープ"
                  aria-expanded={allyMenuOpen}
                  title="オンライン味方の位置へワープ"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setAllyMenuOpen((v) => !v);
                  }}
                  className={`abyss-panel px-2 h-8 rounded flex items-center gap-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    allyMenuOpen
                      ? 'text-[#e0f2fe] border-[#38bdf8]/85'
                      : 'text-[#67e8f9] hover:text-[#cffafe] hover:border-[#22d3ee]/75'
                  }`}
                >
                  <span>味方</span>
                  <span className="font-mono-num text-[10px] text-[#94a3b8]">
                    {onlineAllies.length}
                  </span>
                </button>
              )}
              {onWarpHome && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-warp-home-btn"
                  aria-label="コア聖域へ帰還 (Home)"
                  title="初期地点（コア聖域）へワープ (Home)"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setAllyMenuOpen(false);
                    onWarpHome();
                  }}
                  className="abyss-panel px-2.5 h-8 rounded flex items-center gap-1.5 text-[11px] font-semibold text-[#7dd3fc] hover:text-[#bae6fd] hover:border-[#38bdf8]/75 transition-colors cursor-pointer"
                >
                  <span>帰還</span>
                  <span className="font-mono-num text-[10px] text-[#94a3b8]">Home</span>
                </button>
              )}

              {allyMenuOpen && onWarpAlly && onlineAllies.length > 0 && (
                <div
                  data-testid="hud-ally-warp-menu"
                  className="abyss-panel absolute top-9 right-0 z-30 w-56 rounded p-2 space-y-1.5 shadow-2xl border border-[#38bdf8]/45"
                >
                  <div className="flex items-center justify-between text-[10px] font-semibold text-[#94a3b8] px-1">
                    <span>味方へワープ</span>
                    <button
                      type="button"
                      onClick={() => setAllyMenuOpen(false)}
                      className="text-[#cbd5e1] hover:text-white cursor-pointer"
                      aria-label="閉じる"
                    >
                      ×
                    </button>
                  </div>
                  <div className="space-y-1 max-h-48 overflow-y-auto">
                    {onlineAllies.map((ally) => {
                      const dist = Math.round(
                        Math.hypot(ally.x - hud.playerX, ally.y - hud.playerY),
                      );
                      return (
                        <button
                          key={ally.playerId}
                          type="button"
                          data-testid={`hud-warp-ally-${ally.playerId}`}
                          onClick={() => {
                            setAllyMenuOpen(false);
                            onWarpAlly(ally.playerId);
                          }}
                          className="w-full px-2 py-1.5 rounded bg-[#101c28] hover:bg-[#173047] border border-[#38bdf8]/30 flex items-center justify-between gap-2 text-xs text-[#e0f2fe] transition-colors cursor-pointer"
                        >
                          <span className="flex items-center gap-1.5 min-w-0">
                            <span
                              className="w-2.5 h-2.5 rounded-full shrink-0"
                              style={{ backgroundColor: ally.dead ? '#ef4444' : ally.color || '#38bdf8' }}
                            />
                            <span className="truncate font-semibold">{ally.nickname}</span>
                            {ally.dead && (
                              <span className="text-[9px] text-[#fca5a5] shrink-0">ダウン</span>
                            )}
                          </span>
                          <span className="font-mono-num text-[10px] text-[#7dd3fc] shrink-0">
                            {dist}m
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Mobile Toast: Positioned cleanly below top HUD so neither top panel nor twin-stick controls clip it */}
      {isTouchActive && hud.toastMessage && (
        <div className="fixed top-[152px] left-1/2 -translate-x-1/2 z-20 pointer-events-none px-3 w-full max-w-[360px] flex justify-center">
          <div className="abyss-panel px-3 py-1.5 rounded text-[11px] font-medium text-[#f7e7c4] text-center leading-snug whitespace-normal">
            {hud.toastMessage}
          </div>
        </div>
      )}

      {/* Bottom Center: Toast, Target Info, and 10-Slot Hotbar */}
      <div className="flex flex-col items-center gap-1.5 sm:gap-2">
        {!isTouchActive && hud.toastMessage && (
          <div className="abyss-panel px-3.5 py-1 rounded text-[11px] sm:text-xs font-medium text-[#f7e7c4] max-w-[90vw] truncate">
            {hud.toastMessage}
          </div>
        )}

        {/* Item / Target Hint Bar: Shown on desktop; hidden on touch so twin-stick controls have clean clearance */}
        {!isTouchActive && (
          <div className="flex items-center gap-3 text-xs text-[#d6ceb9] bg-[#0c0e13]/85 px-3 py-1 rounded border border-[#8c7e66]/25">
            <span>
              {selectedItem ? (
                <>
                  <strong className="text-[#f5e7c9] font-semibold">
                    {selectedSlot?.cookedData ? selectedSlot.cookedData.dishName : selectedItem.name}
                  </strong>
                  {selectedSlot?.reinforced && (
                    <span className="ml-1.5 text-[11px] font-mono-num font-bold text-[#34d399]">
                      +15%
                    </span>
                  )}
                  <span className="mx-1.5 text-[#7a7162]">·</span>
                  <span className="text-[#bdb4a0]">
                    {selectedSlot?.cookedData
                      ? `満腹+${selectedSlot.cookedData.hungerRestore} / HP+${selectedSlot.cookedData.hpRestore}`
                      : selectedItem.roleHint}
                  </span>
                  {selectedItem.directional && (
                    <span className="ml-2 text-[11px] font-mono-num text-[#38bdf8]">
                      [向き: {DIR_LABELS[hud.placementDir]} · R回転]
                    </span>
                  )}
                </>
              ) : (
                <span>素手 · 壁耐性を無視して微量採掘</span>
              )}
            </span>
            {hud.hoveredTileName && (
              <>
                <span className="text-[#696050]">/</span>
                <span className="text-[#b8cfe0]">
                  {hud.hoveredTileName}
                  {hud.hoveredTileHp && hud.hoveredTileHp.max < 9000000 && (
                    <span className="font-mono-num ml-1.5 text-[#e2be76]">
                      {hud.hoveredTileHp.current}/{hud.hoveredTileHp.max}
                    </span>
                  )}
                </span>
              </>
            )}
          </div>
        )}

        {/* Brief Non-Blocking Selected Item Badge on Mobile (confirms item name when switching on the run) */}
        {isTouchActive && mobileItemBannerVisible && (
          <div
            data-testid="mobile-selected-item-banner"
            className="pointer-events-none bg-[#0c0e13]/90 border border-[#c89a4b]/50 px-2.5 py-0.5 rounded text-[11px] text-[#f5e7c9] shadow-lg max-w-[85vw] truncate"
          >
            <strong className="font-semibold">
              {selectedSlot?.cookedData
                ? selectedSlot.cookedData.dishName
                : selectedItem
                  ? selectedItem.name
                  : '素手'}
            </strong>
            {selectedSlot && selectedSlot.count > 1 && (
              <span className="font-mono-num ml-1 text-[#e2be76]">×{selectedSlot.count}</span>
            )}
            {selectedItem &&
              (selectedItem.category === 'block' ||
                selectedItem.category === 'light' ||
                selectedItem.category === 'bridge' ||
                selectedItem.category === 'automation' ||
                selectedItem.category === 'ranch' ||
                selectedItem.category === 'station' ||
                selectedItem.category === 'chest') && (
                <span className="ml-1.5 text-[10px] text-[#bdb4a0]">· 長押し連続設置</span>
              )}
          </div>
        )}

        {/* 10-Slot Hotbar (Touch supports instant pointerDown + smooth horizontal slide-to-scrub while running) */}
        <div
          ref={hotbarRef}
          onPointerDown={handleHotbarPointerDown}
          onPointerMove={handleHotbarPointerMove}
          onPointerUp={handleHotbarPointerUp}
          onPointerCancel={handleHotbarPointerUp}
          className={`abyss-panel rounded-md flex items-center pointer-events-auto ${
            isTouchActive ? 'p-1 gap-0.5 touch-none-strict' : 'p-1.5 gap-1'
          }`}
          role="toolbar"
          aria-label="ホットバー"
        >
          {hud.hotbar.map((slot, index) => {
            const active = index === hud.selectedHotbarIndex;
            const item = slot ? getItemDef(slot.itemId) : undefined;
            const iconSrc = slot ? iconUrls.get(slot.itemId) : undefined;
            const keyLabel = index === 9 ? '0' : String(index + 1);
            const durRatio =
              slot && slot.durability !== undefined && slot.maxDurability
                ? Math.min(1, slot.durability / (slot.maxDurability * (slot.reinforced ? 2 : 1)))
                : null;
            const isBroken = slot !== null && slot.durability === 0 && (slot.maxDurability ?? 0) > 0;

            return (
              <button
                key={index}
                type="button"
                tabIndex={-1}
                aria-label={`スロット ${keyLabel}${item ? `: ${item.name}${isBroken ? ' (破損)' : ''}` : ': 空'}`}
                onClick={(e) => {
                  e.currentTarget.blur();
                  if (!isTouchActive) {
                    onSelectHotbar(index);
                  }
                }}
                className={`relative rounded-sm flex items-center justify-center transition-transform cursor-pointer ${
                  isTouchActive
                    ? 'w-[34px] h-[42px] sm:w-[38px] sm:h-[42px] touch-none-strict'
                    : 'w-12 h-12'
                } ${
                  active ? 'abyss-slot-active -translate-y-0.5' : 'abyss-slot hover:border-[#c89a4b]/65'
                } ${isBroken ? '!border-[#ef4444] bg-[#7f1d1d]/35' : ''}`}
              >
                <span className="absolute top-0.5 left-0.5 sm:left-1 text-[9px] sm:text-[10px] font-mono-num text-[#968c7a] leading-none">
                  {keyLabel}
                </span>

                {slot?.reinforced && !isBroken && (
                  <span className="absolute top-0.5 right-0.5 text-[7px] sm:text-[8px] font-mono-num font-bold text-[#34d399] leading-none">
                    +15%
                  </span>
                )}

                {iconSrc && (
                  <img
                    src={iconSrc}
                    alt={item?.name ?? ''}
                    className={`pixelated pointer-events-none ${
                      isTouchActive ? 'w-6 h-6' : 'w-8 h-8'
                    } ${isBroken ? 'opacity-55 grayscale-[35%]' : ''}`}
                    draggable={false}
                  />
                )}

                {isBroken && (
                  <span className="absolute inset-x-0.5 bottom-1.5 text-center rounded-[2px] bg-[#991b1b]/90 text-[8px] sm:text-[9px] font-bold text-[#fef2f2] leading-tight pointer-events-none">
                    破損
                  </span>
                )}

                {slot && slot.count > 1 && (
                  <span className="absolute bottom-0.5 right-0.5 sm:right-1 text-[10px] sm:text-[11px] font-mono-num font-semibold text-[#f8f3e6] drop-shadow-[0_1px_1px_rgba(0,0,0,0.95)] leading-none">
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
          })}
        </div>
      </div>
    </div>
  );
});
