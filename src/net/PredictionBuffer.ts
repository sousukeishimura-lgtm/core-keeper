import { DoorOpenLookupFn, TileLookupFn, stepPlayerPositionShared } from '../../shared/collision';
import { ONLINE_PLAYER_RADIUS } from '../../shared/constants';

export interface PredictedInputRecord {
  seq: number;
  moveX: number;
  moveY: number;
  dt: number;
  speed: number;
  blockedX: boolean;
  blockedY: boolean;
  worldVersion: number;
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

  public clearPending(): void {
    this.pending = [];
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
    worldVersion = 0,
  ): { seq: number; x: number; y: number } {
    const seq = this.nextSeq++;
    const res = stepPlayerPositionShared(
      currentX,
      currentY,
      { moveX, moveY, dt, speed },
      getTile,
      ONLINE_PLAYER_RADIUS,
      isDoorOpenAt,
    );
    const blockedX = res.collidedX && Math.abs(res.x - currentX) < 1e-3;
    const blockedY = res.collidedY && Math.abs(res.y - currentY) < 1e-3;
    const entry: PredictedInputRecord = {
      seq,
      moveX,
      moveY,
      dt,
      speed,
      blockedX,
      blockedY,
      worldVersion,
    };
    this.pending.push(entry);
    if (this.pending.length > MAX_BUFFERED_INPUTS) {
      this.pending.shift();
    }
    return { seq, x: res.x, y: res.y };
  }

  /**
   * Replays all unacknowledged inputs (`seq > lastProcessedSeq`) on top of the
   * server-confirmed position and blends small errors smoothly to prevent visual jitter.
   * When `worldVersion` has advanced (e.g. a wall broke via `tile_delta`), pre-break
   * inputs that were completely pinned against that wall do not replay through the
   * newly opened tile, avoiding forward overshoot + backward snap-back.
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
    worldVersion = 0,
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
      const worldChangedSinceInput = worldVersion !== inp.worldVersion;
      const replayMoveX = worldChangedSinceInput && inp.blockedX ? 0 : inp.moveX;
      const replayMoveY = worldChangedSinceInput && inp.blockedY ? 0 : inp.moveY;
      if (replayMoveX === 0 && replayMoveY === 0) continue;
      const stepped = stepPlayerPositionShared(
        authX,
        authY,
        {
          moveX: replayMoveX,
          moveY: replayMoveY,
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
