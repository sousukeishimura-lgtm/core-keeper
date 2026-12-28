import * as THREE from 'three';
import { sampleLightmapBilinear } from '../../shared/appearance';
import { solveDynamicLightMap } from '../simulation/LightingSolver';
import { LightSource } from '../types/world';

export const LIGHTMAP_SIZE = 48; // 48x48 tile dynamic shadow-cast window around camera
const MOVE_THRESHOLD_SQ = 0.25 * 0.25;
const FLICKER_INTERVAL_SEC = 0.16;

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
  public readonly size: number;
  public readonly data: Uint8Array;
  public readonly texture: THREE.DataTexture;
  public readonly uniforms: LightUniforms;

  private lastOriginX = Number.NaN;
  private lastOriginY = Number.NaN;
  private lastCenterX = Number.NaN;
  private lastCenterY = Number.NaN;
  private lastSolveSec = -1;
  private lastLightHash = Number.NaN;
  private dirty = true;

  constructor(size = LIGHTMAP_SIZE) {
    this.size = Math.max(16, Math.floor(size));
    this.data = new Uint8Array(this.size * this.size * 4);
    this.texture = new THREE.DataTexture(
      this.data,
      this.size,
      this.size,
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
      uLightSize: { value: this.size },
      uTime: { value: 0 },
    };
  }

  public markDirty(): void {
    this.dirty = true;
  }

  private computeLightFingerprint(
    centerX: number,
    centerY: number,
    ambient: [number, number, number],
    lights: LightSource[],
  ): { hash: number; hasNearbyFlicker: boolean } {
    let h = 2166136261 | 0;
    const mix = (v: number) => {
      h = Math.imul(h ^ (v | 0), 16777619);
    };
    mix(Math.round(ambient[0] * 100));
    mix(Math.round(ambient[1] * 100));
    mix(Math.round(ambient[2] * 100));
    mix(lights.length);

    const halfWin = this.size * 0.5 + 2;
    let hasNearbyFlicker = false;

    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      mix(Math.round(l.x * 4));
      mix(Math.round(l.y * 4));
      mix(Math.round(l.intensity * 20));
      // For non-flickering lights also track radius changes; flickering lights are paced by FLICKER_INTERVAL_SEC
      if (l.flicker && l.flicker > 0) {
        if (
          Math.abs(l.x - centerX) <= halfWin + l.radius &&
          Math.abs(l.y - centerY) <= halfWin + l.radius
        ) {
          hasNearbyFlicker = true;
        }
      } else {
        mix(Math.round(l.radius * 4));
      }
    }

    return { hash: h >>> 0, hasNearbyFlicker };
  }

  public update(
    centerX: number,
    centerY: number,
    ambient: [number, number, number],
    lights: LightSource[],
    isOpaque: (tx: number, ty: number) => boolean,
    elapsedSec: number,
    fillOpacityGrid?: (originX: number, originY: number, size: number, outOpaque: Uint8Array) => void,
  ): void {
    this.uniforms.uTime.value = elapsedSec;

    let moved = Number.isNaN(this.lastCenterX);
    if (!moved) {
      const dx = centerX - this.lastCenterX;
      const dy = centerY - this.lastCenterY;
      moved = dx * dx + dy * dy >= MOVE_THRESHOLD_SQ;
    }

    const { hash, hasNearbyFlicker } = this.computeLightFingerprint(
      centerX,
      centerY,
      ambient,
      lights,
    );
    const lightsChanged = hash !== this.lastLightHash;
    const flickerDue = hasNearbyFlicker && elapsedSec - this.lastSolveSec >= FLICKER_INTERVAL_SEC;

    if (!this.dirty && !moved && !lightsChanged && !flickerDue) {
      return;
    }

    const result = solveDynamicLightMap(
      centerX,
      centerY,
      this.size,
      ambient,
      lights,
      isOpaque,
      this.data,
      fillOpacityGrid,
    );
    this.lastOriginX = result.originX;
    this.lastOriginY = result.originY;
    this.lastCenterX = centerX;
    this.lastCenterY = centerY;
    this.lastSolveSec = elapsedSec;
    this.lastLightHash = hash;
    this.dirty = false;
    this.uniforms.uLightOrigin.value.set(result.originX, result.originY);
    this.texture.needsUpdate = true;
  }

  public getOrigin(): { x: number; y: number } {
    return { x: this.lastOriginX, y: this.lastOriginY };
  }

  /**
   * Samples the wall-occluded dynamic lightmap at world (wx, wz) in XZ space.
   * Returns perceived luminance and writes HDR-scaled RGB into `out`.
   */
  public sampleLight(wx: number, wz: number, out: THREE.Color): number {
    return sampleLightmapBilinear(
      this.data,
      this.lastOriginX,
      this.lastOriginY,
      this.size,
      wx,
      wz,
      0.06,
      0.07,
      0.11,
      out,
    );
  }

  public dispose(): void {
    this.texture.dispose();
  }
}
