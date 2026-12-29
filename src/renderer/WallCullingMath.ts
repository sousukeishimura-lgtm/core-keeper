import * as THREE from 'three';
import { WALL_BLOCKS_LIGHT } from '../data/registry';
import {
  WallId,
  getWallId,
  worldToChunkCoord,
  worldToLocalCoord,
} from '../types/world';

/** Bitmask flags for wall side faces hidden by adjacent opaque walls. */
export const WALL_FACE_EAST = 1; // +X (bit 0)
export const WALL_FACE_WEST = 2; // -X (bit 1)
export const WALL_FACE_SOUTH = 4; // +Z (bit 2)

export interface DirtyChunkSector {
  cx: number;
  cy: number;
  sectorMask: number;
}

/**
 * Returns true if the given wallId represents a fully opaque solid wall block
 * (blocksLight === true) that occludes both ground underneath and adjacent side faces.
 */
export function isOpaqueWall(wallId: WallId): boolean {
  return wallId !== WallId.None && WALL_BLOCKS_LIGHT[wallId] === 1;
}

/**
 * Ground quads directly underneath opaque solid walls are completely hidden.
 * Skipping them saves 50-70% of ground vertex and fragment work in dense caverns.
 */
export function shouldSkipGroundTile(wallId: WallId): boolean {
  return isOpaqueWall(wallId);
}

/**
 * Builds a width x height x depth wall block geometry containing only the 4 faces visible
 * from the fixed tilted 2.5D top-down camera (+Y top, +Z south/front, +X east/right, -X west/left).
 * Omits permanently invisible -Y (bottom) and -Z (north/back) faces, reducing vertex/triangle count
 * by 33.3% (16 verts / 8 tris vs 24 verts / 12 tris) while matching Three.js BoxGeometry normals,
 * CCW outward winding, and UV orientation identically.
 */
export function createCulledWallGeometry(
  width = 1,
  height = 0.86,
  depth = 1,
): THREE.BufferGeometry {
  const hx = width * 0.5;
  const hy = height * 0.5;
  const hz = depth * 0.5;

  // 4 faces * 4 vertices = 16 vertices
  const positions = new Float32Array([
    // +Y (top): x [-hx..+hx], z [-hz..+hz], normal (0, 1, 0)
    -hx,  hy, -hz,
     hx,  hy, -hz,
    -hx,  hy,  hz,
     hx,  hy,  hz,

    // +Z (south/front): x [-hx..+hx], y [+hy..-hy], normal (0, 0, 1)
    -hx,  hy,  hz,
     hx,  hy,  hz,
    -hx, -hy,  hz,
     hx, -hy,  hz,

    // +X (east/right): z [+hz..-hz], y [+hy..-hy], normal (1, 0, 0)
     hx,  hy,  hz,
     hx,  hy, -hz,
     hx, -hy,  hz,
     hx, -hy, -hz,

    // -X (west/left): z [-hz..+hz], y [+hy..-hy], normal (-1, 0, 0)
    -hx,  hy, -hz,
    -hx,  hy,  hz,
    -hx, -hy, -hz,
    -hx, -hy,  hz,
  ]);

  const normals = new Float32Array([
    // +Y
    0, 1, 0,  0, 1, 0,  0, 1, 0,  0, 1, 0,
    // +Z
    0, 0, 1,  0, 0, 1,  0, 0, 1,  0, 0, 1,
    // +X
    1, 0, 0,  1, 0, 0,  1, 0, 0,  1, 0, 0,
    // -X
    -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
  ]);

  // Exact BoxGeometry UV mapping: top edge v=1, bottom edge v=0
  const uvs = new Float32Array([
    // +Y
    0, 1,  1, 1,  0, 0,  1, 0,
    // +Z
    0, 1,  1, 1,  0, 0,  1, 0,
    // +X
    0, 1,  1, 1,  0, 0,  1, 0,
    // -X
    0, 1,  1, 1,  0, 0,  1, 0,
  ]);

  // CCW outward-facing triangles (matches BoxGeometry: a=0,b=2,d=1 and b=2,c=3,d=1)
  const indices = new Uint16Array([
    // +Y
    0, 2, 1,  2, 3, 1,
    // +Z
    4, 6, 5,  6, 7, 5,
    // +X
    8, 10, 9,  10, 11, 9,
    // -X
    12, 14, 13,  14, 15, 13,
  ]);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  return geo;
}

/**
 * Computes the 3-bit hidden-face bitmask for a wall at world tile (tx, ty).
 * Bit 0 = East (+X), Bit 1 = West (-X), Bit 2 = South (+Z).
 * Unloaded neighbor cells (cell === 0) are safely treated as open (face rendered) to avoid seam holes.
 */
export function computeWallHiddenFaceMask(
  tx: number,
  ty: number,
  getTileAt: (tx: number, ty: number) => number,
): number {
  let mask = 0;
  const eastCell = getTileAt(tx + 1, ty);
  if (eastCell !== 0 && isOpaqueWall(getWallId(eastCell))) {
    mask |= WALL_FACE_EAST;
  }
  const westCell = getTileAt(tx - 1, ty);
  if (westCell !== 0 && isOpaqueWall(getWallId(westCell))) {
    mask |= WALL_FACE_WEST;
  }
  const southCell = getTileAt(tx, ty + 1);
  if (southCell !== 0 && isOpaqueWall(getWallId(southCell))) {
    mask |= WALL_FACE_SOUTH;
  }
  return mask;
}

/**
 * Computes the 16-bit sector dirty mask within a 64x64 chunk (4x4 sectors of 16x16 tiles)
 * for a local tile edit, including adjacent sectors when on a 16-tile sector border.
 */
export function computeDirtySectorMaskForLocalTile(lx: number, ly: number): number {
  const sx = lx >> 4;
  const sy = ly >> 4;
  let mask = 1 << (sy * 4 + sx);
  const rx = lx & 15;
  const ry = ly & 15;
  if (rx === 0 && sx > 0) mask |= 1 << (sy * 4 + (sx - 1));
  else if (rx === 15 && sx < 3) mask |= 1 << (sy * 4 + (sx + 1));
  if (ry === 0 && sy > 0) mask |= 1 << ((sy - 1) * 4 + sx);
  else if (ry === 15 && sy < 3) mask |= 1 << ((sy + 1) * 4 + sx);
  return mask;
}

/**
 * Computes all chunks and sector masks that must be marked dirty when world tile (tx, ty) changes,
 * including neighboring chunks when (tx, ty) lies on a 64-tile chunk border (lx=0/63 or ly=0/63).
 */
export function computeDirtyChunkSectorsForWorldTile(tx: number, ty: number): DirtyChunkSector[] {
  const cx = worldToChunkCoord(tx);
  const cy = worldToChunkCoord(ty);
  const lx = worldToLocalCoord(tx);
  const ly = worldToLocalCoord(ty);
  const sx = lx >> 4;
  const sy = ly >> 4;

  const result: DirtyChunkSector[] = [
    { cx, cy, sectorMask: computeDirtySectorMaskForLocalTile(lx, ly) },
  ];

  if (lx === 0) {
    result.push({ cx: cx - 1, cy, sectorMask: 1 << (sy * 4 + 3) });
  } else if (lx === 63) {
    result.push({ cx: cx + 1, cy, sectorMask: 1 << (sy * 4 + 0) });
  }

  if (ly === 0) {
    result.push({ cx, cy: cy - 1, sectorMask: 1 << (3 * 4 + sx) });
  } else if (ly === 63) {
    result.push({ cx, cy: cy + 1, sectorMask: 1 << (0 * 4 + sx) });
  }

  return result;
}

/**
 * Returns the 4 neighboring chunks and their touching edge sector masks that should be
 * re-evaluated when chunk (cx, cy) finishes loading/installing.
 */
export function computeAdjacentChunkEdgeMasks(cx: number, cy: number): DirtyChunkSector[] {
  return [
    { cx: cx - 1, cy, sectorMask: 0x8888 }, // east edge (sx=3) of west neighbor
    { cx: cx + 1, cy, sectorMask: 0x1111 }, // west edge (sx=0) of east neighbor
    { cx, cy: cy - 1, sectorMask: 0xf000 }, // south edge (sy=3) of north neighbor
    { cx, cy: cy + 1, sectorMask: 0x000f }, // north edge (sy=0) of south neighbor
  ];
}
