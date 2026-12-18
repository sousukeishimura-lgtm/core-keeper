export interface DashConfig {
  durationSec: number;
  speedMultiplier: number;
  invulnSec: number;
  cooldownSec: number;
  runningXpGain: number;
}

export interface DashState {
  activeTimer: number;
  cooldownTimer: number;
  dirX: number;
  dirY: number;
  afterimageAccum: number;
}

export interface DashStepResult {
  isDashing: boolean;
  vx: number;
  vy: number;
  emitAfterimage: boolean;
}

export function createInitialDashState(): DashState {
  return {
    activeTimer: 0,
    cooldownTimer: 0,
    dirX: 0,
    dirY: 1,
    afterimageAccum: 0,
  };
}

/**
 * Attempts to trigger a dodge dash in the current movement direction,
 * falling back to the player's facing direction when stationary.
 * Returns true if the dash started, false if on cooldown or already dashing.
 */
export function tryTriggerDash(
  state: DashState,
  moveX: number,
  moveY: number,
  facingX: number,
  facingY: number,
  config: DashConfig,
): boolean {
  if (state.cooldownTimer > 0 || state.activeTimer > 0) {
    return false;
  }

  let dx = moveX;
  let dy = moveY;
  let len = Math.hypot(dx, dy);

  if (len <= 0.05) {
    dx = facingX;
    dy = facingY;
    len = Math.hypot(dx, dy);
  }

  if (len <= 0.0001) {
    dx = 0;
    dy = 1;
    len = 1;
  }

  state.dirX = dx / len;
  state.dirY = dy / len;
  state.activeTimer = Math.max(0.01, config.durationSec);
  state.cooldownTimer = Math.max(config.durationSec, config.cooldownSec);
  state.afterimageAccum = 0;
  return true;
}

/**
 * Advances dash timers by `dt` seconds and outputs override velocity while dashing.
 */
export function stepDash(
  state: DashState,
  dt: number,
  baseSpeed: number,
  config: DashConfig,
): DashStepResult {
  const safeDt = Math.max(0, dt);
  if (state.cooldownTimer > 0) {
    state.cooldownTimer = Math.max(0, state.cooldownTimer - safeDt);
  }

  if (state.activeTimer > 0) {
    state.activeTimer = Math.max(0, state.activeTimer - safeDt);
    state.afterimageAccum += safeDt;
    let emitAfterimage = false;
    if (state.afterimageAccum >= 0.032) {
      state.afterimageAccum -= 0.032;
      emitAfterimage = true;
    }
    const dashSpeed = Math.max(0, baseSpeed) * config.speedMultiplier;
    return {
      isDashing: true,
      vx: state.dirX * dashSpeed,
      vy: state.dirY * dashSpeed,
      emitAfterimage,
    };
  }

  return {
    isDashing: false,
    vx: 0,
    vy: 0,
    emitAfterimage: false,
  };
}

/**
 * Returns 0 when ready, or 0..1 fraction of remaining cooldown.
 */
export function getDashCooldownRatio(state: DashState, config: DashConfig): number {
  if (state.cooldownTimer <= 0 || config.cooldownSec <= 0) {
    return 0;
  }
  return Math.min(1, Math.max(0, state.cooldownTimer / config.cooldownSec));
}
