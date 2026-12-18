import { createAbyssalServer } from './server/server';

const port = Number(process.env.PORT || 3000);

createAbyssalServer({ port, host: '0.0.0.0' })
  .then((srv) => {
    console.log(
      `[AbyssalServer] Listening on http://0.0.0.0:${srv.port} (WS /ws · SQLite WAL · seed=${srv.simulation.getSeed()})`,
    );
  })
  .catch((err) => {
    console.error('[AbyssalServer] Failed to start:', err);
    process.exit(1);
  });
