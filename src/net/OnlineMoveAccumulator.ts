import { DoorOpenLookupFn, TileLookupFn, stepPlayerPositionShared } from '../../shared/collision';
import { ONLINE_PLAYER_RADIUS, SERVER_TICK_DT } from '../../shared/constants';

export interface OnlineMovePacket {
  moveX: number;
  moveY: number;
  dt: number;
  speed: number;
  facingX: number;
  facingY: number;
  dash: boolean;
}

export interface OnlineMoveFrameInput {
  frameDt: number;
  moveX: number;
  moveY: number;
  speed: number;
  facingX: number;
  facingY: number;
  dashStart: boolean;
  forceFlushAfterStep: boolean;
}

const MIN_FLUSH_DT = 0.001;
const DIR_CHANGE_EPS = 0.02;
const SPEED_CHANGE_EPS = 0.01;

/**
 * Zero-latency frame-rate movement accumulator for online client prediction.
 *
 * Accumulates sub-tick render-frame deltas (60/120/144Hz) into 20Hz (`SERVER_TICK_DT`)
 * packets while immediately previewing the pending displacement on top of the committed
 * predicted position `(logicX, logicY)`. Flushes immediately on stop, direction change,
 * speed change, or dash boundaries so client and server integrate the exact same
 * `(moveX, moveY, dt, speed)` segments with zero start lag and zero stop snap-back.
 */
export class OnlineMoveAccumulator {
  private pendingDt = 0;
  private pendingMoveX = 0;
  private pendingMoveY = 0;
  private pendingSpeed = 0;
  private pendingFacingX = 0;
  private pendingFacingY = 1;
  private pendingDash = false;
  private readonly flushIntervalSec: number;

  constructor(flushIntervalSec = SERVER_TICK_DT) {
    this.flushIntervalSec = flushIntervalSec;
  }

  public reset(): void {
    this.pendingDt = 0;
    this.pendingMoveX = 0;
    this.pendingMoveY = 0;
    this.pendingSpeed = 0;
    this.pendingDash = false;
  }

  public hasPending(): boolean {
    return this.pendingDt >= MIN_FLUSH_DT || this.pendingDash;
  }

  public getPendingDt(): number {
    return this.pendingDt;
  }

  /**
   * Flushes any accumulated sub-tick segment immediately (e.g. before opening a modal).
   */
  public flush(): OnlineMovePacket | null {
    if (this.pendingDt < MIN_FLUSH_DT && !this.pendingDash) {
      this.pendingDt = 0;
      this.pendingDash = false;
      return null;
    }
    const packet: OnlineMovePacket = {
      moveX: this.pendingMoveX,
      moveY: this.pendingMoveY,
      dt: Math.max(MIN_FLUSH_DT, this.pendingDt),
      speed: this.pendingSpeed,
      facingX: this.pendingFacingX,
      facingY: this.pendingFacingY,
      dash: this.pendingDash,
    };
    this.pendingDt = 0;
    this.pendingDash = false;
    return packet;
  }

  /**
   * Advances the accumulator by one render frame and returns 0..N packets that
   * should be committed to `PredictionBuffer` and sent to the server this frame.
   */
  public stepFrame(input: OnlineMoveFrameInput): OnlineMovePacket[] {
    const out: OnlineMovePacket[] = [];
    const safeDt = Math.max(0, Math.min(0.05, Number.isFinite(input.frameDt) ? input.frameDt : 0));
    const hasMove = Math.hypot(input.moveX, input.moveY) > 0.01;

    // 1. Flush any existing segment if the player stopped, changed direction/speed, or triggered dash
    if (this.pendingDt > 0) {
      const dirChanged =
        !hasMove ||
        Math.hypot(input.moveX - this.pendingMoveX, input.moveY - this.pendingMoveY) > DIR_CHANGE_EPS;
      const speedChanged = Math.abs(input.speed - this.pendingSpeed) > SPEED_CHANGE_EPS;
      if (dirChanged || speedChanged || input.dashStart) {
        const flushed = this.flush();
        if (flushed) out.push(flushed);
      }
    }

    // 2. Accumulate current frame if moving or starting a dash
    if (hasMove || input.dashStart) {
      this.pendingMoveX = input.moveX;
      this.pendingMoveY = input.moveY;
      this.pendingSpeed = input.speed;
      this.pendingFacingX = input.facingX;
      this.pendingFacingY = input.facingY;
      if (input.dashStart) {
        this.pendingDash = true;
      }
      this.pendingDt += safeDt;

      // Emit fixed 20Hz packets while accumulated time reaches the flush interval
      let guard = 0;
      while (this.pendingDt >= this.flushIntervalSec - 1e-6 && guard < 4) {
        const chunkDt = Math.min(this.pendingDt, this.flushIntervalSec);
        out.push({
          moveX: this.pendingMoveX,
          moveY: this.pendingMoveY,
          dt: chunkDt,
          speed: this.pendingSpeed,
          facingX: this.pendingFacingX,
          facingY: this.pendingFacingY,
          dash: this.pendingDash,
        });
        this.pendingDt = Math.max(0, this.pendingDt - chunkDt);
        this.pendingDash = false;
        if (this.pendingDt < 0.00025) {
          this.pendingDt = 0;
        }
        guard++;
      }

      // Flush dash end boundary immediately so client and server finish dash on the exact same dt
      if (input.forceFlushAfterStep && (this.pendingDt >= MIN_FLUSH_DT || this.pendingDash)) {
        const flushed = this.flush();
        if (flushed) out.push(flushed);
      }
    }

    return out;
  }

  /**
   * Projects the current unflushed sub-tick segment onto the committed predicted position
   * `(logicX, logicY)` so rendering updates on frame 1 with 0ms input latency.
   */
  public previewPosition(
    logicX: number,
    logicY: number,
    getTile: TileLookupFn,
    isDoorOpenAt?: DoorOpenLookupFn,
  ): { x: number; y: number } {
    if (this.pendingDt < 1e-5) {
      return { x: logicX, y: logicY };
    }
    const res = stepPlayerPositionShared(
      logicX,
      logicY,
      {
        moveX: this.pendingMoveX,
        moveY: this.pendingMoveY,
        dt: this.pendingDt,
        speed: this.pendingSpeed,
      },
      getTile,
      ONLINE_PLAYER_RADIUS,
      isDoorOpenAt,
    );
    return { x: res.x, y: res.y };
  }
}
