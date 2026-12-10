import assert from 'node:assert/strict';
import test from 'node:test';
import {
  computePinchZoom,
  computeTapHoldMoveVector,
  computeVirtualStickVector,
  resolveMobileContextAction,
  selectSmartMobileTarget,
} from './TouchControlMath';

test('Virtual joystick enforces deadzone, smooth analog ramp, and circular clamping', () => {
  // Inside deadzone -> zero movement
  const dead = computeVirtualStickVector(5, 0, 56, 0.14);
  assert.equal(dead.active, false);
  assert.equal(dead.magnitude, 0);
  assert.equal(dead.x, 0);

  // Mid-tilt -> smooth partial analog speed
  const mid = computeVirtualStickVector(32, 0, 56, 0.14);
  assert.equal(mid.active, true);
  assert.ok(mid.magnitude > 0.4 && mid.magnitude < 0.65);
  assert.ok(mid.x > 0.4 && mid.x < 0.65);

  // Beyond maxRadius -> clamped to radius & magnitude = 1.0
  const full = computeVirtualStickVector(120, 120, 56, 0.14);
  assert.equal(full.active, true);
  assert.equal(full.magnitude, 1);
  assert.ok(Math.abs(Math.hypot(full.clampedDx, full.clampedDy) - 56) < 0.01);
  assert.ok(Math.abs(Math.hypot(full.x, full.y) - 1) < 0.01);
});

test('Smart mobile target locks onto nearest enemy in range and snaps to forward mineable wall', () => {
  const enemyTarget = selectSmartMobileTarget({
    playerX: 5.5,
    playerY: 5.5,
    facingX: 1,
    facingY: 0,
    aimRange: 6,
    miningReach: 2.8,
    preferCombat: true,
    enemies: [
      { x: 10.2, y: 5.6, radius: 0.4 },
      { x: 7.4, y: 5.5, radius: 0.4 },
    ],
    isMineableWallAt: () => false,
  });
  assert.equal(enemyTarget.kind, 'enemy');
  assert.equal(enemyTarget.wx, 7.4);

  const wallTarget = selectSmartMobileTarget({
    playerX: 5.5,
    playerY: 5.5,
    facingX: 0,
    facingY: -1,
    aimRange: 2.2,
    miningReach: 2.8,
    preferCombat: false,
    enemies: [],
    isMineableWallAt: (tx, ty) => (tx === 5 && ty === 4) || (tx === 5 && ty === 3) || (tx === 5 && ty === 6),
  });
  // Must lock onto (5, 4) — closest wall ahead — not farther (5, 3) or behind (5, 6)
  assert.equal(wallTarget.kind, 'wall');
  assert.equal(wallTarget.tx, 5);
  assert.equal(wallTarget.ty, 4);

  // Diagonal facing still picks closest wall in front rather than farther block
  const diagWall = selectSmartMobileTarget({
    playerX: 5.5,
    playerY: 5.5,
    facingX: 1,
    facingY: 0,
    aimRange: 2.2,
    miningReach: 2.8,
    preferCombat: false,
    enemies: [],
    isMineableWallAt: (tx, ty) => (tx === 6 && ty === 5) || (tx === 7 && ty === 5) || (tx === 4 && ty === 5),
  });
  assert.equal(diagWall.tx, 6);
  // Closest block ALWAYS wins (360°), even if a farther block sits straight ahead
  const nearest360 = selectSmartMobileTarget({
    playerX: 5.5,
    playerY: 5.5,
    facingX: 0,
    facingY: -1,
    aimRange: 2.2,
    miningReach: 2.8,
    preferCombat: false,
    enemies: [],
    isMineableWallAt: (tx, ty) => (tx === 5 && ty === 3) || (tx === 6 && ty === 5),
  });
  assert.equal(nearest360.kind, 'wall');
  assert.equal(nearest360.tx, 6);
  assert.equal(nearest360.ty, 5);
});

test('Mobile context action adapts labels to nearby stations, placeables, and food', () => {
  const cooking = resolveMobileContextAction({
    heldCategory: 'tool',
    nearbyInteractKind: 'cooking',
  });
  assert.equal(cooking.primaryLabel, '採掘');
  assert.equal(cooking.secondaryLabel, '調理');

  const place = resolveMobileContextAction({
    heldCategory: 'block',
    isPlaceable: true,
    nearbyInteractKind: null,
  });
  assert.equal(place.secondaryLabel, '設置');

  const staffEat = resolveMobileContextAction({
    heldCategory: 'weapon',
    isRangedWeapon: true,
    isConsumable: true,
    nearbyInteractKind: null,
  });
  assert.equal(staffEat.primaryLabel, '魔法');
  assert.equal(staffEat.secondaryLabel, '食べる');
});

test('Pinch zoom scales proportionally and respects min/max bounds', () => {
  assert.equal(computePinchZoom(100, 200, 2.0, 0.25, 12), 4.0);
  assert.equal(computePinchZoom(100, 10, 2.0, 0.25, 12), 0.25);
  assert.equal(computePinchZoom(50, 500, 5.0, 0.25, 12), 12);
});

test('Left pad tap-and-hold immediately moves toward middle-left or bottom-left tap', () => {
  // Compass center at (78, 660): tapping middle-left (78, 520) moves straight north (y = -1)
  const midLeftTap = computeTapHoldMoveVector(78, 520, 78, 660, 46, 0.12);
  assert.equal(midLeftTap.active, true);
  assert.ok(midLeftTap.y < -0.95);

  // Tapping bottom-left (28, 710) moves smoothly down-left
  const bottomLeftTap = computeTapHoldMoveVector(28, 710, 78, 660, 46, 0.12);
  assert.equal(bottomLeftTap.active, true);
  assert.ok(bottomLeftTap.x < -0.6 && bottomLeftTap.y > 0.6);
});
