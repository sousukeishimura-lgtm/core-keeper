import { LightSource } from '../types/world';

export interface LightGridOutput {
  originX: number;
  originY: number;
  size: number;
  data: Uint8Array; // RGBA bytes (size * size * 4)
}

interface LightSolverWorkPool {
  size: number;
  opaqueCache: Uint8Array;
  accumR: Float32Array;
  accumG: Float32Array;
  accumB: Float32Array;
}

let workPool: LightSolverWorkPool | null = null;

function getWorkPool(size: number): LightSolverWorkPool {
  if (!workPool || workPool.size !== size) {
    const count = size * size;
    workPool = {
      size,
      opaqueCache: new Uint8Array(count),
      accumR: new Float32Array(count),
      accumG: new Float32Array(count),
      accumB: new Float32Array(count),
    };
  }
  return workPool;
}

/**
 * Pure 2D grid line-of-sight wall occlusion test using true Amanatides-Woo supercover DDA.
 * Returns true if a ray from (x0, y0) to (x1, y1) is blocked by an intermediate wall or
 * passes directly through a sealed diagonal corner formed by two corner-touching walls.
 * The destination tile itself is allowed to be a wall so wall faces facing a light are lit.
 */
export function isRayOccluded(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  isOpaque: (tx: number, ty: number) => boolean,
): boolean {
  let tx = Math.floor(x0);
  let ty = Math.floor(y0);
  const startTx = tx;
  const startTy = ty;
  const targetTx = Math.floor(x1);
  const targetTy = Math.floor(y1);

  if (tx === targetTx && ty === targetTy) {
    return false;
  }

  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Number.POSITIVE_INFINITY;

  let tMaxX =
    stepX > 0
      ? (tx + 1 - x0) / dx
      : stepX < 0
        ? (tx - x0) / dx
        : Number.POSITIVE_INFINITY;
  let tMaxY =
    stepY > 0
      ? (ty + 1 - y0) / dy
      : stepY < 0
        ? (ty - y0) / dy
        : Number.POSITIVE_INFINITY;

  const EPS = 1e-9;
  const maxSteps = Math.abs(targetTx - startTx) + Math.abs(targetTy - startTy) + 2;

  for (let i = 0; i < maxSteps && (tx !== targetTx || ty !== targetTy); i++) {
    if (Math.abs(tMaxX - tMaxY) <= EPS) {
      // Exact diagonal corner crossing: check both adjacent corner-sharing cells
      // so light can never leak diagonally through two corner-touching walls.
      const flank1X = tx + stepX;
      const flank1Y = ty;
      const flank2X = tx;
      const flank2Y = ty + stepY;
      const flank1Blocked =
        !(flank1X === startTx && flank1Y === startTy) &&
        !(flank1X === targetTx && flank1Y === targetTy) &&
        isOpaque(flank1X, flank1Y);
      const flank2Blocked =
        !(flank2X === startTx && flank2Y === startTy) &&
        !(flank2X === targetTx && flank2Y === targetTy) &&
        isOpaque(flank2X, flank2Y);
      if (flank1Blocked && flank2Blocked) {
        return true;
      }
      tx += stepX;
      ty += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      tx += stepX;
      tMaxX += tDeltaX;
    } else {
      ty += stepY;
      tMaxY += tDeltaY;
    }

    if (tx === targetTx && ty === targetTy) {
      return false;
    }
    if (tx === startTx && ty === startTy) {
      continue;
    }
    if (isOpaque(tx, ty)) {
      return true;
    }
  }

  return false;
}

function isRayOccludedGrid(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  originX: number,
  originY: number,
  size: number,
  opaqueCache: Uint8Array,
  isOpaqueFallback: (tx: number, ty: number) => boolean,
): boolean {
  let tx = Math.floor(x0);
  let ty = Math.floor(y0);
  const startTx = tx;
  const startTy = ty;
  const targetTx = Math.floor(x1);
  const targetTy = Math.floor(y1);

  const adx = Math.abs(targetTx - startTx);
  const ady = Math.abs(targetTy - startTy);
  if (adx + ady <= 1) {
    return false;
  }

  const dx = x1 - x0;
  const dy = y1 - y0;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Number.POSITIVE_INFINITY;

  let tMaxX =
    stepX > 0
      ? (tx + 1 - x0) / dx
      : stepX < 0
        ? (tx - x0) / dx
        : Number.POSITIVE_INFINITY;
  let tMaxY =
    stepY > 0
      ? (ty + 1 - y0) / dy
      : stepY < 0
        ? (ty - y0) / dy
        : Number.POSITIVE_INFINITY;

  const EPS = 1e-9;
  const maxSteps = adx + ady + 2;

  for (let i = 0; i < maxSteps && (tx !== targetTx || ty !== targetTy); i++) {
    if (Math.abs(tMaxX - tMaxY) <= EPS) {
      const flank1X = tx + stepX;
      const flank1Y = ty;
      const flank2X = tx;
      const flank2Y = ty + stepY;
      let flank1Blocked = false;
      if (!(flank1X === startTx && flank1Y === startTy) && !(flank1X === targetTx && flank1Y === targetTy)) {
        const g1x = flank1X - originX;
        const g1y = flank1Y - originY;
        flank1Blocked =
          g1x >= 0 && g1y >= 0 && g1x < size && g1y < size
            ? opaqueCache[g1y * size + g1x] === 1
            : isOpaqueFallback(flank1X, flank1Y);
      }
      let flank2Blocked = false;
      if (
        flank1Blocked &&
        !(flank2X === startTx && flank2Y === startTy) &&
        !(flank2X === targetTx && flank2Y === targetTy)
      ) {
        const g2x = flank2X - originX;
        const g2y = flank2Y - originY;
        flank2Blocked =
          g2x >= 0 && g2y >= 0 && g2x < size && g2y < size
            ? opaqueCache[g2y * size + g2x] === 1
            : isOpaqueFallback(flank2X, flank2Y);
      }
      if (flank1Blocked && flank2Blocked) {
        return true;
      }
      tx += stepX;
      ty += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      tx += stepX;
      tMaxX += tDeltaX;
    } else {
      ty += stepY;
      tMaxY += tDeltaY;
    }

    if (tx === targetTx && ty === targetTy) {
      return false;
    }
    if (tx === startTx && ty === startTy) {
      continue;
    }
    const gx = tx - originX;
    const gy = ty - originY;
    const blocked =
      gx >= 0 && gy >= 0 && gx < size && gy < size
        ? opaqueCache[gy * size + gx] === 1
        : isOpaqueFallback(tx, ty);
    if (blocked) {
      return true;
    }
  }

  return false;
}

function isRayOccludedLocalFast(
  lx0: number,
  ly0: number,
  startLx: number,
  startLy: number,
  targetLx: number,
  targetLy: number,
  size: number,
  opaqueCache: Uint8Array,
): boolean {
  let tx = startLx;
  let ty = startLy;
  const adx = Math.abs(targetLx - startLx);
  const ady = Math.abs(targetLy - startLy);
  if (adx + ady <= 1) {
    return false;
  }

  const dx = targetLx + 0.5 - lx0;
  const dy = targetLy + 0.5 - ly0;
  const stepX = dx > 0 ? 1 : dx < 0 ? -1 : 0;
  const stepY = dy > 0 ? 1 : dy < 0 ? -1 : 0;

  const tDeltaX = stepX !== 0 ? Math.abs(1 / dx) : Number.POSITIVE_INFINITY;
  const tDeltaY = stepY !== 0 ? Math.abs(1 / dy) : Number.POSITIVE_INFINITY;

  let tMaxX =
    stepX > 0
      ? (tx + 1 - lx0) / dx
      : stepX < 0
        ? (tx - lx0) / dx
        : Number.POSITIVE_INFINITY;
  let tMaxY =
    stepY > 0
      ? (ty + 1 - ly0) / dy
      : stepY < 0
        ? (ty - ly0) / dy
        : Number.POSITIVE_INFINITY;

  const EPS = 1e-9;
  const maxSteps = adx + ady + 2;

  for (let i = 0; i < maxSteps && (tx !== targetLx || ty !== targetLy); i++) {
    if (Math.abs(tMaxX - tMaxY) <= EPS) {
      const flank1X = tx + stepX;
      const flank1Y = ty;
      const flank2X = tx;
      const flank2Y = ty + stepY;
      const flank1Blocked =
        !(flank1X === startLx && flank1Y === startLy) &&
        !(flank1X === targetLx && flank1Y === targetLy) &&
        opaqueCache[flank1Y * size + flank1X] === 1;
      if (
        flank1Blocked &&
        !(flank2X === startLx && flank2Y === startLy) &&
        !(flank2X === targetLx && flank2Y === targetLy) &&
        opaqueCache[flank2Y * size + flank2X] === 1
      ) {
        return true;
      }
      tx += stepX;
      ty += stepY;
      tMaxX += tDeltaX;
      tMaxY += tDeltaY;
    } else if (tMaxX < tMaxY) {
      tx += stepX;
      tMaxX += tDeltaX;
    } else {
      ty += stepY;
      tMaxY += tDeltaY;
    }

    if (tx === targetLx && ty === targetLy) {
      return false;
    }
    if (tx === startLx && ty === startLy) {
      continue;
    }
    if (opaqueCache[ty * size + tx] === 1) {
      return true;
    }
  }

  return false;
}

/**
 * Computes a wall-occluded dynamic lightmap over a (size x size) tile window
 * centered on (centerX, centerY). Written into an RGBA Uint8Array for GPU DataTexture upload.
 * Reuses internal size-keyed work buffers to avoid per-frame GC churn.
 */
export function solveDynamicLightMap(
  centerX: number,
  centerY: number,
  size: number,
  ambient: [number, number, number],
  lights: LightSource[],
  isOpaque: (tx: number, ty: number) => boolean,
  outBuffer?: Uint8Array,
  fillOpacityGrid?: (originX: number, originY: number, size: number, outOpaque: Uint8Array) => void,
): LightGridOutput {
  const half = Math.floor(size / 2);
  const originX = Math.floor(centerX) - half;
  const originY = Math.floor(centerY) - half;
  const count = size * size;
  const byteLen = count * 4;
  const data = outBuffer && outBuffer.length === byteLen ? outBuffer : new Uint8Array(byteLen);

  const pool = getWorkPool(size);
  const { opaqueCache, accumR, accumG, accumB } = pool;

  if (fillOpacityGrid) {
    fillOpacityGrid(originX, originY, size, opaqueCache);
  } else {
    // Pre-build local opacity cache to avoid repeated chunk lookups during raymarch
    for (let gy = 0; gy < size; gy++) {
      const ty = originY + gy;
      const rowOff = gy * size;
      for (let gx = 0; gx < size; gx++) {
        opaqueCache[rowOff + gx] = isOpaque(originX + gx, ty) ? 1 : 0;
      }
    }
  }

  accumR.fill(ambient[0]);
  accumG.fill(ambient[1]);
  accumB.fill(ambient[2]);

  for (let li = 0; li < lights.length; li++) {
    const light = lights[li];
    const r = light.radius;
    if (r <= 0.1 || light.intensity <= 0.01) continue;

    // Conservative effective cutoff radius so zero tiles with falloff > 0.008 are skipped
    const minNorm = Math.sqrt(0.0079 / light.intensity);
    if (minNorm >= 1) continue;
    const effR = r * (1 - minNorm);
    const effRSq = effR * effR;

    const minGx = Math.max(0, Math.floor(light.x - effR) - originX);
    const maxGx = Math.min(size - 1, Math.ceil(light.x + effR) - originX);
    const minGy = Math.max(0, Math.floor(light.y - effR) - originY);
    const maxGy = Math.min(size - 1, Math.ceil(light.y + effR) - originY);
    if (minGx > maxGx || minGy > maxGy) continue;

    const invR = 1 / r;
    const startLx = Math.floor(light.x) - originX;
    const startLy = Math.floor(light.y) - originY;
    const lightInsideGrid = startLx >= 0 && startLx < size && startLy >= 0 && startLy < size;
    const lx0 = light.x - originX;
    const ly0 = light.y - originY;
    const lightIntensity = light.intensity;
    const lightR = light.color[0];
    const lightG = light.color[1];
    const lightB = light.color[2];

    for (let gy = minGy; gy <= maxGy; gy++) {
      const worldTy = originY + gy;
      const ty = worldTy + 0.5;
      const dy = ty - light.y;
      const dySq = dy * dy;
      const rowOff = gy * size;
      for (let gx = minGx; gx <= maxGx; gx++) {
        const worldTx = originX + gx;
        const tx = worldTx + 0.5;
        const dx = tx - light.x;
        const distSq = dx * dx + dySq;
        if (distSq >= effRSq) continue;

        const dist = Math.sqrt(distSq);
        const norm = 1 - dist * invR;
        const falloff = norm * norm * lightIntensity;
        if (falloff <= 0.008) continue;

        const occluded = lightInsideGrid
          ? isRayOccludedLocalFast(lx0, ly0, startLx, startLy, gx, gy, size, opaqueCache)
          : isRayOccludedGrid(light.x, light.y, tx, ty, originX, originY, size, opaqueCache, isOpaque);
        if (occluded) {
          continue;
        }

        const idx = rowOff + gx;
        // Walls facing the light receive a crisp rim so cavern silhouettes read clearly
        const wallAtten = opaqueCache[idx] === 1 ? 0.88 : 1.0;
        const contrib = falloff * wallAtten;
        accumR[idx] += lightR * contrib;
        accumG[idx] += lightG * contrib;
        accumB[idx] += lightB * contrib;
      }
    }
  }

  for (let i = 0; i < count; i++) {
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
