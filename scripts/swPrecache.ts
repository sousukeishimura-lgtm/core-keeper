import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const ALLOWED_PRECACHE_EXTENSIONS = new Set<string>([
  '.html',
  '.js',
  '.mjs',
  '.css',
  '.svg',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ico',
  '.json',
  '.webmanifest',
  '.woff',
  '.woff2',
  '.mp3',
  '.ogg',
  '.wav',
  '.wasm',
]);

export function isAllowedPrecacheAssetPath(filePath: string): boolean {
  const ext = path.extname(filePath).toLowerCase();
  return ALLOWED_PRECACHE_EXTENSIONS.has(ext);
}

/**
 * Recursively collects built asset URLs under `dist/assets` as sorted relative
 * `./assets/...` paths for Service Worker precaching, filtering to allowed web asset extensions.
 */
export function collectBuildAssetUrls(assetsDir: string): string[] {
  if (!fs.existsSync(assetsDir)) {
    return [];
  }

  const urls: string[] = [];
  const walk = (dir: string, relPrefix: string): void => {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPath);
      } else if (entry.isFile() && isAllowedPrecacheAssetPath(entry.name)) {
        urls.push(`./assets/${relPath.split(path.sep).join('/')}`);
      }
    }
  };

  walk(assetsDir, '');
  urls.sort();
  return urls;
}

/**
 * Computes a deterministic short cache version string from the sorted asset URL list
 * plus optional extra shell inputs (e.g. `index.html` and `sw.js` source).
 */
export function computeSwCacheVersion(
  assetUrls: readonly string[],
  extraInputs: readonly string[] = [],
): string {
  const hash = crypto.createHash('sha256');
  const sorted = [...assetUrls].sort();
  for (const url of sorted) {
    hash.update(url);
    hash.update('\n');
  }
  for (const extra of extraInputs) {
    hash.update('\u0000');
    hash.update(extra);
  }
  return `v${hash.digest('hex').slice(0, 10)}`;
}

const CACHE_NAME_PATTERN = /const CACHE_NAME = 'abyssal-core-[^']*';/;
const PRECACHE_MARKER_PATTERN = /const PRECACHE_ASSETS = \[\s*\/\*\s*__PRECACHE_ASSETS__\s*\*\/\s*\];/;

/**
 * Injects the computed cache version and built asset URLs into `public/sw.js`.
 * Throws if either required placeholder marker is missing.
 */
export function injectSwPrecache(
  swSource: string,
  assetUrls: readonly string[],
  version: string,
): string {
  if (!CACHE_NAME_PATTERN.test(swSource)) {
    throw new Error('injectSwPrecache: missing CACHE_NAME declaration in sw.js');
  }
  if (!PRECACHE_MARKER_PATTERN.test(swSource)) {
    throw new Error('injectSwPrecache: missing __PRECACHE_ASSETS__ placeholder in sw.js');
  }
  const safeVersion = version.replace(/[^a-zA-Z0-9._-]/g, '');
  const updatedCacheName = swSource.replace(
    CACHE_NAME_PATTERN,
    `const CACHE_NAME = 'abyssal-core-${safeVersion}';`,
  );
  return updatedCacheName.replace(
    PRECACHE_MARKER_PATTERN,
    `const PRECACHE_ASSETS = ${JSON.stringify(assetUrls)};`,
  );
}
