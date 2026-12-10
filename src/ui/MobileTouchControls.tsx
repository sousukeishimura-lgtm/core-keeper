import React, { useEffect, useRef, useState } from 'react';
import { getItemDef } from '../data/registry';
import { DIR_LABELS } from '../simulation/AutomationSystem';
import {
  computeVirtualStickVector,
  resolveMobileContextAction,
} from '../simulation/TouchControlMath';
import { HudSnapshot } from '../types/entity';

interface MobileTouchControlsProps {
  hud: HudSnapshot;
  onMove: (x: number, y: number) => void;
  onPrimaryChange: (down: boolean, aimX?: number, aimY?: number) => void;
  onSecondaryTap: () => void;
  onBlockChange: (down: boolean) => void;
  onCycleLoadout: () => void;
  onRotatePlacement: () => void;
}

const STICK_MAX_RADIUS = 46;
const AIM_MAX_RADIUS = 38;

/**
 * Tactile twin-stick mobile touch controls modeled after high-responsiveness
 * top-down action/sandbox games (floating analog left joystick + drag-to-aim
 * right primary button + context-aware secondary + 360° shield hold + loadout switch).
 */
export const MobileTouchControls: React.FC<MobileTouchControlsProps> = ({
  hud,
  onMove,
  onPrimaryChange,
  onSecondaryTap,
  onBlockChange,
  onCycleLoadout,
  onRotatePlacement,
}) => {
  // Left movement pad state (covers middle-left to bottom-left; supports tap-and-hold & smooth 360° drag)
  const joyZoneRef = useRef<HTMLDivElement>(null);
  const joyRingRef = useRef<HTMLDivElement>(null);
  const joyPointerIdRef = useRef<number | null>(null);
  const joyOriginRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [joyActive, setJoyActive] = useState(false);
  const [joyKnob, setJoyKnob] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [joyAngleDeg, setJoyAngleDeg] = useState<number | null>(null);

  // Right Primary Attack / Mine / Aim-stick state
  const primaryPointerIdRef = useRef<number | null>(null);
  const primaryCenterRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const [primaryPressed, setPrimaryPressed] = useState(false);
  const [aimKnob, setAimKnob] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [aimActive, setAimActive] = useState(false);

  // Shield block hold state
  const blockPointerIdRef = useRef<number | null>(null);
  const [blockPressed, setBlockPressed] = useState(false);

  // Clean up any held virtual inputs on unmount or modal open
  useEffect(() => {
    return () => {
      onMove(0, 0);
      onPrimaryChange(false);
      onBlockChange(false);
    };
  }, [onMove, onPrimaryChange, onBlockChange]);

  const selectedSlot = hud.hotbar[hud.selectedHotbarIndex];
  const selectedItem = selectedSlot ? getItemDef(selectedSlot.itemId) : undefined;
  const isPlaceable = Boolean(
    selectedItem &&
      (selectedItem.category === 'block' ||
        selectedItem.category === 'light' ||
        selectedItem.category === 'bridge' ||
        selectedItem.category === 'station' ||
        selectedItem.category === 'chest' ||
        selectedItem.category === 'automation' ||
        selectedItem.category === 'ranch'),
  );
  const isDirectionalHeld = Boolean(selectedItem?.directional);
  const isConsumable = Boolean(
    selectedSlot?.cookedData ||
      selectedItem?.hpRestore ||
      selectedItem?.hungerRestore ||
      selectedItem?.permanentMaxHpOnce,
  );
  const ctxAction = resolveMobileContextAction({
    heldCategory: selectedItem?.category,
    isRangedWeapon: selectedItem?.isRanged,
    isConsumable,
    isPlaceable,
    nearbyInteractKind: isPlaceable ? null : hud.nearbyInteractKind,
  });

  // --- Left Movement Pad Handlers (Tap-and-Hold + Smooth 360° Drag in middle-left / bottom-left) ---
  const applyJoyFromClient = (clientX: number, clientY: number) => {
    const dx = clientX - joyOriginRef.current.x;
    const dy = clientY - joyOriginRef.current.y;
    const vec = computeVirtualStickVector(dx, dy, STICK_MAX_RADIUS, 0.12);
    setJoyKnob({ x: vec.clampedDx, y: vec.clampedDy });
    setJoyAngleDeg(vec.active ? (Math.atan2(vec.dirY, vec.dirX) * 180) / Math.PI : null);
    onMove(vec.x, vec.y);
  };

  const handleJoyDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerIdRef.current !== null) return;
    e.stopPropagation();
    const zone = joyZoneRef.current;
    const ring = joyRingRef.current;
    if (!zone || !ring) return;
    zone.setPointerCapture(e.pointerId);
    joyPointerIdRef.current = e.pointerId;

    const ringRect = ring.getBoundingClientRect();
    joyOriginRef.current = {
      x: ringRect.left + ringRect.width / 2,
      y: ringRect.top + ringRect.height / 2,
    };
    setJoyActive(true);
    // Immediately move toward the tapped spot (middle-left / bottom-left tap-to-move!)
    applyJoyFromClient(e.clientX, e.clientY);
  };

  const handleJoyMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    applyJoyFromClient(e.clientX, e.clientY);
  };

  const handleJoyUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (joyPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    joyPointerIdRef.current = null;
    setJoyActive(false);
    setJoyKnob({ x: 0, y: 0 });
    setJoyAngleDeg(null);
    onMove(0, 0);
  };

  // --- Right Primary Action + Twin-Stick Drag-to-Aim Handlers ---
  const handlePrimaryDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (primaryPointerIdRef.current !== null) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    primaryPointerIdRef.current = e.pointerId;
    const rect = e.currentTarget.getBoundingClientRect();
    primaryCenterRef.current = {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    };
    setPrimaryPressed(true);
    setAimKnob({ x: 0, y: 0 });
    setAimActive(false);
    onPrimaryChange(true);
  };

  const handlePrimaryMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (primaryPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    const dx = e.clientX - primaryCenterRef.current.x;
    const dy = e.clientY - primaryCenterRef.current.y;
    const vec = computeVirtualStickVector(dx, dy, AIM_MAX_RADIUS, 0.28);
    setAimKnob({ x: vec.clampedDx, y: vec.clampedDy });
    if (vec.active) {
      setAimActive(true);
      onPrimaryChange(true, vec.dirX, vec.dirY);
    } else {
      setAimActive(false);
      onPrimaryChange(true);
    }
  };

  const handlePrimaryUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (primaryPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    primaryPointerIdRef.current = null;
    setPrimaryPressed(false);
    setAimKnob({ x: 0, y: 0 });
    setAimActive(false);
    onPrimaryChange(false);
  };

  // --- Shield Hold Handlers ---
  const handleBlockDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (blockPointerIdRef.current !== null) return;
    e.stopPropagation();
    e.currentTarget.setPointerCapture(e.pointerId);
    blockPointerIdRef.current = e.pointerId;
    setBlockPressed(true);
    onBlockChange(true);
  };

  const handleBlockUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (blockPointerIdRef.current !== e.pointerId) return;
    e.stopPropagation();
    blockPointerIdRef.current = null;
    setBlockPressed(false);
    onBlockChange(false);
  };

  const secondaryColorClass =
    ctxAction.secondaryAccent === 'interact'
      ? 'border-[#38bdf8]/80 text-[#bae6fd] bg-[#0e2030]/90'
      : ctxAction.secondaryAccent === 'place'
        ? 'border-[#e2a94b]/80 text-[#fde68a] bg-[#241c10]/90'
        : ctxAction.secondaryAccent === 'consume'
          ? 'border-[#34d399]/80 text-[#a7f3d0] bg-[#0e261d]/90'
          : 'border-[#8c7e66]/65 text-[#ded6c5] bg-[#151821]/85';

  const hasShield = hud.blockReductionPct > 0;

  return (
    <div
      className="fixed inset-0 z-15 pointer-events-none select-none"
      aria-label="モバイル操作パッド"
    >
      {/* Left Wide Tap-and-Hold Movement Zone (Covers Middle-Left through Bottom-Left) */}
      <div
        ref={joyZoneRef}
        data-testid="mobile-joystick-zone"
        onPointerDown={handleJoyDown}
        onPointerMove={handleJoyMove}
        onPointerUp={handleJoyUp}
        onPointerCancel={handleJoyUp}
        className="pointer-events-auto touch-none-strict absolute left-0 bottom-[66px] [@media(max-height:520px)]:bottom-2 w-[178px] sm:w-[210px] h-[54vh] [@media(max-height:520px)]:h-[64vh] min-h-[210px] max-h-[420px] flex items-end justify-start pl-4 pb-10 [@media(max-height:520px)]:pb-3"
        style={{
          marginBottom: 'env(safe-area-inset-bottom)',
          marginLeft: 'env(safe-area-inset-left)',
        }}
      >
        {/* Outer Brass Compass Pad (Tap anywhere around this ring in middle-left or bottom-left to move) */}
        <div
          ref={joyRingRef}
          className={`relative rounded-full border-2 transition-opacity duration-150 ${
            joyActive
              ? 'border-[#e2a94b]/90 bg-[#0e1118]/60 opacity-100'
              : 'border-[#c89a4b]/45 bg-[#0e1118]/36 opacity-85'
          }`}
          style={{
            width: 124,
            height: 124,
          }}
        >
          {/* Clear 4-way directional arrows */}
          <span className="absolute top-1.5 left-1/2 -translate-x-1/2 text-[9px] leading-none text-[#e2c68a]/70">
            ▲
          </span>
          <span className="absolute bottom-1.5 left-1/2 -translate-x-1/2 text-[9px] leading-none text-[#e2c68a]/70">
            ▼
          </span>
          <span className="absolute left-1.5 top-1/2 -translate-y-1/2 text-[9px] leading-none text-[#e2c68a]/70">
            ◀
          </span>
          <span className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[9px] leading-none text-[#e2c68a]/70">
            ▶
          </span>

          {/* Directional indicator wedge when moving */}
          {joyAngleDeg !== null && (
            <div
              className="absolute inset-0 pointer-events-none"
              style={{ transform: `rotate(${joyAngleDeg}deg)` }}
            >
              <div className="absolute right-1 top-1/2 -translate-y-1/2 w-2.5 h-2.5 rotate-45 border-t-2 border-r-2 border-[#fde68a]" />
            </div>
          )}

          {/* Analog Thumb Knob */}
          <div
            className={`absolute left-1/2 top-1/2 -ml-6 -mt-6 w-12 h-12 rounded-full border-2 shadow-lg flex items-center justify-center ${
              joyActive
                ? 'bg-[#e2a94b]/90 border-[#fef08a]'
                : 'bg-[#252a36]/85 border-[#c89a4b]/65'
            }`}
            style={{
              transform: `translate3d(${joyKnob.x}px, ${joyKnob.y}px, 0)`,
            }}
          >
            <span
              className={`w-3.5 h-3.5 rounded-full ${
                joyActive ? 'bg-[#1a140b]/70' : 'bg-[#c89a4b]/40'
              }`}
            />
          </div>
        </div>
      </div>

      {/* Right Ergonomic Action Arc (Primary Aim-Stick + Context Secondary + Shield + Loadout) */}
      <div
        data-testid="mobile-action-pad"
        className="pointer-events-none absolute bottom-[72px] [@media(max-height:520px)]:bottom-2 right-2 sm:right-4 w-[178px] h-[172px]"
        style={{
          marginBottom: 'env(safe-area-inset-bottom)',
          marginRight: 'env(safe-area-inset-right)',
        }}
      >
        {/* Top-Right: Quick Loadout Switch OR Rotate Placement when holding directional machine */}
        {isDirectionalHeld ? (
          <button
            type="button"
            tabIndex={-1}
            data-testid="mobile-rotate-btn"
            aria-label={`設置向き回転 (現在: ${DIR_LABELS[hud.placementDir]})`}
            onPointerDown={(e) => {
              e.stopPropagation();
              onRotatePlacement();
            }}
            className="pointer-events-auto touch-none-strict absolute top-0 right-1 w-11 h-11 rounded-full bg-[#102636] border border-[#38bdf8]/75 flex flex-col items-center justify-center active:scale-95 transition-transform cursor-pointer"
          >
            <span className="text-[9px] text-[#7dd3fc] leading-none">回転</span>
            <span className="font-mono-num text-[11px] font-bold text-[#e0f2fe] leading-tight">
              {DIR_LABELS[hud.placementDir].slice(0, 1)}
            </span>
          </button>
        ) : (
          <button
            type="button"
            tabIndex={-1}
            data-testid="mobile-loadout-btn"
            aria-label={`装備セット切替 (現在セット${hud.activeLoadoutIndex + 1})`}
            onPointerDown={(e) => {
              e.stopPropagation();
              onCycleLoadout();
            }}
            className="pointer-events-auto touch-none-strict absolute top-0 right-1 w-11 h-11 rounded-full abyss-panel border border-[#c89a4b]/55 flex flex-col items-center justify-center active:scale-95 transition-transform cursor-pointer"
          >
            <span className="text-[9px] text-[#a9a08d] leading-none">装備</span>
            <span className="font-mono-num text-xs font-bold text-[#f5ecd7] leading-tight">
              {hud.activeLoadoutIndex + 1}/3
            </span>
          </button>
        )}

        {/* Upper-Left of Primary: Context-Aware Secondary Action (Interact / Place / Eat) */}
        <button
          type="button"
          tabIndex={-1}
          data-testid="mobile-secondary-btn"
          aria-label={`サブ行動: ${ctxAction.secondaryLabel}`}
          onPointerDown={(e) => {
            e.stopPropagation();
            onSecondaryTap();
          }}
          className={`pointer-events-auto touch-none-strict absolute top-5 left-10 w-[58px] h-[58px] rounded-full border-2 shadow-lg flex flex-col items-center justify-center gap-0.5 active:scale-95 transition-transform cursor-pointer ${secondaryColorClass}`}
        >
          <svg viewBox="0 0 24 24" className="w-5 h-5 fill-none stroke-current" strokeWidth="2">
            {ctxAction.secondaryAccent === 'place' ? (
              <>
                <rect x="4" y="4" width="16" height="16" rx="2" />
                <path d="M12 8v8M8 12h8" />
              </>
            ) : ctxAction.secondaryAccent === 'consume' ? (
              <>
                <path d="M12 3c4 2 7 6 7 10a7 7 0 1 1-14 0c0-4 3-8 7-10z" />
                <path d="M12 9v6" />
              </>
            ) : (
              <>
                <circle cx="12" cy="12" r="8" />
                <path d="M12 8v4l3 2" />
              </>
            )}
          </svg>
          <span className="text-[11px] font-bold leading-none">{ctxAction.secondaryLabel}</span>
        </button>

        {/* Left of Primary: 360-Degree Shield Guard (Hold) */}
        <button
          type="button"
          tabIndex={-1}
          data-testid="mobile-block-btn"
          aria-label="360度盾ガード (長押し)"
          onPointerDown={handleBlockDown}
          onPointerUp={handleBlockUp}
          onPointerCancel={handleBlockUp}
          className={`pointer-events-auto touch-none-strict absolute bottom-3 left-0 w-[56px] h-[56px] rounded-full border-2 shadow-lg flex flex-col items-center justify-center gap-0.5 transition-transform cursor-pointer ${
            blockPressed || hud.blocking
              ? 'bg-[#0f344d] border-[#7dd3fc] text-[#e0f2fe] scale-95'
              : hasShield
                ? 'bg-[#121c29]/90 border-[#38bdf8]/60 text-[#7dd3fc]'
                : 'bg-[#141720]/75 border-[#8c7e66]/35 text-[#7a7365]'
          }`}
        >
          <svg viewBox="0 0 24 24" className="w-5 h-5 fill-none stroke-current" strokeWidth="2">
            <path d="M12 3l7 3v5c0 4.8-3 8.8-7 10-4-1.2-7-5.2-7-10V6l7-3z" />
          </svg>
          <span className="text-[10px] font-bold leading-none">ガード</span>
        </button>

        {/* Bottom-Right Anchor: Big Primary Action + Drag-to-Aim Stick (74x74px) */}
        <div className="pointer-events-none absolute bottom-1 right-1 w-[80px] h-[80px] flex items-center justify-center">
          {/* Outer aim ring visible when dragging to aim */}
          {primaryPressed && (
            <div
              className={`absolute inset-[-14px] rounded-full border-2 pointer-events-none ${
                aimActive ? 'border-[#fde68a]/85 bg-[#e2a94b]/15' : 'border-[#e2a94b]/40'
              }`}
            />
          )}

          <button
            type="button"
            tabIndex={-1}
            data-testid="mobile-primary-btn"
            aria-label={`メイン行動: ${ctxAction.primaryLabel} (長押し・ドラッグで照準)`}
            onPointerDown={handlePrimaryDown}
            onPointerMove={handlePrimaryMove}
            onPointerUp={handlePrimaryUp}
            onPointerCancel={handlePrimaryUp}
            className={`pointer-events-auto touch-none-strict relative w-[74px] h-[74px] rounded-full border-2 shadow-xl flex flex-col items-center justify-center gap-0.5 cursor-pointer ${
              primaryPressed
                ? 'bg-[#e2a94b] border-[#fef08a] text-[#13110d]'
                : 'bg-[#2a2115]/92 border-[#e2a94b]/90 text-[#fde68a]'
            }`}
            style={{
              transform: aimActive
                ? `translate3d(${aimKnob.x * 0.45}px, ${aimKnob.y * 0.45}px, 0) scale(0.96)`
                : primaryPressed
                  ? 'scale(0.94)'
                  : 'scale(1)',
            }}
          >
            <svg viewBox="0 0 24 24" className="w-6 h-6 fill-none stroke-current" strokeWidth="2.1">
              {ctxAction.primaryLabel === '採掘' ? (
                <>
                  <path d="M14 4l6 6" />
                  <path d="M5 19l9-9" />
                  <path d="M11 3c4 0 8 2 10 6" />
                </>
              ) : ctxAction.primaryLabel === '魔法' ? (
                <>
                  <path d="M5 19L16 8" />
                  <circle cx="17.5" cy="6.5" r="3" />
                </>
              ) : (
                <>
                  <path d="M5 19l11-11" />
                  <path d="M14 4l6 6" />
                  <path d="M4 15l5 5" />
                </>
              )}
            </svg>
            <span className="text-xs font-bold leading-none">{ctxAction.primaryLabel}</span>
            <span className="text-[8px] opacity-80 leading-none">
              {aimActive ? '方向指定' : ctxAction.primaryLabel === '採掘' ? '自動照準' : '長押/狙う'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
