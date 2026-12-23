import { DoorOpenLookupFn, TileLookupFn, stepPlayerPositionShared } from '../../shared/collision';
import { ONLINE_PLAYER_RADIUS } from '../../shared/constants';

export interface PredictedInputRecord {
  seq: number;
  moveX: number;
  moveY: number;
  dt: number;
  speed: number;
}

export interface ReconcileResult {
  x: number;
  y: number;
  errorDist: number;
  snapped: boolean;
}

const MAX_BUFFERED_INPUTS = 64;
const SNAP_THRESHOLD_TILES = 1.5;

/**
 * Client-side prediction & server reconciliation buffer.
 * Uses the exact same pure collision solver (`stepPlayerPositionShared`) as the server
 * to eliminate rubber-banding while smoothly converging minor latency discrepancies.
 */
export class PredictionBuffer {
  private pending: PredictedInputRecord[] = [];
  private nextSeq = 1;

  public reset(): void {
    this.pending = [];
    this.nextSeq = 1;
  }

  public getPendingCount(): number {
    return this.pending.length;
  }

  public recordAndPredict(
    currentX: number,
    currentY: number,
    moveX: number,
    moveY: number,
    dt: number,
    speed: number,
    getTile: TileLookupFn,
    isDoorOpenAt?: DoorOpenLookupFn,
  ): { seq: number; x: number; y: number } {
    const seq = this.nextSeq++;
    const entry: PredictedInputRecord = { seq, moveX, moveY, dt, speed };
    this.pending.push(entry);
    if (this.pending.length > MAX_BUFFERED_INPUTS) {
      this.pending.shift();
    }

    const res = stepPlayerPositionShared(
      currentX,
      currentY,
      { moveX, moveY, dt, speed },
      getTile,
      ONLINE_PLAYER_RADIUS,
      isDoorOpenAt,
    );
    return { seq, x: res.x, y: res.y };
  }

  /**
   * Replays all unacknowledged inputs (`seq > lastProcessedSeq`) on top of the
   * server-confirmed position and blends small errors smoothly to prevent visual jitter.
   */
  public reconcile(
    currentPredictedX: number,
    currentPredictedY: number,
    serverX: number,
    serverY: number,
    lastProcessedSeq: number,
    getTile: TileLookupFn,
    blend = 0.35,
    isDoorOpenAt?: DoorOpenLookupFn,
  ): ReconcileResult {
    // Discard inputs already processed by the server
    let dropCount = 0;
    while (dropCount < this.pending.length && this.pending[dropCount].seq <= lastProcessedSeq) {
      dropCount++;
    }
    if (dropCount > 0) {
      this.pending.splice(0, dropCount);
    }

    let authX = serverX;
    let authY = serverY;
    for (const inp of this.pending) {
      const stepped = stepPlayerPositionShared(
        authX,
        authY,
        {
          moveX: inp.moveX,
          moveY: inp.moveY,
          dt: inp.dt,
          speed: inp.speed,
        },
        getTile,
        ONLINE_PLAYER_RADIUS,
        isDoorOpenAt,
      );
      authX = stepped.x;
      authY = stepped.y;
    }

    const errorDist = Math.hypot(authX - currentPredictedX, authY - currentPredictedY);
    if (errorDist < 0.015) {
      return { x: currentPredictedX, y: currentPredictedY, errorDist, snapped: false };
    }
    if (errorDist >= SNAP_THRESHOLD_TILES) {
      return { x: authX, y: authY, errorDist, snapped: true };
    }

    // Blend toward replayed authoritative position (blend=1.0 lets caller smooth visually per frame)
    const safeBlend = Math.max(0, Math.min(1, blend));
    return {
      x: currentPredictedX + (authX - currentPredictedX) * safeBlend,
      y: currentPredictedY + (authY - currentPredictedY) * safeBlend,
      errorDist,
      snapped: false,
    };
  }
}
