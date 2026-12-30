import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  DEFAULT_ONLINE_SEED,
  MAX_WS_PAYLOAD_BYTES,
  WS_HEARTBEAT_INTERVAL_MS,
} from '../shared/constants';
import {
  WorldSessionManager,
  type WorldSessionManagerOptions,
} from './WorldSessionManager';
import { WorldSimulation } from './WorldSimulation';
import { WorldRepository } from './storage/WorldRepository';

export interface AbyssalServerInstance {
  httpServer: http.Server;
  wss: WebSocketServer;
  repo: WorldRepository;
  simulation: WorldSimulation;
  sessions: WorldSessionManager;
  port: number;
  shutdown: () => Promise<void>;
}

export interface CreateServerOptions {
  port?: number;
  host?: string;
  dbPath?: string;
  baseDataDir?: string;
  seed?: number;
  attachVite?: boolean;
  registerSignalHandlers?: boolean;
  allowedOrigins?: string;
  trustProxy?: boolean;
  trustProxyHops?: number;
  sessionOptions?: WorldSessionManagerOptions;
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

function extractHostname(hostHeader: string): string {
  const trimmed = hostHeader.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    return closeIdx >= 0 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  const colonIdx = trimmed.indexOf(':');
  return colonIdx >= 0 ? trimmed.slice(0, colonIdx) : trimmed;
}

/**
 * Validates the WebSocket HTTP Upgrade Origin header to prevent cross-site WebSocket hijacking (CSWSH).
 * Non-browser clients without an Origin header are allowed; browser Origin headers must match the Host,
 * an entry in ALLOWED_ORIGINS, or loopback-to-loopback in non-production environments.
 */
export function isAllowedWebSocketOrigin(
  originHeader: string | undefined,
  hostHeader: string | undefined,
  allowedOriginsRaw?: string,
  nodeEnv = process.env.NODE_ENV,
): boolean {
  if (!originHeader) return true;
  let parsed: URL;
  try {
    parsed = new URL(originHeader);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  if (allowedOriginsRaw) {
    const allowList = allowedOriginsRaw
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter((s) => s.length > 0);
    if (allowList.includes(parsed.origin.toLowerCase())) {
      return true;
    }
  }

  if (hostHeader) {
    const primaryHost = hostHeader.split(',')[0].trim().toLowerCase();
    if (parsed.host.toLowerCase() === primaryHost) {
      return true;
    }
    if (
      nodeEnv !== 'production' &&
      LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase()) &&
      LOOPBACK_HOSTNAMES.has(extractHostname(primaryHost))
    ) {
      return true;
    }
  }

  return false;
}

function resolveTrustProxyHops(
  trustProxyHops?: number,
  envTrustProxyHops = process.env.TRUST_PROXY_HOPS,
): number {
  if (typeof trustProxyHops === 'number' && Number.isInteger(trustProxyHops) && trustProxyHops > 0) {
    return trustProxyHops;
  }
  if (typeof envTrustProxyHops === 'string' && envTrustProxyHops.trim().length > 0) {
    const parsed = Number(envTrustProxyHops.trim());
    if (Number.isInteger(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return 1;
}

/**
 * Resolves the client IP for rate limiting. By default ignores x-forwarded-for to prevent
 * header spoofing; when TRUST_PROXY=1 / true (or trustProxy option) is enabled behind a
 * trusted reverse proxy, extracts the right-most trusted hop IP from x-forwarded-for.
 */
export function resolveClientIp(
  req: Pick<http.IncomingMessage, 'headers' | 'socket'>,
  trustProxy?: boolean,
  envTrustProxy = process.env.TRUST_PROXY,
  trustProxyHops?: number,
): string {
  const shouldTrustProxy =
    trustProxy ?? (envTrustProxy === '1' || envTrustProxy === 'true');
  if (shouldTrustProxy) {
    const rawFwd = req.headers?.['x-forwarded-for'];
    const headerVal = Array.isArray(rawFwd) ? rawFwd.join(',') : rawFwd;
    if (typeof headerVal === 'string') {
      const parts = headerVal
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
      if (parts.length > 0) {
        const hops = resolveTrustProxyHops(trustProxyHops);
        const candidateIp = parts[Math.max(0, parts.length - hops)] ?? '';
        if (
          candidateIp.length > 0 &&
          candidateIp.length <= 64 &&
          !/[\u0000-\u001f\u007f\s]/.test(candidateIp)
        ) {
          return candidateIp;
        }
      }
    }
  }
  return req.socket?.remoteAddress || 'unknown';
}

/**
 * Returns true if the request path targets a static asset (under /assets, /src/assets, or with a file extension)
 * so missing static files return 404 instead of index.html (Unit 13 P4-06).
 */
export function isStaticAssetRequestPath(reqPath: string): boolean {
  if (
    reqPath === '/assets' ||
    reqPath.startsWith('/assets/') ||
    reqPath === '/src/assets' ||
    reqPath.startsWith('/src/assets/')
  ) {
    return true;
  }
  return path.posix.extname(reqPath).length > 0;
}

export const SECURITY_RESPONSE_HEADERS: Readonly<Record<string, string>> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
};

export async function createAbyssalServer(
  options: CreateServerOptions = {},
): Promise<AbyssalServerInstance> {
  const port = options.port ?? Number(process.env.PORT || 3000);
  const host = options.host ?? '0.0.0.0';
  const isProd = process.env.NODE_ENV === 'production';
  const attachVite = options.attachVite ?? !isProd;

  const repo = new WorldRepository({
    dbPath: options.dbPath,
    baseDataDir: options.baseDataDir,
  });
  try {
    let hydrationTimer: ReturnType<typeof setTimeout> | null = null;
    try {
      await Promise.race([
        repo.hydrateFromCloud(),
        new Promise<never>((_, reject) => {
          hydrationTimer = setTimeout(
            () => reject(new Error('Cloud hydration timed out after 3000ms')),
            3000,
          );
          if (typeof (hydrationTimer as { unref?: () => void }).unref === 'function') {
            (hydrationTimer as { unref: () => void }).unref();
          }
        }),
      ]);
    } finally {
      if (hydrationTimer !== null) {
        clearTimeout(hydrationTimer);
      }
    }
  } catch (err) {
    console.error('[AbyssalServer] Cloud hydration failed, continuing with local SQLite:', err);
  }
  const simulation = new WorldSimulation(repo, options.seed ?? DEFAULT_ONLINE_SEED);
  const sessions = new WorldSessionManager(repo, simulation, options.sessionOptions);

  const app = express();
  app.disable('x-powered-by');
  app.use((_req, res, next) => {
    for (const [name, value] of Object.entries(SECURITY_RESPONSE_HEADERS)) {
      res.setHeader(name, value);
    }
    next();
  });

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      status: 'ok',
    });
  });

  let viteServer: { close: () => Promise<void> } | null = null;
  if (attachVite) {
    const { createServer: createViteServer } = await import('vite');
    const hmrDisabled = process.env.DISABLE_HMR === 'true';
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: !hmrDisabled,
        ...(hmrDisabled ? { ws: false as const } : {}),
      },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(
      express.static(distDir, {
        setHeaders: (res, filePath) => {
          const norm = filePath.replace(/\\/g, '/');
          if (norm.endsWith('/sw.js') || norm.endsWith('/index.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          } else if (norm.includes('/assets/')) {
            res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          }
        },
      }),
    );
    app.use((req, res, next) => {
      if (
        req.method !== 'GET' ||
        req.path === '/api' ||
        req.path.startsWith('/api/') ||
        req.path === '/ws' ||
        req.path.startsWith('/ws/')
      ) {
        next();
        return;
      }
      if (isStaticAssetRequestPath(req.path)) {
        res.status(404).type('text/plain').send('Not Found');
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const allowedOrigins = options.allowedOrigins ?? process.env.ALLOWED_ORIGINS;
  const shouldTrustProxy =
    options.trustProxy ?? (process.env.TRUST_PROXY === '1' || process.env.TRUST_PROXY === 'true');
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: Math.min(MAX_WS_PAYLOAD_BYTES, 16 * 1024),
    verifyClient: (info, callback) => {
      const origin = info.req.headers.origin;
      const fwdHost = shouldTrustProxy ? info.req.headers['x-forwarded-host'] : undefined;
      const hostHeader =
        (typeof fwdHost === 'string' && fwdHost.length > 0 ? fwdHost : undefined) ??
        info.req.headers.host;
      if (isAllowedWebSocketOrigin(origin, hostHeader, allowedOrigins)) {
        callback(true);
      } else {
        callback(false, 403, 'Forbidden Origin');
      }
    },
  });

  wss.on('error', (err) => {
    console.error('[AbyssalServer] WebSocketServer error:', err);
  });

  wss.on('connection', (ws, req) => {
    const clientIp = resolveClientIp(
      req,
      options.trustProxy,
      process.env.TRUST_PROXY,
      options.trustProxyHops,
    );
    sessions.handleConnection(ws, clientIp);
  });

  simulation.start();
  const heartbeatTimer = setInterval(() => {
    sessions.checkHeartbeats();
  }, WS_HEARTBEAT_INTERVAL_MS);

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = (async () => {
      clearInterval(heartbeatTimer);
      simulation.stop();
      sessions.shutdown();
      try {
        simulation.flushAllSync(simulation.getMonotonicNowMs());
      } catch (err) {
        console.error('[AbyssalServer] Flush failed during shutdown:', err);
      }
      try {
        await repo.flushCloudPending(4500);
      } catch (err) {
        console.error('[AbyssalServer] Cloud Firestore flush failed during shutdown:', err);
      }
      if (viteServer) {
        try {
          await viteServer.close();
        } catch {
          // Ignore Vite shutdown error
        }
      }
      await new Promise<void>((resolve) => {
        let finished = false;
        const finish = () => {
          if (finished) return;
          finished = true;
          clearTimeout(terminateTimer);
          clearTimeout(hardTimeout);
          repo.close();
          resolve();
        };
        const terminateTimer = setTimeout(() => {
          for (const client of wss.clients) {
            try {
              client.terminate();
            } catch {
              // Ignore
            }
          }
        }, 500);
        const hardTimeout = setTimeout(finish, 2500);
        if (typeof terminateTimer.unref === 'function') terminateTimer.unref();
        if (typeof hardTimeout.unref === 'function') hardTimeout.unref();

        wss.close(() => {
          const closeable = httpServer as http.Server & {
            closeIdleConnections?: () => void;
            closeAllConnections?: () => void;
          };
          closeable.closeIdleConnections?.();
          httpServer.close(() => {
            finish();
          });
          closeable.closeAllConnections?.();
        });
      });
    })();
    return shutdownPromise;
  };

  if (options.registerSignalHandlers !== false) {
    const handleSignal = (signal: string) => {
      console.log(`[AbyssalServer] Received ${signal}, flushing world to SQLite...`);
      void shutdown().finally(() => {
        process.exit(0);
      });
    };
    process.once('SIGINT', () => handleSignal('SIGINT'));
    process.once('SIGTERM', () => handleSignal('SIGTERM'));
  }

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      httpServer.off('error', onError);
      reject(err);
    };
    httpServer.once('error', onError);
    httpServer.listen(port, host, () => {
      httpServer.off('error', onError);
      resolve();
    });
  });

  const addr = httpServer.address();
  const boundPort = typeof addr === 'object' && addr ? addr.port : port;

  return {
    httpServer,
    wss,
    repo,
    simulation,
    sessions,
    port: boundPort,
    shutdown,
  };
}
