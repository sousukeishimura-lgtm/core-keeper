export interface LocomotionVelocityResult {
  vx: number;
  vy: number;
}

export interface CornerSlideResult {
  x: number;
  y: number;
  blockedX: boolean;
  blockedY: boolean;
  cornerSlid: boolean;
}

export interface CharacterRigAnimState {
  yaw: number;
  smoothSpeed: number;
  strideBlend: number;
  walkPhase: number;
  prevWalkSin: number;
  bodyY: number;
  bodyPitchX: number;
  bodyRollZ: number;
  torsoTwistY: number;
  headYawY: number;
  headPitchX: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  leftLegRotX: number;
  rightLegRotX: number;
  leftLegLiftY: number;
  rightLegLiftY: number;
  leftArmRotX: number;
  leftArmRotZ: number;
  rightArmRotX: number;
  rightArmRotZ: number;
  cloakPitchX: number;
  cloakRollZ: number;
  cloakTipPitchX: number;
  cloakTipRollZ: number;
  heldItemPitchX: number;
  heldItemRollZ: number;
  dashFovKick: number;
  prevVx: number;
  prevVy: number;
  smoothAccelX: number;
  smoothAccelY: number;
  dashBlend: number;
  blockBlend: number;
  stopSquash: number;
  prevDashing: boolean;
}

export interface CharacterRigAnimInput {
  vx: number;
  vy: number;
  facingX: number;
  facingY: number;
  blocking: boolean;
  swinging: boolean;
  swingProgress: number;
  dashing: boolean;
  elapsedSec: number;
  reducedMotion: boolean;
}

export interface CharacterRigAnimOutput {
  yaw: number;
  smoothSpeed: number;
  strideBlend: number;
  walkPhase: number;
  bodyY: number;
  bodyPitchX: number;
  bodyRollZ: number;
  torsoTwistY: number;
  headYawY: number;
  headPitchX: number;
  scaleX: number;
  scaleY: number;
  scaleZ: number;
  leftLegRotX: number;
  rightLegRotX: number;
  leftLegLiftY: number;
  rightLegLiftY: number;
  leftArmRotX: number;
  leftArmRotZ: number;
  rightArmRotX: number;
  rightArmRotZ: number;
  cloakPitchX: number;
  cloakRollZ: number;
  cloakTipPitchX: number;
  cloakTipRollZ: number;
  heldItemPitchX: number;
  heldItemRollZ: number;
  dashFovKick: number;
  dashBlend: number;
  blockBlend: number;
  footstepPlanted: boolean;
  footSide: -1 | 1;
  shadowScale: number;
}

export interface SmoothCameraState {
  x: number;
  z: number;
  vx: number;
  vz: number;
  lookAheadX: number;
  lookAheadZ: number;
}

const CORNER_SLIDE_PROBES = [0.12, 0.24, 0.36] as const;
const MAX_CORNER_SUBSTEP = 0.25;
const MAX_CORNER_SUBSTEPS = 16;

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/**
 * Framerate-independent exponential damping from `current` toward `target`.
 */
export function dampScalar(current: number, target: number, lambda: number, dt: number): number {
  const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  if (safeDt === 0) return current;
  return current + (target - current) * (1 - Math.exp(-lambda * safeDt));
}

/**
 * Wraps any angle in radians into (-PI, PI].
 */
export function wrapAngleRad(angle: number): number {
  let wrapped = (angle + Math.PI) % (Math.PI * 2);
  if (wrapped <= 0) wrapped += Math.PI * 2;
  const result = wrapped - Math.PI;
  return result === 0 ? 0 : result;
}

/**
 * Shortest-arc exponential angle damping returning the new angle,
 * remaining shortest delta to target, and instantaneous angular velocity (rad/s).
 */
export function dampAngle(
  current: number,
  target: number,
  lambda: number,
  dt: number,
): { angle: number; delta: number; angularVel: number } {
  const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const rawDiff = wrapAngleRad(target - current);
  const alpha = safeDt > 0 ? 1 - Math.exp(-lambda * safeDt) : 0;
  const step = rawDiff * alpha;
  const angle = wrapAngleRad(current + step);
  const delta = wrapAngleRad(target - angle);
  const angularVel = safeDt > 1e-6 ? step / safeDt : 0;
  return { angle, delta, angularVel };
}

/**
 * Responsive locomotion velocity damper:
 * - snappy acceleration (lambda=22)
 * - crisp directional turn-in / reversal (lambda=28)
 * - silky stop decay (lambda=18) with clean zero-snap
 */
export function stepLocomotionVelocityInto(
  vx: number,
  vy: number,
  inputX: number,
  inputY: number,
  maxSpeed: number,
  dt: number,
  out: LocomotionVelocityResult,
): LocomotionVelocityResult {
  const safeMax = Math.max(0, Number.isFinite(maxSpeed) ? maxSpeed : 0);
  const rawIx = Number.isFinite(inputX) ? inputX : 0;
  const rawIy = Number.isFinite(inputY) ? inputY : 0;
  const rawMag = Math.hypot(rawIx, rawIy);
  const nx = rawMag > 1 ? rawIx / rawMag : rawIx;
  const ny = rawMag > 1 ? rawIy / rawMag : rawIy;
  const effMag = Math.min(1, rawMag);

  const targetVx = nx * safeMax;
  const targetVy = ny * safeMax;
  const curSpeed = Math.hypot(vx, vy);

  let lambda = 22;
  if (effMag <= 0.01) {
    lambda = 18;
  } else if (curSpeed > 0.35) {
    const dirDot = (vx / curSpeed) * (nx / effMag) + (vy / curSpeed) * (ny / effMag);
    if (dirDot < 0.25) {
      lambda = 28;
    }
  }

  const nextVx = dampScalar(vx, targetVx, lambda, dt);
  const nextVy = dampScalar(vy, targetVy, lambda, dt);
  if (effMag <= 0.01 && Math.hypot(nextVx, nextVy) < 0.008) {
    out.vx = 0;
    out.vy = 0;
    return out;
  }
  out.vx = nextVx;
  out.vy = nextVy;
  return out;
}

export function stepLocomotionVelocity(
  vx: number,
  vy: number,
  inputX: number,
  inputY: number,
  maxSpeed: number,
  dt: number,
): LocomotionVelocityResult {
  return stepLocomotionVelocityInto(vx, vy, inputX, inputY, maxSpeed, dt, { vx: 0, vy: 0 });
}

export interface CornerSlideOptions {
  allowCornerSlide?: boolean;
  flushToWall?: boolean;
}

const LOCAL_WALL_FLUSH_EPS = 1e-4;

function computeLocalFlushPos(cur: number, tryPos: number, delta: number, radius: number): number | null {
  if (radius <= 0) return null;
  if (delta > 0) {
    const flush = Math.floor(tryPos + radius) - radius - LOCAL_WALL_FLUSH_EPS;
    return flush > cur ? flush : null;
  }
  if (delta < 0) {
    const flush = Math.floor(tryPos - radius) + 1 + radius + LOCAL_WALL_FLUSH_EPS;
    return flush < cur ? flush : null;
  }
  return null;
}

/**
 * Substepped local movement step with single-sided doorway corner-slide assist.
 * Prevents tunneling on fast dashes and gently glides players around clipped corners.
 */
export function stepLocalPositionWithCornerSlide(
  x: number,
  y: number,
  dx: number,
  dy: number,
  radius: number,
  canOccupy: (wx: number, wy: number) => boolean,
  options?: CornerSlideOptions,
): CornerSlideResult {
  const allowCornerSlide = options?.allowCornerSlide !== false;
  const flushToWall = Boolean(options?.flushToWall);
  const dist = Math.hypot(dx, dy);
  const steps =
    dist > MAX_CORNER_SUBSTEP
      ? Math.min(MAX_CORNER_SUBSTEPS, Math.ceil(dist / MAX_CORNER_SUBSTEP))
      : 1;
  const sdx = dx / steps;
  const sdy = dy / steps;

  let curX = x;
  let curY = y;
  let movedOrSlidX = false;
  let movedOrSlidY = false;
  let cornerSlid = false;
  let hitWallX = false;
  let hitWallY = false;

  for (let i = 0; i < steps; i++) {
    if (sdx !== 0 && !hitWallX) {
      const tryX = curX + sdx;
      if (canOccupy(tryX, curY)) {
        curX = tryX;
        movedOrSlidX = true;
      } else if (allowCornerSlide && Math.abs(sdy) <= Math.abs(sdx) * 0.4) {
        let stepSlidX = false;
        for (let p = 0; p < CORNER_SLIDE_PROBES.length; p++) {
          const probe = CORNER_SLIDE_PROBES[p];
          const posClear = canOccupy(tryX, curY + probe);
          const negClear = canOccupy(tryX, curY - probe);
          if (posClear !== negClear) {
            const sign = posClear ? 1 : -1;
            const slide = Math.min(Math.abs(sdx) * 0.85, probe);
            if (canOccupy(curX, curY + sign * slide)) {
              curY += sign * slide;
              cornerSlid = true;
              stepSlidX = true;
              movedOrSlidX = true;
              if (canOccupy(curX + sdx, curY)) {
                curX += sdx;
              }
            }
            break;
          }
        }
        if (!stepSlidX) {
          if (flushToWall) {
            const flushX = computeLocalFlushPos(curX, tryX, sdx, radius);
            if (flushX !== null && canOccupy(flushX, curY)) {
              curX = flushX;
            }
          }
          hitWallX = true;
        }
      } else {
        if (flushToWall) {
          const flushX = computeLocalFlushPos(curX, tryX, sdx, radius);
          if (flushX !== null && canOccupy(flushX, curY)) {
            curX = flushX;
          }
        }
        hitWallX = true;
      }
    }

    if (sdy !== 0 && !hitWallY) {
      const tryY = curY + sdy;
      if (canOccupy(curX, tryY)) {
        curY = tryY;
        movedOrSlidY = true;
      } else if (allowCornerSlide && Math.abs(sdx) <= Math.abs(sdy) * 0.4) {
        let stepSlidY = false;
        for (let p = 0; p < CORNER_SLIDE_PROBES.length; p++) {
          const probe = CORNER_SLIDE_PROBES[p];
          const posClear = canOccupy(curX + probe, tryY);
          const negClear = canOccupy(curX - probe, tryY);
          if (posClear !== negClear) {
            const sign = posClear ? 1 : -1;
            const slide = Math.min(Math.abs(sdy) * 0.85, probe);
            if (canOccupy(curX + sign * slide, curY)) {
              curX += sign * slide;
              cornerSlid = true;
              stepSlidY = true;
              movedOrSlidY = true;
              if (canOccupy(curX, curY + sdy)) {
                curY += sdy;
              }
            }
            break;
          }
        }
        if (!stepSlidY) {
          if (flushToWall) {
            const flushY = computeLocalFlushPos(curY, tryY, sdy, radius);
            if (flushY !== null && canOccupy(curX, flushY)) {
              curY = flushY;
            }
          }
          hitWallY = true;
        }
      } else {
        if (flushToWall) {
          const flushY = computeLocalFlushPos(curY, tryY, sdy, radius);
          if (flushY !== null && canOccupy(curX, flushY)) {
            curY = flushY;
          }
        }
        hitWallY = true;
      }
    }
  }

  return {
    x: curX,
    y: curY,
    blockedX: dx !== 0 && !movedOrSlidX,
    blockedY: dy !== 0 && !movedOrSlidY,
    cornerSlid,
  };
}

export function createCharacterRigAnimState(initialYaw = 0): CharacterRigAnimState {
  const yaw = wrapAngleRad(initialYaw);
  return {
    yaw,
    smoothSpeed: 0,
    strideBlend: 0,
    walkPhase: 0,
    prevWalkSin: 0,
    bodyY: 0,
    bodyPitchX: 0,
    bodyRollZ: 0,
    torsoTwistY: 0,
    headYawY: 0,
    headPitchX: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftLegLiftY: 0,
    rightLegLiftY: 0,
    leftArmRotX: 0,
    leftArmRotZ: 0,
    rightArmRotX: 0,
    rightArmRotZ: 0,
    cloakPitchX: 0.12,
    cloakRollZ: 0,
    cloakTipPitchX: 0.06,
    cloakTipRollZ: 0,
    heldItemPitchX: 0,
    heldItemRollZ: 0,
    dashFovKick: 0,
    prevVx: 0,
    prevVy: 0,
    smoothAccelX: 0,
    smoothAccelY: 0,
    dashBlend: 0,
    blockBlend: 0,
    stopSquash: 0,
    prevDashing: false,
  };
}

export function createCharacterRigAnimOutput(): CharacterRigAnimOutput {
  return {
    yaw: 0,
    smoothSpeed: 0,
    strideBlend: 0,
    walkPhase: 0,
    bodyY: 0,
    bodyPitchX: 0,
    bodyRollZ: 0,
    torsoTwistY: 0,
    headYawY: 0,
    headPitchX: 0,
    scaleX: 1,
    scaleY: 1,
    scaleZ: 1,
    leftLegRotX: 0,
    rightLegRotX: 0,
    leftLegLiftY: 0,
    rightLegLiftY: 0,
    leftArmRotX: 0,
    leftArmRotZ: 0,
    rightArmRotX: 0,
    rightArmRotZ: 0,
    cloakPitchX: 0.12,
    cloakRollZ: 0,
    cloakTipPitchX: 0.06,
    cloakTipRollZ: 0,
    heldItemPitchX: 0,
    heldItemRollZ: 0,
    dashFovKick: 0,
    dashBlend: 0,
    blockBlend: 0,
    footstepPlanted: false,
    footSide: 1,
    shadowScale: 1,
  };
}

/**
 * Computes continuous, framerate-independent procedural character animation:
 * hip-pivoted gait, stride settling, turn/strafe banking, torso counter-twist,
 * elastic dash squash/stretch, head turn lead, shield blend, swing & held-item arc,
 * 2-segment delayed cape flow, and dash FOV kick. Pass `out` for zero per-frame allocations.
 */
export function stepCharacterRigAnim(
  state: CharacterRigAnimState,
  input: CharacterRigAnimInput,
  dt: number,
  out?: CharacterRigAnimOutput,
): CharacterRigAnimOutput {
  const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const rawSpeed = Math.hypot(input.vx, input.vy);
  const prevSpeed = Math.hypot(state.prevVx, state.prevVy);
  const motionScale = input.reducedMotion ? 0.35 : 1;

  if (safeDt > 1e-6) {
    const instAx = clamp((input.vx - state.prevVx) / safeDt, -45, 45);
    const instAy = clamp((input.vy - state.prevVy) / safeDt, -45, 45);
    state.smoothAccelX = dampScalar(state.smoothAccelX, instAx, 12, safeDt);
    state.smoothAccelY = dampScalar(state.smoothAccelY, instAy, 12, safeDt);
  }
  state.prevVx = input.vx;
  state.prevVy = input.vy;

  state.smoothSpeed = dampScalar(state.smoothSpeed, rawSpeed, 16, safeDt);
  const targetStride = Math.min(1, state.smoothSpeed / 4.2);
  state.strideBlend = dampScalar(state.strideBlend, targetStride, 14, safeDt);

  // Inlined shortest-arc yaw damping (zero per-frame object allocation)
  const facingMag = Math.hypot(input.facingX, input.facingY);
  const targetYaw =
    facingMag > 0.001 ? Math.atan2(input.facingX, input.facingY) : state.yaw;
  const rawYawDiff = wrapAngleRad(targetYaw - state.yaw);
  const yawAlpha = safeDt > 0 ? 1 - Math.exp(-20 * safeDt) : 0;
  const yawStep = rawYawDiff * yawAlpha;
  state.yaw = wrapAngleRad(state.yaw + yawStep);
  const yawDelta = wrapAngleRad(targetYaw - state.yaw);
  const yawAngularVel = safeDt > 1e-6 ? yawStep / safeDt : 0;

  // Dash blend + subtle landing/braking cushion squash
  if (state.prevDashing && !input.dashing) {
    state.stopSquash = 1;
  } else if (!input.dashing && prevSpeed > 4.4 && rawSpeed < 0.85) {
    state.stopSquash = Math.max(state.stopSquash, 0.42);
  }
  state.prevDashing = input.dashing;
  state.stopSquash *= Math.exp(-11 * safeDt);
  if (state.stopSquash < 0.001) state.stopSquash = 0;

  state.dashBlend = dampScalar(state.dashBlend, input.dashing ? 1 : 0, 22, safeDt);
  state.blockBlend = dampScalar(state.blockBlend, input.blocking ? 1 : 0, 20, safeDt);
  if (input.reducedMotion) {
    state.dashFovKick = 0;
  } else {
    state.dashFovKick = dampScalar(
      state.dashFovKick,
      input.dashing ? 1 : 0,
      input.dashing ? 18 : 8,
      safeDt,
    );
  }

  // Continuous walk phase advancement & gentle neutral rest settling
  if (state.smoothSpeed > 0.06) {
    state.walkPhase += state.smoothSpeed * safeDt * 2.65;
  } else {
    const restPhase = Math.round(state.walkPhase / Math.PI) * Math.PI;
    state.walkPhase = dampScalar(state.walkPhase, restPhase, 10, safeDt);
  }

  const walkSin = Math.sin(state.walkPhase);
  const walkCos = Math.cos(state.walkPhase);
  let footstepPlanted = false;
  let footSide: -1 | 1 = 1;
  if (
    state.strideBlend > 0.25 &&
    ((state.prevWalkSin < 0 && walkSin >= 0) || (state.prevWalkSin > 0 && walkSin <= 0))
  ) {
    footstepPlanted = true;
    footSide = walkSin >= 0 ? 1 : -1;
  }
  state.prevWalkSin = walkSin;

  // Hip-pivoted legs + subtle vertical foot lift during forward swing
  const swing = walkSin * 0.62 * state.strideBlend;
  state.leftLegRotX = dampScalar(state.leftLegRotX, swing, 24, safeDt);
  state.rightLegRotX = dampScalar(state.rightLegRotX, -swing, 24, safeDt);
  state.leftLegLiftY = dampScalar(
    state.leftLegLiftY,
    Math.max(0, walkSin) * 0.055 * state.strideBlend,
    22,
    safeDt,
  );
  state.rightLegLiftY = dampScalar(
    state.rightLegLiftY,
    Math.max(0, -walkSin) * 0.055 * state.strideBlend,
    22,
    safeDt,
  );

  // Blended walk bob + idle breathing + dash hover
  const walkBob = Math.abs(walkSin) * 0.072 * state.strideBlend;
  const idleBob = Math.sin(input.elapsedSec * 2.5) * 0.016 * (1 - state.strideBlend);
  const targetBodyY = walkBob + idleBob + state.dashBlend * 0.065;
  state.bodyY = dampScalar(state.bodyY, targetBodyY, 18, safeDt);

  // Forward velocity lean + accel kick, lateral strafe + turn bank, torso counter-twist, head lead
  const sinYaw = Math.sin(state.yaw);
  const cosYaw = Math.cos(state.yaw);
  const forwardSpeed = input.vx * sinYaw + input.vy * cosYaw;
  const lateralSpeed = input.vx * cosYaw - input.vy * sinYaw;
  const forwardAccel = state.smoothAccelX * sinYaw + state.smoothAccelY * cosYaw;
  const forwardLean =
    (clamp(forwardSpeed / 5.4, -0.4, 1.3) * 0.14 +
      clamp(forwardAccel / 38, -0.06, 0.08) +
      state.dashBlend * 0.18) *
    motionScale;
  state.bodyPitchX = dampScalar(state.bodyPitchX, forwardLean, 16, safeDt);

  const rollTarget =
    (clamp(-yawAngularVel * 0.028, -0.14, 0.14) +
      clamp(-lateralSpeed / 5.4, -1, 1) * 0.065 * state.strideBlend +
      walkCos * 0.042 * state.strideBlend) *
    motionScale;
  state.bodyRollZ = dampScalar(state.bodyRollZ, rollTarget, 18, safeDt);

  const p = clamp(input.swingProgress, 0, 1);
  const torsoTwistTarget =
    clamp(
      -walkSin * 0.1 * state.strideBlend + (input.swinging ? (p - 0.35) * 0.42 : 0),
      -0.36,
      0.36,
    ) * motionScale;
  state.torsoTwistY = dampScalar(state.torsoTwistY, torsoTwistTarget, 22, safeDt);

  const headYawTarget = clamp(yawDelta * 0.38, -0.32, 0.32) * motionScale;
  const headPitchTarget =
    -forwardLean * 0.45 +
    Math.sin(input.elapsedSec * 2.5 + 0.6) * 0.025 * (1 - state.strideBlend) * motionScale;
  state.headYawY = dampScalar(state.headYawY, headYawTarget, 20, safeDt);
  state.headPitchX = dampScalar(state.headPitchX, headPitchTarget, 18, safeDt);

  // Volume-preserving elastic squash & stretch (stride bounce, idle breath, dash stretch, landing squash)
  const stepBounce = Math.abs(walkSin) * 0.028 * state.strideBlend;
  const idleBreath = Math.sin(input.elapsedSec * 2.5) * 0.014 * (1 - state.strideBlend);
  const targetScaleY =
    1 + (stepBounce + idleBreath - 0.09 * state.dashBlend - 0.1 * state.stopSquash) * motionScale;
  const targetScaleX =
    1 +
    (-stepBounce * 0.5 - idleBreath * 0.5 - 0.05 * state.dashBlend + 0.085 * state.stopSquash) *
      motionScale;
  const targetScaleZ =
    1 +
    (-stepBounce * 0.5 - idleBreath * 0.5 + 0.14 * state.dashBlend + 0.085 * state.stopSquash) *
      motionScale;
  state.scaleX = dampScalar(state.scaleX, targetScaleX, 18, safeDt);
  state.scaleY = dampScalar(state.scaleY, targetScaleY, 18, safeDt);
  state.scaleZ = dampScalar(state.scaleZ, targetScaleZ, 18, safeDt);

  // Smooth left arm (walk counter-swing <-> shield guard pose)
  const leftArmWalkX = -swing * 0.58;
  const leftArmTargetX = leftArmWalkX * (1 - state.blockBlend) + -0.95 * state.blockBlend;
  const leftArmTargetZ = 0.06 * state.strideBlend * (1 - state.blockBlend) + 0.25 * state.blockBlend;
  state.leftArmRotX = dampScalar(state.leftArmRotX, leftArmTargetX, 22, safeDt);
  state.leftArmRotZ = dampScalar(state.leftArmRotZ, leftArmTargetZ, 22, safeDt);

  // Smooth right arm (fluid 3-phase anticipation -> strike -> follow-through arc)
  if (input.swinging) {
    const arc =
      p < 0.22
        ? -0.82 * (p / 0.22)
        : Math.sin(((p - 0.22) / 0.78) * Math.PI) * 1.62 - 0.44;
    state.rightArmRotX = dampScalar(state.rightArmRotX, -arc, 36, safeDt);
    state.rightArmRotZ = dampScalar(
      state.rightArmRotZ,
      -0.18 * Math.sin(p * Math.PI),
      20,
      safeDt,
    );
    const heldPitchTarget =
      (p < 0.25
        ? -0.38 * (p / 0.25)
        : Math.sin(((p - 0.25) / 0.75) * Math.PI) * 0.58 - 0.15) * motionScale;
    const heldRollTarget = -0.22 * Math.sin(p * Math.PI) * motionScale;
    state.heldItemPitchX = dampScalar(state.heldItemPitchX, heldPitchTarget, 24, safeDt);
    state.heldItemRollZ = dampScalar(state.heldItemRollZ, heldRollTarget, 24, safeDt);
  } else {
    state.rightArmRotX = dampScalar(state.rightArmRotX, swing * 0.44, 18, safeDt);
    state.rightArmRotZ = dampScalar(state.rightArmRotZ, -0.05 * state.strideBlend, 20, safeDt);
    const carrySway =
      (walkCos * 0.07 * state.strideBlend +
        Math.sin(input.elapsedSec * 2.2) * 0.025 * (1 - state.strideBlend)) *
      motionScale;
    state.heldItemPitchX = dampScalar(state.heldItemPitchX, carrySway, 24, safeDt);
    state.heldItemRollZ = dampScalar(state.heldItemRollZ, 0, 24, safeDt);
  }

  // 2-segment shoulder-pivoted cloak flow (delayed tip wave for authentic cloth lag)
  const cloakPitchTarget =
    0.12 +
    state.strideBlend * 0.4 +
    state.dashBlend * 0.34 +
    Math.sin(state.walkPhase * 2) * 0.085 * state.strideBlend * motionScale +
    Math.sin(input.elapsedSec * 2.1) * 0.04 * (1 - state.strideBlend) * motionScale;
  const cloakRollTarget = clamp(-yawAngularVel * 0.055, -0.24, 0.24) * motionScale;
  state.cloakPitchX = dampScalar(state.cloakPitchX, cloakPitchTarget, 16, safeDt);
  state.cloakRollZ = dampScalar(state.cloakRollZ, cloakRollTarget, 16, safeDt);

  const cloakTipPitchTarget =
    0.04 +
    state.strideBlend * 0.24 +
    state.dashBlend * 0.28 +
    Math.sin(state.walkPhase * 2 - 0.85) * 0.12 * state.strideBlend * motionScale +
    Math.sin(input.elapsedSec * 2.1 - 0.7) * 0.05 * (1 - state.strideBlend) * motionScale +
    (state.cloakPitchX - 0.12) * 0.25;
  const cloakTipRollTarget = clamp(state.cloakRollZ * 0.65 - yawAngularVel * 0.035, -0.32, 0.32) * motionScale;
  state.cloakTipPitchX = dampScalar(state.cloakTipPitchX, cloakTipPitchTarget, 10, safeDt);
  state.cloakTipRollZ = dampScalar(state.cloakTipRollZ, cloakTipRollTarget, 10, safeDt);

  const shadowScale = clamp(1.04 - state.bodyY * 1.15 - state.dashBlend * 0.08, 0.72, 1.12);

  const res = out ?? createCharacterRigAnimOutput();
  res.yaw = state.yaw;
  res.smoothSpeed = state.smoothSpeed;
  res.strideBlend = state.strideBlend;
  res.walkPhase = state.walkPhase;
  res.bodyY = state.bodyY;
  res.bodyPitchX = state.bodyPitchX;
  res.bodyRollZ = state.bodyRollZ;
  res.torsoTwistY = state.torsoTwistY;
  res.headYawY = state.headYawY;
  res.headPitchX = state.headPitchX;
  res.scaleX = state.scaleX;
  res.scaleY = state.scaleY;
  res.scaleZ = state.scaleZ;
  res.leftLegRotX = state.leftLegRotX;
  res.rightLegRotX = state.rightLegRotX;
  res.leftLegLiftY = state.leftLegLiftY;
  res.rightLegLiftY = state.rightLegLiftY;
  res.leftArmRotX = state.leftArmRotX;
  res.leftArmRotZ = state.leftArmRotZ;
  res.rightArmRotX = state.rightArmRotX;
  res.rightArmRotZ = state.rightArmRotZ;
  res.cloakPitchX = state.cloakPitchX;
  res.cloakRollZ = state.cloakRollZ;
  res.cloakTipPitchX = state.cloakTipPitchX;
  res.cloakTipRollZ = state.cloakTipRollZ;
  res.heldItemPitchX = state.heldItemPitchX;
  res.heldItemRollZ = state.heldItemRollZ;
  res.dashFovKick = state.dashFovKick;
  res.dashBlend = state.dashBlend;
  res.blockBlend = state.blockBlend;
  res.footstepPlanted = footstepPlanted;
  res.footSide = footSide;
  res.shadowScale = shadowScale;
  return res;
}

export function createSmoothCameraState(x: number, z: number): SmoothCameraState {
  return { x, z, vx: 0, vz: 0, lookAheadX: 0, lookAheadZ: 0 };
}

/**
 * Exact analytical critically damped camera spring with subtle velocity look-ahead.
 * C1-continuous with zero overshoot; snaps cleanly on large teleports (> 8 tiles).
 * Inlined for zero per-frame allocations.
 */
export function stepSmoothCamera(
  state: SmoothCameraState,
  targetX: number,
  targetZ: number,
  vx: number,
  vy: number,
  dt: number,
  reducedMotion: boolean,
): SmoothCameraState {
  const safeDt = Math.max(0, Number.isFinite(dt) ? dt : 0);
  const distSq = (targetX - state.x) * (targetX - state.x) + (targetZ - state.z) * (targetZ - state.z);
  if (distSq > 64) {
    state.x = targetX;
    state.z = targetZ;
    state.vx = 0;
    state.vz = 0;
    state.lookAheadX = 0;
    state.lookAheadZ = 0;
    return state;
  }

  let rawLookX = reducedMotion ? 0 : vx * 0.065;
  let rawLookZ = reducedMotion ? 0 : vy * 0.065;
  const lookLen = Math.hypot(rawLookX, rawLookZ);
  if (lookLen > 0.38) {
    const scale = 0.38 / lookLen;
    rawLookX *= scale;
    rawLookZ *= scale;
  }

  state.lookAheadX = dampScalar(state.lookAheadX, rawLookX, 7.5, safeDt);
  state.lookAheadZ = dampScalar(state.lookAheadZ, rawLookZ, 7.5, safeDt);

  if (safeDt === 0) return state;

  const omega = 13.5;
  const exp = Math.exp(-omega * safeDt);

  const tx = targetX + state.lookAheadX;
  const deltaX = state.x - tx;
  const tempX = (state.vx + omega * deltaX) * safeDt;
  state.x = tx + (deltaX + tempX) * exp;
  state.vx = (state.vx - omega * tempX) * exp;

  const tz = targetZ + state.lookAheadZ;
  const deltaZ = state.z - tz;
  const tempZ = (state.vz + omega * deltaZ) * safeDt;
  state.z = tz + (deltaZ + tempZ) * exp;
  state.vz = (state.vz - omega * tempZ) * exp;

  return state;
}

/**
 * Deterministic layered harmonic camera shake that replaces frame-by-frame random jitter
 * for smooth high-refresh-rate impacts. Zeroed cleanly under `reducedMotion`.
 */
export function sampleSmoothCameraShake(
  trauma: number,
  elapsedSec: number,
  reducedMotion: boolean,
  out?: { x: number; z: number },
): { x: number; z: number } {
  const target = out ?? { x: 0, z: 0 };
  if (reducedMotion || trauma <= 0.005 || !Number.isFinite(trauma)) {
    target.x = 0;
    target.z = 0;
    return target;
  }
  const clamped = trauma > 1 ? 1 : trauma;
  const mag = clamped * clamped * 0.24;
  target.x = (Math.sin(elapsedSec * 47.0) * 0.62 + Math.sin(elapsedSec * 83.0 + 1.3) * 0.38) * mag;
  target.z = (Math.cos(elapsedSec * 53.0 + 0.7) * 0.62 + Math.sin(elapsedSec * 79.0 + 2.4) * 0.38) * mag;
  return target;
}
