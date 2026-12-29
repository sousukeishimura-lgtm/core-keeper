import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BASE_CAMERA_FOV_DEG,
  DASH_FOV_KICK_DEG,
  classifyFootstepSurface,
  computeEnemyHitReaction,
  computeHoverPulseScale,
  computeMineHitPitchMultiplier,
  stepDashFovKick,
} from './GameFeelMath';
import { AudioEngine } from '../engine/AudioEngine';
import { GroundId, OverlayId } from '../types/world';

test('[Unit B] classifyFootstepSurface distinguishes wood bridge, water/lava/slime, stone, and dirt', () => {
  assert.equal(classifyFootstepSurface(GroundId.Water, OverlayId.WoodBridge), 'wood');
  assert.equal(classifyFootstepSurface(GroundId.Water, OverlayId.None), 'water');
  assert.equal(classifyFootstepSurface(GroundId.Lava, OverlayId.None), 'water');
  assert.equal(classifyFootstepSurface(GroundId.Stone, OverlayId.None), 'stone');
  assert.equal(classifyFootstepSurface(GroundId.Sanctuary, OverlayId.None), 'stone');
  assert.equal(classifyFootstepSurface(GroundId.Dirt, OverlayId.None), 'dirt');
});

test('[Unit B] computeMineHitPitchMultiplier rises monotonically with damageStage and ore bonus', () => {
  const base = computeMineHitPitchMultiplier(0, false);
  const mid = computeMineHitPitchMultiplier(0.5, false);
  const nearBreak = computeMineHitPitchMultiplier(1.0, false);
  const oreMid = computeMineHitPitchMultiplier(0.5, true);

  assert.equal(base, 1.0);
  assert.ok(mid > base);
  assert.ok(nearBreak > mid);
  assert.ok(oreMid > mid);
  // Clamps out-of-range values safely
  assert.equal(computeMineHitPitchMultiplier(-5, false), base);
  assert.equal(computeMineHitPitchMultiplier(5, false), nearBreak);
});

test('[Unit B] stepDashFovKick decays smoothly and returns 0 under reducedMotion', () => {
  assert.equal(BASE_CAMERA_FOV_DEG, 36);
  assert.ok(DASH_FOV_KICK_DEG > 1.0 && DASH_FOV_KICK_DEG <= 2.5);
  assert.equal(stepDashFovKick(DASH_FOV_KICK_DEG, 0.016, true), 0);

  let offset: number = DASH_FOV_KICK_DEG;
  for (let i = 0; i < 60; i++) {
    const next = stepDashFovKick(offset, 0.016, false);
    assert.ok(next <= offset);
    offset = next;
  }
  assert.equal(offset, 0);
});

test('[Unit B] computeEnemyHitReaction and computeHoverPulseScale are bounded and zero-alloc', () => {
  const out = { scaleX: 1, scaleY: 1, scaleZ: 1, emissiveIntensity: 0 };
  const peak = computeEnemyHitReaction(0.14, 0.14, out);
  assert.equal(peak, out);
  assert.ok(peak.scaleX > 1.05 && peak.scaleY < 0.95 && peak.emissiveIntensity > 0.5);

  const rest = computeEnemyHitReaction(0, 0.14, out);
  assert.deepEqual(rest, { scaleX: 1, scaleY: 1, scaleZ: 1, emissiveIntensity: 0 });

  assert.ok(computeHoverPulseScale(0.12) > 1.05);
  assert.equal(computeHoverPulseScale(0), 1);
});

test('[Unit B] AudioEngine backward-compatible mining/footstep/shield/boss methods run safely headless', () => {
  const audio = new AudioEngine();
  assert.doesNotThrow(() => {
    audio.playMineHit(1.0, false, 1, 2);
    audio.playMineHit(1.0, false, 1, 2, { damageStage: 0.6, isOre: true });
    audio.playMineHit(1.0, false, 1, { damageStage: 0.8, isOre: true });
    audio.playWallBreak(1.0, 1, 2);
    audio.playWallBreak(1.0, 1, 2, { isOre: true });
    audio.playFootstep();
    audio.playFootstep('stone');
    audio.playFootstep('wood');
    audio.playFootstep('water');
    audio.playShieldBlock();
    audio.playBossDefeatFanfare();
    audio.dispose();
  });
});
