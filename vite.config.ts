import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {defineConfig} from 'vite';
import {
  collectBuildAssetUrls,
  computeSwCacheVersion,
  injectSwPrecache,
} from './scripts/swPrecache.ts';

const ROOT_DIR = import.meta.dirname;

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(ROOT_DIR, 'dist');
          const srcAssets = path.resolve(ROOT_DIR, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
      // Injects built dist/assets/* URLs and a build-specific cache version into dist/sw.js
      {
        name: 'inject-sw-precache',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(ROOT_DIR, 'dist');
          const swPath = path.resolve(distDir, 'sw.js');
          if (!fs.existsSync(swPath)) {
            return;
          }
          const assetsDir = path.resolve(distDir, 'assets');
          const assetUrls = collectBuildAssetUrls(assetsDir);
          const swSource = fs.readFileSync(swPath, 'utf8');
          const indexPath = path.resolve(distDir, 'index.html');
          const indexHtml = fs.existsSync(indexPath) ? fs.readFileSync(indexPath, 'utf8') : '';
          const version = computeSwCacheVersion(assetUrls, [indexHtml, swSource]);
          const updated = injectSwPrecache(swSource, assetUrls, version);
          fs.writeFileSync(swPath, updated, 'utf8');
        },
      },
    ],
    resolve: {
      alias: {
        '@': path.resolve(ROOT_DIR, '.'),
      },
    },
    build: {
      chunkSizeWarningLimit: 600,
      rolldownOptions: {
        output: {
          codeSplitting: {
            groups: [
              {
                name: 'vendor-three',
                test: /[\\/]node_modules[\\/]three[\\/]/,
                priority: 30,
              },
              {
                name: 'vendor-react',
                test: /[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/,
                priority: 25,
              },
              {
                name: 'game-data',
                test: /[\\/]src[\\/]data[\\/]/,
                priority: 22,
              },
              {
                name: 'engine-simulation',
                test: /[\\/]src[\\/](simulation|storage|net|workers)[\\/]/,
                priority: 20,
              },
              {
                name: 'engine-renderer',
                test: /[\\/]src[\\/]renderer[\\/]/,
                priority: 18,
              },
              {
                name: 'engine-core',
                test: /[\\/]src[\\/]engine[\\/]/,
                priority: 16,
              },
            ],
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
