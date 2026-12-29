import * as THREE from 'three';
import { WallId } from '../types/world';
import {
  createCulledWallGeometry as createCulledWallBoxGeometry,
  shouldSkipGroundTile,
} from './WallCullingMath';

/**
 * Pure 3D rendering optimization utilities:
 * - Camera-culled 4-face wall geometry (delegates to WallCullingMath.ts)
 * - Ground occlusion predicate (delegates to WallCullingMath.ts)
 * - Squared-distance render culling
 * - Reusable dynamically resizing InstancedMesh pool with optional per-instance color
 * - Static hierarchy matrix freezing
 */

/**
 * Builds a 1 x height x 1 wall block geometry containing only the 4 faces visible
 * from the fixed tilted 2.5D top-down camera (+Y top, +Z front, -X left, +X right).
 */
export function createCulledWallGeometry(height: number): THREE.BufferGeometry {
  return createCulledWallBoxGeometry(1, height, 1);
}

/**
 * Ground quads directly underneath opaque solid walls are completely hidden by the 1x1 wall block.
 * Skipping them saves 50-70% of ground vertex and fragment work in dense caverns.
 */
export function shouldEmitGroundInstance(wallId: WallId): boolean {
  return !shouldSkipGroundTile(wallId);
}

/**
 * Squared-distance render-radius check to cull off-screen dynamic entities and effects.
 */
export function isWithinRenderRadiusSq(
  x: number,
  z: number,
  focusX: number,
  focusZ: number,
  radiusSq: number,
): boolean {
  const dx = x - focusX;
  const dz = z - focusZ;
  return dx * dx + dz * dz <= radiusSq;
}

/**
 * Computes the next power-of-two capacity large enough to fit `required` instances.
 */
export function computeInstancedPoolCapacity(
  required: number,
  current: number,
  minCapacity = 16,
): number {
  let cap = Math.max(minCapacity, current);
  while (cap < required) {
    cap *= 2;
  }
  return cap;
}

/**
 * Freezes local matrices on static scene subtrees so Three.js skips redundant
 * per-frame matrix recomputation for immobile geometry.
 */
export function freezeStaticHierarchy(
  root: THREE.Object3D,
  dynamicObjects?: ReadonlySet<THREE.Object3D>,
): void {
  root.traverse((obj) => {
    if (dynamicObjects?.has(obj)) return;
    obj.updateMatrix();
    obj.matrixAutoUpdate = false;
  });
}

export interface DynamicInstancedPoolOptions {
  initialCapacity?: number;
  useColor?: boolean;
  renderOrder?: number;
  frustumCulled?: boolean;
}

const _defaultWhite = new THREE.Color(0xffffff);

/**
 * Reusable dynamically growing InstancedMesh pool for batching props, drops,
 * projectiles, and additive glow effects into single draw calls.
 */
export class DynamicInstancedPool {
  public mesh: THREE.InstancedMesh;
  public capacity: number;
  public count = 0;

  private readonly parent: THREE.Object3D;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.Material;
  private readonly useColor: boolean;
  private readonly renderOrder: number;
  private readonly frustumCulled: boolean;

  constructor(
    parent: THREE.Object3D,
    geometry: THREE.BufferGeometry,
    material: THREE.Material,
    options: DynamicInstancedPoolOptions = {},
  ) {
    this.parent = parent;
    this.geometry = geometry;
    this.material = material;
    this.capacity = Math.max(8, options.initialCapacity ?? 32);
    this.useColor = options.useColor ?? false;
    this.renderOrder = options.renderOrder ?? 0;
    this.frustumCulled = options.frustumCulled ?? false;

    this.mesh = this.createMesh(this.capacity);
    this.parent.add(this.mesh);
  }

  private createMesh(cap: number): THREE.InstancedMesh {
    const mesh = new THREE.InstancedMesh(this.geometry, this.material, cap);
    mesh.count = 0;
    mesh.visible = false;
    mesh.frustumCulled = this.frustumCulled;
    mesh.renderOrder = this.renderOrder;
    mesh.updateMatrix();
    mesh.matrixAutoUpdate = false;
    if (this.useColor) {
      // Ensure instanceColor buffer is allocated before first shader compile
      mesh.setColorAt(0, _defaultWhite);
    }
    return mesh;
  }

  public reset(): void {
    this.count = 0;
  }

  public push(matrix: THREE.Matrix4, color?: THREE.Color): void {
    if (this.count >= this.capacity) {
      const nextCap = computeInstancedPoolCapacity(this.count + 1, this.capacity);
      const nextMesh = this.createMesh(nextCap);
      nextMesh.instanceMatrix.array.set(this.mesh.instanceMatrix.array);
      if (this.useColor && this.mesh.instanceColor && nextMesh.instanceColor) {
        nextMesh.instanceColor.array.set(this.mesh.instanceColor.array);
      }
      this.parent.remove(this.mesh);
      this.mesh.dispose();
      this.parent.add(nextMesh);
      this.mesh = nextMesh;
      this.capacity = nextCap;
    }
    this.mesh.setMatrixAt(this.count, matrix);
    if (this.useColor) {
      this.mesh.setColorAt(this.count, color ?? _defaultWhite);
    }
    this.count++;
  }

  public flush(): void {
    this.mesh.count = this.count;
    this.mesh.visible = this.count > 0;
    if (this.count > 0) {
      this.mesh.instanceMatrix.needsUpdate = true;
      if (this.useColor && this.mesh.instanceColor) {
        this.mesh.instanceColor.needsUpdate = true;
      }
    }
  }

  public dispose(): void {
    this.parent.remove(this.mesh);
    this.mesh.dispose();
  }
}

/**
 * Creates a GPU camera-facing billboard ShaderMaterial for instanced additive glow sprites.
 * Renders all glow halos/projectiles in a single draw call while behaving identically to THREE.Sprite.
 */
export function createInstancedBillboardGlowMaterial(
  texture: THREE.Texture,
  opacity = 0.82,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uMap: { value: texture },
      uOpacity: { value: opacity },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      varying vec3 vTint;

      void main() {
        vUv = uv;
        #ifdef USE_INSTANCING_COLOR
          vTint = instanceColor;
        #else
          vTint = vec3(1.0);
        #endif

        // Extract world position and uniform scale from instanceMatrix
        vec3 center = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
        float sx = length(vec3(instanceMatrix[0].x, instanceMatrix[0].y, instanceMatrix[0].z));
        float sy = length(vec3(instanceMatrix[1].x, instanceMatrix[1].y, instanceMatrix[1].z));

        // Camera right & up vectors from viewMatrix
        vec3 camRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 camUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);

        vec3 worldPos = center + camRight * (position.x * sx) + camUp * (position.y * sy);
        gl_Position = projectionMatrix * viewMatrix * vec4(worldPos, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform float uOpacity;
      varying vec2 vUv;
      varying vec3 vTint;

      void main() {
        vec4 tex = texture2D(uMap, vUv);
        float a = tex.a * uOpacity;
        if (a < 0.004) discard;
        gl_FragColor = vec4(tex.rgb * vTint, a);
      }
    `,
  });
}
