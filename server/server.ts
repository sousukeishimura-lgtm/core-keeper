import express from 'express';
import http from 'node:http';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import {
  DEFAULT_ONLINE_SEED,
  MAX_WS_PAYLOAD_BYTES,
  WS_HEARTBEAT_INTERVAL_MS,
} from '../shared/constants';
import { WorldSessionManager } from './WorldSessionManager';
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
}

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
  const simulation = new WorldSimulation(repo, options.seed ?? DEFAULT_ONLINE_SEED);
  const sessions = new WorldSessionManager(repo, simulation);

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '64kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      onlinePlayers: simulation.getOnlinePlayerCount(),
      loadedChunks: simulation.getLoadedChunkCount(),
      dirtyChunks: simulation.getDirtyChunkCount(),
      worldTick: simulation.getWorldTick(),
      seed: simulation.getSeed(),
      journalMode: repo.getJournalMode(),
    });
  });

  if (attachVite) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: process.env.DISABLE_HMR !== 'true',
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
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
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const httpServer = http.createServer(app);
  const wss = new WebSocketServer({
    server: httpServer,
    path: '/ws',
    maxPayload: MAX_WS_PAYLOAD_BYTES,
  });

  wss.on('error', (err) => {
    console.error('[AbyssalServer] WebSocketServer error:', err);
  });

  wss.on('connection', (ws) => {
    sessions.handleConnection(ws);
  });

  simulation.start();
  const heartbeatTimer = setInterval(() => {
    sessions.checkHeartbeats();
  }, WS_HEARTBEAT_INTERVAL_MS);

  let shutdownPromise: Promise<void> | null = null;
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    shutdownPromise = new Promise<void>((resolve) => {
      clearInterval(heartbeatTimer);
      simulation.stop();
      sessions.shutdown();
      try {
        simulation.flushAllSync(Date.now());
      } catch (err) {
        console.error('[AbyssalServer] Flush failed during shutdown:', err);
      }
      wss.close(() => {
        const closeable = httpServer as http.Server & {
          closeIdleConnections?: () => void;
          closeAllConnections?: () => void;
        };
        closeable.closeIdleConnections?.();
        httpServer.close(() => {
          repo.close();
          resolve();
        });
        closeable.closeAllConnections?.();
      });
    });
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

  await new Promise<void>((resolve) => {
    httpServer.listen(port, host, () => resolve());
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
