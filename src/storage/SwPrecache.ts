import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

const PRECACHE_EXTENSIONS = new Set(['.js', '.mjs', '.css', '.wasm']);

/**
 * Recursively collects build output files inside `dist/assets` (JS/CSS/Worker bundles)
 * as relative URLs suitable for Service Worker precaching (`./assets/...`).
 */
export function collectBuildAssetUrls(assetsDir: string): string[] {
  if (!fs.existsSync(assetsDir)) return [];
  const results: string[] = [];

  const walk = (dir: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        if (PRECACHE_EXTENSIONS.has(ext)) {
          const rel = path.relative(assetsDir, fullPath).split(path.sep).join('/');
          results.push(`./assets/${rel}`);
        }
      }
    }
  };

  walk(assetsDir);
  results.sort();
  return results;
}

/**
 * Derives a deterministic short build hash from the sorted asset list so each build
 * produces a unique Service Worker cache version.
 */
export function computeSwCacheVersion(assetUrls: string[], fallbackSeed?: string): string {
  const hash = crypto.createHash('sha256');
  if (assetUrls.length > 0) {
    hash.update(assetUrls.join('\n'));
  } else {
    hash.update(fallbackSeed ?? String(Date.now()));
  }
  return hash.digest('hex').slice(0, 10);
}

/**
 * Injects the build-specific cache version and precache asset list into `sw.js`.
 */
export function injectSwPrecache(
  swSource: string,
  assetUrls: string[],
  cacheVersion: string,
): string {
  const cacheNamePattern = /const CACHE_NAME = ['"][^'"]+['"];/;
  const precachePattern = /const PRECACHE_ASSETS = \[[\s\S]*?\];/;

  if (!cacheNamePattern.test(swSource) || !precachePattern.test(swSource)) {
    throw new Error('sw.js is missing CACHE_NAME or PRECACHE_ASSETS injection markers');
  }

  const nextCacheName = `const CACHE_NAME = 'abyssal-core-${cacheVersion}';`;
  const nextPrecache = `const PRECACHE_ASSETS = ${JSON.stringify(assetUrls)};`;

  return swSource
    .replace(cacheNamePattern, nextCacheName)
    .replace(precachePattern, nextPrecache);
}
