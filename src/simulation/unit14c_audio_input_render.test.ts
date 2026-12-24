import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { computeSoundDistanceGain } from '../engine/AudioEngine';
import { isInteractiveUiElement, shouldHijackConfirmKey } from '../engine/InputManager';
import { MAX_EXPLORED_MAP_CHUNKS, WorldMapManager } from '../engine/WorldMapManager';
import { AutomationRenderer } from '../renderer/AutomationRenderer';
import { shouldDisposeObjectGeometry } from '../renderer/SceneRenderer';
import { CHUNK_SIZE, GroundId, WallId, packCell, setCellExplored } from '../types/world';

describe('Unit 14c: Audio distance/resume safety, Input UI focus guard, Sprite/PMREM disposal, and Map LRU cap', () => {
  it('[Unit 14c][P4-11] computeSoundDistanceGain attenuates by distance and AudioEngine initializes tabHidden, handles interrupted, and guards resume()', () => {
    assert.strictEqual(computeSoundDistanceGain(0, 0), 1);
    assert.strictEqual(computeSoundDistanceGain(3, 0), 1);
    assert.ok(Math.abs(computeSoundDistanceGain(13.5, 0) - 0.5) < 1e-6);
    assert.strictEqual(computeSoundDistanceGain(24, 0), 0);
    assert.strictEqual(computeSoundDistanceGain(30, 0), 0);
    assert.strictEqual(computeSoundDistanceGain(Number.NaN, 0), 1);

    const audioSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/engine/AudioEngine.ts'),
      'utf8',
    );
    assert.match(audioSrc, /tabHidden\s*=\s*typeof document !== 'undefined' \? document\.hidden : false/);
    assert.match(audioSrc, /interrupted/);
    const resumeCalls = audioSrc.match(/this\.ctx\.resume\(\)[^\n;]*/g) ?? [];
    assert.ok(resumeCalls.length >= 2);
    for (const call of resumeCalls) {
      assert.match(call, /\.catch\(\(\) => \{\}\)/, `Uncaught resume() call: ${call}`);
    }
  });

  it('[Unit 14c][P4-12] shouldHijackConfirmKey yields Enter/Space to interactive UI elements and InputManager blurs inputs on Escape', () => {
    assert.strictEqual(isInteractiveUiElement({ tagName: 'BUTTON' } as unknown as EventTarget), true);
    assert.strictEqual(isInteractiveUiElement({ tagName: 'A' } as unknown as EventTarget), true);
    assert.strictEqual(
      isInteractiveUiElement({ tagName: 'DIV', getAttribute: () => 'button' } as unknown as EventTarget),
      true,
    );
    assert.strictEqual(isInteractiveUiElement({ tagName: 'CANVAS' } as unknown as EventTarget), false);

    assert.strictEqual(shouldHijackConfirmKey('Enter', { tagName: 'BUTTON' } as unknown as EventTarget), false);
    assert.strictEqual(shouldHijackConfirmKey('Space', { tagName: 'A' } as unknown as EventTarget), false);
    assert.strictEqual(
      shouldHijackConfirmKey('Enter', { tagName: 'DIV', getAttribute: () => 'button' } as unknown as EventTarget),
      false,
    );
    assert.strictEqual(shouldHijackConfirmKey('Enter', { tagName: 'CANVAS' } as unknown as EventTarget), true);
    assert.strictEqual(shouldHijackConfirmKey('KeyW', { tagName: 'BUTTON' } as unknown as EventTarget), true);

    const inputSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/engine/InputManager.ts'),
      'utf8',
    );
    assert.match(inputSrc, /if \(e\.code === 'Escape' && !e\.isComposing\)/);
    assert.match(inputSrc, /\.blur\?\.\(\)/);
  });

  it('[Unit 14c][P4-14] shouldDisposeObjectGeometry protects THREE.Sprite shared geometry and SceneRenderer disposes PMREM envMapTarget', () => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial());
    assert.strictEqual(shouldDisposeObjectGeometry(sprite), false);

    const meshGeo = new THREE.BoxGeometry(1, 1, 1);
    const mesh = new THREE.Mesh(meshGeo, new THREE.MeshBasicMaterial());
    assert.strictEqual(shouldDisposeObjectGeometry(mesh), true);
    const skip = new Set<THREE.BufferGeometry | THREE.Material>([meshGeo]);
    assert.strictEqual(shouldDisposeObjectGeometry(mesh, skip), false);
    meshGeo.dispose();
    (mesh.material as THREE.Material).dispose();
    (sprite.material as THREE.Material).dispose();

    const rendererSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/renderer/SceneRenderer.ts'),
      'utf8',
    );
    assert.match(rendererSrc, /this\.envMapTarget\s*=\s*pmrem\.fromScene\(/);
    assert.match(rendererSrc, /this\.envMapTarget\.dispose\(\)|this\.envMapTarget\?\.dispose\(\)/);
  });

  it('[Unit 14c][P4-18] WorldMapManager evicts oldest explored chunks beyond LRU cap, AutomationRenderer detaches root on dispose, and GameEngine guards post-modal clicks', () => {
    assert.strictEqual(MAX_EXPLORED_MAP_CHUNKS, 512);
    const mapMgr = new WorldMapManager(3);
    const exploredCell = setCellExplored(packCell(GroundId.Dirt, WallId.None));

    mapMgr.updateTile(0 * CHUNK_SIZE, 0, exploredCell);
    mapMgr.updateTile(1 * CHUNK_SIZE, 0, exploredCell);
    mapMgr.updateTile(2 * CHUNK_SIZE, 0, exploredCell);
    assert.strictEqual(mapMgr.getExploredChunkCount(), 3);

    // Touch chunk (0,0) so (1,0) becomes the oldest
    mapMgr.updateTile(0 * CHUNK_SIZE + 1, 0, exploredCell);
    // Add 4th chunk (3,0) -> (1,0) should be evicted
    mapMgr.updateTile(3 * CHUNK_SIZE, 0, exploredCell);
    assert.strictEqual(mapMgr.getExploredChunkCount(), 3);
    const data = mapMgr.getWorldMapData({
      playerX: 0,
      playerY: 0,
      bossSummaries: [],
      seed: 1,
      worldConfig: { seed: 1, biomeChaos: 1, oreDensity: 1, cavernDensity: 1, hardMode: false },
    });
    const keys = data.exploredChunks.map((c) => `${c.cx},${c.cy}`);
    assert.ok(!keys.includes('1,0'), 'Oldest chunk (1,0) should be evicted by LRU');
    assert.ok(keys.includes('0,0') && keys.includes('2,0') && keys.includes('3,0'));

    const parent = new THREE.Scene();
    const autoRenderer = new AutomationRenderer(parent);
    assert.strictEqual(parent.children.length, 1);
    autoRenderer.dispose();
    assert.strictEqual(parent.children.length, 0);

    const engineSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/engine/GameEngine.ts'),
      'utf8',
    );
    assert.match(engineSrc, /postModalClickGuardUntilMs/);
  });
});
