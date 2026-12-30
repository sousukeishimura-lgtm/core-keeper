import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

test('[Unit E][Visual] ChunkMeshManager ground shader enhances water glints and lava magma veins with GLSL 1.00 floats', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/ChunkMeshManager.ts'),
    'utf8',
  );
  assert.ok(src.includes('float waterGlint ='));
  assert.ok(src.includes('float depthTint ='));
  assert.ok(src.includes('float lavaVeins ='));
  assert.match(src, /isWall \? 'attribute vec4 aUvFront;/);
  assert.match(src, /if \(glowWeight > 0\.001\)/);
  // Ensure no bitwise ops leaked into shader code (ignore comments)
  const shaderStart = src.indexOf('private createTileShaderMaterial');
  const shaderEnd = src.indexOf('private createOverlayShaderMaterial');
  assert.ok(shaderStart > 0 && shaderEnd > shaderStart);
  const shaderCodeOnly = src
    .slice(shaderStart, shaderEnd)
    .split('\n')
    .filter((line) => !line.trim().startsWith('//'))
    .join('\n');
  assert.doesNotMatch(shaderCodeOnly, /[^&]&[^&]/);
});

test('[Unit E][Visual] SceneRenderer upgrades rare drop pillars and blends boss fight atmosphere with reducedMotion safety', () => {
  const src = fs.readFileSync(
    path.resolve(process.cwd(), 'src/renderer/SceneRenderer.ts'),
    'utf8',
  );
  assert.match(src, /new THREE\.CylinderGeometry\(0\.025,\s*0\.28,\s*2\.2/);
  assert.ok(src.includes('public setBossFightVisuals(active: boolean)'));
  assert.ok(src.includes('this.bossAtmosphereBlend'));
  assert.match(src, /this\.reducedMotion\s*\?\s*0\.28/);

  const engineSrc = fs.readFileSync(
    path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
    'utf8',
  );
  assert.ok(engineSrc.includes('this.renderer.setBossFightVisuals('));
});

test('[Unit E][Visual] Boss vignette CSS uses radial-gradient without backdrop-filter and HudOverlay renders it only during boss fights', () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
  assert.ok(css.includes('.abyss-boss-vignette'));
  assert.ok(css.includes('.abyss-boss-vignette-intense'));
  assert.match(css, /prefers-reduced-motion:\s*reduce/);
  assert.doesNotMatch(css, /backdrop-filter\s*:/i);

  const hud = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/HudOverlay.tsx'), 'utf8');
  assert.ok(hud.includes('data-testid="hud-boss-vignette"'));
  assert.ok(hud.includes('abyss-boss-vignette-intense'));
});

test('[Unit E][Bundle] vite.config.ts splits engine-renderer, engine-simulation, and engine-core chunks cleanly', () => {
  const viteSrc = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
  for (const name of [
    'vendor-three',
    'vendor-react',
    'engine-renderer',
    'engine-simulation',
    'engine-core',
    'game-data',
  ]) {
    assert.ok(viteSrc.includes(`'${name}'`), `missing codeSplitting group ${name}`);
  }

  const assetsDir = path.resolve(process.cwd(), 'dist/assets');
  if (fs.existsSync(assetsDir)) {
    const files = fs.readdirSync(assetsDir);
    const entryJs = files.find((f) => /^index-.*\.js$/.test(f));
    assert.ok(entryJs, 'expected built index-*.js');
    const sizeKb = fs.statSync(path.join(assetsDir, entryJs)).size / 1024;
    assert.ok(sizeKb < 300, `expected split entry index chunk < 300kB, got ${sizeKb.toFixed(1)}kB`);
    assert.ok(files.some((f) => /^engine-renderer-.*\.js$/.test(f)), 'missing engine-renderer chunk');
    assert.ok(files.some((f) => /^engine-simulation-.*\.js$/.test(f)), 'missing engine-simulation chunk');
    assert.ok(files.some((f) => /^engine-core-.*\.js$/.test(f)), 'missing engine-core chunk');
  }
});
