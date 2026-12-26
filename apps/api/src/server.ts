/** Process entry: `node dist/server.js` (CONTRACTS §11). */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { createApp } from './app.js';
import { loadConfig } from './config.js';
import { watchConnections } from './connect/connections.js';
import { connectDeps } from './connect/routes.js';
import { createDb } from './db.js';
import { watchHealth } from './health.js';
import { createLive } from './live.js';
import { watchMonitors } from './monitors.js';
import { upstreamDeps } from './routes/upstreams.js';
import { createSettings } from './settings.js';
import { settler } from './upstream/send.js';
import { watchUpstreams } from './upstream/upstreams.js';
import { createVocabCache } from './vocab.js';
import { wikiSettingsFromEnv } from './wiki/model.js';
import { createWriter } from './writer.js';

const config = loadConfig();
// The server has ten connections, so a few reads that go on for minutes would stop it for everyone.
const db = createDb(config.databaseUrl, { statementTimeoutMs: 30_000 });
const vocab = createVocabCache(db);
const writer = createWriter(db, vocab);
// public/ sits next to dist/ (and src/), independent of the working directory.
const publicDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'public');

const live = createLive(db);
const app = createApp({ config, db, vocab, writer, live, publicDir, wiki: wikiSettingsFromEnv() });
const server = serve({ fetch: app.fetch, port: config.port }, (info) => {
  console.log(JSON.stringify({ at: new Date().toISOString(), level: 'info', msg: 'listening', port: info.port, env: config.env }));
});

const settings = createSettings(db, config);
const stopWatching = watchHealth({ db, config, name: async () => (await settings.get()).name, log: (line) => console.log(JSON.stringify(line)) });

const stopReading = watchConnections(connectDeps({ config, db, vocab, writer }), (line) => console.log(JSON.stringify(line)));
const following = upstreamDeps({ config, db, vocab });
const logLine = (line: Record<string, unknown>) => console.log(JSON.stringify(line));
const stopFollowing = watchUpstreams(following, logLine, { heard: settler(following, logLine) });
const stopMonitors = watchMonitors({ db, vocab, log: logLine });

let stopping = false;
function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(JSON.stringify({ at: new Date().toISOString(), level: 'info', msg: 'shutting down', signal }));
  stopWatching();
  stopReading();
  const ended = Promise.all([stopFollowing(), stopMonitors()]);
  live.stop();
  const force = setTimeout(() => process.exit(1), 10_000);
  force.unref();
  server.close(() => {
    void ended.then(() => db.close()).finally(() => process.exit(0));
  });
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
