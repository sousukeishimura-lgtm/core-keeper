import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import {
  ALLOWED_PRECACHE_EXTENSIONS,
  collectBuildAssetUrls,
  computeSwCacheVersion,
  injectSwPrecache,
  isAllowedPrecacheAssetPath,
} from '../../scripts/swPrecache';
import { createAbyssalServer, isStaticAssetRequestPath } from '../../server/server';
import { PROTOCOL_VERSION } from '../../shared/protocol';

describe('Unit 13: SW precache/content-type, static 404/protocol version, prod dependencies, and repo hygiene', () => {
  it('[Unit 13][P4-05] aistudio docs moved out of public/assets and collectBuildAssetUrls filters to allowed web asset extensions', () => {
    const publicAistudio = path.resolve(process.cwd(), 'public/assets/aistudio');
    const docsAistudio = path.resolve(process.cwd(), 'docs/aistudio');
    assert.strictEqual(fs.existsSync(publicAistudio), false);
    assert.strictEqual(fs.existsSync(docsAistudio), true);
    const movedFiles = fs.readdirSync(docsAistudio);
    assert.ok(movedFiles.some((f) => f.endsWith('.md')));
    assert.ok(movedFiles.some((f) => f.endsWith('.pdf')));

    assert.strictEqual(ALLOWED_PRECACHE_EXTENSIONS.has('.js'), true);
    assert.strictEqual(isAllowedPrecacheAssetPath('index-abc.js'), true);
    assert.strictEqual(isAllowedPrecacheAssetPath('style-abc.css'), true);
    assert.strictEqual(isAllowedPrecacheAssetPath('icon.svg'), true);
    assert.strictEqual(isAllowedPrecacheAssetPath('design.md'), false);
    assert.strictEqual(isAllowedPrecacheAssetPath('spec.pdf'), false);
    assert.strictEqual(isAllowedPrecacheAssetPath('bundle.js.map'), false);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit13-assets-'));
    try {
      fs.writeFileSync(path.join(tmpDir, 'app.js'), 'console.log(1);');
      fs.writeFileSync(path.join(tmpDir, 'app.css'), 'body{}');
      fs.writeFileSync(path.join(tmpDir, 'notes.md'), '# doc');
      fs.writeFileSync(path.join(tmpDir, 'manual.pdf'), '%PDF');
      fs.writeFileSync(path.join(tmpDir, 'app.js.map'), '{}');
      const collected = collectBuildAssetUrls(tmpDir);
      assert.deepStrictEqual(collected, ['./assets/app.css', './assets/app.js']);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }

    const distSwPath = path.resolve(process.cwd(), 'dist/sw.js');
    if (fs.existsSync(distSwPath)) {
      const distSw = fs.readFileSync(distSwPath, 'utf8');
      assert.doesNotMatch(distSw, /\.md["']/i);
      assert.doesNotMatch(distSw, /\.pdf["']/i);
    }
  });

  it('[Unit 13][P4-06] missing static assets return 404 (not index.html), sw.js validates content-type, and protocolVersion mismatch emits warning while legacy auth still works', async () => {
    assert.strictEqual(isStaticAssetRequestPath('/assets/missing.js'), true);
    assert.strictEqual(isStaticAssetRequestPath('/src/assets/foo.png'), true);
    assert.strictEqual(isStaticAssetRequestPath('/foo.css'), true);
    assert.strictEqual(isStaticAssetRequestPath('/'), false);
    assert.strictEqual(isStaticAssetRequestPath('/play'), false);
    assert.strictEqual(PROTOCOL_VERSION, 1);

    const swSrc = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    assert.match(swSrc, /content-type/i);
    assert.match(swSrc, /text\/html/i);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit13-srv-'));
    const dbPath = path.join(tmpDir, 'world.sqlite');
    const prevDisableSync = process.env.DISABLE_FIRESTORE_SYNC;
    process.env.DISABLE_FIRESTORE_SYNC = 'true';

    let srv: Awaited<ReturnType<typeof createAbyssalServer>> | null = null;
    try {
      srv = await createAbyssalServer({
        port: 0,
        dbPath,
        baseDataDir: tmpDir,
        attachVite: false,
        registerSignalHandlers: false,
      });

      const missingRes = await fetch(`http://127.0.0.1:${srv.port}/assets/nonexistent-chunk-123.js`);
      assert.strictEqual(missingRes.status, 404);

      const healthRes = await fetch(`http://127.0.0.1:${srv.port}/api/health`);
      assert.strictEqual(healthRes.status, 200);

      // Mismatched protocolVersion emits PROTOCOL_VERSION_MISMATCH error and welcome includes protocolVersion
      const mismatchMessages = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv!.port}/ws`);
        const msgs: Array<Record<string, unknown>> = [];
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', nickname: 'OldClient', protocolVersion: 999 }));
        });
        ws.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          msgs.push(parsed);
          if (parsed.type === 'welcome') {
            ws.close();
            resolve(msgs);
          }
        });
        ws.on('error', reject);
      });
      assert.ok(
        mismatchMessages.some((m) => m.type === 'error' && m.code === 'PROTOCOL_VERSION_MISMATCH'),
        'Mismatched protocolVersion should emit PROTOCOL_VERSION_MISMATCH error',
      );
      const welcomeMsg = mismatchMessages.find((m) => m.type === 'welcome');
      assert.strictEqual(welcomeMsg?.protocolVersion, PROTOCOL_VERSION);

      // Legacy client omitting protocolVersion still authenticates without PROTOCOL_VERSION_MISMATCH
      const legacyMessages = await new Promise<Array<Record<string, unknown>>>((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${srv!.port}/ws`);
        const msgs: Array<Record<string, unknown>> = [];
        ws.on('open', () => {
          ws.send(JSON.stringify({ type: 'auth', nickname: 'LegacyClient' }));
        });
        ws.on('message', (raw) => {
          const parsed = JSON.parse(raw.toString()) as Record<string, unknown>;
          msgs.push(parsed);
          if (parsed.type === 'welcome') {
            ws.close();
            resolve(msgs);
          }
        });
        ws.on('error', reject);
      });
      assert.strictEqual(
        legacyMessages.some((m) => m.type === 'error' && m.code === 'PROTOCOL_VERSION_MISMATCH'),
        false,
      );
    } finally {
      if (srv) await srv.shutdown();
      if (prevDisableSync === undefined) {
        delete process.env.DISABLE_FIRESTORE_SYNC;
      } else {
        process.env.DISABLE_FIRESTORE_SYNC = prevDisableSync;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('[Unit 13][P4-15] computeSwCacheVersion reflects shell/SW inputs, injectSwPrecache throws on missing markers, and sw.js normalizes nav cache key', () => {
    const assets = ['./assets/index-1.js'];
    const v1 = computeSwCacheVersion(assets, ['<html>v1</html>', 'sw-v1']);
    const v2 = computeSwCacheVersion(assets, ['<html>v2</html>', 'sw-v1']);
    const v3 = computeSwCacheVersion(assets, ['<html>v1</html>', 'sw-v2']);
    assert.notStrictEqual(v1, v2);
    assert.notStrictEqual(v1, v3);

    assert.throws(
      () => injectSwPrecache('const PRECACHE_ASSETS = [/* __PRECACHE_ASSETS__ */];', assets, 'v1'),
      /CACHE_NAME/,
    );
    assert.throws(
      () => injectSwPrecache("const CACHE_NAME = 'abyssal-core-v1';", assets, 'v1'),
      /__PRECACHE_ASSETS__/,
    );

    const swSrc = fs.readFileSync(path.resolve(process.cwd(), 'public/sw.js'), 'utf8');
    assert.match(swSrc, /new URL\('\.\/index\.html'/);
    assert.match(swSrc, /self\.registration/);
  });

  it('[Unit 13][P6-01] package.json specifies node engines, puts tsx in dependencies, and keeps @types/* in devDependencies', () => {
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8'),
    ) as {
      engines?: Record<string, string>;
      scripts?: Record<string, string>;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    assert.ok(pkg.engines?.node && pkg.engines.node.includes('22'));
    assert.ok(pkg.dependencies?.tsx, 'tsx must be in dependencies for npm start');
    assert.strictEqual(pkg.devDependencies?.tsx, undefined);
    for (const depName of Object.keys(pkg.dependencies ?? {})) {
      assert.ok(!depName.startsWith('@types/'), `${depName} must not be in dependencies`);
    }
    assert.strictEqual(pkg.scripts?.start, 'NODE_ENV=production tsx server.ts');
  });

  it('[Unit 13][P6-07] single lockfile (package-lock.json only), clean metadata.json capabilities, and .gitignore covers bun.lock', () => {
    assert.strictEqual(fs.existsSync(path.resolve(process.cwd(), 'bun.lock')), false);
    assert.strictEqual(fs.existsSync(path.resolve(process.cwd(), 'package-lock.json')), true);

    const metadata = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'metadata.json'), 'utf8'),
    ) as { majorCapabilities?: string[] };
    assert.strictEqual(
      (metadata.majorCapabilities ?? []).includes('MAJOR_CAPABILITY_SERVER_SIDE_GEMINI_API'),
      false,
    );

    const gitignore = fs.readFileSync(path.resolve(process.cwd(), '.gitignore'), 'utf8');
    assert.match(gitignore, /^bun\.lock$/m);
  });
});
