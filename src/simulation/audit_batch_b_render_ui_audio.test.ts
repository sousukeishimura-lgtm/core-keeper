import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { AdaptiveDprController } from '../renderer/AdaptiveDpr';
import { sampleLightmapBilinear } from '../../shared/appearance';
import { OnlineCombatSystem } from '../../server/OnlineCombatSystem';
import { packCell, GroundId, WallId, OverlayId } from '../types/world';

const ROOT = process.cwd();

test('[B-1] AdaptiveDprController upscales with 60Hz frameWorkMs and updates native DPR cap', () => {
  const ctrl = new AdaptiveDprController({ nativeDpr: 2.0, isSoftwareGl: false });
  assert.equal(ctrl.getCurrentDpr(), 2.0);

  // Trigger downscale with >20ms frames for >1.5s
  let dpr: number | null = null;
  for (let i = 0; i < 120; i++) {
    const next = ctrl.step(26, 0.02);
    if (next !== null) dpr = next;
  }
  assert.equal(dpr, 1.5);
  assert.equal(ctrl.getCurrentDpr(), 1.5);

  // Simulate cooldown (3s) + sustained low frameWorkMs (<13.5ms for >4s) -> upscales back to 2.0
  let upscaled: number | null = null;
  for (let i = 0; i < 500; i++) {
    const next = ctrl.step(6.0, 0.0167);
    if (next !== null) upscaled = next;
  }
  assert.equal(upscaled, 2.0);
  assert.equal(ctrl.getCurrentDpr(), 2.0);

  // Moving to a 1.0x monitor lowers cap cleanly
  const capped = ctrl.updateNativeDpr(1.0);
  assert.equal(capped, 1.0);
  assert.equal(ctrl.getCurrentDpr(), 1.0);
});

test('[B-2] sampleLightmapBilinear aligns texel centers at (origin + idx + 0.5)', () => {
  const size = 4;
  const originX = 10;
  const originY = 20;
  const data = new Uint8Array(size * size * 4);
  // Put bright pixel at texel (1, 2) -> world center (11.5, 22.5)
  const idx = (2 * size + 1) * 4;
  data[idx] = 255;
  data[idx + 1] = 255;
  data[idx + 2] = 255;
  data[idx + 3] = 255;

  const out = { r: 0, g: 0, b: 0 };
  sampleLightmapBilinear(data, originX, originY, size, 11.5, 22.5, 0, 0, 0, out);
  const peak = out.r;
  assert.ok(peak > 0.99, `expected peak at texel center (11.5, 22.5), got ${peak}`);

  // Halfway between (1, 2) and (2, 2) -> world (12.0, 22.5) should be ~0.5 * peak
  sampleLightmapBilinear(data, originX, originY, size, 12.0, 22.5, 0, 0, 0, out);
  assert.ok(
    Math.abs(out.r - peak * 0.5) < 0.02,
    `expected ~${(peak * 0.5).toFixed(3)} at midpoint (12.0, 22.5), got ${out.r}`,
  );
});

test('[B-3] OnlineCombatSystem substepped projectiles cannot tunnel through a 1-tile wall', () => {
  const openCell = packCell(GroundId.Dirt, WallId.None, OverlayId.None);
  const wallCell = packCell(GroundId.Dirt, WallId.Stone, OverlayId.None);
  const combat = new OnlineCombatSystem({
    getWorldConfig: () => ({ seed: 42, biomeChaos: 0, oreDensity: 1, cavernDensity: 1 }),
    getSimTimeSec: () => 1,
    getPlayers: () => [],
    getTile: (tx, ty) => (tx === 5 && ty === 0 ? wallCell : openCell),
    getLoadedTileFast: (tx, ty) => (tx === 5 && ty === 0 ? wallCell : openCell),
    onPlayerDamaged: () => {},
    onPlayerPickupItem: () => 0,
    onDefeatedBossChanged: () => {},
    broadcastEventAt: () => {},
    sendEventToPlayer: () => {},
  });

  // Inject a fast projectile heading straight into the 1-tile wall at tx=5
  const projList = (combat as unknown as {
    projectiles: Array<{
      id: number;
      owner: 'player' | 'enemy';
      ownerId: string;
      x: number;
      y: number;
      vx: number;
      vy: number;
      damage: number;
      radius: number;
      life: number;
      colorHex: string;
    }>;
  }).projectiles;

  projList.push({
    id: 1,
    owner: 'player',
    ownerId: 'p1',
    x: 4.5,
    y: 0.5,
    vx: 30, // 1.5 tiles per 50ms tick — would tunnel across tx=5 without substepping
    vy: 0,
    damage: 20,
    radius: 0.25,
    life: 2.0,
    colorHex: '#ffffff',
  });

  combat.step(0.05);
  assert.equal(projList.length, 0, 'fast projectile should collide with 1-tile wall and be removed');
});

test('[B-4] Service worker uses opt-in SKIP_WAITING and server sets Cache-Control headers', () => {
  const swSrc = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  assert.match(swSrc, /SKIP_WAITING/, 'sw.js should support opt-in SKIP_WAITING');
  assert.match(swSrc, /caches\.open\(CACHE_NAME\)/, 'sw.js should scope cache lookups to CACHE_NAME');
  const installBlock = swSrc.match(/addEventListener\('install'[\s\S]*?\}\);/);
  assert.ok(installBlock, 'sw.js should define an install event listener');
  assert.doesNotMatch(
    installBlock[0],
    /self\.skipWaiting\(\)/,
    'sw.js must not unconditionally call self.skipWaiting() during install',
  );

  const serverSrc = fs.readFileSync(path.join(ROOT, 'server/server.ts'), 'utf8');
  assert.match(serverSrc, /Cache-Control/, 'server.ts should configure Cache-Control headers');
  assert.match(serverSrc, /immutable/, 'server.ts should mark hashed assets immutable');
});

test('[B-5] Modal focus trap avoids effect churn and ChunkMeshManager keeps GLSL ES 1.00 idioms', () => {
  const trapSrc = fs.readFileSync(path.join(ROOT, 'src/ui/useModalFocusTrap.ts'), 'utf8');
  assert.match(trapSrc, /onCloseRef/, 'useModalFocusTrap should stabilize onClose via ref');
  assert.match(trapSrc, /e\.key === 'Tab'/, 'useModalFocusTrap should trap Tab focus');

  const chunkSrc = fs.readFileSync(path.join(ROOT, 'src/renderer/ChunkMeshManager.ts'), 'utf8');
  assert.match(chunkSrc, /fogD \* fogD/, 'ChunkMeshManager should use fogD * fogD instead of pow');
  assert.match(
    chunkSrc,
    /vNormal\.xz \* 0\.5/,
    'ChunkMeshManager wall blockVar should offset along vNormal.xz * 0.5',
  );
});
