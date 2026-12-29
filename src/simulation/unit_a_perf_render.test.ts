import test from 'node:test';
import assert from 'node:assert/strict';
import {
  WALL_FACE_EAST,
  WALL_FACE_SOUTH,
  WALL_FACE_WEST,
  computeAdjacentChunkEdgeMasks,
  computeDirtyChunkSectorsForWorldTile,
  computeWallHiddenFaceMask,
  createCulledWallGeometry,
  shouldSkipGroundTile,
} from '../renderer/WallCullingMath';
import {
  createCulledWallGeometry as createCulledWallGeometryCompat,
  shouldEmitGroundInstance,
} from '../renderer/RenderOptimizations';
import { ADAPTIVE_DPR_STEPS, AdaptiveDprController } from '../renderer/AdaptiveDpr';
import { GroundId, WallId, packCell } from '../types/world';

test('[Unit A][A-1] createCulledWallGeometry builds 4 visible faces (16 verts, 8 tris) without -Y/-Z normals', () => {
  const geo = createCulledWallGeometry(1, 0.86, 1);
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  const uv = geo.getAttribute('uv');
  const idx = geo.getIndex();

  assert.equal(pos.count, 16);
  assert.equal(norm.count, 16);
  assert.equal(uv.count, 16);
  assert.ok(idx !== null);
  assert.equal(idx.count, 24); // 4 faces * 2 triangles * 3 indices

  let hasTop = false;
  let hasSouth = false;
  let hasEast = false;
  let hasWest = false;
  for (let i = 0; i < norm.count; i++) {
    const nx = norm.getX(i);
    const ny = norm.getY(i);
    const nz = norm.getZ(i);
    assert.ok(ny >= -0.5, `unexpected -Y normal at vertex ${i}`);
    assert.ok(nz >= -0.5, `unexpected -Z normal at vertex ${i}`);
    if (ny > 0.5) hasTop = true;
    if (nz > 0.5) hasSouth = true;
    if (nx > 0.5) hasEast = true;
    if (nx < -0.5) hasWest = true;
  }
  assert.equal(hasTop && hasSouth && hasEast && hasWest, true);
  geo.dispose();

  // RenderOptimizations delegates cleanly to WallCullingMath
  const compat = createCulledWallGeometryCompat(0.86);
  assert.equal(compat.getAttribute('position').count, 16);
  compat.dispose();
});

test('[Unit A][A-1] computeWallHiddenFaceMask handles all 8 neighbor patterns and unloaded chunk safety', () => {
  const solid = packCell(GroundId.Dirt, WallId.Dirt);
  const empty = packCell(GroundId.Dirt, WallId.None);

  for (let mask = 0; mask < 8; mask++) {
    const eastSolid = (mask & WALL_FACE_EAST) !== 0;
    const westSolid = (mask & WALL_FACE_WEST) !== 0;
    const southSolid = (mask & WALL_FACE_SOUTH) !== 0;
    const result = computeWallHiddenFaceMask(
      10,
      20,
      (tx, ty) => {
        if (tx === 11 && ty === 20) return eastSolid ? solid : empty;
        if (tx === 9 && ty === 20) return westSolid ? solid : empty;
        if (tx === 10 && ty === 21) return southSolid ? solid : empty;
        return empty;
      },
    );
    assert.equal(result, mask, `expected mask ${mask}, got ${result}`);
  }

  // Unloaded neighbor (cell === 0) must NOT hide any face (safe side: render face)
  const unloadedResult = computeWallHiddenFaceMask(0, 0, () => 0);
  assert.equal(unloadedResult, 0);
});

test('[Unit A][A-1] cross-chunk dirty propagation marks neighbor chunks on chunk boundaries', () => {
  // Tile at x=0, y=0 (west & north edge of chunk 0,0) touches (-1,0) east edge and (0,-1) south edge
  const entries = computeDirtyChunkSectorsForWorldTile(0, 0);
  assert.ok(entries.some((e) => e.cx === 0 && e.cy === 0 && (e.sectorMask & 1) !== 0));
  assert.ok(entries.some((e) => e.cx === -1 && e.cy === 0 && (e.sectorMask & (1 << 3)) !== 0));
  assert.ok(entries.some((e) => e.cx === 0 && e.cy === -1 && (e.sectorMask & (1 << 12)) !== 0));

  // Adjacent chunk edge masks for chunk (0,0) cover all 4 cardinal neighbors
  const adj = computeAdjacentChunkEdgeMasks(0, 0);
  assert.equal(adj.length, 4);
  const west = adj.find((e) => e.cx === -1 && e.cy === 0);
  const east = adj.find((e) => e.cx === 1 && e.cy === 0);
  const north = adj.find((e) => e.cx === 0 && e.cy === -1);
  const south = adj.find((e) => e.cx === 0 && e.cy === 1);
  assert.ok(west && east && north && south);
  assert.equal(west.sectorMask, (1 << 3) | (1 << 7) | (1 << 11) | (1 << 15));
  assert.equal(east.sectorMask, (1 << 0) | (1 << 4) | (1 << 8) | (1 << 12));
  assert.equal(north.sectorMask, (1 << 12) | (1 << 13) | (1 << 14) | (1 << 15));
  assert.equal(south.sectorMask, (1 << 0) | (1 << 1) | (1 << 2) | (1 << 3));
});

test('[Unit A][A-2] shouldSkipGroundTile skips opaque walls and restores ground on WallId.None', () => {
  assert.equal(shouldSkipGroundTile(WallId.Dirt), true);
  assert.equal(shouldSkipGroundTile(WallId.Stone), true);
  assert.equal(shouldSkipGroundTile(WallId.None), false);
  assert.equal(shouldEmitGroundInstance(WallId.Dirt), false);
  assert.equal(shouldEmitGroundInstance(WallId.None), true);
});

test('[Unit A][A-3] AdaptiveDprController downscales, upscales, respects cooldown and software GL', () => {
  // Software GL always locked at 1.0
  const sw = new AdaptiveDprController({ nativeDpr: 2.0, isSoftwareGl: true });
  assert.equal(sw.getCurrentDpr(), 1.0);
  for (let i = 0; i < 200; i++) {
    assert.equal(sw.step(35, 0.05), null);
  }
  assert.equal(sw.getCurrentDpr(), 1.0);

  // Hardware GL with native DPR 2.0
  const ctrl = new AdaptiveDprController({ nativeDpr: 2.0, isSoftwareGl: false });
  assert.equal(ctrl.getCurrentDpr(), ADAPTIVE_DPR_STEPS[0]); // 2.0

  // Sustained slow frames (> 20ms for > 1.5s) -> downscale to 1.5
  let changed: number | null = null;
  for (let i = 0; i < 60; i++) {
    const res = ctrl.step(25, 0.05);
    if (res !== null) {
      changed = res;
      break;
    }
  }
  assert.equal(changed, 1.5);
  assert.equal(ctrl.getCurrentDpr(), 1.5);

  // During 3.0s cooldown, no further change even if frames stay slow
  for (let i = 0; i < 50; i++) {
    assert.equal(ctrl.step(28, 0.05), null); // 2.5s < 3.0s
  }

  // Sustained fast frames (< 13.5ms for > 4.0s after cooldown) -> upscale back to 2.0
  let upscaled: number | null = null;
  for (let i = 0; i < 160; i++) {
    const res = ctrl.step(10, 0.05);
    if (res !== null) {
      upscaled = res;
      break;
    }
  }
  assert.equal(upscaled, 2.0);
  assert.equal(ctrl.getCurrentDpr(), 2.0);
});
