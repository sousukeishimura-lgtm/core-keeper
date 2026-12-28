import { createAbyssalServer } from './server/server';

function readCliArg(flag: string): string | undefined {
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === flag && i + 1 < args.length) {
      return args[i + 1];
    }
    if (arg.startsWith(`${flag}=`)) {
      return arg.slice(flag.length + 1);
    }
  }
  return undefined;
}

const rawPort = readCliArg('--port') ?? process.env.PORT ?? '3000';
const parsedPort = Number(rawPort);
const port = Number.isInteger(parsedPort) && parsedPort > 0 && parsedPort <= 65535 ? parsedPort : 3000;
const host = readCliArg('--host') ?? process.env.HOST ?? '0.0.0.0';

createAbyssalServer({ port, host })
  .then((srv) => {
    console.log(
      `[AbyssalServer] Listening on http://${host}:${srv.port} (WS /ws · SQLite WAL · seed=${srv.simulation.getSeed()})`,
    );
  })
  .catch((err) => {
    console.error('[AbyssalServer] Failed to start:', err);
    process.exit(1);
  });
