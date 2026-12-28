import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createCharacterRigAnimState,
  createSmoothCameraState,
  dampAngle,
  dampScalar,
  stepCharacterRigAnim,
  stepLocalPositionWithCornerSlide,
  stepLocomotionVelocity,
  stepSmoothCamera,
  wrapAngleRad,
} from './CharacterMotion';

test('dampScalar and dampAngle are framerate-independent and wrap shortest arc across +-PI', () => {
  const single = dampScalar(0, 10, 12, 0.05);
  let stepped = 0;
  for (let i = 0; i < 5; i++) {
    stepped = dampScalar(stepped, 10, 12, 0.01);
  }
  assert.ok(Math.abs(single - stepped) < 1e-12, `Expected ${single} === ${stepped}`);

  assert.ok(Math.abs(wrapAngleRad(Math.PI * 3) - Math.PI) < 1e-12);
  assert.ok(Math.abs(wrapAngleRad(-Math.PI) - Math.PI) < 1e-12);
  assert.ok(wrapAngleRad(0) === 0);

  // Turning from 170deg to -170deg crosses +PI (20deg CCW), never sweeping 340deg backward
  const start = (170 * Math.PI) / 180;
  const target = (-170 * Math.PI) / 180;
  const res = dampAngle(start, target, 20, 0.016);
  assert.ok(res.angularVel > 0, `Expected positive CCW angularVel, got ${res.angularVel}`);
  assert.ok(Math.abs(res.delta) < (20 * Math.PI) / 180);

  const singleAng = dampAngle(start, target, 14, 0.05);
  let cur = start;
  for (let i = 0; i < 5; i++) {
    cur = dampAngle(cur, target, 14, 0.01).angle;
  }
  assert.ok(Math.abs(wrapAngleRad(singleAng.angle - cur)) < 1e-12);
});

test('stepLocomotionVelocity accelerates smoothly, turns crisply on reversal, stops cleanly, and bleeds dash momentum', () => {
  let vx = 0;
  let vy = 0;
  const maxSpeed = 5.4;

  // Accelerate east
  for (let i = 0; i < 12; i++) {
    const next = stepLocomotionVelocity(vx, vy, 1, 0, maxSpeed, 1 / 60);
    vx = next.vx;
    vy = next.vy;
  }
  assert.ok(vx > 4.5 && vx <= maxSpeed);
  assert.equal(vy, 0);

  // Sharp reversal turns faster (higher deltaV) than forward acceleration from rest
  const accelFromRest = stepLocomotionVelocity(0, 0, 1, 0, maxSpeed, 1 / 60);
  const reverseStep = stepLocomotionVelocity(maxSpeed, 0, -1, 0, maxSpeed, 1 / 60);
  const restDeltaNorm = Math.abs(accelFromRest.vx - 0) / maxSpeed;
  const revDeltaNorm = Math.abs(reverseStep.vx - maxSpeed) / (maxSpeed * 2);
  assert.ok(revDeltaNorm > restDeltaNorm, 'Reversal should damp faster than normal acceleration');

  // Stop decays cleanly to exact zero
  let stopVx = maxSpeed;
  let stopVy = 0;
  for (let i = 0; i < 60; i++) {
    const next = stepLocomotionVelocity(stopVx, stopVy, 0, 0, maxSpeed, 1 / 60);
    stopVx = next.vx;
    stopVy = next.vy;
  }
  assert.equal(stopVx, 0);
  assert.equal(stopVy, 0);

  // Post-dash bleed decays smoothly toward walk speed without hard pop
  const bleed1 = stepLocomotionVelocity(12.5, 0, 1, 0, maxSpeed, 1 / 60);
  assert.ok(bleed1.vx < 12.5 && bleed1.vx > maxSpeed);
});

test('stepLocalPositionWithCornerSlide glides past single-sided doorway corners on X and Y, stops on flat walls, and prevents dash tunneling', () => {
  // Wall at tile (2, 2); player approaching east near bottom edge clips corner by ~0.18
  const solidCorner = (wx: number, wy: number) => {
    const r = 0.28;
    const minX = Math.floor(wx - r);
    const maxX = Math.floor(wx + r);
    const minY = Math.floor(wy - r);
    const maxY = Math.floor(wy + r);
    for (let ty = minY; ty <= maxY; ty++) {
      for (let tx = minX; tx <= maxX; tx++) {
        if (tx === 2 && ty === 2) return false;
      }
    }
    return true;
  };

  // Approach X=1.70, Y=3.02 heading East -> overlaps tile (2, 2) by 0.26; only +Y clears
  const slideX = stepLocalPositionWithCornerSlide(1.7, 3.02, 0.2, 0, 0.28, solidCorner);
  assert.equal(slideX.cornerSlid, true);
  assert.ok(slideX.y > 3.02, `Expected +Y slide, got y=${slideX.y}`);
  assert.equal(solidCorner(slideX.x, slideX.y), true);

  // Approach X=3.02, Y=1.70 heading South -> overlaps tile (2, 2) by 0.26; only +X clears
  const slideY = stepLocalPositionWithCornerSlide(3.02, 1.7, 0, 0.2, 0.28, solidCorner);
  assert.equal(slideY.cornerSlid, true);
  assert.ok(slideY.x > 3.02, `Expected +X slide, got x=${slideY.x}`);
  assert.equal(solidCorner(slideY.x, slideY.y), true);

  // Flat solid wall at x >= 2 blocks cleanly without sliding
  const flatWall = (wx: number, _wy: number) => wx + 0.28 < 2;
  const blocked = stepLocalPositionWithCornerSlide(1.7, 2.5, 0.2, 0, 0.28, flatWall);
  assert.equal(blocked.cornerSlid, false);
  assert.equal(blocked.blockedX, true);
  assert.equal(blocked.x, 1.7);

  // Fast dash (3.0 tiles) cannot tunnel through 1-tile vertical wall at x in [3, 4)
  const thinWall = (wx: number, _wy: number) => Math.floor(wx + 0.28) !== 3 && Math.floor(wx - 0.28) !== 3;
  const dashed = stepLocalPositionWithCornerSlide(1.5, 0.5, 3.0, 0, 0.28, thinWall);
  assert.ok(dashed.x < 3, `Expected player stopped before x=3 wall, got x=${dashed.x}`);
});

test('stepCharacterRigAnim is continuous across speed=0.12, detects footsteps, stretches on dash, squashes on landing, and settles idle', () => {
  const anim = createCharacterRigAnimState(0);

  // Continuity around legacy 0.12 speed cutoff (no cloak or leg pop)
  const below = stepCharacterRigAnim(
    anim,
    {
      vx: 0,
      vy: 0.11,
      facingX: 0,
      facingY: 1,
      blocking: false,
      swinging: false,
      swingProgress: 0,
      dashing: false,
      elapsedSec: 1.0,
      reducedMotion: false,
    },
    1 / 60,
  );
  const above = stepCharacterRigAnim(
    anim,
    {
      vx: 0,
      vy: 0.13,
      facingX: 0,
      facingY: 1,
      blocking: false,
      swinging: false,
      swingProgress: 0,
      dashing: false,
      elapsedSec: 1 + 1 / 60,
      reducedMotion: false,
    },
    1 / 60,
  );
  assert.ok(Math.abs(above.cloakPitchX - below.cloakPitchX) < 0.03);
  assert.ok(Math.abs(above.leftLegRotX - below.leftLegRotX) < 0.03);

  // Walk cycle emits footstep events and smooth guard/swing transitions
  let footsteps = 0;
  let lastGuardArmX = 0;
  let lastSwingArmX = 0;
  for (let i = 0; i < 60; i++) {
    const out = stepCharacterRigAnim(
      anim,
      {
        vx: 0,
        vy: 5.4,
        facingX: 0,
        facingY: 1,
        blocking: i >= 20 && i < 40,
        swinging: i >= 45 && i < 55,
        swingProgress: i >= 45 && i < 55 ? (i - 45) / 10 : 0,
        dashing: false,
        elapsedSec: 2 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
    );
    if (out.footstepPlanted) footsteps++;
    if (i === 39) lastGuardArmX = out.leftArmRotX;
    if (i === 50) lastSwingArmX = out.rightArmRotX;
  }
  assert.ok(footsteps >= 1, `Expected at least 1 footstep plant, got ${footsteps}`);
  assert.ok(lastGuardArmX < -0.7, `Expected blocking leftArmX < -0.7, got ${lastGuardArmX}`);
  assert.ok(Math.abs(lastSwingArmX) > 0.4, `Expected active swing arm rotation, got ${lastSwingArmX}`);

  // Dash elongation + landing squash
  let dashOut = above;
  for (let i = 0; i < 12; i++) {
    dashOut = stepCharacterRigAnim(
      anim,
      {
        vx: 0,
        vy: 12.5,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: true,
        elapsedSec: 3 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
    );
  }
  assert.ok(dashOut.scaleZ > 1.05 && dashOut.scaleY < 0.98, 'Dash should elongate Z and compress Y');

  let maxLandingScaleX = dashOut.scaleX;
  let minLandingScaleY = dashOut.scaleY;
  for (let i = 0; i < 8; i++) {
    const landing = stepCharacterRigAnim(
      anim,
      {
        vx: 0,
        vy: 4.0,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: false,
        elapsedSec: 3.25 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
    );
    if (landing.scaleX > maxLandingScaleX) maxLandingScaleX = landing.scaleX;
    if (landing.scaleY < minLandingScaleY) minLandingScaleY = landing.scaleY;
  }
  assert.ok(
    minLandingScaleY < 0.96 && maxLandingScaleX > 1.0,
    `Landing after dash should squash Y and widen X (got maxX=${maxLandingScaleX}, minY=${minLandingScaleY})`,
  );

  // reducedMotion dampens secondary lean/stretch magnitudes
  const fullState = createCharacterRigAnimState(0);
  const reducedState = createCharacterRigAnimState(0);
  let fullOut = dashOut;
  let redOut = dashOut;
  for (let i = 0; i < 15; i++) {
    fullOut = stepCharacterRigAnim(
      fullState,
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
    );
    redOut = stepCharacterRigAnim(
      reducedState,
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
    );
  }
  assert.ok(redOut.bodyPitchX < fullOut.bodyPitchX, 'reducedMotion should dampen forward lean');
  assert.ok(Math.abs(redOut.scaleZ - 1) < Math.abs(fullOut.scaleZ - 1), 'reducedMotion should dampen stretch');

  // Stopping settles legs smoothly back to neutral stance
  let idleOut = fullOut;
  for (let i = 0; i < 90; i++) {
    idleOut = stepCharacterRigAnim(
      fullState,
      {
        vx: 0,
        vy: 0,
        facingX: 0,
        facingY: 1,
        blocking: false,
        swinging: false,
        swingProgress: 0,
        dashing: false,
        elapsedSec: 5 + i / 60,
        reducedMotion: false,
      },
      1 / 60,
    );
  }
  assert.ok(Math.abs(idleOut.leftLegRotX) < 0.01);
  assert.ok(Math.abs(idleOut.rightLegRotX) < 0.01);
  assert.ok(idleOut.strideBlend < 0.01);
});

test('stepSmoothCamera converges without overshoot, bounds look-ahead, honors reducedMotion, and snaps on teleports', () => {
  const cam = createSmoothCameraState(0, 0);
  // Step response to (4, 0) with 0 velocity -> never overshoots past 4
  for (let i = 0; i < 120; i++) {
    stepSmoothCamera(cam, 4, 0, 0, 0, 1 / 60, false);
    assert.ok(cam.x <= 4 + 1e-9, `Camera overshot target: x=${cam.x}`);
    assert.equal(cam.z, 0);
  }
  assert.ok(Math.abs(cam.x - 4) < 0.01);

  // Velocity look-ahead is bounded <= 0.38 tiles
  const lookCam = createSmoothCameraState(0, 0);
  for (let i = 0; i < 60; i++) {
    stepSmoothCamera(lookCam, 0, 0, 20, 20, 1 / 60, false);
  }
  const lookMag = Math.hypot(lookCam.lookAheadX, lookCam.lookAheadZ);
  assert.ok(lookMag > 0.3 && lookMag <= 0.3801, `Expected bounded look-ahead, got ${lookMag}`);

  // reducedMotion disables look-ahead completely
  const redCam = createSmoothCameraState(0, 0);
  for (let i = 0; i < 30; i++) {
    stepSmoothCamera(redCam, 0, 0, 20, 20, 1 / 60, true);
  }
  assert.equal(redCam.lookAheadX, 0);
  assert.equal(redCam.lookAheadZ, 0);

  // Teleport (> 8 tiles) snaps immediately and resets spring velocity
  stepSmoothCamera(lookCam, 50, -30, 0, 0, 1 / 60, false);
  assert.equal(lookCam.x, 50);
  assert.equal(lookCam.z, -30);
  assert.equal(lookCam.vx, 0);
  assert.equal(lookCam.vz, 0);
  assert.equal(lookCam.lookAheadX, 0);
  assert.equal(lookCam.lookAheadZ, 0);
});
