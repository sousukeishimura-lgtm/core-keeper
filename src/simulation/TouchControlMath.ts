export interface StickVectorResult {
  x: number; // -1..1 (analog magnitude included)
  y: number; // -1..1 (analog magnitude included)
  dirX: number; // unit direction X (0 if inactive)
  dirY: number; // unit direction Y (0 if inactive)
  magnitude: number; // 0..1 rescaled past deadzone
  active: boolean;
  clampedDx: number; // visual knob offset X in px
  clampedDy: number; // visual knob offset Y in px
}

/**
 * Computes a smooth analog virtual joystick vector with circular clamping and
 * deadzone rescaling so subtle thumb tilts walk smoothly while full tilts run at 100%.
 */
export function computeVirtualStickVector(
  dx: number,
  dy: number,
  maxRadius: number,
  deadzone = 0.14,
): StickVectorResult {
  const safeRadius = Math.max(1, maxRadius);
  const dist = Math.hypot(dx, dy);

  if (dist < 1e-6) {
    return {
      x: 0,
      y: 0,
      dirX: 0,
      dirY: 0,
      magnitude: 0,
      active: false,
      clampedDx: 0,
      clampedDy: 0,
    };
  }

  const nx = dx / dist;
  const ny = dy / dist;
  const clampedDist = Math.min(dist, safeRadius);
  const clampedDx = nx * clampedDist;
  const clampedDy = ny * clampedDist;

  const norm = Math.min(1, dist / safeRadius);
  if (norm <= deadzone) {
    return {
      x: 0,
      y: 0,
      dirX: 0,
      dirY: 0,
      magnitude: 0,
      active: false,
      clampedDx,
      clampedDy,
    };
  }

  const rescaled = (norm - deadzone) / Math.max(0.01, 1 - deadzone);
  const magnitude = Math.max(0, Math.min(1, rescaled));
  return {
    x: nx * magnitude,
    y: ny * magnitude,
    dirX: nx,
    dirY: ny,
    magnitude,
    active: true,
    clampedDx,
    clampedDy,
  };
}

export interface SmartTargetCandidateEnemy {
  x: number;
  y: number;
  radius: number;
}

export interface SmartTargetInput {
  playerX: number;
  playerY: number;
  facingX: number;
  facingY: number;
  aimRange: number;
  miningReach: number;
  preferCombat: boolean;
  enemies: SmartTargetCandidateEnemy[];
  isMineableWallAt: (tx: number, ty: number) => boolean;
}

export interface SmartTargetResult {
  kind: 'enemy' | 'wall' | 'facing';
  wx: number;
  wz: number;
  tx: number;
  ty: number;
}

/**
 * Computes immediate tap-and-hold + continuous drag movement vector relative to
 * the left movement pad's anchor center (supports middle-left & bottom-left taps).
 */
export function computeTapHoldMoveVector(
  pointerX: number,
  pointerY: number,
  centerX: number,
  centerY: number,
  maxRadius: number,
  deadzone = 0.12,
): StickVectorResult {
  return computeVirtualStickVector(pointerX - centerX, pointerY - centerY, maxRadius, deadzone);
}

/**
 * Mobile auto-aim / smart-mining assistant:
 * 1. When holding a weapon (or an enemy is right next to the player), locks onto the nearest enemy.
 * 2. For mining, strictly snaps to the CLOSEST mineable wall in the player's facing direction
 *    (narrow forward cone first, then wider forward hemisphere) so the nearest block ahead is always mined first.
 * 3. Falls back cleanly to the tile directly ahead of the player's facing direction.
 */
export function selectSmartMobileTarget(input: SmartTargetInput): SmartTargetResult {
  const fLen = Math.hypot(input.facingX, input.facingY);
  const fx = fLen > 0.01 ? input.facingX / fLen : 0;
  const fy = fLen > 0.01 ? input.facingY / fLen : 1;

  // 1. Enemy auto-aim within range (only intercept mining if enemy is immediately adjacent)
  let bestEnemy: SmartTargetCandidateEnemy | null = null;
  let bestEnemyScore = Number.POSITIVE_INFINITY;
  for (const e of input.enemies) {
    const dx = e.x - input.playerX;
    const dy = e.y - input.playerY;
    const dist = Math.hypot(dx, dy);
    if (dist > input.aimRange + e.radius) continue;
    const dot = dist > 0.01 ? (dx * fx + dy * fy) / dist : 1;
    const score = dist * (1.18 - dot * 0.25);
    if (score < bestEnemyScore) {
      bestEnemyScore = score;
      bestEnemy = e;
    }
  }

  if (
    bestEnemy &&
    (input.preferCombat ||
      Math.hypot(bestEnemy.x - input.playerX, bestEnemy.y - input.playerY) <= 1.65)
  ) {
    return {
      kind: 'enemy',
      wx: bestEnemy.x,
      wz: bestEnemy.y,
      tx: Math.floor(bestEnemy.x),
      ty: Math.floor(bestEnemy.y),
    };
  }

  // 2. Smart mining: strictly pick the CLOSEST mineable wall along the facing direction
  const ptx = Math.floor(input.playerX);
  const pty = Math.floor(input.playerY);
  const scanR = Math.ceil(input.miningReach);
  let bestFrontWall: { tx: number; ty: number; dist: number; score: number } | null = null;
  let bestWideWall: { tx: number; ty: number; dist: number; score: number } | null = null;

  for (let dy = -scanR; dy <= scanR; dy++) {
    for (let dx = -scanR; dx <= scanR; dx++) {
      if (dx === 0 && dy === 0) continue;
      const tx = ptx + dx;
      const ty = pty + dy;
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const dist = Math.hypot(cx - input.playerX, cy - input.playerY);
      if (dist > input.miningReach) continue;
      if (!input.isMineableWallAt(tx, ty)) continue;

      const dot = ((cx - input.playerX) * fx + (cy - input.playerY) * fy) / Math.max(0.01, dist);
      if (dot < 0.1) continue;

      // Primary priority: closest distance; small alignment tie-breaker favors straight-ahead tiles
      const score = dist - dot * 0.22;
      if (dot >= 0.45) {
        if (!bestFrontWall || score < bestFrontWall.score) {
          bestFrontWall = { tx, ty, dist, score };
        }
      } else if (!bestWideWall || score < bestWideWall.score) {
        bestWideWall = { tx, ty, dist, score };
      }
    }
  }

  const chosenWall = bestFrontWall ?? bestWideWall;
  if (chosenWall) {
    return {
      kind: 'wall',
      wx: chosenWall.tx + 0.5,
      wz: chosenWall.ty + 0.5,
      tx: chosenWall.tx,
      ty: chosenWall.ty,
    };
  }

  // 3. Fallback to tile directly ahead of player
  const wx = input.playerX + fx * 1.15;
  const wz = input.playerY + fy * 1.15;
  return {
    kind: 'facing',
    wx,
    wz,
    tx: Math.floor(wx),
    ty: Math.floor(wz),
  };
}

export interface MobileContextAction {
  primaryLabel: string;
  secondaryLabel: string;
  secondaryAccent: 'interact' | 'place' | 'consume' | 'neutral';
}

export function resolveMobileContextAction(params: {
  heldCategory?: string;
  isRangedWeapon?: boolean;
  isConsumable?: boolean;
  isPlaceable?: boolean;
  nearbyInteractKind?: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | null;
}): MobileContextAction {
  const primaryLabel =
    params.heldCategory === 'weapon'
      ? params.isRangedWeapon
        ? '魔法'
        : '攻撃'
      : '採掘';

  if (params.nearbyInteractKind === 'core') {
    return { primaryLabel, secondaryLabel: '奉納', secondaryAccent: 'interact' };
  }
  if (params.nearbyInteractKind === 'chest') {
    return { primaryLabel, secondaryLabel: '開く', secondaryAccent: 'interact' };
  }
  if (params.nearbyInteractKind === 'cooking') {
    return { primaryLabel, secondaryLabel: '調理', secondaryAccent: 'interact' };
  }
  if (params.nearbyInteractKind === 'station') {
    return { primaryLabel, secondaryLabel: '製作', secondaryAccent: 'interact' };
  }
  if (params.nearbyInteractKind === 'lever') {
    return { primaryLabel, secondaryLabel: '切替', secondaryAccent: 'interact' };
  }
  if (params.nearbyInteractKind === 'arm') {
    return { primaryLabel, secondaryLabel: '設定', secondaryAccent: 'interact' };
  }
  if (params.isPlaceable) {
    return { primaryLabel, secondaryLabel: '設置', secondaryAccent: 'place' };
  }
  if (params.isConsumable) {
    return { primaryLabel, secondaryLabel: '食べる', secondaryAccent: 'consume' };
  }
  return { primaryLabel, secondaryLabel: '調べる', secondaryAccent: 'neutral' };
}

/**
 * Computes clamped pinch-to-zoom scale from two-finger touch distance delta.
 */
export function computePinchZoom(
  prevDist: number,
  nextDist: number,
  currentZoom: number,
  minZoom = 0.25,
  maxZoom = 12,
): number {
  if (prevDist <= 1 || nextDist <= 1) return currentZoom;
  const ratio = nextDist / prevDist;
  const next = currentZoom * ratio;
  return Math.max(minZoom, Math.min(maxZoom, Number(next.toFixed(3))));
}
