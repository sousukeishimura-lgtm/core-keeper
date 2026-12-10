import { LightSource } from '../types/world';

export interface LightGridOutput {
  originX: number;
  originY: number;
  size: number;
  data: Uint8Array; // RGBA bytes (size * size * 4)
}

/**
 * Pure 2D grid line-of-sight wall occlusion test using supercover DDA stepping.
 * Returns true if a ray from (x0, y0) to (x1, y1) is blocked by an intermediate wall.
 * The destination tile itself is allowed to be a wall so wall faces facing a light are lit!
 */
export function isRayOccluded(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  isOpaque: (tx: number, ty: number) => boolean,
): boolean {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const dist = Math.hypot(dx, dy);
  if (dist <= 1.05) return false;

  const steps = Math.ceil(dist * 2.2);
  const invSteps = 1 / steps;
  const targetTx = Math.floor(x1);
  const targetTy = Math.floor(y1);
  const startTx = Math.floor(x0);
  const startTy = Math.floor(y0);

  for (let i = 1; i < steps; i++) {
    const t = i * invSteps;
    const sx = Math.floor(x0 + dx * t);
    const sy = Math.floor(y0 + dy * t);
    if (sx === startTx && sy === startTy) continue;
    if (sx === targetTx && sy === targetTy) continue;
    if (isOpaque(sx, sy)) {
      return true;
    }
  }
  return false;
}

/**
 * Computes a wall-occluded dynamic lightmap over a (size x size) tile window
 * centered on (centerX, centerY). Written into an RGBA Uint8Array for GPU DataTexture upload.
 */
export function solveDynamicLightMap(
  centerX: number,
  centerY: number,
  size: number,
  ambient: [number, number, number],
  lights: LightSource[],
  isOpaque: (tx: number, ty: number) => boolean,
  outBuffer?: Uint8Array,
): LightGridOutput {
  const half = Math.floor(size / 2);
  const originX = Math.floor(centerX) - half;
  const originY = Math.floor(centerY) - half;
  const byteLen = size * size * 4;
  const data = outBuffer && outBuffer.length === byteLen ? outBuffer : new Uint8Array(byteLen);

  // Pre-build local opacity cache to avoid repeated chunk lookups during raymarch
  const opaqueCache = new Uint8Array(size * size);
  for (let gy = 0; gy < size; gy++) {
    const ty = originY + gy;
    const rowOff = gy * size;
    for (let gx = 0; gx < size; gx++) {
      opaqueCache[rowOff + gx] = isOpaque(originX + gx, ty) ? 1 : 0;
    }
  }

  const isLocalOpaque = (tx: number, ty: number): boolean => {
    const gx = tx - originX;
    const gy = ty - originY;
    if (gx < 0 || gy < 0 || gx >= size || gy >= size) return isOpaque(tx, ty);
    return opaqueCache[gy * size + gx] === 1;
  };

  // Accumulate RGB float buffer
  const accumR = new Float32Array(size * size);
  const accumG = new Float32Array(size * size);
  const accumB = new Float32Array(size * size);

  accumR.fill(ambient[0]);
  accumG.fill(ambient[1]);
  accumB.fill(ambient[2]);

  for (let li = 0; li < lights.length; li++) {
    const light = lights[li];
    const r = light.radius;
    if (r <= 0.1 || light.intensity <= 0.01) continue;

    const minGx = Math.max(0, Math.floor(light.x - r) - originX);
    const maxGx = Math.min(size - 1, Math.ceil(light.x + r) - originX);
    const minGy = Math.max(0, Math.floor(light.y - r) - originY);
    const maxGy = Math.min(size - 1, Math.ceil(light.y + r) - originY);

    for (let gy = minGy; gy <= maxGy; gy++) {
      const ty = originY + gy + 0.5;
      const rowOff = gy * size;
      for (let gx = minGx; gx <= maxGx; gx++) {
        const tx = originX + gx + 0.5;
        const dist = Math.hypot(tx - light.x, ty - light.y);
        if (dist >= r) continue;

        const norm = 1 - dist / r;
        const falloff = norm * norm * light.intensity;
        if (falloff <= 0.008) continue;

        const occluded = isRayOccluded(light.x, light.y, tx, ty, isLocalOpaque);
        if (occluded) continue;

        const idx = rowOff + gx;
        // Walls facing the light receive a crisp rim so cavern silhouettes read clearly
        const wallAtten = opaqueCache[idx] === 1 ? 0.88 : 1.0;
        const contrib = falloff * wallAtten;
        accumR[idx] += light.color[0] * contrib;
        accumG[idx] += light.color[1] * contrib;
        accumB[idx] += light.color[2] * contrib;
      }
    }
  }

  for (let i = 0; i < size * size; i++) {
    // Soft Reinhard-like highlight shoulder so overlapping torches glow warmly without harsh clipping
    const r = accumR[i] / (1 + accumR[i] * 0.28);
    const g = accumG[i] / (1 + accumG[i] * 0.28);
    const b = accumB[i] / (1 + accumB[i] * 0.28);
    const off = i * 4;
    data[off] = Math.min(255, Math.max(0, Math.round(r * 255)));
    data[off + 1] = Math.min(255, Math.max(0, Math.round(g * 255)));
    data[off + 2] = Math.min(255, Math.max(0, Math.round(b * 255)));
    data[off + 3] = 255;
  }

  return { originX, originY, size, data };
}
