import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { WorldSessionManager } from '../../server/WorldSessionManager';
import { WorldSimulation } from '../../server/WorldSimulation';
import { createAbyssalServer, resolveClientIp } from '../../server/server';
import { WorldRepository } from '../../server/storage/WorldRepository';
import { ONLINE_NICKNAME_CHANGE_COOLDOWN_MS } from '../../shared/constants';
import type { ServerToClientMessage } from '../../shared/protocol';

class MockSocket extends EventEmitter {
  public readyState = 1;
  public OPEN = 1;
  public bufferedAmount = 0;
  public sent: ServerToClientMessage[] = [];
  public closedCode: number | null = null;
  public closedReason: string | null = null;

  public send(payload: string): void {
    this.sent.push(JSON.parse(payload) as ServerToClientMessage);
  }

  public close(code?: number, reason?: string): void {
    this.closedCode = code ?? 1000;
    this.closedReason = reason ?? '';
    this.readyState = 3;
  }

  public terminate(): void {
    this.close(1006, 'terminated');
  }

  public ping(): void {
    // no-op
  }
}

test('[P2-05] per-IP connection cap rejects excess unauthenticated sockets with 1013 while allowing other IPs', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9401);
  const sessions = new WorldSessionManager(repo, sim, {
    authTimeoutMs: 0,
    maxConnectionsPerIp: 2,
    maxUnauthConnections: 10,
  });
  try {
    const s1 = new MockSocket();
    const s2 = new MockSocket();
    const s3 = new MockSocket();
    const otherIp = new MockSocket();

    sessions.handleConnection(s1 as unknown as WebSocket, '198.51.100.1');
    sessions.handleConnection(s2 as unknown as WebSocket, '198.51.100.1');
    sessions.handleConnection(s3 as unknown as WebSocket, '198.51.100.1');

    assert.equal(s1.closedCode, null);
    assert.equal(s2.closedCode, null);
    assert.equal(s3.closedCode, 1013);
    assert.equal(sessions.getConnectionCount(), 2);

    // Legitimate client from a different IP must still be accepted
    sessions.handleConnection(otherIp as unknown as WebSocket, '198.51.100.2');
    assert.equal(otherIp.closedCode, null);
    assert.equal(sessions.getConnectionCount(), 3);
  } finally {
    sessions.shutdown();
    repo.close();
  }
});

test('[P2-05] global unauthenticated cap rejects excess sockets with 1013 and reopens after auth completes', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9402);
  const sessions = new WorldSessionManager(repo, sim, {
    authTimeoutMs: 0,
    maxConnectionsPerIp: 5,
    maxUnauthConnections: 2,
  });
  try {
    const u1 = new MockSocket();
    const u2 = new MockSocket();
    const u3 = new MockSocket();
    const u4 = new MockSocket();

    sessions.handleConnection(u1 as unknown as WebSocket, '198.51.100.10');
    sessions.handleConnection(u2 as unknown as WebSocket, '198.51.100.11');
    sessions.handleConnection(u3 as unknown as WebSocket, '198.51.100.12');

    assert.equal(u1.closedCode, null);
    assert.equal(u2.closedCode, null);
    assert.equal(u3.closedCode, 1013);
    assert.equal(sessions.getConnectionCount(), 2);

    // Authenticating u1 frees one unauthenticated slot
    u1.emit('message', JSON.stringify({ type: 'auth', nickname: 'AuthedPlayer' }));
    assert.ok(u1.sent.some((m) => m.type === 'welcome'));

    sessions.handleConnection(u4 as unknown as WebSocket, '198.51.100.13');
    assert.equal(u4.closedCode, null);
    assert.equal(sessions.getConnectionCount(), 3);
  } finally {
    sessions.shutdown();
    repo.close();
  }
});

test('[P2-06] authenticated nickname change sends lightweight welcome without chunk resend or sync SQLite write and enforces 5s cooldown', () => {
  const repo = new WorldRepository({ dbPath: ':memory:', enableCloudSync: false });
  const sim = new WorldSimulation(repo, 9403);
  const sessions = new WorldSessionManager(repo, sim, { authTimeoutMs: 0 });
  try {
    const ws = new MockSocket();
    sessions.handleConnection(ws as unknown as WebSocket, '198.51.100.20');
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'InitialName' }));

    const welcome1 = ws.sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'welcome' }> => m.type === 'welcome',
    );
    assert.ok(welcome1);
    const playerId = welcome1.playerId;

    // Clear initial messages so we only observe what rename sends
    ws.sent.length = 0;

    // First rename succeeds immediately, emits ONLY welcome (no chunk_data / chest_sync), and does NOT sync-write SQLite
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'RenamedOnce' }));
    assert.equal(ws.sent.filter((m) => m.type === 'welcome').length, 1);
    assert.equal(
      (ws.sent.find((m) => m.type === 'welcome') as Extract<ServerToClientMessage, { type: 'welcome' }>).nickname,
      'RenamedOnce',
    );
    assert.equal(ws.sent.filter((m) => m.type === 'chunk_data').length, 0);
    assert.equal(ws.sent.filter((m) => m.type === 'chest_sync').length, 0);
    // SQLite still holds InitialName until dirty flush (proving no synchronous savePlayerImmediate)
    assert.equal(repo.getPlayerById(playerId)?.nickname, 'InitialName');

    // Immediate second rename (< 5s) must be rejected with RENAME_COOLDOWN
    ws.sent.length = 0;
    ws.emit('message', JSON.stringify({ type: 'auth', nickname: 'RenamedTooFast' }));
    const errMsg = ws.sent.find(
      (m): m is Extract<ServerToClientMessage, { type: 'error' }> => m.type === 'error',
    );
    assert.ok(errMsg);
    assert.equal(errMsg.code, 'RENAME_COOLDOWN');
    assert.equal(ws.sent.filter((m) => m.type === 'welcome').length, 0);

    // After 5s cooldown elapses, rename succeeds again without chunk resend
    ws.sent.length = 0;
    const afterCooldownMs = Date.now() + ONLINE_NICKNAME_CHANGE_COOLDOWN_MS + 50;
    const res = sim.renamePlayer(playerId, 'RenamedAfter5s', welcome1.token, afterCooldownMs);
    assert.equal(res.ok, true);
    assert.equal(ws.sent.filter((m) => m.type === 'welcome').length, 1);
    assert.equal(
      (ws.sent.find((m) => m.type === 'welcome') as Extract<ServerToClientMessage, { type: 'welcome' }>).nickname,
      'RenamedAfter5s',
    );
    assert.equal(ws.sent.filter((m) => m.type === 'chunk_data').length, 0);
  } finally {
    sessions.shutdown();
    repo.close();
  }
});

test('[P2-07] resolveClientIp picks right-most trusted hop by trustProxyHops and ignores header when trustProxy=false', () => {
  const req = {
    headers: { 'x-forwarded-for': 'spoofed.ip, 198.51.100.7, 10.0.0.2' },
    socket: { remoteAddress: '127.0.0.1' },
  } as unknown as Parameters<typeof resolveClientIp>[0];

  assert.equal(resolveClientIp(req, true, undefined, 1), '10.0.0.2');
  assert.equal(resolveClientIp(req, true, undefined, 2), '198.51.100.7');
  assert.equal(resolveClientIp(req, false, undefined, 1), '127.0.0.1');
});

test('[P2-07] createAbyssalServer with trustProxy=false rejects spoofed X-Forwarded-Host matching evil Origin with 403', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'abyssal-unit4-proxy-'));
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
      trustProxy: false,
    });

    const statusCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${srv!.port}/ws`, {
        headers: {
          Origin: 'https://evil.example',
          'X-Forwarded-Host': 'evil.example',
        },
      });
      ws.once('unexpected-response', (_req, res) => {
        resolve(res.statusCode ?? 0);
      });
      ws.once('open', () => {
        ws.close();
        resolve(101);
      });
      ws.once('error', (err) => {
        // Only reject if unexpected-response didn't already resolve
        reject(err);
      });
    });

    assert.equal(statusCode, 403);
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
