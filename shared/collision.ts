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

/**
 * Deterministic axis-separated movement step shared between client prediction
 * and server verification.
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
  let nextX = x;
  let nextY = y;
  let collidedX = false;
  let collidedY = false;

  const tryX = nextX + mx * speed * safeDt;
  if (canOccupyShared(tryX, nextY, getTile, radius, isDoorOpenAt)) {
    nextX = tryX;
  } else {
    collidedX = true;
  }

  const tryY = nextY + my * speed * safeDt;
  if (canOccupyShared(nextX, tryY, getTile, radius, isDoorOpenAt)) {
    nextY = tryY;
  } else {
    collidedY = true;
  }

  return { x: nextX, y: nextY, collidedX, collidedY };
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

