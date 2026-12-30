import React, { useEffect, useMemo, useRef, useState } from 'react';
import { DASH_CONFIG, getItemDef } from '../data/registry';
import { DIR_LABELS } from '../simulation/AutomationSystem';
import { evaluateBeginnerGuide } from '../simulation/BeginnerGuide';
import { computeHotbarIndexFromClientX } from '../simulation/TouchControlMath';
import { HudSnapshot } from '../types/entity';
import { countTotalUnspentTalentPoints, getInteractPromptLabel } from './uiLayoutHelpers';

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
  const [desktopMenuOpen, setDesktopMenuOpen] = useState(false);
  const [allyMenuOpen, setAllyMenuOpen] = useState(false);
  const [goalMinimized, setGoalMinimized] = useState(false);
  const [mobileItemBannerVisible, setMobileItemBannerVisible] = useState(false);
  const guideState = useMemo(() => evaluateBeginnerGuide(hud), [hud]);
  const unspentTalentPts = useMemo(() => countTotalUnspentTalentPoints(hud.skills), [hud.skills]);
  const interactPrompt = getInteractPromptLabel(hud.nearbyInteractKind);
  const onlineAllies = hud.playMode === 'online' ? (hud.onlineAllies ?? []) : [];

  useEffect(() => {
    onMinimapCanvasRef(minimapRef.current);
    return () => onMinimapCanvasRef(null);
  }, [onMinimapCanvasRef]);

  // Close utility drawers when a modal opens
  useEffect(() => {
    if (hud.activeModal !== 'none') {
      setMobileMenuOpen(false);
      setDesktopMenuOpen(false);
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
      {hud.activeBoss && (
        <div
          data-testid="hud-boss-vignette"
          aria-hidden="true"
          className={`fixed inset-0 -z-10 pointer-events-none ${
            hud.activeBoss.hp / Math.max(1, hud.activeBoss.maxHp) < 0.5
              ? 'abyss-boss-vignette abyss-boss-vignette-intense'
              : 'abyss-boss-vignette'
          }`}
        />
      )}
      {/* Top Row: Left Vitality | Center Boss HP Bar | Right Minimap & Controls */}
      <div className="flex items-start justify-between gap-2 sm:gap-4">
        {/* Top-Left Corner Cluster: Vitality Card + Decoupled Objective Pill */}
        <div
          className={`flex flex-col gap-1.5 pointer-events-auto ${
            isTouchActive ? 'w-[164px] sm:w-[196px]' : 'w-[236px]'
          }`}
        >
          <div
            className={`abyss-panel rounded-md ${
              isTouchActive ? 'px-2.5 py-1.5 space-y-1' : 'px-3 py-2 space-y-1.5'
            } ${hpPct < 25 ? '!border-[#ef4444]/75' : ''}`}
          >
            {/* Header: Biome + Coords + Hard/Online Pill */}
            <div className="flex items-center justify-between gap-1.5 text-[11px]">
              <div className="flex items-center gap-1 min-w-0">
                <span className="truncate font-semibold text-[#efe5cf]" title={hud.biomeName}>
                  {hud.biomeName}
                </span>
                {hud.hardMode && (
                  <span className="px-1 rounded-xs bg-[#7f1d1d]/70 border border-[#f87171]/50 text-[9px] font-display font-bold text-[#fecaca] shrink-0">
                    HARD
                  </span>
                )}
              </div>
              <span className="font-mono-num text-[10px] text-[#a9a08d] shrink-0">
                {hud.playerX},{hud.playerY}
              </span>
            </div>

            {hud.playMode === 'online' && (
              <div
                data-testid="hud-online-status"
                data-status={hud.onlineStatus ?? 'disconnected'}
                data-count={hud.onlinePlayerCount ?? 0}
                className="flex items-center justify-between gap-1.5 px-1.5 py-0.5 rounded-xs bg-[#0d1520] border border-[#38bdf8]/30 text-[10px]"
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
                    ? `${isTouchActive ? '共有' : '共有'} · ${hud.onlineNickname || '探索者'}`
                    : hud.onlineStatus === 'reconnecting'
                      ? '再接続中...'
                      : hud.onlineStatus === 'disconnected'
                        ? '切断'
                        : '接続中...'}
                </span>
                <span className="font-mono-num text-[#bae6fd] shrink-0">
                  {hud.onlineStatus === 'connected' ? `${hud.onlinePlayerCount ?? 1}人` : '--'}
                </span>
              </div>
            )}

            {/* HP Bar */}
            <div className="space-y-0.5">
              <div className="flex items-baseline justify-between text-[10px] sm:text-[11px]">
                <span className="font-display tracking-wider text-[#e2b4ac]">HP</span>
                <span className="font-mono-num text-[#f5ecd7]">
                  {hud.hp}/{hud.maxHp}
                </span>
              </div>
              <div className="h-2 bg-[#0c0e13] border border-[#6e463e]/60 rounded-xs overflow-hidden">
                <div
                  className="h-full bg-[#c9413b] transition-transform duration-150 origin-left"
                  style={{ transform: `scaleX(${hpPct / 100})` }}
                />
              </div>
            </div>

            {/* Hunger Bar */}
            <div className="space-y-0.5">
              <div className="flex items-baseline justify-between text-[10px] sm:text-[11px]">
                <span
                  className={`truncate ${
                    hud.hunger >= hud.wellFedThreshold
                      ? 'text-[#6ee7b7]'
                      : hud.hunger < 25
                        ? 'text-[#fca5a5]'
                        : 'text-[#d6be8a]'
                  }`}
                >
                  {isTouchActive ? `満腹 ${hungerState}` : `満腹 · ${hungerState}`}
                </span>
                <span className="font-mono-num text-[#e7dec9] shrink-0 ml-1">
                  {hud.hunger}/{hud.maxHunger}
                </span>
              </div>
              <div className="h-1.5 bg-[#0c0e13] border border-[#735c36]/60 rounded-xs overflow-hidden">
                <div
                  className={`h-full transition-transform duration-150 origin-left ${
                    hud.hunger >= hud.wellFedThreshold
                      ? 'bg-[#10b981]'
                      : hud.hunger < 25
                        ? 'bg-[#ef4444]'
                        : 'bg-[#d4963b]'
                  }`}
                  style={{ transform: `scaleX(${hungerPct / 100})` }}
                />
              </div>
            </div>

            {/* Desktop Dodge Dash Readiness Strip */}
            {!isTouchActive && (
              <div data-testid="hud-dash-indicator" className="space-y-0.5 pt-0.5">
                <div className="flex items-center justify-between text-[10px]">
                  <span className="text-[#bae6fd] flex items-center gap-1">
                    <span>回避</span>
                    <span className="abyss-kbd">Shift</span>
                  </span>
                  <span
                    className={`font-mono-num ${
                      (hud.dashCooldownRatio ?? 0) > 0
                        ? 'text-[#94a3b8]'
                        : 'text-[#38bdf8] font-semibold'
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
                    style={{
                      transform: `scaleX(${1 - Math.max(0, Math.min(1, hud.dashCooldownRatio ?? 0))})`,
                    }}
                  />
                </div>
              </div>
            )}

            {/* Compact 1-Line Combat & Loadout Summary */}
            <div
              className={`items-center justify-between text-[10px] text-[#a9a08d] border-t border-[#c89a4b]/15 pt-1 ${
                isTouchActive ? 'hidden sm:flex [@media(max-height:520px)]:hidden' : 'flex'
              }`}
            >
              <span>
                防<strong className="font-mono-num text-[#e7e2d5] ml-0.5">{hud.armorTotal}</strong>
                <span className="mx-1 text-[#5f584c]">/</span>
                攻<strong className="font-mono-num text-[#e2a94b] ml-0.5">{hud.attackTotal}</strong>
              </span>
              <span className="font-mono-num">
                採掘Lv.{hud.miningLevel} · #{hud.activeLoadoutIndex + 1}
              </span>
            </div>

            {/* Active Status Chips Row */}
            {(hud.activeFoodBuff || hud.activeSoulIds.length > 0 || hud.blocking) && (
              <div className="flex flex-wrap gap-1 pt-1 border-t border-[#c89a4b]/15">
                {hud.activeFoodBuff && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#064e3b]/45 border border-[#34d399]/35 text-[10px] text-[#6ee7b7] max-w-full">
                    <span className="truncate">{hud.activeFoodBuff.dishName}</span>
                    <span className="font-mono-num shrink-0">
                      {Math.ceil(hud.activeFoodBuff.remainingSec)}s
                    </span>
                  </span>
                )}
                {hud.activeSoulIds.length > 0 && (
                  <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#3b0764]/45 border border-[#c084fc]/35 text-[10px] text-[#e9d5ff]">
                    <span>魂展開</span>
                    <span className="font-mono-num">{hud.activeSoulIds.length}</span>
                  </span>
                )}
                {hud.blocking && (
                  <span
                    data-testid="hud-blocking-indicator"
                    className="inline-flex items-center px-1.5 py-0.5 rounded-xs bg-[#0c4a6e]/55 border border-[#38bdf8]/45 text-[10px] font-semibold text-[#7dd3fc]"
                  >
                    360° 盾ガード ({hud.blockReductionPct}%)
                  </span>
                )}
              </div>
            )}
          </div>

          {/* Decoupled Objective Pill */}
          <div className="abyss-panel-subtle rounded-md px-2.5 py-1.5">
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
                    ? 'ガイド (全目標達成)'
                    : `目標${guideState.currentStep.order}: ${guideState.currentStep.title}`}
                </span>
                <span className="abyss-kbd shrink-0">?</span>
              </button>
            ) : guideState.allCompleted ? (
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-next-goal-btn"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleGuide();
                }}
                className="w-full flex items-center justify-between gap-2 text-[11px] text-[#fde68a] hover:text-[#fef3c7] cursor-pointer"
                title="冒険ガイドを開く (H)"
              >
                <span className="truncate font-medium">冒険ガイド · 全目標達成</span>
                <span className="abyss-kbd shrink-0">H</span>
              </button>
            ) : (
              <div className="space-y-0.5">
                <div className="flex items-center justify-between gap-1.5 text-[11px]">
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
                    次の目標 ({guideState.completedCount}/{guideState.totalCount})
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      tabIndex={-1}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        onToggleGuide();
                      }}
                      className="abyss-kbd hover:border-[#e2a94b]/70 cursor-pointer"
                      aria-label="ガイド詳細 (H)"
                    >
                      H
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={goalMinimized ? '目標を展開' : '目標を折りたたむ'}
                      onClick={(e) => {
                        e.currentTarget.blur();
                        setGoalMinimized((v) => !v);
                      }}
                      className="text-[11px] leading-none text-[#9e9684] hover:text-[#e7e2d5] cursor-pointer px-1"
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
          /* Mobile/Touch Compact Top-Right Cluster */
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
                  className={`abyss-panel relative w-10 h-10 rounded flex items-center justify-center active:scale-95 transition-transform cursor-pointer ${
                    mobileMenuOpen ? 'border-[#e2a94b] text-[#fde68a]' : 'text-[#ded6c5]'
                  }`}
                >
                  <svg viewBox="0 0 24 24" className="w-5 h-5 fill-none stroke-current" strokeWidth="2">
                    <path d="M4 7h16M4 12h16M4 17h16" />
                  </svg>
                  {unspentTalentPts > 0 && (
                    <span className="w-2 h-2 rounded-full bg-[#fbbf24] absolute top-1.5 right-1.5" />
                  )}
                </button>
              </div>

              {/* Compact 70x70 Minimap (Tap opens World Map) */}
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

            {/* Expandable Floating Mobile Utility Drawer (grouped by category) */}
            {mobileMenuOpen && (
              <div
                data-testid="hud-mobile-drawer"
                className="abyss-panel rounded-md p-2.5 space-y-2 shadow-2xl w-[196px]"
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

                <div className="space-y-1">
                  <div className="abyss-section-label px-0.5">冒険</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    <button
                      type="button"
                      data-testid="hud-skills-btn"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onToggleSkills();
                      }}
                      className="h-11 rounded bg-[#141925] border border-[#fbbf24]/40 flex flex-col items-center justify-center text-[#fbbf24] cursor-pointer relative"
                    >
                      <span className="font-display text-xs font-bold leading-none">K</span>
                      <span className="text-[9px] leading-tight">スキル</span>
                      {unspentTalentPts > 0 && (
                        <span className="absolute top-0.5 right-0.5 text-[8px] font-mono-num font-bold text-[#fde68a]">
                          +{unspentTalentPts}
                        </span>
                      )}
                    </button>
                    <button
                      type="button"
                      data-testid="hud-worldmap-btn"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onToggleWorldMap();
                      }}
                      className="h-11 rounded bg-[#141925] border border-[#34d399]/40 flex flex-col items-center justify-center text-[#34d399] cursor-pointer"
                    >
                      <span className="font-display text-xs font-bold leading-none">M</span>
                      <span className="text-[9px] leading-tight">地図</span>
                    </button>
                    <button
                      type="button"
                      data-testid="hud-arena-btn"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onToggleCoreModal();
                      }}
                      className="h-11 rounded bg-[#141925] border border-[#38bdf8]/40 flex flex-col items-center justify-center text-[#7dd3fc] cursor-pointer"
                    >
                      <span className="font-display text-xs font-bold leading-none">B</span>
                      <span className="text-[9px] leading-tight">コア/ボス</span>
                    </button>
                  </div>
                </div>

                {hud.playMode !== 'online' && (
                  <div className="space-y-1 pt-1 border-t border-[#8c7e66]/20">
                    <div className="abyss-section-label px-0.5">拠点</div>
                    <div className="grid grid-cols-3 gap-1.5">
                      <button
                        type="button"
                        data-testid="hud-cooking-btn"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onToggleCooking();
                        }}
                        className="h-11 rounded bg-[#141925] border border-[#fb923c]/40 flex flex-col items-center justify-center text-[#fb923c] cursor-pointer"
                      >
                        <span className="font-display text-xs font-bold leading-none">O</span>
                        <span className="text-[9px] leading-tight">調理</span>
                      </button>
                      <button
                        type="button"
                        data-testid="hud-automation-btn"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onToggleAutomation();
                        }}
                        className="h-11 rounded bg-[#141925] border border-[#06b6d4]/50 flex flex-col items-center justify-center text-[#22d3ee] cursor-pointer"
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
                        className="h-11 rounded bg-[#141925] border border-[#c084fc]/50 flex flex-col items-center justify-center text-[#d8b4fe] cursor-pointer"
                      >
                        <span className="font-display text-xs font-bold leading-none">V</span>
                        <span className="text-[9px] leading-tight">牧場</span>
                      </button>
                    </div>
                  </div>
                )}

                <div className="space-y-1 pt-1 border-t border-[#8c7e66]/20">
                  <div className="abyss-section-label px-0.5">システム</div>
                  <div className="grid grid-cols-3 gap-1.5">
                    {onWarpHome && (
                      <button
                        type="button"
                        data-testid="hud-warp-home-btn"
                        onClick={() => {
                          setMobileMenuOpen(false);
                          onWarpHome();
                        }}
                        className="col-span-3 h-9 rounded bg-[#0f2336] border border-[#38bdf8]/55 flex items-center justify-center text-[11px] font-bold text-[#7dd3fc] cursor-pointer"
                      >
                        コア聖域へ帰還
                      </button>
                    )}
                    {onWarpAlly && onlineAllies.length > 0 && (
                      <div className="col-span-3 flex flex-col gap-1 pt-1 border-t border-[#8c7e66]/20">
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
                                  style={{
                                    backgroundColor: ally.dead ? '#ef4444' : ally.color || '#38bdf8',
                                  }}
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
                      className="h-10 rounded bg-[#141925] border border-[#8c7e66]/35 flex items-center justify-center text-[10px] font-bold text-[#ded6c5] cursor-pointer"
                    >
                      保存
                    </button>
                    <button
                      type="button"
                      onClick={() => onToggleMute()}
                      className="h-10 rounded bg-[#141925] border border-[#8c7e66]/35 flex items-center justify-center text-[10px] font-bold text-[#ded6c5] cursor-pointer"
                    >
                      {hud.muted ? '消音' : '音声'}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setMobileMenuOpen(false);
                        onTogglePause();
                      }}
                      className="h-10 rounded bg-[#231d13] border border-[#e2a94b]/55 flex items-center justify-center text-[10px] font-bold text-[#fde68a] cursor-pointer"
                    >
                      設定
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        ) : (
          /* Desktop Organized Top-Right Cluster: Minimap + 3 Primary Triggers + Utility Strip + Menu Popover */
          <div className="relative flex flex-col items-end gap-1.5 pointer-events-auto">
            <button
              type="button"
              tabIndex={-1}
              data-testid="hud-worldmap-btn"
              aria-label="フルワールドマップを開く (M)"
              title="クリックでフルワールドマップ (M)"
              onClick={(e) => {
                e.currentTarget.blur();
                setDesktopMenuOpen(false);
                setAllyMenuOpen(false);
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
              <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 px-1.5 py-0.5 rounded-xs bg-[#0c0e13]/88 border border-[#c89a4b]/35 text-[9px] font-semibold text-[#e7e2d5]">
                <span className="font-mono-num text-[#d8c8a2]">M</span>
                <span>地図</span>
              </span>
            </button>

            {/* Row 1: 3 Primary Labeled Triggers aligned to minimap width */}
            <div className="w-[142px] grid grid-cols-3 gap-1">
              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-inventory-btn"
                aria-label="インベントリ (I)"
                title="インベントリ・装備 (I / Tab)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setDesktopMenuOpen(false);
                  setAllyMenuOpen(false);
                  onToggleInventory();
                }}
                className="abyss-panel py-1.5 rounded flex flex-col items-center justify-center gap-0.5 text-[#e7e2d5] hover:text-[#fde68a] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <span className="text-[10px] font-semibold leading-none">バッグ</span>
                <span className="abyss-kbd">I</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-crafting-btn"
                aria-label="製作・補強 (C)"
                title="製作・装備補強 (C)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setDesktopMenuOpen(false);
                  setAllyMenuOpen(false);
                  onToggleCrafting();
                }}
                className="abyss-panel py-1.5 rounded flex flex-col items-center justify-center gap-0.5 text-[#e7e2d5] hover:text-[#fde68a] hover:border-[#e2a94b]/70 transition-colors cursor-pointer"
              >
                <span className="text-[10px] font-semibold leading-none">製作</span>
                <span className="abyss-kbd">C</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid="hud-desktop-menu-btn"
                aria-label="メニューを開く"
                aria-expanded={desktopMenuOpen}
                title="その他のパネル・機能メニュー"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setAllyMenuOpen(false);
                  setDesktopMenuOpen((v) => !v);
                }}
                className={`abyss-panel relative py-1.5 rounded flex flex-col items-center justify-center gap-0.5 transition-colors cursor-pointer ${
                  desktopMenuOpen
                    ? 'border-[#e2a94b] text-[#fde68a]'
                    : 'text-[#e7e2d5] hover:text-[#fde68a] hover:border-[#e2a94b]/70'
                }`}
              >
                <span className="text-[10px] font-semibold leading-none">メニュー</span>
                <span className="abyss-kbd">≡</span>
                {unspentTalentPts > 0 && (
                  <span
                    className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-[#f59e0b] text-[#13110d] font-mono-num text-[9px] font-bold flex items-center justify-center leading-none"
                    title={`未振分タレント ${unspentTalentPts}P`}
                  >
                    +{unspentTalentPts}
                  </span>
                )}
              </button>
            </div>

            {/* Row 2: Compact Quick Warp & System Utility Strip */}
            <div className="min-w-[142px] flex items-center justify-end gap-1">
              {onWarpHome && (
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid="hud-warp-home-btn"
                  aria-label="コア聖域へ帰還 (Home)"
                  title="初期地点（コア聖域）へワープ (Home)"
                  onClick={(e) => {
                    e.currentTarget.blur();
                    setDesktopMenuOpen(false);
                    setAllyMenuOpen(false);
                    onWarpHome();
                  }}
                  className="abyss-panel flex-1 h-7 px-2 rounded flex items-center justify-center gap-1 text-[10px] font-semibold text-[#7dd3fc] hover:text-[#bae6fd] hover:border-[#38bdf8]/75 transition-colors cursor-pointer whitespace-nowrap"
                >
                  <span>帰還</span>
                  <span className="font-mono-num text-[9px] text-[#94a3b8]">Home</span>
                </button>
              )}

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
                    setDesktopMenuOpen(false);
                    setAllyMenuOpen((v) => !v);
                  }}
                  className={`abyss-panel h-7 px-2 rounded flex items-center gap-1 text-[10px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                    allyMenuOpen
                      ? 'text-[#e0f2fe] border-[#38bdf8]/85'
                      : 'text-[#67e8f9] hover:text-[#cffafe] hover:border-[#22d3ee]/75'
                  }`}
                >
                  <span>味方</span>
                  <span className="font-mono-num text-[9px] text-[#94a3b8]">
                    {onlineAllies.length}
                  </span>
                </button>
              )}

              <button
                type="button"
                tabIndex={-1}
                aria-label={hud.muted ? 'ミュート解除' : 'ミュート'}
                title="音量切替 (N)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  onToggleMute();
                }}
                className="abyss-panel w-7 h-7 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer shrink-0"
              >
                {hud.muted ? (
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-none stroke-current" strokeWidth="2">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <path d="M23 9l-6 6M17 9l6 6" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-none stroke-current" strokeWidth="2">
                    <path d="M11 5L6 9H2v6h4l5 4V5z" />
                    <path d="M15.5 8.5a5 5 0 0 1 0 7" />
                  </svg>
                )}
              </button>

              <button
                type="button"
                tabIndex={-1}
                aria-label="ポーズメニュー"
                title="ポーズ・設定 (Esc / P)"
                onClick={(e) => {
                  e.currentTarget.blur();
                  setDesktopMenuOpen(false);
                  setAllyMenuOpen(false);
                  onTogglePause();
                }}
                className="abyss-panel w-7 h-7 rounded flex items-center justify-center text-[#ded6c5] hover:text-[#f8d794] hover:border-[#e2a94b]/70 transition-colors cursor-pointer shrink-0"
              >
                <svg viewBox="0 0 24 24" className="w-3.5 h-3.5 fill-current">
                  <rect x="6" y="5" width="4" height="14" rx="1" />
                  <rect x="14" y="5" width="4" height="14" rx="1" />
                </svg>
              </button>
            </div>

            {/* Grouped Desktop Menu Popover */}
            {desktopMenuOpen && (
              <div
                data-testid="hud-desktop-menu"
                className="abyss-panel absolute top-full mt-1.5 right-0 z-30 w-[216px] rounded-md p-2.5 space-y-2.5 shadow-2xl"
              >
                <div className="space-y-1">
                  <div className="abyss-section-label px-1.5">冒険・育成</div>
                  <button
                    type="button"
                    data-testid="hud-arena-btn"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onToggleCoreModal();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#38bdf8]/45 flex items-center justify-between text-xs text-[#bae6fd] transition-colors cursor-pointer"
                  >
                    <span>ボス / コア</span>
                    <span className="abyss-kbd">B</span>
                  </button>
                  <button
                    type="button"
                    data-testid="hud-skills-btn"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onToggleSkills();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#fbbf24]/45 flex items-center justify-between text-xs text-[#fde68a] transition-colors cursor-pointer"
                  >
                    <span className="flex items-center gap-1.5">
                      <span>スキル</span>
                      {unspentTalentPts > 0 && (
                        <span className="px-1 rounded-xs bg-[#f59e0b]/25 border border-[#f59e0b]/50 font-mono-num text-[10px] font-bold text-[#fbbf24]">
                          +{unspentTalentPts}P
                        </span>
                      )}
                    </span>
                    <span className="abyss-kbd">K</span>
                  </button>
                  <button
                    type="button"
                    data-testid="hud-guide-btn"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onToggleGuide();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#e2a94b]/45 flex items-center justify-between text-xs text-[#f5ecd7] transition-colors cursor-pointer"
                  >
                    <span>冒険ガイド</span>
                    <span className="abyss-kbd">H</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onToggleWorldMap();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#34d399]/45 flex items-center justify-between text-xs text-[#6ee7b7] transition-colors cursor-pointer"
                  >
                    <span>世界地図</span>
                    <span className="abyss-kbd">M</span>
                  </button>
                </div>

                {hud.playMode !== 'online' && (
                  <div className="space-y-1 pt-2 border-t border-[#c89a4b]/15">
                    <div className="abyss-section-label px-1.5">拠点・生活</div>
                    <button
                      type="button"
                      data-testid="hud-cooking-btn"
                      onClick={() => {
                        setDesktopMenuOpen(false);
                        onToggleCooking();
                      }}
                      className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#fb923c]/45 flex items-center justify-between text-xs text-[#fdba74] transition-colors cursor-pointer"
                    >
                      <span>調理鍋</span>
                      <span className="abyss-kbd">O</span>
                    </button>
                    <button
                      type="button"
                      data-testid="hud-automation-btn"
                      onClick={() => {
                        setDesktopMenuOpen(false);
                        onToggleAutomation();
                      }}
                      className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#22d3ee]/45 flex items-center justify-between text-xs text-[#67e8f9] transition-colors cursor-pointer"
                    >
                      <span>自動化</span>
                      <span className="abyss-kbd">U</span>
                    </button>
                    <button
                      type="button"
                      data-testid="hud-ranch-btn"
                      onClick={() => {
                        setDesktopMenuOpen(false);
                        onToggleRanch();
                      }}
                      className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#c084fc]/45 flex items-center justify-between text-xs text-[#d8b4fe] transition-colors cursor-pointer"
                    >
                      <span>牧場</span>
                      <span className="abyss-kbd">V</span>
                    </button>
                  </div>
                )}

                <div className="space-y-1 pt-2 border-t border-[#c89a4b]/15">
                  <div className="abyss-section-label px-1.5">システム</div>
                  <button
                    type="button"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onQuickSave();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#141925] hover:bg-[#1e2738] border border-transparent hover:border-[#c89a4b]/45 flex items-center justify-between text-xs text-[#ded6c5] transition-colors cursor-pointer"
                  >
                    <span>今すぐ保存</span>
                    <span className="abyss-kbd">Ctrl+S</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setDesktopMenuOpen(false);
                      onTogglePause();
                    }}
                    className="w-full px-2 py-1.5 rounded bg-[#231d13] hover:bg-[#2f2719] border border-[#c89a4b]/35 flex items-center justify-between text-xs text-[#fde68a] transition-colors cursor-pointer"
                  >
                    <span>一時停止 / 設定</span>
                    <span className="abyss-kbd">Esc</span>
                  </button>
                </div>
              </div>
            )}

            {/* Ally Warp Menu Popover */}
            {allyMenuOpen && onWarpAlly && onlineAllies.length > 0 && (
              <div
                data-testid="hud-ally-warp-menu"
                className="abyss-panel absolute top-full mt-1.5 right-0 z-30 w-56 rounded-md p-2 space-y-1.5 shadow-2xl border border-[#38bdf8]/45"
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

      {/* Bottom Center: Toast, Interact Prompt, Target Info, and 10-Slot Hotbar */}
      <div className="flex flex-col items-center gap-1.5">
        {!isTouchActive && hud.toastMessage && (
          <div className="abyss-panel px-3.5 py-1 rounded text-[11px] sm:text-xs font-medium text-[#f7e7c4] max-w-[90vw] truncate">
            {hud.toastMessage}
          </div>
        )}

        {/* Contextual Desktop Interact Prompt */}
        {!isTouchActive && interactPrompt && (
          <div
            data-testid="hud-interact-prompt"
            className="abyss-panel-subtle inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[11px] font-semibold text-[#fde68a]"
          >
            <span className="abyss-kbd">E</span>
            <span>{interactPrompt}</span>
          </div>
        )}

        {/* Split Selected Item & Hovered Tile Chips (Desktop) */}
        {!isTouchActive && (
          <div className="flex items-center justify-center flex-wrap gap-1.5 text-[11px]">
            <div className="abyss-panel-subtle inline-flex items-center gap-1.5 px-2.5 py-1 rounded text-[#d6ceb9] max-w-[440px]">
              {selectedItem ? (
                <>
                  <strong className="text-[#f5e7c9] font-semibold shrink-0">
                    {selectedSlot?.cookedData ? selectedSlot.cookedData.dishName : selectedItem.name}
                  </strong>
                  {selectedSlot?.reinforced && (
                    <span className="text-[10px] font-mono-num font-bold text-[#34d399] shrink-0">
                      +15%
                    </span>
                  )}
                  {selectedItem.directional && (
                    <span className="inline-flex items-center gap-1 text-[10px] font-mono-num text-[#38bdf8] shrink-0">
                      <span>[{DIR_LABELS[hud.placementDir]}]</span>
                      <span className="abyss-kbd">R</span>
                    </span>
                  )}
                  <span className="text-[#696050] shrink-0">·</span>
                  <span className="text-[#bdb4a0] truncate max-w-[260px]">
                    {selectedSlot?.cookedData
                      ? `満腹+${selectedSlot.cookedData.hungerRestore} / HP+${selectedSlot.cookedData.hpRestore}`
                      : selectedItem.roleHint}
                  </span>
                </>
              ) : (
                <span className="text-[#bdb4a0]">素手 · 壁耐性を無視して微量採掘</span>
              )}
            </div>

            {hud.hoveredTileName && (
              <div className="abyss-panel-subtle inline-flex items-center gap-2 px-2.5 py-1 rounded text-[#b8cfe0]">
                <span className="font-medium">{hud.hoveredTileName}</span>
                {hud.hoveredTileHp && hud.hoveredTileHp.max < 9000000 && (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-12 h-1.5 bg-[#0c0e13] border border-[#e2be76]/40 rounded-xs overflow-hidden">
                      <span
                        className="block h-full bg-[#e2be76]"
                        style={{
                          width: `${Math.max(0, Math.min(100, (hud.hoveredTileHp.current / Math.max(1, hud.hoveredTileHp.max)) * 100))}%`,
                        }}
                      />
                    </span>
                    <span className="font-mono-num text-[10px] text-[#e2be76]">
                      {hud.hoveredTileHp.current}/{hud.hoveredTileHp.max}
                    </span>
                  </span>
                )}
              </div>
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
