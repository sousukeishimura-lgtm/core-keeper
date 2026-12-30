export const ADAPTIVE_DPR_STEPS = [2.0, 1.5, 1.25, 1.0, 0.85] as const;

export interface AdaptiveDprOptions {
  nativeDpr: number;
  isSoftwareGl: boolean;
  downscaleThresholdMs?: number;
  upscaleThresholdMs?: number;
  downscaleHoldSec?: number;
  upscaleHoldSec?: number;
  cooldownSec?: number;
}

/**
 * Zero-allocation hysteresis state machine that adapts WebGL pixel ratio to keep
 * frame times smoothly around 60fps without oscillating on transient spikes.
 */
export class AdaptiveDprController {
  private readonly enabled: boolean;
  private minIndex: number;
  private readonly maxIndex: number;
  private readonly downscaleThresholdMs: number;
  private readonly upscaleThresholdMs: number;
  private readonly downscaleHoldSec: number;
  private readonly upscaleHoldSec: number;
  private readonly cooldownSec: number;

  private stepIndex: number;
  private emaFrameMs = 16.67;
  private overTimerSec = 0;
  private underTimerSec = 0;
  private cooldownTimerSec = 0;

  constructor(options: AdaptiveDprOptions) {
    this.downscaleThresholdMs = options.downscaleThresholdMs ?? 20.0;
    this.upscaleThresholdMs = options.upscaleThresholdMs ?? 13.5;
    this.downscaleHoldSec = options.downscaleHoldSec ?? 1.5;
    this.upscaleHoldSec = options.upscaleHoldSec ?? 4.0;
    this.cooldownSec = options.cooldownSec ?? 3.0;
    this.maxIndex = ADAPTIVE_DPR_STEPS.length - 1;

    if (options.isSoftwareGl) {
      this.enabled = false;
      this.minIndex = ADAPTIVE_DPR_STEPS.indexOf(1.0);
      this.stepIndex = this.minIndex;
      return;
    }

    this.enabled = true;
    const startIdx = this.resolveStepIndexForNativeDpr(options.nativeDpr);
    this.minIndex = startIdx;
    this.stepIndex = startIdx;
  }

  private resolveStepIndexForNativeDpr(nativeDpr: number): number {
    const cappedNative = Math.min(2.0, Math.max(1.0, Number.isFinite(nativeDpr) ? nativeDpr : 1.0));
    let startIdx = this.maxIndex;
    for (let i = 0; i < ADAPTIVE_DPR_STEPS.length; i++) {
      if (ADAPTIVE_DPR_STEPS[i] <= cappedNative + 1e-6) {
        startIdx = i;
        break;
      }
    }
    return startIdx;
  }

  public updateNativeDpr(nativeDpr: number): number | null {
    if (!this.enabled) return null;
    this.minIndex = this.resolveStepIndexForNativeDpr(nativeDpr);
    if (this.stepIndex < this.minIndex) {
      this.stepIndex = this.minIndex;
      return ADAPTIVE_DPR_STEPS[this.stepIndex];
    }
    return null;
  }

  public isEnabled(): boolean {
    return this.enabled;
  }

  public getCurrentDpr(): number {
    return ADAPTIVE_DPR_STEPS[this.stepIndex];
  }

  public notifyResize(): void {
    this.overTimerSec = 0;
    this.underTimerSec = 0;
    if (this.cooldownTimerSec < 1.0) {
      this.cooldownTimerSec = 1.0;
    }
  }

  /**
   * Advances the controller by one frame. Returns the new DPR when a step change
   * occurs, or null when the current DPR should remain unchanged.
   */
  public step(frameMs: number, dtSec: number): number | null {
    if (!this.enabled) return null;
    const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dtSec) ? dtSec : 0));
    const clampedMs = Math.max(1, Math.min(100, Number.isFinite(frameMs) ? frameMs : 16.67));
    this.emaFrameMs = this.emaFrameMs * 0.9 + clampedMs * 0.1;

    if (this.cooldownTimerSec > 0) {
      this.cooldownTimerSec = Math.max(0, this.cooldownTimerSec - safeDt);
      this.overTimerSec = 0;
      this.underTimerSec = 0;
      return null;
    }

    if (this.emaFrameMs > this.downscaleThresholdMs) {
      this.overTimerSec += safeDt;
      this.underTimerSec = 0;
      if (this.overTimerSec >= this.downscaleHoldSec && this.stepIndex < this.maxIndex) {
        this.stepIndex++;
        this.overTimerSec = 0;
        this.underTimerSec = 0;
        this.cooldownTimerSec = this.cooldownSec;
        return ADAPTIVE_DPR_STEPS[this.stepIndex];
      }
    } else if (this.emaFrameMs < this.upscaleThresholdMs) {
      this.underTimerSec += safeDt;
      this.overTimerSec = 0;
      if (this.underTimerSec >= this.upscaleHoldSec && this.stepIndex > this.minIndex) {
        this.stepIndex--;
        this.overTimerSec = 0;
        this.underTimerSec = 0;
        this.cooldownTimerSec = this.cooldownSec;
        return ADAPTIVE_DPR_STEPS[this.stepIndex];
      }
    } else {
      this.overTimerSec = 0;
      this.underTimerSec = 0;
    }

    return null;
  }
}
