import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import {
  DynamicInstancedPool,
  computeInstancedPoolCapacity,
  createCulledWallGeometry,
  freezeStaticHierarchy,
  isWithinRenderRadiusSq,
  shouldEmitGroundInstance,
} from '../renderer/RenderOptimizations';
import { solveDynamicLightMap } from './LightingSolver';
import { WallId } from '../types/world';

test('createCulledWallGeometry builds 4 visible faces (16 verts, 8 tris) with exact outward CCW winding and bounds', () => {
  const height = 0.86;
  const geo = createCulledWallGeometry(height);
  try {
    const pos = geo.getAttribute('position') as THREE.BufferAttribute;
    const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
    const uv = geo.getAttribute('uv') as THREE.BufferAttribute;
    const index = geo.getIndex();

    assert.equal(pos.count, 16, '4 faces * 4 vertices = 16 vertices');
    assert.ok(index, 'geometry must be indexed');
    assert.equal(index.count, 24, '4 faces * 2 triangles * 3 indices = 24 indices');

    // Verify no -Y (bottom) or -Z (north/back) face normals exist
    const seenNormals = new Set<string>();
    for (let i = 0; i < norm.count; i++) {
      const nx = norm.getX(i);
      const ny = norm.getY(i);
      const nz = norm.getZ(i);
      assert.ok(!(ny < -0.5), 'bottom (-Y) face must be omitted');
      assert.ok(!(nz < -0.5), 'back (-Z) face must be omitted');
      seenNormals.add(`${nx},${ny},${nz}`);
    }
    assert.deepEqual(
      Array.from(seenNormals).sort(),
      ['-1,0,0', '0,0,1', '0,1,0', '1,0,0'],
      'must include exactly +Y, +Z, +X, and -X faces',
    );

    // Verify CCW outward triangle winding matches declared vertex normal
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const c = new THREE.Vector3();
    const ab = new THREE.Vector3();
    const ac = new THREE.Vector3();
    const cross = new THREE.Vector3();
    const expectedN = new THREE.Vector3();
    for (let t = 0; t < index.count; t += 3) {
      const ia = index.getX(t);
      const ib = index.getX(t + 1);
      const ic = index.getX(t + 2);
      a.fromBufferAttribute(pos, ia);
      b.fromBufferAttribute(pos, ib);
      c.fromBufferAttribute(pos, ic);
      ab.subVectors(b, a);
      ac.subVectors(c, a);
      cross.crossVectors(ab, ac).normalize();
      expectedN.fromBufferAttribute(norm, ia);
      assert.ok(
        cross.dot(expectedN) > 0.99,
        `triangle ${t / 3} winding must match outward normal (${cross.toArray()} vs ${expectedN.toArray()})`,
      );
    }

    // Verify UVs are in [0, 1] and bounding box matches 1 x height x 1
    for (let i = 0; i < uv.count; i++) {
      assert.ok(uv.getX(i) >= 0 && uv.getX(i) <= 1);
      assert.ok(uv.getY(i) >= 0 && uv.getY(i) <= 1);
    }
    assert.ok(geo.boundingBox);
    assert.ok(Math.abs(geo.boundingBox.min.x - -0.5) < 1e-6);
    assert.ok(Math.abs(geo.boundingBox.max.x - 0.5) < 1e-6);
    assert.ok(Math.abs(geo.boundingBox.min.y - -height * 0.5) < 1e-6);
    assert.ok(Math.abs(geo.boundingBox.max.y - height * 0.5) < 1e-6);
    assert.ok(Math.abs(geo.boundingBox.min.z - -0.5) < 1e-6);
    assert.ok(Math.abs(geo.boundingBox.max.z - 0.5) < 1e-6);
  } finally {
    geo.dispose();
  }
});

test('shouldEmitGroundInstance skips solid walls and keeps open ground tiles', () => {
  assert.equal(shouldEmitGroundInstance(WallId.None), true);
  assert.equal(shouldEmitGroundInstance(WallId.Dirt), false);
  assert.equal(shouldEmitGroundInstance(WallId.Stone), false);
  assert.equal(shouldEmitGroundInstance(WallId.Obsidian), false);
});

test('isWithinRenderRadiusSq and computeInstancedPoolCapacity enforce exact bounds', () => {
  assert.equal(isWithinRenderRadiusSq(10, 10, 10, 10, 25), true);
  assert.equal(isWithinRenderRadiusSq(13, 14, 10, 10, 25), true); // 3^2 + 4^2 = 25
  assert.equal(isWithinRenderRadiusSq(13.01, 14, 10, 10, 25), false);
  assert.equal(isWithinRenderRadiusSq(-20, -20, -23, -24, 25), true);

  assert.equal(computeInstancedPoolCapacity(1, 8, 16), 16);
  assert.equal(computeInstancedPoolCapacity(17, 16, 16), 32);
  assert.equal(computeInstancedPoolCapacity(65, 16, 16), 128);
});

test('DynamicInstancedPool resizes cleanly while preserving matrices and colors and detaches on dispose', () => {
  const parent = new THREE.Group();
  const geo = new THREE.BoxGeometry(1, 1, 1);
  const mat = new THREE.MeshBasicMaterial();
  const pool = new DynamicInstancedPool(parent, geo, mat, { initialCapacity: 8, useColor: true });

  const m = new THREE.Matrix4();
  const c = new THREE.Color();
  for (let i = 0; i < 12; i++) {
    m.makeTranslation(i, 2, -i);
    c.setRGB((i + 1) / 12, 0.5, 0.25);
    pool.push(m, c);
  }
  pool.flush();

  assert.equal(pool.capacity, 16);
  assert.equal(pool.count, 12);
  assert.equal(pool.mesh.count, 12);
  assert.equal(pool.mesh.visible, true);
  assert.equal(parent.children.length, 1);

  // Verify first and last matrices & colors survived capacity doubling
  const outMat = new THREE.Matrix4();
  const outCol = new THREE.Color();
  pool.mesh.getMatrixAt(0, outMat);
  assert.equal(outMat.elements[12], 0);
  assert.equal(outMat.elements[13], 2);
  pool.mesh.getMatrixAt(11, outMat);
  assert.equal(outMat.elements[12], 11);
  assert.equal(outMat.elements[14], -11);

  pool.mesh.getColorAt(0, outCol);
  assert.ok(Math.abs(outCol.r - 1 / 12) < 1e-4);
  pool.mesh.getColorAt(11, outCol);
  assert.ok(Math.abs(outCol.r - 1.0) < 1e-4);

  // Reset + flush hides mesh
  pool.reset();
  pool.flush();
  assert.equal(pool.mesh.visible, false);
  assert.equal(pool.mesh.count, 0);

  pool.dispose();
  assert.equal(parent.children.length, 0);
  geo.dispose();
  mat.dispose();
});

test('freezeStaticHierarchy freezes static parts while leaving dynamic targets mutable', () => {
  const root = new THREE.Group();
  const staticChild = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
  const movingChild = new THREE.Group();
  root.add(staticChild, movingChild);

  freezeStaticHierarchy(root, new Set<THREE.Object3D>([root, movingChild]));
  assert.equal(root.matrixAutoUpdate, true);
  assert.equal(movingChild.matrixAutoUpdate, true);
  assert.equal(staticChild.matrixAutoUpdate, false);

  staticChild.geometry.dispose();
  (staticChild.material as THREE.Material).dispose();
});

test('solveDynamicLightMap skips out-of-bounds lights identically and preserves adjacent-tile illumination', () => {
  const size = 11;
  const inBoundsLights = [{ x: 5.5, y: 5.5, radius: 5, intensity: 1.2, color: [1, 0.8, 0.5] as [number, number, number] }];
  const withFarLights = [
    ...inBoundsLights,
    { x: 200.5, y: 200.5, radius: 6, intensity: 2, color: [1, 0, 0] as [number, number, number] },
    { x: -120.5, y: 5.5, radius: 4, intensity: 2, color: [0, 1, 0] as [number, number, number] },
  ];
  const isOpaque = (tx: number, ty: number) => tx === 7 && ty === 5;

  const ref = solveDynamicLightMap(5.5, 5.5, size, [0.05, 0.05, 0.08], inBoundsLights, isOpaque);
  const opt = solveDynamicLightMap(5.5, 5.5, size, [0.05, 0.05, 0.08], withFarLights, isOpaque);

  assert.deepEqual(opt.data, ref.data, 'out-of-bounds lights must produce identical lightmap bytes');
  // Tile directly adjacent to light (6,5) must be brightly lit (~170/255)
  const adjOff = (5 * size + 6) * 4;
  assert.ok(opt.data[adjOff] > 160, 'adjacent tile must remain brightly illuminated');
});
