import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { ALL_RECIPES, getItemDef } from '../data/registry';
import {
  CHAT_AUTO_FADE_MS,
  CRAFT_CATEGORY_FILTERS,
  matchesCraftCategoryFilter,
  projectOffscreenEdgeIndicator,
  reuseVersionedSnapshot,
  shouldSubmitChatEnter,
} from '../ui/uiPerfA11y';

describe('Unit 14b: UI performance, IME, a11y, responsive & edge indicator projection', () => {
  it('[Unit 14b][P5-12] reuseVersionedSnapshot preserves reference when version is unchanged and rebuilds on bump', () => {
    let buildCount = 0;
    const first = reuseVersionedSnapshot(null, 1, () => {
      buildCount++;
      return [{ id: 'a' }];
    });
    const second = reuseVersionedSnapshot(first, 1, () => {
      buildCount++;
      return [{ id: 'b' }];
    });
    assert.strictEqual(second, first);
    assert.strictEqual(second.value, first.value);
    assert.strictEqual(buildCount, 1);

    const third = reuseVersionedSnapshot(second, 2, () => {
      buildCount++;
      return [{ id: 'c' }];
    });
    assert.notStrictEqual(third, second);
    assert.notStrictEqual(third.value, second.value);
    assert.strictEqual(third.value[0].id, 'c');
    assert.strictEqual(buildCount, 2);
  });

  it('[Unit 14b][P5-14] shouldSubmitChatEnter blocks IME composing states and allows clean Enter; ChatBox wires composition, 8s fade, and onBlur', () => {
    assert.strictEqual(shouldSubmitChatEnter('Enter', true, false, 13), false);
    assert.strictEqual(shouldSubmitChatEnter('Enter', false, true, 13), false);
    assert.strictEqual(shouldSubmitChatEnter('Enter', false, false, 229), false);
    assert.strictEqual(shouldSubmitChatEnter('Escape', false, false, 27), false);
    assert.strictEqual(shouldSubmitChatEnter('Enter', false, false, 13), true);
    assert.strictEqual(CHAT_AUTO_FADE_MS, 8000);

    const chatBoxSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/ui/ChatBox.tsx'),
      'utf8',
    );
    assert.match(chatBoxSrc, /onCompositionStart/);
    assert.match(chatBoxSrc, /onCompositionEnd/);
    assert.match(chatBoxSrc, /CHAT_AUTO_FADE_MS/);
    assert.match(chatBoxSrc, /onBlur/);
  });

  it('[Unit 14b][P5-17] projectOffscreenEdgeIndicator clamps coordinates within safe viewport margins and computes accurate angle', () => {
    const east = projectOffscreenEdgeIndicator(100, 0);
    assert.ok(east.leftPct >= 8 && east.leftPct <= 92);
    assert.ok(east.topPct >= 12 && east.topPct <= 84);
    assert.ok(Math.abs(east.leftPct - 92) < 0.01);
    assert.ok(Math.abs(east.topPct - 50) < 0.01);
    assert.ok(Math.abs(east.angleDeg - 0) < 0.01);

    const north = projectOffscreenEdgeIndicator(0, -100);
    assert.ok(north.topPct >= 12 && north.topPct <= 14.01);
    assert.ok(Math.abs(north.angleDeg - -90) < 0.01);

    const southWest = projectOffscreenEdgeIndicator(-40, 80);
    assert.ok(southWest.leftPct >= 8 && southWest.leftPct <= 92);
    assert.ok(southWest.topPct >= 12 && southWest.topPct <= 84);
  });

  it('[Unit 14b][P5-17] CRAFT_CATEGORY_FILTERS covers every recipe category and App.tsx has no localStorage side-effect inside setTouchMode updater', () => {
    const specificFilters = CRAFT_CATEGORY_FILTERS.filter(([key]) => key !== 'all').map(([key]) => key);
    assert.ok(specificFilters.length >= 6);
    for (const recipe of ALL_RECIPES) {
      const outputCategory = getItemDef(recipe.outputItemId)?.category;
      const matched = specificFilters.some((filterKey) =>
        matchesCraftCategoryFilter(recipe, filterKey, outputCategory),
      );
      assert.ok(
        matched,
        `Recipe ${recipe.id} (category=${recipe.category}, outputCategory=${outputCategory}) did not match any specific CRAFT_CATEGORY_FILTERS entry`,
      );
    }

    const appSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/App.tsx'), 'utf8');
    const updaterMatch = appSrc.match(/setTouchMode\s*\(\s*\(prev\)\s*=>\s*\{[\s\S]*?\}\s*\)/);
    if (updaterMatch) {
      assert.doesNotMatch(updaterMatch[0], /safeLocalStorageSet|localStorage\.setItem/);
    }
  });

  it('[Unit 14b][P5-09][P5-15] all 10 modals expose dialog ARIA + useModalFocusTrap and index.css has landscape mobile rules', () => {
    const modals = [
      'PauseModal.tsx',
      'InventoryModal.tsx',
      'CraftingPanel.tsx',
      'WorldMapModal.tsx',
      'CoreModal.tsx',
      'GuideModal.tsx',
      'SkillTreeModal.tsx',
      'CookingModal.tsx',
      'AutomationModal.tsx',
      'RanchModal.tsx',
    ];
    for (const file of modals) {
      const src = fs.readFileSync(path.resolve(process.cwd(), 'src/ui', file), 'utf8');
      assert.match(src, /role="dialog"/, `${file} missing role="dialog"`);
      assert.match(src, /aria-modal="true"/, `${file} missing aria-modal="true"`);
      assert.match(src, /useModalFocusTrap\(/, `${file} missing useModalFocusTrap`);
    }

    const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
    assert.match(css, /orientation:\s*landscape/);
    assert.match(css, /max-height:\s*500px/);
  });
});
