import * as THREE from 'three';
import { solveDynamicLightMap } from '../simulation/LightingSolver';
import { LightSource } from '../types/world';

export const LIGHTMAP_SIZE = 44; // 44x44 tile dynamic shadow-cast window around camera

export interface LightUniforms {
  uLightMap: { value: THREE.DataTexture };
  uLightOrigin: { value: THREE.Vector2 };
  uLightSize: { value: number };
  uTime: { value: number };
}

/**
 * Manages the 2-pass wall-occluded dynamic lightmap DataTexture and shared shader uniforms.
 * Bilinear GPU filtering smooths tile-level raymarched shadows without leaking across walls.
 */
export class LightingSystem {
  public readonly data: Uint8Array;
  public readonly texture: THREE.DataTexture;
  public readonly uniforms: LightUniforms;

  private lastOriginX = Number.NaN;
  private lastOriginY = Number.NaN;
  private lastCenterX = Number.NaN;
  private lastCenterY = Number.NaN;
  private lastSolveSec = -1;
  private dirty = true;

  constructor() {
    this.data = new Uint8Array(LIGHTMAP_SIZE * LIGHTMAP_SIZE * 4);
    this.texture = new THREE.DataTexture(
      this.data,
      LIGHTMAP_SIZE,
      LIGHTMAP_SIZE,
      THREE.RGBAFormat,
      THREE.UnsignedByteType,
    );
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.wrapS = THREE.ClampToEdgeWrapping;
    this.texture.wrapT = THREE.ClampToEdgeWrapping;
    this.texture.generateMipmaps = false;
    this.texture.colorSpace = THREE.NoColorSpace;
    this.texture.needsUpdate = true;

    this.uniforms = {
      uLightMap: { value: this.texture },
      uLightOrigin: { value: new THREE.Vector2(0, 0) },
      uLightSize: { value: LIGHTMAP_SIZE },
      uTime: { value: 0 },
    };
  }

  public markDirty(): void {
    this.dirty = true;
  }

  public update(
    centerX: number,
    centerY: number,
    ambient: [number, number, number],
    lights: LightSource[],
    isOpaque: (tx: number, ty: number) => boolean,
    elapsedSec: number,
  ): void {
    this.uniforms.uTime.value = elapsedSec;
    const moved =
      Number.isNaN(this.lastCenterX) ||
      Math.hypot(centerX - this.lastCenterX, centerY - this.lastCenterY) >= 0.08;
    const flickerDue = elapsedSec - this.lastSolveSec >= 0.04;
    if (!this.dirty && !moved && !flickerDue) {
      return;
    }

    const result = solveDynamicLightMap(
      centerX,
      centerY,
      LIGHTMAP_SIZE,
      ambient,
      lights,
      isOpaque,
      this.data,
    );
    this.lastOriginX = result.originX;
    this.lastOriginY = result.originY;
    this.lastCenterX = centerX;
    this.lastCenterY = centerY;
    this.lastSolveSec = elapsedSec;
    this.dirty = false;
    this.uniforms.uLightOrigin.value.set(result.originX, result.originY);
    this.texture.needsUpdate = true;
  }

  public getOrigin(): { x: number; y: number } {
    return { x: this.lastOriginX, y: this.lastOriginY };
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
