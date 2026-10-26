'use strict';
const http = require('node:http');
const { loadEnv } = require('../scripts/loadEnv');
loadEnv();
const { loadConfig, assertProductionReady } = require('./config');
const { connect, close } = require('./infra/db');
const { buildContainer } = require('./container');
const { buildRoutes } = require('./routes');
const { createApp } = require('./app');

(async () => {
  const config = loadConfig();
  assertProductionReady(config);
  await connect(config.mssql);
  const c = buildContainer(config);
  const handler = createApp({ routes: buildRoutes(c.services), resolveSession: (t) => c.sessions.resolve(t), config, limiters: c.limiters, media: c.services.media });
  const server = http.createServer(handler);
  server.listen(config.port, () => console.log(`Feliciano's Trays & Coffee Bar listening on :${config.port}`));
  const stop = () => server.close(async () => { await close(); process.exit(0); });
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
})().catch((e) => { console.error('Startup failed:', e.message); process.exit(1); });
