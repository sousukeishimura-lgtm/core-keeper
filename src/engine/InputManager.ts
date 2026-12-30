export interface InputCallbacks {
  onSelectHotbar: (index: number) => void;
  onWheelHotbar: (delta: number) => void;
  onTogglePause: () => void;
  onToggleInventory: () => void;
  onToggleCrafting: () => void;
  onToggleCoreModal: () => void;
  onToggleSkills: () => void;
  onToggleCooking: () => void;
  onToggleWorldMap: () => void;
  onToggleAutomation: () => void;
  onToggleRanch: () => void;
  onToggleGuide: () => void;
  onRotatePlacement: () => void;
  onCycleLoadout: () => void;
  onDash: () => void;
  onToggleDebug: () => void;
  onToggleMute: () => void;
  onQuickSave: () => void;
  onOpenChat?: () => void;
  onWarpHome?: () => void;
  onTitleStart: () => void;
  onUserGesture: () => void;
}

export interface WorldTouchTap {
  x: number;
  y: number;
}

export function isInteractiveUiElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'OPTION') {
    return true;
  }
  const role = typeof el.getAttribute === 'function' ? el.getAttribute('role') : null;
  if (
    role === 'button' ||
    role === 'link' ||
    role === 'menuitem' ||
    role === 'tab' ||
    role === 'checkbox' ||
    role === 'switch' ||
    role === 'radio'
  ) {
    return true;
  }
  if (typeof el.closest === 'function') {
    return Boolean(
      el.closest('button, a, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"]'),
    );
  }
  return false;
}

export function shouldHijackConfirmKey(code: string, target: EventTarget | null): boolean {
  if (code !== 'Enter' && code !== 'Space') return true;
  return !isInteractiveUiElement(target);
}

/**
 * Unified keyboard, mouse, and multi-touch input controller with:
 * - Analog virtual left joystick + right aim-stick support
 * - Direct canvas world-tap / touch-hold separation from mouse hover
 * - Edge triggers, focus-loss held-input clearing, and zero-stuck-input hygiene
 */
export class InputManager {
  public keysHeld = new Set<string>();
  public pointerX = 0;
  public pointerY = 0;
  public pointerInside = false;
  public leftDown = false;
  public rightDown = false;
  public rightJustPressed = false;
  public leftJustPressed = false;
  public keyEJustPressed = false;

  // Virtual touch controls state (driven by MobileTouchControls)
  public touchMoveX = 0;
  public touchMoveY = 0;
  public touchAimActive = false;
  public touchAimX = 0;
  public touchAimY = 0;
  public touchPrimaryDown = false;
  public touchPrimaryJustPressed = false;
  public touchSecondaryDown = false;
  public touchSecondaryJustPressed = false;
  public touchSecondaryAimActive = false;
  public touchSecondaryAimX = 0;
  public touchSecondaryAimY = 0;
  public touchBlockDown = false;

  // Direct canvas touch interaction (Stardew / Core Keeper tap-to-interact/place & hold-to-mine)
  public worldTouchActive = false;
  public worldTouchHolding = false;
  public worldTouchX = 0;
  public worldTouchY = 0;
  private worldTouchPointerId: number | null = null;
  private worldTouchStartX = 0;
  private worldTouchStartY = 0;
  private worldTouchStartMs = 0;
  private worldTouchTapPending: WorldTouchTap | null = null;
  private worldTouchHoldTimer: number | null = null;

  private canvasEl: HTMLElement;
  private cb: InputCallbacks;
  private modalOpen = false;

  constructor(canvasEl: HTMLElement, callbacks: InputCallbacks) {
    this.canvasEl = canvasEl;
    this.cb = callbacks;

    window.addEventListener('keydown', this.onKeyDown);
    window.addEventListener('keyup', this.onKeyUp);
    window.addEventListener('blur', this.clearHeld);
    document.addEventListener('visibilitychange', this.onVisibility);

    this.canvasEl.addEventListener('pointermove', this.onPointerMove);
    this.canvasEl.addEventListener('pointerdown', this.onPointerDown);
    window.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('pointercancel', this.onPointerUp);
    this.canvasEl.addEventListener('pointerleave', this.onPointerLeave);
    this.canvasEl.addEventListener('contextmenu', this.onContextMenu);
    this.canvasEl.addEventListener('wheel', this.onWheel, { passive: true });
  }

  public setModalOpen(open: boolean): void {
    if (this.modalOpen !== open) {
      this.modalOpen = open;
      this.clearHeld();
    }
  }

  public clearHeld = (): void => {
    this.keysHeld.clear();
    this.leftDown = false;
    this.rightDown = false;
    this.leftJustPressed = false;
    this.rightJustPressed = false;
    this.keyEJustPressed = false;
    this.touchMoveX = 0;
    this.touchMoveY = 0;
    this.touchAimActive = false;
    this.touchPrimaryDown = false;
    this.touchPrimaryJustPressed = false;
    this.touchSecondaryDown = false;
    this.touchSecondaryJustPressed = false;
    this.touchSecondaryAimActive = false;
    this.touchBlockDown = false;
    this.resetWorldTouch();
  };

  private resetWorldTouch(): void {
    if (this.worldTouchHoldTimer !== null) {
      window.clearTimeout(this.worldTouchHoldTimer);
      this.worldTouchHoldTimer = null;
    }
    this.worldTouchActive = false;
    this.worldTouchHolding = false;
    this.worldTouchPointerId = null;
    this.worldTouchTapPending = null;
  }

  public setTouchMove(x: number, y: number): void {
    this.cb.onUserGesture();
    this.touchMoveX = Math.max(-1, Math.min(1, x));
    this.touchMoveY = Math.max(-1, Math.min(1, y));
  }

  public setTouchPrimary(down: boolean, aimX?: number, aimY?: number): void {
    this.cb.onUserGesture();
    if (down && !this.touchPrimaryDown) {
      this.touchPrimaryJustPressed = true;
    }
    this.touchPrimaryDown = down;
    if (down && aimX !== undefined && aimY !== undefined && Math.hypot(aimX, aimY) > 0.1) {
      const len = Math.hypot(aimX, aimY);
      this.touchAimActive = true;
      this.touchAimX = aimX / len;
      this.touchAimY = aimY / len;
    } else if (!down) {
      this.touchAimActive = false;
    }
  }

  public setTouchSecondary(down: boolean, aimX?: number, aimY?: number): void {
    this.cb.onUserGesture();
    if (down && !this.touchSecondaryDown) {
      this.touchSecondaryJustPressed = true;
    }
    this.touchSecondaryDown = down;
    if (down && aimX !== undefined && aimY !== undefined && Math.hypot(aimX, aimY) > 0.1) {
      const len = Math.hypot(aimX, aimY);
      this.touchSecondaryAimActive = true;
      this.touchSecondaryAimX = aimX / len;
      this.touchSecondaryAimY = aimY / len;
    } else if (!down) {
      this.touchSecondaryAimActive = false;
    }
  }

  public triggerTouchSecondary(): void {
    this.cb.onUserGesture();
    this.touchSecondaryJustPressed = true;
  }

  public setTouchBlock(down: boolean): void {
    this.cb.onUserGesture();
    this.touchBlockDown = down;
  }

  private onVisibility = (): void => {
    if (document.hidden) this.clearHeld();
  };

  private isTypingInInput(e: KeyboardEvent): boolean {
    const tag = (e.target as HTMLElement | null)?.tagName;
    return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
  }

  private onKeyDown = (e: KeyboardEvent): void => {
    this.cb.onUserGesture();
    if (this.isTypingInInput(e)) {
      if (e.code === 'Escape' && !e.isComposing) {
        (e.target as HTMLElement | null)?.blur?.();
        this.clearHeld();
      }
      return;
    }
    if (e.isComposing) return;

    const code = e.code;

    if ((e.ctrlKey || e.metaKey) && !e.altKey && code === 'KeyS') {
      e.preventDefault();
      if (e.repeat) return;
      const state = document.body.dataset.state;
      if (state === 'playing' || state === 'paused') {
        this.cb.onQuickSave();
      }
      return;
    }

    if (e.ctrlKey || e.metaKey || e.altKey) return;

    if (code === 'F3') {
      e.preventDefault();
      if (e.repeat) return;
      this.cb.onToggleDebug();
      return;
    }

    if (code === 'Escape' || code === 'KeyP') {
      e.preventDefault();
      if (e.repeat) return;
      this.cb.onTogglePause();
      return;
    }

    if (code === 'KeyI' || (code === 'Tab' && !this.modalOpen)) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleInventory();
        return;
      }
    }

    if (code === 'KeyC') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleCrafting();
        return;
      }
    }

    if (code === 'KeyB') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleCoreModal();
        return;
      }
    }

    if (code === 'KeyK') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleSkills();
        return;
      }
    }

    if (code === 'KeyO') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleCooking();
        return;
      }
    }

    if (code === 'KeyM') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleWorldMap();
        return;
      }
    }

    if (code === 'KeyU') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleAutomation();
        return;
      }
    }

    if (code === 'KeyV') {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleRanch();
        return;
      }
    }

    if (code === 'KeyH' || (code === 'Slash' && e.shiftKey)) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onToggleGuide();
        return;
      }
    }

    if (code === 'KeyN') {
      if (e.repeat) return;
      this.cb.onToggleMute();
      return;
    }

    // While a modal dialog is open, suppress gameplay hotkeys (1..0, E, Q, R, Space, movement)
    if (this.modalOpen) {
      return;
    }

    if (code === 'KeyR' && !e.repeat) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        this.cb.onRotatePlacement();
        return;
      }
    }

    if (code === 'KeyQ' && !e.repeat) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        this.cb.onCycleLoadout();
        return;
      }
    }

    if ((code === 'ShiftLeft' || code === 'ShiftRight') && !e.repeat) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        this.cb.onDash();
        return;
      }
    }

    if (code === 'Home' && !e.repeat) {
      if (document.body.dataset.state === 'playing') {
        e.preventDefault();
        this.cb.onWarpHome?.();
        return;
      }
    }

    if (code === 'Enter' || code === 'Space') {
      if (!shouldHijackConfirmKey(code, e.target)) {
        return;
      }
      if (document.body.dataset.state === 'title') {
        e.preventDefault();
        if (e.repeat) return;
        this.cb.onTitleStart();
        return;
      }
      if (code === 'Enter' && document.body.dataset.state === 'playing' && !e.repeat) {
        e.preventDefault();
        this.cb.onOpenChat?.();
        return;
      }
    }

    if (document.body.dataset.state === 'playing') {
      // Hotbar keys 1..9, 0 (slot 10)
      if (code.startsWith('Digit') && code.length === 6) {
        const digit = Number(code[5]);
        const idx = digit === 0 ? 9 : digit - 1;
        this.cb.onSelectHotbar(idx);
        return;
      }

      // E key acts as quick place / interact (with smart facing fallback on desktop)
      if (code === 'KeyE' && !e.repeat) {
        this.keyEJustPressed = true;
      }
    }

    if (
      code === 'ArrowUp' ||
      code === 'ArrowDown' ||
      code === 'ArrowLeft' ||
      code === 'ArrowRight' ||
      code === 'Space'
    ) {
      e.preventDefault();
    }

    this.keysHeld.add(code);
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    this.keysHeld.delete(e.code);
  };

  public isBlockHeld(): boolean {
    return this.keysHeld.has('Space') || this.touchBlockDown;
  }

  private onPointerMove = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      if (this.worldTouchPointerId === e.pointerId) {
        this.worldTouchX = e.clientX;
        this.worldTouchY = e.clientY;
        if (
          !this.worldTouchHolding &&
          Math.hypot(e.clientX - this.worldTouchStartX, e.clientY - this.worldTouchStartY) > 16
        ) {
          this.worldTouchHolding = true;
        }
      }
      return;
    }
    this.pointerX = e.clientX;
    this.pointerY = e.clientY;
    this.pointerInside = true;
  };

  private onPointerDown = (e: PointerEvent): void => {
    this.cb.onUserGesture();
    if (e.pointerType === 'touch') {
      if (this.worldTouchPointerId !== null) return;
      this.pointerInside = false;
      this.worldTouchPointerId = e.pointerId;
      this.worldTouchActive = true;
      this.worldTouchHolding = false;
      this.worldTouchX = e.clientX;
      this.worldTouchY = e.clientY;
      this.worldTouchStartX = e.clientX;
      this.worldTouchStartY = e.clientY;
      this.worldTouchStartMs = performance.now();

      if (this.worldTouchHoldTimer !== null) {
        window.clearTimeout(this.worldTouchHoldTimer);
      }
      this.worldTouchHoldTimer = window.setTimeout(() => {
        if (this.worldTouchPointerId === e.pointerId) {
          this.worldTouchHolding = true;
        }
      }, 190);
      return;
    }

    this.pointerX = e.clientX;
    this.pointerY = e.clientY;
    this.pointerInside = true;
    if (e.button === 0) {
      this.leftDown = true;
      this.leftJustPressed = true;
    } else if (e.button === 2) {
      this.rightDown = true;
      this.rightJustPressed = true;
    }
  };

  private onPointerUp = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') {
      if (this.worldTouchPointerId === e.pointerId) {
        const elapsed = performance.now() - this.worldTouchStartMs;
        const moved = Math.hypot(
          e.clientX - this.worldTouchStartX,
          e.clientY - this.worldTouchStartY,
        );
        if (e.type !== 'pointercancel' && !this.worldTouchHolding && elapsed < 240 && moved <= 18) {
          this.worldTouchTapPending = { x: e.clientX, y: e.clientY };
        }
        if (this.worldTouchHoldTimer !== null) {
          window.clearTimeout(this.worldTouchHoldTimer);
          this.worldTouchHoldTimer = null;
        }
        this.worldTouchActive = false;
        this.worldTouchHolding = false;
        this.worldTouchPointerId = null;
      }
      return;
    }
    if (e.button === 0) this.leftDown = false;
    if (e.button === 2) this.rightDown = false;
  };

  private onPointerLeave = (e: PointerEvent): void => {
    if (e.pointerType === 'touch') return;
    this.pointerInside = false;
  };

  private onContextMenu = (e: MouseEvent): void => {
    e.preventDefault();
  };

  private onWheel = (e: WheelEvent): void => {
    if (this.modalOpen) return;
    if (Math.abs(e.deltaY) > 4) {
      this.cb.onWheelHotbar(e.deltaY > 0 ? 1 : -1);
    }
  };

  public getMoveVector(): { x: number; y: number } {
    let kx = 0;
    let ky = 0;
    if (this.keysHeld.has('KeyW') || this.keysHeld.has('ArrowUp')) ky -= 1;
    if (this.keysHeld.has('KeyS') || this.keysHeld.has('ArrowDown')) ky += 1;
    if (this.keysHeld.has('KeyA') || this.keysHeld.has('ArrowLeft')) kx -= 1;
    if (this.keysHeld.has('KeyD') || this.keysHeld.has('ArrowRight')) kx += 1;

    if (kx !== 0 || ky !== 0) {
      const len = Math.hypot(kx, ky);
      return { x: kx / len, y: ky / len };
    }

    if (Math.hypot(this.touchMoveX, this.touchMoveY) > 0.01) {
      return { x: this.touchMoveX, y: this.touchMoveY };
    }

    return { x: 0, y: 0 };
  }

  public consumeEdges(): {
    left: boolean;
    right: boolean;
    keyE: boolean;
    touchPrimary: boolean;
    touchSecondary: boolean;
    worldTouchTap: WorldTouchTap | null;
  } {
    const out = {
      left: this.leftJustPressed,
      right: this.rightJustPressed,
      keyE: this.keyEJustPressed,
      touchPrimary: this.touchPrimaryJustPressed,
      touchSecondary: this.touchSecondaryJustPressed,
      worldTouchTap: this.worldTouchTapPending,
    };
    this.leftJustPressed = false;
    this.rightJustPressed = false;
    this.keyEJustPressed = false;
    this.touchPrimaryJustPressed = false;
    this.touchSecondaryJustPressed = false;
    this.worldTouchTapPending = null;
    return out;
  }

  public dispose(): void {
    this.resetWorldTouch();
    window.removeEventListener('keydown', this.onKeyDown);
    window.removeEventListener('keyup', this.onKeyUp);
    window.removeEventListener('blur', this.clearHeld);
    document.removeEventListener('visibilitychange', this.onVisibility);

    this.canvasEl.removeEventListener('pointermove', this.onPointerMove);
    this.canvasEl.removeEventListener('pointerdown', this.onPointerDown);
    window.removeEventListener('pointerup', this.onPointerUp);
    window.removeEventListener('pointercancel', this.onPointerUp);
    this.canvasEl.removeEventListener('pointerleave', this.onPointerLeave);
    this.canvasEl.removeEventListener('contextmenu', this.onContextMenu);
    this.canvasEl.removeEventListener('wheel', this.onWheel);
  }
}
