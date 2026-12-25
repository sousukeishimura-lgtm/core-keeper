import assert from 'node:assert/strict';
import test from 'node:test';
import {
  appearanceKey,
  extractPlayerAppearance,
  getAmbientParticleProfile,
  getSlashArcStyle,
  isRareDropItem,
  resolveHeldVisualKind,
  sampleLightmapBilinear,
  sanitizePlayerAppearance,
  wrapAmbientCoord,
} from '../../shared/appearance';
import { createEmptyLoadout } from '../data/registry';

test('extractPlayerAppearance reads held item and excludes broken armor/shield', () => {
  const loadout = createEmptyLoadout();
  loadout.helmet = { itemId: 'copper_helm', count: 1, durability: 20, maxDurability: 50 };
  loadout.chest = { itemId: 'copper_chest', count: 1, durability: 0, maxDurability: 50 };
  loadout.offhand = { itemId: 'wooden_shield', count: 1, durability: 10, maxDurability: 40 };

  const hotbar = [
    { itemId: 'copper_pickaxe', count: 1 },
    { itemId: 'torch', count: 5 },
  ];

  const app = extractPlayerAppearance(hotbar, 1, [loadout], 0);
  assert.equal(app.heldItemId, 'torch');
  assert.equal(app.helmetItemId, 'copper_helm');
  assert.equal(app.chestItemId, null); // broken excluded
  assert.equal(app.shieldItemId, 'wooden_shield');
  assert.equal(app.legsItemId, null);
  assert.equal(appearanceKey(app), 'torch|wooden_shield|copper_helm||');
});

test('sanitizePlayerAppearance rejects invalid item strings cleanly', () => {
  const sanitized = sanitizePlayerAppearance({
    heldItemId: 'copper_sword',
    shieldItemId: '../evil<script>',
    helmetItemId: '',
    chestItemId: '   iron_chest  ',
    legsItemId: 42,
  });
  assert.deepEqual(sanitized, {
    heldItemId: 'copper_sword',
    shieldItemId: null,
    helmetItemId: null,
    chestItemId: 'iron_chest',
    legsItemId: null,
  });
  assert.equal(sanitizePlayerAppearance(null), undefined);
});

test('resolveHeldVisualKind maps tools, weapons, lights, consumables, and blocks accurately', () => {
  assert.equal(resolveHeldVisualKind('torch'), 'torch');
  assert.equal(resolveHeldVisualKind('copper_pickaxe'), 'pickaxe');
  assert.equal(resolveHeldVisualKind('iron_sword'), 'sword');
  assert.equal(resolveHeldVisualKind('dirt_block'), 'block');
  assert.equal(resolveHeldVisualKind(null), 'none');
});

test('getSlashArcStyle returns distinct weapon arcs with valid durations', () => {
  const pick = getSlashArcStyle('pickaxe');
  const sword = getSlashArcStyle('sword');
  const axe = getSlashArcStyle('axe');
  const staff = getSlashArcStyle('staff');

  assert.ok(axe.outerRadius > pick.outerRadius);
  assert.ok(staff.arcSpan > sword.arcSpan);
  assert.ok(pick.durationSec > 0 && axe.durationSec > pick.durationSec);
});

test('getAmbientParticleProfile returns biome-specific particle tint and drift', () => {
  const cavern = getAmbientParticleProfile('dirt_cavern');
  const magma = getAmbientParticleProfile('magma_core');
  const ruins = getAmbientParticleProfile('forgotten_ruins');

  assert.notEqual(cavern.colorHex, magma.colorHex);
  assert.ok(magma.speedY > cavern.speedY);
  assert.equal(ruins.colorHex, '#38bdf8');
});

test('wrapAmbientCoord keeps particles anchored in world space independently of player movement', () => {
  const span = 28;
  const worldPos = 3.25;

  // Moving the focus within the visible window must leave the particle world coordinate unchanged
  assert.ok(Math.abs(wrapAmbientCoord(worldPos, 0.5, span) - worldPos) < 1e-9);
  assert.ok(Math.abs(wrapAmbientCoord(worldPos, 6.0, span) - worldPos) < 1e-9);
  assert.ok(Math.abs(wrapAmbientCoord(worldPos, -4.5, span) - worldPos) < 1e-9);

  // Moving far away wraps cleanly by an integer multiple of span into [focus - span/2, focus + span/2)
  const wrappedFar = wrapAmbientCoord(worldPos, 50.0, span);
  assert.ok(wrappedFar >= 50.0 - span / 2 && wrappedFar < 50.0 + span / 2);
  assert.ok(Math.abs(((wrappedFar - worldPos) % span + span) % span) < 1e-9);

  // Negative world and focus coordinates remain stationary inside window
  assert.ok(Math.abs(wrapAmbientCoord(-12.4, -18.0, span) - -12.4) < 1e-9);
});

test('isRareDropItem distinguishes boss cores/valuables from common blocks', () => {
  assert.equal(isRareDropItem('core_slime'), true);
  assert.equal(isRareDropItem('ancient_gem'), true);
  assert.equal(isRareDropItem('solar_greatsword'), true);
  assert.equal(isRareDropItem('dirt_block'), false);
});

test('sampleLightmapBilinear interpolates inside bounds and falls back outside', () => {
  const size = 2;
  // 2x2 RGBA: (0,0)=0, (1,0)=255, (0,1)=0, (1,1)=255 on red channel
  const data = new Uint8Array([
    0, 0, 0, 255,
    255, 128, 0, 255,
    0, 0, 0, 255,
    255, 128, 0, 255,
  ]);
  const out = { r: 0, g: 0, b: 0 };

  // Center sample at wx=1, wz=1 inside origin (0,0), size 2
  const lumMid = sampleLightmapBilinear(data, 0, 0, size, 1, 1, 0.1, 0.1, 0.1, out);
  assert.ok(out.r > 1.0 && out.r < 1.15);
  assert.ok(lumMid > 0.4);

  // Outside bounds falls back cleanly
  sampleLightmapBilinear(data, 0, 0, size, 50, 50, 0.06, 0.07, 0.11, out);
  assert.equal(out.r, 0.06);
  assert.equal(out.g, 0.07);
  assert.equal(out.b, 0.11);
});
