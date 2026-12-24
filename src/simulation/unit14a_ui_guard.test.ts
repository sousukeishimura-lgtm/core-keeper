import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  computeMapCanvasMetrics,
  isOnlineActionBlocked,
  isOnlineModalSupported,
  isSlotBroken,
  mapClientToWorldTile,
  summarizeChestSlots,
} from '../ui/uiGuards.ts';
import {
  safeLocalStorageSet,
  setLocalStorageErrorHandler,
} from '../storage/safeLocalStorage.ts';
import type { InventorySlot } from '../types/item.ts';

// ============================================================================
// [P5-03] Online UI & engine action/modal guards
// ============================================================================
test('[Unit 14a][P5-03] online mode blocks local-only modals and destructive/debug actions while preserving supported panels', () => {
  // Singleplayer-only modals blocked online
  assert.equal(isOnlineModalSupported('cooking'), false);
  assert.equal(isOnlineModalSupported('automation'), false);
  assert.equal(isOnlineModalSupported('ranch'), false);

  // Supported online modals remain openable
  assert.equal(isOnlineModalSupported('inventory'), true);
  assert.equal(isOnlineModalSupported('crafting'), true);
  assert.equal(isOnlineModalSupported('worldmap'), true);
  assert.equal(isOnlineModalSupported('core'), true);
  assert.equal(isOnlineModalSupported('guide'), true);
  assert.equal(isOnlineModalSupported('skills'), true);

  // Local-only actions blocked online, allowed locally
  const localActions = [
    'resetWorld',
    'importSave',
    'exportSave',
    'debugCheat',
    'demoFactory',
    'demoRanch',
    'pouchMutate',
  ] as const;
  for (const act of localActions) {
    assert.equal(isOnlineActionBlocked('online', act), true, `${act} must be blocked online`);
    assert.equal(isOnlineActionBlocked('local', act), false, `${act} must be allowed locally`);
  }

  // DebugOverlay enforces read-only view in online mode
  const debugSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/DebugOverlay.tsx'), 'utf8');
  assert.ok(debugSrc.includes('debug-online-readonly'), 'DebugOverlay must render online read-only state');
});

// ============================================================================
// [P5-07] Chest summary & durability=0 broken badge detection
// ============================================================================
test('[Unit 14a][P5-07] summarizeChestSlots and isSlotBroken report accurate occupancy and durability=0 state', () => {
  const slots: (InventorySlot | null)[] = [
    { itemId: 'dirt_block', count: 12 },
    null,
    { itemId: 'copper_sword', count: 1, durability: 0, maxDurability: 100 },
    { itemId: 'iron_sword', count: 1, durability: 50, maxDurability: 140 },
    null,
  ];
  const summary = summarizeChestSlots(slots);
  assert.equal(summary.usedSlots, 3);
  assert.equal(summary.totalSlots, 5);
  assert.equal(summary.totalItems, 14);

  assert.equal(isSlotBroken(slots[0]), false, 'plain stackable item is never broken');
  assert.equal(isSlotBroken(slots[1]), false, 'empty slot is never broken');
  assert.equal(isSlotBroken(slots[2]), true, 'durability 0 equipment must be flagged broken');
  assert.equal(isSlotBroken(slots[3]), false, 'positive durability equipment is not broken');
});

// ============================================================================
// [P5-10] WorldMapModal DPR canvas metrics & logical client-to-world tile mapping
// ============================================================================
test('[Unit 14a][P5-10] computeMapCanvasMetrics clamps DPR and mapClientToWorldTile maps pointer coordinates accurately', () => {
  const m1 = computeMapCanvasMetrics(800, 450, 1);
  assert.deepEqual(m1, { width: 800, height: 450, cssWidth: 800, cssHeight: 450, dpr: 1 });

  const m2 = computeMapCanvasMetrics(800, 450, 2);
  assert.deepEqual(m2, { width: 1600, height: 900, cssWidth: 800, cssHeight: 450, dpr: 2 });

  const mClamped = computeMapCanvasMetrics(400, 300, 5);
  assert.equal(mClamped.dpr, 3, 'DPR clamped at 3');
  assert.equal(mClamped.width, 1200);
  assert.equal(mClamped.height, 900);

  // Center of rect maps to camera center
  const rect = { left: 100, top: 50, width: 600, height: 400 };
  const center = mapClientToWorldTile(400, 250, rect, { centerX: 10, centerY: -20, zoom: 2 });
  assert.deepEqual(center, { tx: 10, ty: -20 });

  // +20 CSS px at zoom 2 = +10 world tiles; -10 CSS px = -5 world tiles
  const offset = mapClientToWorldTile(420, 240, rect, { centerX: 10, centerY: -20, zoom: 2 });
  assert.deepEqual(offset, { tx: 20, ty: -25 });
});

// ============================================================================
// [P5-13] safeLocalStorageSet catches QuotaExceededError and notifies user
// ============================================================================
test('[Unit 14a][P5-13] safeLocalStorageSet catches QuotaExceededError, returns false, and invokes error handler', () => {
  const origStorage = globalThis.localStorage;
  const errors: string[] = [];
  setLocalStorageErrorHandler((msg) => errors.push(msg));
  try {
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        setItem() {
          throw new Error('QuotaExceededError');
        },
        getItem() {
          return null;
        },
      },
    });
    const ok = safeLocalStorageSet('test_key', 'payload');
    assert.equal(ok, false);
    assert.equal(errors.length, 1);
    assert.ok(errors[0].includes('保存領域'));
  } finally {
    setLocalStorageErrorHandler(null);
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: origStorage,
    });
  }
});

// ============================================================================
// [P5-06][P5-08][P5-11][P5-16] UI contracts: hover clear, nickname init ref, 2-step reset, guide keys, no duplicate mobile B
// ============================================================================
test('[Unit 14a][P5-06][P5-08][P5-11][P5-16] UI components enforce hover clear, one-time nickname init, 2-step reset, guide keys, and single mobile B button', () => {
  const invSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/InventoryModal.tsx'), 'utf8');
  assert.ok(invSrc.includes('onMouseLeave={() => setHoveredSlot(null)}'), 'InventoryModal clears hoveredSlot on mouse leave');
  assert.ok(invSrc.includes('broken-slot-badge'), 'InventoryModal renders broken badge');
  assert.ok(invSrc.includes('chest-summary-label'), 'InventoryModal renders chest summary');

  const titleSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/TitleOverlay.tsx'), 'utf8');
  assert.ok(titleSrc.includes('nicknameInitializedRef'), 'TitleOverlay initializes nickname only once');
  assert.ok(titleSrc.includes('title-new-world-confirm'), 'TitleOverlay confirms overwrite before creating new world');

  const pauseSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/PauseModal.tsx'), 'utf8');
  assert.ok(pauseSrc.includes('pause-reset-confirm'), 'PauseModal confirms before resetting world');

  const guideSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/GuideModal.tsx'), 'utf8');
  assert.ok(guideSrc.includes('Shift キー'), 'GuideModal documents Shift dash');
  assert.ok(guideSrc.includes('Home キー'), 'GuideModal documents Home warp');
  assert.ok(guideSrc.includes('Enter / N'), 'GuideModal documents Enter chat and N mute');

  const hudSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/HudOverlay.tsx'), 'utf8');
  const drawerStart = hudSrc.indexOf('data-testid="hud-mobile-drawer"');
  const drawerEnd = hudSrc.indexOf('onWarpHome &&', drawerStart);
  assert.ok(drawerStart > 0 && drawerEnd > drawerStart);
  const drawerSlice = hudSrc.slice(drawerStart, drawerEnd);
  const bButtonMatches = drawerSlice.match(/>B<\/span>/g) ?? [];
  assert.equal(bButtonMatches.length, 1, 'Mobile drawer must have exactly one B button (no duplicate)');
});
