export interface EnemyAimCandidate {
  x: number;
  y: number;
  radius: number;
  state?: string;
}

export interface MiningCombatPriorityInput {
  playerX: number;
  playerY: number;
  aimX: number;
  aimY: number;
  isHoldingWeapon: boolean;
  isHoldingBomb: boolean;
  isHoldingMiningTool: boolean;
  hasMineableTargetInReach: boolean;
  targetTileX: number;
  targetTileY: number;
  enemies: ReadonlyArray<EnemyAimCandidate>;
  isTileBlockingSight: (tx: number, ty: number) => boolean;
}

export interface DirectionalMiningInput {
  playerX: number;
  playerY: number;
  dirX: number;
  dirY: number;
  miningReach: number;
  isMineableWallAt: (tx: number, ty: number) => boolean;
}

export interface DirectionalMiningTarget {
  tx: number;
  ty: number;
  wx: number;
  wz: number;
}

/**
 * Checks whether a straight segment between two world coordinates has clear
 * line-of-sight without intersecting an intermediate solid wall tile.
 */
export function hasClearLineOfSight(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  isTileBlockingSight: (tx: number, ty: number) => boolean,
): boolean {
  const dx = toX - fromX;
  const dy = toY - fromY;
  const dist = Math.hypot(dx, dy);
  if (dist <= 0.35) return true;

  const startTx = Math.floor(fromX);
  const startTy = Math.floor(fromY);
  const endTx = Math.floor(toX);
  const endTy = Math.floor(toY);
  if (startTx === endTx && startTy === endTy) return true;

  const steps = Math.max(2, Math.ceil(dist / 0.2));
  let lastTx = startTx;
  let lastTy = startTy;
  for (let i = 1; i < steps; i++) {
    const t = i / steps;
    const tx = Math.floor(fromX + dx * t);
    const ty = Math.floor(fromY + dy * t);
    if (tx === lastTx && ty === lastTy) continue;
    lastTx = tx;
    lastTy = ty;
    if ((tx === startTx && ty === startTy) || (tx === endTx && ty === endTy)) {
      continue;
    }
    if (isTileBlockingSight(tx, ty)) {
      return false;
    }
  }
  return true;
}

/**
 * Decides whether a primary click/hold should perform a combat attack instead
 * of mining the targeted tile:
 * - Weapons and bombs always prioritize combat.
 * - Enemies hidden behind a solid wall NEVER hijack mining.
 * - When holding a mining tool and aiming at an in-reach mineable block, only an
 *   unoccluded enemy directly under the cursor or physically closer than the wall
 *   intercepts mining.
 */
export function shouldInterceptMiningForEnemy(input: MiningCombatPriorityInput): boolean {
  if (input.isHoldingWeapon || input.isHoldingBomb) {
    return true;
  }

  const wallDist = input.hasMineableTargetInReach
    ? Math.hypot(input.targetTileX + 0.5 - input.playerX, input.targetTileY + 0.5 - input.playerY)
    : Number.POSITIVE_INFINITY;

  for (let i = 0; i < input.enemies.length; i++) {
    const e = input.enemies[i];
    if (e.state === 'dying') continue;

    const distToPlayer = Math.hypot(e.x - input.playerX, e.y - input.playerY);
    const distToAim = Math.hypot(e.x - input.aimX, e.y - input.aimY);

    if (distToPlayer > e.radius + 2.3 && distToAim > e.radius + 1.7) {
      continue;
    }

    if (!hasClearLineOfSight(input.playerX, input.playerY, e.x, e.y, input.isTileBlockingSight)) {
      continue;
    }

    if (input.hasMineableTargetInReach) {
      const aimHitRadius = input.isHoldingMiningTool ? e.radius + 0.55 : e.radius + 0.75;
      const closeInFrontRadius = input.isHoldingMiningTool ? e.radius + 1.45 : e.radius + 1.65;
      if (distToAim <= aimHitRadius) {
        return true;
      }
      if (distToPlayer < wallDist && distToPlayer <= closeInFrontRadius) {
        return true;
      }
    } else if (distToAim <= e.radius + 1.6 || distToPlayer <= e.radius + 2.2) {
      return true;
    }
  }

  return false;
}

/**
 * Picks the closest mineable block along a player's intended tunnel/aim direction.
 * Strongly prioritizes walls inside the forward cone (dot >= 0.55) before wider
 * forward-hemisphere walls (dot >= 0.15) so pushing forward through a 1-tile tunnel
 * never snaps 90° sideways onto adjacent tunnel walls.
 */
export function resolveDirectionalMiningWall(
  input: DirectionalMiningInput,
): DirectionalMiningTarget | null {
  const dirLen = Math.hypot(input.dirX, input.dirY);
  if (dirLen <= 0.01) return null;
  const fx = input.dirX / dirLen;
  const fy = input.dirY / dirLen;

  const ptx = Math.floor(input.playerX);
  const pty = Math.floor(input.playerY);
  const scanR = Math.ceil(input.miningReach);

  let bestForward: { tx: number; ty: number; score: number } | null = null;
  let bestHemisphere: { tx: number; ty: number; score: number } | null = null;

  for (let dy = -scanR; dy <= scanR; dy++) {
    for (let dx = -scanR; dx <= scanR; dx++) {
      if (dx === 0 && dy === 0) continue;
      const tx = ptx + dx;
      const ty = pty + dy;
      const cx = tx + 0.5;
      const cy = ty + 0.5;
      const dist = Math.hypot(cx - input.playerX, cy - input.playerY);
      if (dist > input.miningReach || dist < 0.01) continue;
      if (!input.isMineableWallAt(tx, ty)) continue;

      const dot = ((cx - input.playerX) * fx + (cy - input.playerY) * fy) / dist;
      if (dot >= 0.55) {
        const score = dist - dot * 0.45;
        if (!bestForward || score < bestForward.score) {
          bestForward = { tx, ty, score };
        }
      } else if (dot >= 0.15) {
        const score = dist - dot * 0.25;
        if (!bestHemisphere || score < bestHemisphere.score) {
          bestHemisphere = { tx, ty, score };
        }
      }
    }
  }

  const chosen = bestForward ?? bestHemisphere;
  if (!chosen) return null;
  return {
    tx: chosen.tx,
    ty: chosen.ty,
    wx: chosen.tx + 0.5,
    wz: chosen.ty + 0.5,
  };
}
