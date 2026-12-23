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
  state?: string;
}

export interface SmartTargetInput {
  playerX: number;
  playerY: number;
  facingX: number;
  facingY: number;
  aimRange: number;
  miningReach: number;
  preferCombat: boolean;
  enemies: ReadonlyArray<SmartTargetCandidateEnemy>;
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
  for (let i = 0; i < input.enemies.length; i++) {
    const e = input.enemies[i];
    if (e.state === 'dying') continue;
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

  // 2. Smart mining: scan 360° within miningReach and ALWAYS snap to the CLOSEST mineable block
  // (tiny facing alignment tie-breaker only breaks near-ties between equidistant blocks)
  const ptx = Math.floor(input.playerX);
  const pty = Math.floor(input.playerY);
  const scanR = Math.ceil(input.miningReach);
  let bestWall: { tx: number; ty: number; dist: number; score: number } | null = null;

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
      // Primary: exact Euclidean distance to block center. Tie-breaker: ±0.04 max for facing alignment.
      const score = dist - dot * 0.04;
      if (!bestWall || score < bestWall.score) {
        bestWall = { tx, ty, dist, score };
      }
    }
  }

  if (bestWall) {
    return {
      kind: 'wall',
      wx: bestWall.tx + 0.5,
      wz: bestWall.ty + 0.5,
      tx: bestWall.tx,
      ty: bestWall.ty,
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
  nearbyInteractKind?: 'core' | 'chest' | 'cooking' | 'station' | 'lever' | 'arm' | 'trough' | null;
}): MobileContextAction {
  const primaryLabel =
    params.heldCategory === 'bomb'
      ? '爆破'
      : params.heldCategory === 'weapon'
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
  if (params.nearbyInteractKind === 'trough') {
    return { primaryLabel, secondaryLabel: '牧場', secondaryAccent: 'interact' };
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

export type MobilePlaceKind =
  | 'bridge'
  | 'block'
  | 'light'
  | 'walkable_overlay'
  | 'blocking_object'
  | 'bomb';

export interface MobilePlacementTargetInput {
  playerX: number;
  playerY: number;
  facingX: number;
  facingY: number;
  moveX: number;
  moveY: number;
  aimActive: boolean;
  aimX: number;
  aimY: number;
  mode: 'tap' | 'hold';
  placeKind: MobilePlaceKind;
  isTileValid: (tx: number, ty: number) => boolean;
  isTileChasmOrWater: (tx: number, ty: number) => boolean;
  isPlayerOnTile: (tx: number, ty: number) => boolean;
}

export interface MobilePlacementTargetResult {
  tx: number;
  ty: number;
  valid: boolean;
}

/**
 * Resolves the smoothest tile to place an item on mobile — especially while running:
 * - Explicit drag-aim on the Place button places strictly in the aimed direction.
 * - Bridges (and blocks over chasm/water) look ahead along the run vector so players
 *   can sprint continuously across water/chasms without bumping edges.
 * - Solid walls during continuous hold while running trail behind the player so the
 *   player never gets blocked by their own wall.
 * - Walkable overlays (torches, wires, belts) lay smoothly along the running path.
 */
export function resolveMobilePlacementTarget(
  input: MobilePlacementTargetInput,
): MobilePlacementTargetResult {
  const fLen = Math.hypot(input.facingX, input.facingY);
  const fx = fLen > 0.01 ? input.facingX / fLen : 0;
  const fy = fLen > 0.01 ? input.facingY / fLen : 1;

  const mLen = Math.hypot(input.moveX, input.moveY);
  const isMoving = mLen > 0.2;
  const mx = isMoving ? input.moveX / mLen : fx;
  const my = isMoving ? input.moveY / mLen : fy;

  const aLen = Math.hypot(input.aimX, input.aimY);
  const hasAim = input.aimActive && aLen > 0.1;
  const ax = hasAim ? input.aimX / aLen : fx;
  const ay = hasAim ? input.aimY / aLen : fy;

  const tryPoint = (wx: number, wy: number): MobilePlacementTargetResult | null => {
    const tx = Math.floor(wx);
    const ty = Math.floor(wy);
    if (input.isTileValid(tx, ty)) {
      return { tx, ty, valid: true };
    }
    return null;
  };

  // 1. Explicit drag-to-aim on the Place button
  if (hasAim) {
    const primary = tryPoint(input.playerX + ax * 1.25, input.playerY + ay * 1.25);
    if (primary) return primary;
    const extended = tryPoint(input.playerX + ax * 1.85, input.playerY + ay * 1.85);
    if (extended) return extended;
    return {
      tx: Math.floor(input.playerX + ax * 1.25),
      ty: Math.floor(input.playerY + ay * 1.25),
      valid: false,
    };
  }

  // 2. Bridges & Chasm/Water ground filling: look ahead along movement/facing vector
  if (input.placeKind === 'bridge' || input.placeKind === 'block') {
    const lookDistances = [0.95, 1.4, 1.85];
    for (const d of lookDistances) {
      const tx = Math.floor(input.playerX + mx * d);
      const ty = Math.floor(input.playerY + my * d);
      if (input.isTileChasmOrWater(tx, ty) && input.isTileValid(tx, ty)) {
        return { tx, ty, valid: true };
      }
    }
    if (input.placeKind === 'bridge') {
      // Scan nearby chasm/water tiles within reach, strongly favoring movement direction
      const ptx = Math.floor(input.playerX);
      const pty = Math.floor(input.playerY);
      let best: { tx: number; ty: number; score: number } | null = null;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          const tx = ptx + dx;
          const ty = pty + dy;
          const dist = Math.hypot(tx + 0.5 - input.playerX, ty + 0.5 - input.playerY);
          if (dist > 2.35) continue;
          if (!input.isTileChasmOrWater(tx, ty) || !input.isTileValid(tx, ty)) continue;
          const dot = ((tx + 0.5 - input.playerX) * mx + (ty + 0.5 - input.playerY) * my) / Math.max(0.01, dist);
          if (dot < -0.15) continue;
          const score = dist - dot * 1.1;
          if (!best || score < best.score) best = { tx, ty, score };
        }
      }
      if (best) return { tx: best.tx, ty: best.ty, valid: true };
      return {
        tx: Math.floor(input.playerX + mx * 1.15),
        ty: Math.floor(input.playerY + my * 1.15),
        valid: false,
      };
    }
  }

  // 3. Continuous Hold While Running: avoid self-blocking & lay smooth paths
  if (input.mode === 'hold' && isMoving) {
    if (input.placeKind === 'block') {
      // Trail solid walls cleanly behind the player's movement vector so running never stalls
      for (const d of [1.05, 1.45]) {
        const tx = Math.floor(input.playerX - mx * d);
        const ty = Math.floor(input.playerY - my * d);
        if (!input.isPlayerOnTile(tx, ty) && input.isTileValid(tx, ty)) {
          return { tx, ty, valid: true };
        }
      }
      return {
        tx: Math.floor(input.playerX - mx * 1.1),
        ty: Math.floor(input.playerY - my * 1.1),
        valid: false,
      };
    }

    if (input.placeKind === 'light' || input.placeKind === 'walkable_overlay') {
      // Place directly along the running path (current tile or just ahead)
      const ahead = tryPoint(input.playerX + mx * 0.75, input.playerY + my * 0.75);
      if (ahead) return ahead;
      const under = tryPoint(input.playerX, input.playerY);
      if (under) return under;
      const behind = tryPoint(input.playerX - mx * 0.85, input.playerY - my * 0.85);
      if (behind) return behind;
      return {
        tx: Math.floor(input.playerX + mx * 0.75),
        ty: Math.floor(input.playerY + my * 0.75),
        valid: false,
      };
    }
  }

  // 4. Default Tap / Standing Still: directly ahead of facing, then nearest open floor around player
  const frontTx = Math.floor(input.playerX + fx * 1.15);
  const frontTy = Math.floor(input.playerY + fy * 1.15);
  if (input.isTileValid(frontTx, frontTy)) {
    return { tx: frontTx, ty: frontTy, valid: true };
  }

  const ptx = Math.floor(input.playerX);
  const pty = Math.floor(input.playerY);
  const candidates = [
    { tx: ptx + 1, ty: pty },
    { tx: ptx - 1, ty: pty },
    { tx: ptx, ty: pty + 1 },
    { tx: ptx, ty: pty - 1 },
    { tx: ptx + 1, ty: pty + 1 },
    { tx: ptx - 1, ty: pty + 1 },
    { tx: ptx + 1, ty: pty - 1 },
    { tx: ptx - 1, ty: pty - 1 },
  ];
  let bestSpot: { tx: number; ty: number; score: number } | null = null;
  for (const cand of candidates) {
    if (!input.isTileValid(cand.tx, cand.ty)) continue;
    const dx = cand.tx + 0.5 - input.playerX;
    const dy = cand.ty + 0.5 - input.playerY;
    const d = Math.hypot(dx, dy);
    const dot = (dx * fx + dy * fy) / Math.max(0.01, d);
    const score = d - dot * 0.6;
    if (!bestSpot || score < bestSpot.score) {
      bestSpot = { tx: cand.tx, ty: cand.ty, score };
    }
  }
  if (bestSpot) {
    return { tx: bestSpot.tx, ty: bestSpot.ty, valid: true };
  }

  return { tx: frontTx, ty: frontTy, valid: false };
}

export interface HoldPlacementGateInput {
  placeKind: MobilePlaceKind;
  targetTx: number;
  targetTy: number;
  itemId: string;
  nowSec: number;
  lastPlaced: { tx: number; ty: number; timeSec: number; itemId: string } | null;
}

/**
 * Determines whether a continuous-hold placement tick should fire now:
 * - Bombs are tap-only (never auto-spam on hold).
 * - Torches/lights auto-space by >= 4.2 tiles during hold so running lights up caves evenly.
 * - Blocks/bridges/wires/belts fire smoothly on every new tile (0.08s debounce).
 * - Blocking stations/chests use a deliberate 0.28s cadence on new tiles.
 */
export function shouldAutoPlaceDuringHold(input: HoldPlacementGateInput): boolean {
  if (input.placeKind === 'bomb') return false;

  const last = input.lastPlaced;
  if (!last || last.itemId !== input.itemId) {
    return true;
  }

  if (last.tx === input.targetTx && last.ty === input.targetTy) {
    return false;
  }

  const elapsed = input.nowSec - last.timeSec;
  if (input.placeKind === 'light') {
    const tileDist = Math.hypot(input.targetTx - last.tx, input.targetTy - last.ty);
    return elapsed >= 0.14 && tileDist >= 4.2;
  }

  if (input.placeKind === 'blocking_object') {
    return elapsed >= 0.28;
  }

  // bridge, block, walkable_overlay (belts/wires/etc.)
  return elapsed >= 0.08;
}

/**
 * Cycles the mobile hotbar cleanly through occupied slots in `delta` (+1 / -1) direction
 * so players switching tools/placeables while running never waste taps on empty slots.
 */
export function cycleHotbarSlot(
  slots: ReadonlyArray<unknown | null>,
  currentIndex: number,
  delta: 1 | -1,
): number {
  const len = slots.length;
  if (len <= 0) return 0;
  const safeCur = ((currentIndex % len) + len) % len;

  let occupiedCount = 0;
  for (let i = 0; i < len; i++) {
    if (slots[i] !== null && slots[i] !== undefined) occupiedCount++;
  }

  // If 0 or 1 occupied slots, step sequentially so the button still responds predictably
  if (occupiedCount <= 1) {
    return (safeCur + delta + len) % len;
  }

  for (let step = 1; step <= len; step++) {
    const idx = (safeCur + delta * step + len * 2) % len;
    if (slots[idx] !== null && slots[idx] !== undefined) {
      return idx;
    }
  }
  return safeCur;
}

/**
 * Maps a touch clientX inside the horizontal hotbar strip to a clamped slot index (0..slotCount-1)
 * for zero-latency tap and smooth horizontal slide-to-scrub selection while running.
 */
export function computeHotbarIndexFromClientX(
  clientX: number,
  barLeft: number,
  barWidth: number,
  slotCount = 10,
): number {
  if (slotCount <= 1 || barWidth <= 0) return 0;
  const ratio = (clientX - barLeft) / barWidth;
  const raw = Math.floor(ratio * slotCount);
  return Math.max(0, Math.min(slotCount - 1, raw));
}

