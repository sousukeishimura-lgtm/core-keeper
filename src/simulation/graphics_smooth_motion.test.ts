import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { getBiomeAtmosphere } from '../../shared/appearance';
import { BIOMES } from '../data/registry';
import { computeDirtySectorMaskForLocalTile } from '../engine/GameEngine';
import {
  GROUND_FX_CRYSTAL,
  GROUND_FX_LAVA,
  GROUND_FX_NORMAL,
  GROUND_FX_VOID,
  GROUND_FX_WATER,
  packGroundTileFx,
} from '../renderer/ChunkMeshManager';
import {
  createCharacterRigAnimOutput,
  createCharacterRigAnimState,
  createSmoothCameraState,
  sampleSmoothCameraShake,
  stepCharacterRigAnim,
  stepLocomotionVelocity,
  stepLocomotionVelocityInto,
  stepSmoothCamera,
} from './CharacterMotion';

test('[GfxMotion-1] zero-alloc rig/velocity APIs match parity and drive 2-segment cape lag, held-item follow-through, strafe bank, braking squash, and dash FOV kick', () => {
  // Velocity Into parity & reference reuse
  const velOut = { vx: 0, vy: 0 };
  const allocVel = stepLocomotionVelocity(1.2, -0.5, 0.8, 0.6, 5.4, 1 / 60);
  const intoVel = stepLocomotionVelocityInto(1.2, -0.5, 0.8, 0.6, 5.4, 1 / 60, velOut);
  assert.strictEqual(intoVel, velOut);
  assert.strictEqual(intoVel.vx, allocVel.vx);
  assert.strictEqual(intoVel.vy, allocVel.vy);

  // Rig Into parity & reference reuse
  const stateA = createCharacterRigAnimState(0);
  const stateB = createCharacterRigAnimState(0);
  const out = createCharacterRigAnimOutput();
  const sampleInput = {
    vx: 0,
    vy: 5.2,
    facingX: 0,
    facingY: 1,
    blocking: false,
    swinging: false,
    swingProgress: 0,
    dashing: false,
    elapsedSec: 1.0,
    reducedMotion: false,
  };
  const allocOut = stepCharacterRigAnim(stateA, sampleInput, 1 / 60);
  const reuseOut = stepCharacterRigAnim(stateB, sampleInput, 1 / 60, out);
  assert.strictEqual(reuseOut, out);
  assert.deepStrictEqual(reuseOut, allocOut);

  // 2-segment cape lag: tip responds more softly than upper cape when accelerating into sprint
  const capeState = createCharacterRigAnimState(0);
  const initTip = capeState.cloakTipPitchX;
  const initUpper = capeState.cloakPitchX;
  stepCharacterRigAnim(
    capeState,
    {
      vx: 0,
      vy: 6.0,
      facingX: 0,
      facingY: 1,
      blocking: false,
      swinging: false,
      swingProgress: 0,
      dashing: false,
      elapsedSec: 0.5,
      reducedMotion: false,
    },
    1 / 60,
    out,
  );
  const upperDelta = out.cloakPitchX - initUpper;
  const tipDelta = out.cloakTipPitchX - initTip;
  assert.ok(upperDelta > 0 && tipDelta > 0, 'both cape segments should react to motion');
  assert.ok(
    tipDelta < upperDelta,
    `lower cape segment should lag behind upper segment (tipDelta=${tipDelta}, upperDelta=${upperDelta})`,
  );

  // Held-item swing follow-through produces non-zero pitch & roll
  const swingState = createCharacterRigAnimState(0);
  for (let i = 0; i < 6; i++) {
    stepCharacterRigAnim(
      swingState,
      {
        vx: 0,
        vy: 0,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: true,
        swingProgress: 0.55,
        dashing: false,
        elapsedSec: 2 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
      out,
    );
  }
  assert.ok(Math.abs(out.heldItemPitchX) > 0.15, `expected swing pitch follow-through, got ${out.heldItemPitchX}`);
  assert.ok(Math.abs(out.heldItemRollZ) > 0.05, `expected swing roll follow-through, got ${out.heldItemRollZ}`);

  // Lateral strafe banking (facing +Z, moving +X)
  const strafeState = createCharacterRigAnimState(0);
  for (let i = 0; i < 12; i++) {
    stepCharacterRigAnim(
      strafeState,
      {
        vx: 5.4,
        vy: 0,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: false,
        elapsedSec: 3 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
      out,
    );
  }
  assert.ok(Math.abs(out.bodyRollZ) > 0.02, `expected lateral strafe bank, got ${out.bodyRollZ}`);

  // Hard-braking cushion squash (prevSpeed > 4.4 -> rawSpeed < 0.85)
  const preBrakeScaleY = out.scaleY;
  stepCharacterRigAnim(
    strafeState,
    {
      vx: 0,
      vy: 0,
      facingX: 0,
      facingY: 1,
      blocking: false,
      swinging: false,
      swingProgress: 0,
      dashing: false,
      elapsedSec: 3.3,
      reducedMotion: false,
    },
    1 / 60,
    out,
  );
  assert.ok(strafeState.stopSquash > 0.3, `expected braking cushion squash, got ${strafeState.stopSquash}`);
  assert.ok(out.scaleY < preBrakeScaleY, 'braking should immediately start compressing scaleY');
  for (let i = 1; i <= 5; i++) {
    stepCharacterRigAnim(
      strafeState,
      {
        vx: 0,
        vy: 0,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: false,
        elapsedSec: 3.3 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
      out,
    );
  }
  assert.ok(out.scaleY < 1, `expected compressed scaleY on brake, got ${out.scaleY}`);

  // Dash FOV kick (> 0 normally, 0 under reducedMotion)
  const dashState = createCharacterRigAnimState(0);
  const redDashState = createCharacterRigAnimState(0);
  const redOut = createCharacterRigAnimOutput();
  for (let i = 0; i < 10; i++) {
    stepCharacterRigAnim(
      dashState,
      {
        vx: 0,
        vy: 12.5,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: true,
        elapsedSec: 4 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
      out,
    );
    stepCharacterRigAnim(
      redDashState,
      {
        vx: 0,
        vy: 12.5,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: true,
        elapsedSec: 4 + i / 60,
        reducedMotion: true,
      },
      1 / 60,
      redOut,
    );
  }
  assert.ok(out.dashFovKick > 0.5, `expected dashFovKick > 0.5, got ${out.dashFovKick}`);
  assert.strictEqual(redOut.dashFovKick, 0);
});

test('[GfxMotion-2] sampleSmoothCameraShake is bounded, smooth, reuses out, and zeroes under low trauma or reducedMotion', () => {
  const buf = { x: 1, z: 1 };
  const zero = sampleSmoothCameraShake(0.004, 1.0, false, buf);
  assert.strictEqual(zero, buf);
  assert.strictEqual(zero.x, 0);
  assert.strictEqual(zero.z, 0);

  const reduced = sampleSmoothCameraShake(1.0, 1.25, true, buf);
  assert.strictEqual(reduced.x, 0);
  assert.strictEqual(reduced.z, 0);

  const trauma = 0.8;
  const maxAmp = trauma * trauma * 0.24;
  let prev = { x: 0, z: 0 };
  let maxJump = 0;
  for (let i = 0; i < 60; i++) {
    const t = i / 120;
    sampleSmoothCameraShake(trauma, t, false, buf);
    assert.ok(Math.abs(buf.x) <= maxAmp + 1e-9);
    assert.ok(Math.abs(buf.z) <= maxAmp + 1e-9);
    if (i > 0) {
      maxJump = Math.max(maxJump, Math.hypot(buf.x - prev.x, buf.z - prev.z));
    }
    prev = { x: buf.x, z: buf.z };
  }
  assert.ok(maxJump > 0 && maxJump < maxAmp, `expected smooth continuous shake delta, got ${maxJump}`);
});

test('[GfxMotion-3] getBiomeAtmosphere covers all 11 canonical BiomeIds and legacy aliases', () => {
  assert.strictEqual(BIOMES.length, 11);
  const hexRe = /^#[0-9a-f]{6}$/i;
  for (const b of BIOMES) {
    const atmo = getBiomeAtmosphere(b.id);
    assert.match(atmo.fogHex, hexRe, `${b.id} fogHex invalid`);
    assert.match(atmo.hemiSkyHex, hexRe, `${b.id} hemiSkyHex invalid`);
    assert.match(atmo.hemiGroundHex, hexRe, `${b.id} hemiGroundHex invalid`);
    assert.match(atmo.keyLightHex, hexRe, `${b.id} keyLightHex invalid`);
    assert.match(atmo.footstepDustHex, hexRe, `${b.id} footstepDustHex invalid`);
    assert.ok(Number.isFinite(atmo.fogDensity) && atmo.fogDensity > 0);
  }

  assert.deepStrictEqual(getBiomeAtmosphere('dirt_cavern'), getBiomeAtmosphere('primordial_dirt'));
  assert.deepStrictEqual(getBiomeAtmosphere('magma_core'), getBiomeAtmosphere('scorching_desert'));
  assert.deepStrictEqual(getBiomeAtmosphere('forgotten_ruins'), getBiomeAtmosphere('sunken_sea'));
});

test('[GfxMotion-4] packGroundTileFx matches GLSL unpacking and computeDirtySectorMaskForLocalTile flags neighbor seams cleanly', () => {
  const surfaceTypes = [
    GROUND_FX_NORMAL,
    GROUND_FX_WATER,
    GROUND_FX_LAVA,
    GROUND_FX_CRYSTAL,
    GROUND_FX_VOID,
  ];
  for (const surface of surfaceTypes) {
    for (let edge = 0; edge < 16; edge++) {
      const packed = packGroundTileFx(edge, surface);
      // Exact mirror of ChunkMeshManager ground fragment shader unpacking
      const fx = Math.floor(packed + 0.5);
      const unpackedSurface = Math.floor(fx / 16.0);
      const edgeMask = fx - unpackedSurface * 16.0;
      const edgeN = edgeMask % 2.0;
      const r1 = Math.floor(edgeMask * 0.5);
      const edgeE = r1 % 2.0;
      const r2 = Math.floor(r1 * 0.5);
      const edgeS = r2 % 2.0;
      const edgeW = Math.floor(r2 * 0.5);

      assert.strictEqual(unpackedSurface, surface);
      assert.strictEqual(edgeN, edge & 1);
      assert.strictEqual(edgeE, (edge >> 1) & 1);
      assert.strictEqual(edgeS, (edge >> 2) & 1);
      assert.strictEqual(edgeW, (edge >> 3) & 1);
    }
  }

  // Interior tile marks only its own sector (1, 1) -> bit 5
  assert.strictEqual(computeDirtySectorMaskForLocalTile(20, 20), 1 << (1 * 4 + 1));

  // Top-left chunk corner (0, 0) must NOT wrap outside [0..3]
  assert.strictEqual(computeDirtySectorMaskForLocalTile(0, 0), 1 << 0);

  // Bottom-right chunk corner (63, 63) must NOT wrap outside [0..3]
  assert.strictEqual(computeDirtySectorMaskForLocalTile(63, 63), 1 << 15);

  // Interior sector seam (16, 16) flags (1,1), (0,1), and (1,0)
  assert.strictEqual(
    computeDirtySectorMaskForLocalTile(16, 16),
    (1 << 5) | (1 << 4) | (1 << 1),
  );

  // Interior sector seam (15, 31) flags (0,1), (1,1), and (0,2)
  assert.strictEqual(
    computeDirtySectorMaskForLocalTile(15, 31),
    (1 << 4) | (1 << 5) | (1 << 8),
  );
});

test('[GfxMotion-5] Graphics enhancements and Opt-5 optimization invariants coexist across renderers and GameEngine', () => {
  const chunkMeshSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/ChunkMeshManager.ts'),
    'utf8',
  );
  assert.match(chunkMeshSrc, /attribute float aTileFx;/);
  assert.match(chunkMeshSrc, /uniform vec3 uFogColor;/);
  assert.match(chunkMeshSrc, /public setAtmosphere\(/);
  assert.match(chunkMeshSrc, /isWall \? 'attribute vec4 aUvFront;/);
  assert.match(chunkMeshSrc, /if \(glowWeight > 0\.001\)/);
  assert.match(chunkMeshSrc, /freezeStaticProp\(/);
  assert.match(chunkMeshSrc, /initIdentityInstanceMatrices\(/);
  assert.doesNotMatch(chunkMeshSrc, /gUvFront|gUvOverlay/);

  const sceneSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/SceneRenderer.ts'),
    'utf8',
  );
  assert.match(sceneSrc, /cloakLowerPivot/);
  assert.match(sceneSrc, /private dropPool:/);
  assert.match(sceneSrc, /private readonly rigAnimOut:/);
  assert.match(sceneSrc, /sampleSmoothCameraShake\(/);
  for (const poolName of ['projectilePool', 'slashBurstPool', 'ringBurstPool', 'dashGhostPool']) {
    assert.match(sceneSrc, new RegExp(`private ${poolName}:`), `missing ${poolName}`);
  }
  assert.match(sceneSrc, /const CORE_RELIC_KEYS =/);
  assert.match(sceneSrc, /this\.chunkMeshes\.animateProps\(elapsedSec, focusX, focusZ\)/);
  assert.match(sceneSrc, /this\.envMapTarget\s*=\s*pmrem\.fromScene\(/);

  const cattleSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/CattleRenderer.ts'),
    'utf8',
  );
  assert.match(cattleSrc, /private matPool = new Map</);
  assert.match(cattleSrc, /dampAngle\(/);

  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
    'utf8',
  );
  assert.match(engineSrc, /stepLocomotionVelocityInto\(/);
  assert.match(engineSrc, /computeDirtySectorMaskForLocalTile\(/);
  assert.match(engineSrc, /this\.renderer\.setFootstepTint\(/);
});

test('[GfxMotion-6] 20,000 zero-alloc animation + camera frames stay well under 500ms budget', () => {
  const animState = createCharacterRigAnimState(0);
  const animOut = createCharacterRigAnimOutput();
  const camState = createSmoothCameraState(0, 0);
  const shakeOut = { x: 0, z: 0 };
  const input = {
    vx: 4.5,
    vy: 2.2,
    facingX: 0.9,
    facingY: 0.44,
    blocking: false,
    swinging: true,
    swingProgress: 0.4,
    dashing: false,
    elapsedSec: 0,
    reducedMotion: false,
  };

  const t0 = performance.now();
  for (let i = 0; i < 20000; i++) {
    input.elapsedSec = i * (1 / 120);
    input.swingProgress = (i % 60) / 60;
    stepCharacterRigAnim(animState, input, 1 / 120, animOut);
    stepSmoothCamera(camState, animState.walkPhase * 0.1, i * 0.0002, input.vx, input.vy, 1 / 120, false);
    sampleSmoothCameraShake(0.35, input.elapsedSec, false, shakeOut);
  }
  const elapsedMs = performance.now() - t0;
  assert.ok(Number.isFinite(animOut.cloakTipPitchX));
  assert.ok(Number.isFinite(camState.x));
  assert.ok(Number.isFinite(shakeOut.x));
  assert.ok(elapsedMs < 500, `20,000 frames took ${elapsedMs.toFixed(1)}ms (> 500ms budget)`);
});
