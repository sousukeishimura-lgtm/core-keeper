import { getGroundDef, getItemDef, getOverlayDef } from '../src/data/registry';
import { GroundId, OverlayId, WallId, getGroundId, getOverlayId, getWallId } from '../src/types/world';
import {
  DEFAULT_SPAWN_X,
  DEFAULT_SPAWN_Y,
  ONLINE_PLAYER_RADIUS,
  SPAWN_PROTECT_HALF_EXTENT,
} from './constants';

export type TileLookupFn = (tx: number, ty: number) => number;
export type DoorOpenLookupFn = (tx: number, ty: number) => boolean;

/**
 * Data-driven tile walkability check shared verbatim by both client prediction
 * and server-authoritative movement validation to prevent rubber-banding and desync.
 */
export function isCellWalkableShared(cell: number, isDoorOpen = false): boolean {
  if (cell === 0) return false;
  const wallId = getWallId(cell);
  if (wallId !== WallId.None) return false;

  const ovId = getOverlayId(cell);
  const ovDef = getOverlayDef(ovId);
  if (ovDef?.blocksMovement) {
    if (ovId !== OverlayId.ElectricDoor || !isDoorOpen) {
      return false;
    }
  }
  if (ovDef?.isBridge) {
    return true;
  }

  const groundDef = getGroundDef(getGroundId(cell));
  return groundDef.walkable;
}

/**
 * Checks whether a circular/AABB entity at (wx, wy) with given radius can occupy the world.
 */
export function canOccupyShared(
  wx: number,
  wy: number,
  getTile: TileLookupFn,
  radius = ONLINE_PLAYER_RADIUS,
  isDoorOpenAt?: DoorOpenLookupFn,
): boolean {
  const minX = Math.floor(wx - radius);
  const maxX = Math.floor(wx + radius);
  const minY = Math.floor(wy - radius);
  const maxY = Math.floor(wy + radius);

  for (let ty = minY; ty <= maxY; ty++) {
    for (let tx = minX; tx <= maxX; tx++) {
      const cell = getTile(tx, ty);
      const doorOpen = isDoorOpenAt ? isDoorOpenAt(tx, ty) : false;
      if (!isCellWalkableShared(cell, doorOpen)) {
        return false;
      }
    }
  }
  return true;
}

export interface SharedMoveInput {
  moveX: number;
  moveY: number;
  dt: number;
  speed: number;
}

export interface SharedMoveResult {
  x: number;
  y: number;
  collidedX: boolean;
  collidedY: boolean;
}

export const MAX_COLLISION_SUBSTEP = 0.25;
export const MAX_COLLISION_SUBSTEPS = 32;
const WALL_FLUSH_EPS = 1e-4;

function computeFlushAxisPos(
  cur: number,
  tryPos: number,
  delta: number,
  radius: number,
): number | null {
  if (delta > 0) {
    const boundary = Math.floor(tryPos + radius);
    const flush = boundary - radius - WALL_FLUSH_EPS;
    return flush > cur ? flush : null;
  }
  if (delta < 0) {
    const boundary = Math.floor(tryPos - radius) + 1;
    const flush = boundary + radius + WALL_FLUSH_EPS;
    return flush < cur ? flush : null;
  }
  return null;
}

/**
 * Deterministic axis-separated movement step shared between client prediction
 * and server verification. Substeps large displacements (> 0.25 tiles) so
 * high speed or large dt cannot tunnel through 1-tile walls, and clamps flush
 * to the blocking tile edge on contact so sub-tick preview and 20Hz steps
 * converge to the exact same wall coordinate with zero 20Hz oscillation.
 */
export function stepPlayerPositionShared(
  x: number,
  y: number,
  input: SharedMoveInput,
  getTile: TileLookupFn,
  radius = ONLINE_PLAYER_RADIUS,
  isDoorOpenAt?: DoorOpenLookupFn,
): SharedMoveResult {
  const safeDt = Math.max(0, Math.min(0.15, Number.isFinite(input.dt) ? input.dt : 0));
  let mx = Number.isFinite(input.moveX) ? input.moveX : 0;
  let my = Number.isFinite(input.moveY) ? input.moveY : 0;
  const mag = Math.hypot(mx, my);
  if (mag > 1) {
    mx /= mag;
    my /= mag;
  }

  const speed = Math.max(0, Number.isFinite(input.speed) ? input.speed : 0);
  const totalDx = mx * speed * safeDt;
  const totalDy = my * speed * safeDt;
  const dist = Math.hypot(totalDx, totalDy);
  const steps =
    dist > MAX_COLLISION_SUBSTEP
      ? Math.min(MAX_COLLISION_SUBSTEPS, Math.ceil(dist / MAX_COLLISION_SUBSTEP))
      : 1;
  const stepDx = totalDx / steps;
  const stepDy = totalDy / steps;

  let nextX = x;
  let nextY = y;
  let collidedX = false;
  let collidedY = false;

  for (let i = 0; i < steps; i++) {
    if (stepDx !== 0 && !collidedX) {
      const tryX = nextX + stepDx;
      if (canOccupyShared(tryX, nextY, getTile, radius, isDoorOpenAt)) {
        nextX = tryX;
      } else {
        const flushX = computeFlushAxisPos(nextX, tryX, stepDx, radius);
        if (flushX !== null && canOccupyShared(flushX, nextY, getTile, radius, isDoorOpenAt)) {
          nextX = flushX;
        }
        collidedX = true;
      }
    }

    if (stepDy !== 0 && !collidedY) {
      const tryY = nextY + stepDy;
      if (canOccupyShared(nextX, tryY, getTile, radius, isDoorOpenAt)) {
        nextY = tryY;
      } else {
        const flushY = computeFlushAxisPos(nextY, tryY, stepDy, radius);
        if (flushY !== null && canOccupyShared(nextX, flushY, getTile, radius, isDoorOpenAt)) {
          nextY = flushY;
        }
        collidedY = true;
      }
    }
  }

  return { x: nextX, y: nextY, collidedX, collidedY };
}

/**
 * Clamps a visual smoothing offset (e.g. online reconciliation error) against solid
 * geometry starting from a guaranteed-walkable base position so the rendered player
 * never visually clips inside a wall when breaking blocks while pushing forward.
 */
export function clampWalkableVisualOffset(
  baseX: number,
  baseY: number,
  offsetX: number,
  offsetY: number,
  getTile: TileLookupFn,
  radius = ONLINE_PLAYER_RADIUS,
  isDoorOpenAt?: DoorOpenLookupFn,
): { x: number; y: number; clampedX: boolean; clampedY: boolean } {
  const targetX = baseX + offsetX;
  const targetY = baseY + offsetY;
  if (Math.abs(offsetX) < 1e-6 && Math.abs(offsetY) < 1e-6) {
    return { x: baseX, y: baseY, clampedX: false, clampedY: false };
  }
  if (canOccupyShared(targetX, targetY, getTile, radius, isDoorOpenAt)) {
    return { x: targetX, y: targetY, clampedX: false, clampedY: false };
  }
  const dist = Math.hypot(offsetX, offsetY);
  const steps = Math.min(MAX_COLLISION_SUBSTEPS, Math.max(1, Math.ceil(dist / MAX_COLLISION_SUBSTEP)));
  const sdx = offsetX / steps;
  const sdy = offsetY / steps;
  let curX = baseX;
  let curY = baseY;
  let clampedX = false;
  let clampedY = false;
  for (let i = 0; i < steps; i++) {
    if (sdx !== 0 && !clampedX) {
      const tryX = curX + sdx;
      if (canOccupyShared(tryX, curY, getTile, radius, isDoorOpenAt)) {
        curX = tryX;
      } else {
        const flushX = computeFlushAxisPos(curX, tryX, sdx, radius);
        if (flushX !== null && canOccupyShared(flushX, curY, getTile, radius, isDoorOpenAt)) {
          curX = flushX;
        }
        clampedX = true;
      }
    }
    if (sdy !== 0 && !clampedY) {
      const tryY = curY + sdy;
      if (canOccupyShared(curX, tryY, getTile, radius, isDoorOpenAt)) {
        curY = tryY;
      } else {
        const flushY = computeFlushAxisPos(curY, tryY, sdy, radius);
        if (flushY !== null && canOccupyShared(curX, flushY, getTile, radius, isDoorOpenAt)) {
          curY = flushY;
        }
        clampedY = true;
      }
    }
  }
  return { x: curX, y: curY, clampedX, clampedY };
}

export function isSpawnProtectedTile(tx: number, ty: number): boolean {
  if (tx === 0 && ty === 0) return true;
  return (
    Math.abs(tx - Math.floor(DEFAULT_SPAWN_X)) <= SPAWN_PROTECT_HALF_EXTENT &&
    Math.abs(ty - Math.floor(DEFAULT_SPAWN_Y)) <= SPAWN_PROTECT_HALF_EXTENT
  );
}

/**
 * Returns true if placing `itemId` onto `existingCell` would block player movement
 * (bombs, chests, stations, wall-forming blocks, or overlays flagged with blocksMovement).
 * Torches, wires, conveyors, pressure plates, levers, bridges, and void/water fill return false.
 */
export function isBlockingPlaceableItem(itemId: string, existingCell?: number): boolean {
  const def = getItemDef(itemId);
  if (!def) return false;
  if (def.category === 'bomb' || def.category === 'chest' || def.category === 'station') {
    return true;
  }
  if (def.category === 'block') {
    if (existingCell !== undefined) {
      const groundId = getGroundId(existingCell);
      if (groundId === GroundId.Void || groundId === GroundId.Water) {
        return false;
      }
    }
    return true;
  }
  if (def.placeOverlayId !== undefined) {
    return Boolean(getOverlayDef(def.placeOverlayId)?.blocksMovement);
  }
  return false;
}

