import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { getOverlayDef } from '../data/registry';
import { OverlayId } from '../types/world';
import { solveDynamicLightMap } from './LightingSolver';

describe('Torch wide-radius lighting', () => {
  it('configures placed torches with a wide lightEmission tile radius (>= 14 tiles)', () => {
    const torchDef = getOverlayDef(OverlayId.Torch);
    assert.ok(torchDef, 'Torch overlay definition should exist');
    assert.ok(
      torchDef.lightEmission >= 14,
      `Expected torch lightEmission >= 14 tiles, got ${torchDef.lightEmission}`,
    );
    assert.ok(
      torchDef.lightColor[0] > 0.8 && torchDef.lightColor[1] > 0.5,
      'Torch lightColor should be warm amber',
    );
  });

  it('illuminates open cavern tiles 10 tiles away while preserving crisp wall shadows', () => {
    const torchDef = getOverlayDef(OverlayId.Torch)!;
    const size = 48;
    const originX = -24;
    const originY = -24;
    const data = new Uint8Array(size * size * 4);

    // Solid vertical wall at x = -4, blocking light toward x = -8
    const isWall = (tx: number, ty: number) => tx === -4 && Math.abs(ty) <= 6;

    const out = solveDynamicLightMap(
      0,
      0,
      size,
      [0.08, 0.08, 0.1],
      [
        {
          x: 0.5,
          y: 0.5,
          radius: torchDef.lightEmission,
          intensity: 1.48,
          color: torchDef.lightColor,
          flicker: 0,
        },
      ],
      isWall,
      data,
    );
    assert.equal(out.originX, originX);
    assert.equal(out.originY, originY);

    const sampleR = (tx: number, ty: number) => {
      const ix = tx - originX;
      const iy = ty - originY;
      return data[(iy * size + ix) * 4];
    };

    const nearTorchR = sampleR(1, 0);
    const farOpenR = sampleR(10, 0);
    const ambientR = sampleR(22, 22);
    const behindWallR = sampleR(-8, 0);

    assert.ok(nearTorchR > 160, `Expected bright light near torch, got R=${nearTorchR}`);
    assert.ok(
      farOpenR > ambientR + 20,
      `Expected wide torch illumination 10 tiles away (got R=${farOpenR}, ambient=${ambientR})`,
    );
    assert.ok(
      behindWallR < farOpenR,
      `Expected solid wall to occlude torch light (behindWall=${behindWallR}, open=${farOpenR})`,
    );
  });
});
