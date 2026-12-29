import { GroundId, OverlayId } from '../types/world';

export type FootstepSurface = 'dirt' | 'stone' | 'wood' | 'water';

export interface EnemyHitReaction {
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  emissiveIntensity: number;
}

export const BASE_CAMERA_FOV_DEG = 36;
export const DASH_FOV_KICK_DEG = 1.8;

/**
 * Classifies the ground + overlay tile under a character into a procedural
 * footstep acoustics surface.
 */
export function classifyFootstepSurface(groundId: number, overlayId: number): FootstepSurface {
  if (overlayId === OverlayId.WoodBridge) return 'wood';
  if (groundId === GroundId.Water || groundId === GroundId.Lava) {
    return 'water';
  }
  if (
    groundId === GroundId.Stone ||
    groundId === GroundId.Crystal ||
    groundId === GroundId.Fossil ||
    groundId === GroundId.VoidRift ||
    groundId === GroundId.Sanctuary
  ) {
    return 'stone';
  }
  return 'dirt';
}

/**
 * Computes pitch multiplier for mining hit sounds based on damage progression
 * (0..1) and whether the struck wall is an ore vein.
 */
export function computeMineHitPitchMultiplier(damageStage = 0, isOre = false): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(damageStage) ? damageStage : 0));
  const stageBoost = 1 + clamped * 0.24;
  const oreBoost = isOre ? 1.14 : 1.0;
  return stageBoost * oreBoost;
}

/**
 * Exponentially decays the dash FOV kick offset (in degrees) toward 0.
 * Always returns 0 when reducedMotion is enabled.
 */
export function stepDashFovKick(currentOffset: number, dt: number, reducedMotion: boolean): number {
  if (reducedMotion) return 0;
  if (!Number.isFinite(currentOffset) || currentOffset <= 0.005) return 0;
  const safeDt = Math.max(0, Math.min(0.1, Number.isFinite(dt) ? dt : 0));
  const next = currentOffset * Math.exp(-8.5 * safeDt);
  return next <= 0.005 ? 0 : next;
}

/**
 * Computes squash-and-stretch scale and emissive flash intensity for an enemy
 * during its hitFlashTimer window.
 */
export function computeEnemyHitReaction(
  hitFlashTimer: number,
  maxFlashSec = 0.14,
  out?: EnemyHitReaction,
): EnemyHitReaction {
  const target = out ?? { scaleX: 1, scaleY: 1, scaleZ: 1, emissiveIntensity: 0 };
  if (!Number.isFinite(hitFlashTimer) || hitFlashTimer <= 0 || maxFlashSec <= 0) {
    target.scaleX = 1;
    target.scaleY = 1;
    target.scaleZ = 1;
    target.emissiveIntensity = 0;
    return target;
  }
  const t = Math.max(0, Math.min(1, hitFlashTimer / maxFlashSec));
  const squash = t * t;
  target.scaleX = 1 + 0.16 * squash;
  target.scaleY = 1 - 0.18 * squash;
  target.scaleZ = 1 + 0.16 * squash;
  target.emissiveIntensity = 0.85 * t;
  return target;
}

/**
 * Computes subtle scale pulse for the hover mining cursor when striking a wall.
 */
export function computeHoverPulseScale(pulseTimer: number, maxPulseSec = 0.12): number {
  if (!Number.isFinite(pulseTimer) || pulseTimer <= 0 || maxPulseSec <= 0) return 1;
  const t = Math.max(0, Math.min(1, pulseTimer / maxPulseSec));
  return 1 + 0.12 * t * t;
}
