import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Recursively collects built asset URLs under `dist/assets` as sorted relative
 * `./assets/...` paths for Service Worker precaching.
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
      } else if (entry.isFile()) {
        urls.push(`./assets/${relPath.split(path.sep).join('/')}`);
      }
    }
  };

  walk(assetsDir, '');
  urls.sort();
  return urls;
}

/**
 * Computes a deterministic short cache version string from the sorted asset URL list.
 */
export function computeSwCacheVersion(assetUrls: readonly string[]): string {
  const hash = crypto.createHash('sha256');
  const sorted = [...assetUrls].sort();
  for (const url of sorted) {
    hash.update(url);
    hash.update('\n');
  }
  return `v${hash.digest('hex').slice(0, 10)}`;
}

/**
 * Injects the computed cache version and built asset URLs into `public/sw.js`.
 */
export function injectSwPrecache(
  swSource: string,
  assetUrls: readonly string[],
  version: string,
): string {
  const safeVersion = version.replace(/[^a-zA-Z0-9._-]/g, '');
  const updatedCacheName = swSource.replace(
    /const CACHE_NAME = 'abyssal-core-[^']*';/,
    `const CACHE_NAME = 'abyssal-core-${safeVersion}';`,
  );
  return updatedCacheName.replace(
    /const PRECACHE_ASSETS = \[\s*\/\*\s*__PRECACHE_ASSETS__\s*\*\/\s*\];/,
    `const PRECACHE_ASSETS = ${JSON.stringify(assetUrls)};`,
  );
}
