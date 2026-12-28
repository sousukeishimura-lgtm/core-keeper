import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createInitialSkillsState } from './SurvivalSystem';
import { countTotalUnspentTalentPoints, getInteractPromptLabel } from '../ui/uiLayoutHelpers';

test('[UI-1] getInteractPromptLabel maps all 7 interactable kinds to Japanese labels and returns null for null', () => {
  const kinds = ['core', 'chest', 'cooking', 'station', 'lever', 'arm', 'trough'] as const;
  for (const kind of kinds) {
    const label = getInteractPromptLabel(kind);
    assert.equal(typeof label, 'string', `${kind} should return a string label`);
    assert.ok((label ?? '').trim().length > 0, `${kind} label must be non-empty`);
  }
  assert.equal(getInteractPromptLabel(null), null);
});

test('[UI-2] countTotalUnspentTalentPoints sums unspent talent points accurately across skills and deducts spent ranks', () => {
  const skills = createInitialSkillsState();
  assert.equal(countTotalUnspentTalentPoints(skills), 0);

  // Level 10 mining -> 2 talent points; Level 15 running -> 3 talent points (total 5)
  skills.mining.level = 10;
  skills.running.level = 15;
  assert.equal(countTotalUnspentTalentPoints(skills), 5);

  // Allocate 1 point in mining -> remaining 4
  skills.mining.talents.mining_power = 1;
  assert.equal(countTotalUnspentTalentPoints(skills), 4);
});

test('[UI-3] HudOverlay keeps React.memo, uses desktop menu popover, eliminates duplicate desktop Core/Arena button, and keeps single mobile >B</span>', () => {
  const hudSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/HudOverlay.tsx'), 'utf8');
  assert.match(hudSrc, /React\.memo\(/);
  assert.ok(hudSrc.includes('data-testid="hud-desktop-menu-btn"'));
  assert.ok(hudSrc.includes('data-testid="hud-desktop-menu"'));
  assert.ok(hudSrc.includes('data-testid="hud-interact-prompt"'));

  // Desktop section has only 1 onToggleCoreModal call (no duplicate B vs アリーナ buttons)
  const desktopStart = hudSrc.indexOf('Desktop Organized Top-Right Cluster');
  const desktopEnd = hudSrc.indexOf('Mobile Toast:', desktopStart);
  assert.ok(desktopStart > 0 && desktopEnd > desktopStart);
  const desktopSlice = hudSrc.slice(desktopStart, desktopEnd);
  const coreMatches = desktopSlice.match(/onToggleCoreModal\(\)/g) ?? [];
  assert.equal(coreMatches.length, 1, 'Desktop HUD must have exactly one onToggleCoreModal trigger');

  // Preserve unit14a mobile drawer contract: exactly one >B</span> before onWarpHome &&
  const drawerStart = hudSrc.indexOf('data-testid="hud-mobile-drawer"');
  const drawerEnd = hudSrc.indexOf('onWarpHome &&', drawerStart);
  assert.ok(drawerStart > 0 && drawerEnd > drawerStart);
  const drawerSlice = hudSrc.slice(drawerStart, drawerEnd);
  const mobileBMatches = drawerSlice.match(/>B<\/span>/g) ?? [];
  assert.equal(mobileBMatches.length, 1, 'Mobile drawer must have exactly one >B</span> button');
});

test('[UI-4] all 10 modals consistently use abyss-backdrop, abyss-btn-close, dialog ARIA, and useModalFocusTrap', () => {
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
    assert.ok(src.includes('abyss-backdrop'), `${file} missing abyss-backdrop`);
    assert.ok(src.includes('abyss-btn-close'), `${file} missing abyss-btn-close`);
    assert.match(src, /role="dialog"/, `${file} missing role="dialog"`);
    assert.match(src, /aria-modal="true"/, `${file} missing aria-modal="true"`);
    assert.match(src, /useModalFocusTrap\(/, `${file} missing useModalFocusTrap`);
  }
});

test('[UI-5] index.css defines shared UI tokens, preserves landscape mobile rules, and avoids backdrop-filter', () => {
  const css = fs.readFileSync(path.resolve(process.cwd(), 'src/index.css'), 'utf8');
  for (const cls of ['.abyss-backdrop', '.abyss-kbd', '.abyss-btn-close', '.abyss-section-label']) {
    assert.ok(css.includes(cls), `index.css missing ${cls}`);
  }
  assert.match(css, /orientation:\s*landscape/);
  assert.match(css, /max-height:\s*500px/);
  assert.doesNotMatch(css, /backdrop-filter\s*:/i, 'index.css must not use backdrop-filter over WebGL');
});
