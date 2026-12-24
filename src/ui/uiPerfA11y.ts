export interface VersionedSnapshot<T> {
  version: number;
  value: T;
}

/**
 * Reuses an existing cached snapshot reference when the dirty version has not changed (Unit 14b P5-12).
 */
export function reuseVersionedSnapshot<T>(
  cache: VersionedSnapshot<T> | null,
  version: number,
  build: () => T,
): VersionedSnapshot<T> {
  if (cache !== null && cache.version === version) {
    return cache;
  }
  return { version, value: build() };
}

export const CHAT_AUTO_FADE_MS = 8000;

/**
 * Returns true only when Enter should submit a chat message and is NOT an IME composition confirm (Unit 14b P5-14).
 */
export function shouldSubmitChatEnter(
  key: string,
  nativeIsComposing: boolean,
  refIsComposing: boolean,
  keyCode?: number,
): boolean {
  if (key !== 'Enter') return false;
  if (nativeIsComposing || refIsComposing) return false;
  if (keyCode === 229) return false;
  return true;
}

/**
 * Projects an offscreen target offset (dx, dy) onto an inset viewport rectangle with safe HUD margins (Unit 14b P5-17).
 */
export function projectOffscreenEdgeIndicator(
  dx: number,
  dy: number,
  maxExtentX = 42,
  maxExtentY = 36,
): { leftPct: number; topPct: number; angleDeg: number } {
  const safeDx = Number.isFinite(dx) ? dx : 0;
  const safeDy = Number.isFinite(dy) ? dy : 0;
  if (Math.abs(safeDx) < 1e-6 && Math.abs(safeDy) < 1e-6) {
    return { leftPct: 50, topPct: 12, angleDeg: -90 };
  }
  const scaleX = Math.abs(safeDx) > 1e-6 ? maxExtentX / Math.abs(safeDx) : Number.POSITIVE_INFINITY;
  const scaleY = Math.abs(safeDy) > 1e-6 ? maxExtentY / Math.abs(safeDy) : Number.POSITIVE_INFINITY;
  const scale = Math.min(scaleX, scaleY);
  const rawLeft = 50 + safeDx * scale;
  const rawTop = 50 + safeDy * scale;
  const leftPct = Math.max(8, Math.min(92, rawLeft));
  const topPct = Math.max(12, Math.min(84, rawTop));
  const angleDeg = (Math.atan2(safeDy, safeDx) * 180) / Math.PI;
  return { leftPct, topPct, angleDeg };
}

export const CRAFT_CATEGORY_FILTERS: readonly [string, string][] = [
  ['all', '全て'],
  ['station', '設備'],
  ['automation', '電力・自動化'],
  ['ranch', '牧場・爆弾'],
  ['tool', 'ツール'],
  ['weapon', '武器'],
  ['armor', '防具・盾・指輪'],
  ['build', '建築・回復・素材'],
];

/**
 * Matches a recipe against CraftingPanel's category filter tabs, ensuring full coverage of all recipe types (Unit 14b P5-17).
 */
export function matchesCraftCategoryFilter(
  recipe: { category: string; outputItemId: string },
  filter: string,
  outputCategory?: string,
): boolean {
  if (filter === 'all') return true;
  if (filter === 'ranch') {
    return recipe.category === 'ranch' || outputCategory === 'bomb';
  }
  if (filter === 'armor') {
    return (
      recipe.category === 'armor' ||
      outputCategory === 'shield' ||
      outputCategory === 'ring'
    );
  }
  if (filter === 'build') {
    return (
      recipe.category === 'build' ||
      recipe.category === 'material' ||
      recipe.outputItemId === 'slime_potion' ||
      outputCategory === 'consumable' ||
      outputCategory === 'light' ||
      outputCategory === 'chest'
    );
  }
  return recipe.category === filter;
}
