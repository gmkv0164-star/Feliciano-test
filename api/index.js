'use strict';
// Vercel serverless entry point. Builds the same app as server/index.js, once per warm instance,
// and hands every request to it. Environment variables come from the Vercel project settings.
const { loadConfig, assertProductionReady } = require('../server/config');
const { connect } = require('../server/infra/db');
const { buildContainer } = require('../server/container');
const { buildRoutes } = require('../server/routes');
const { createApp } = require('../server/app');

let ready;
function init() {
  if (!ready) {
    ready = (async () => {
      const config = loadConfig();
      assertProductionReady(config);
      await connect(config.mssql);
      const c = buildContainer(config);
      return createApp({ routes: buildRoutes(c.services), resolveSession: (t) => c.sessions.resolve(t), config, limiters: c.limiters, media: c.services.media });
    })().catch((e) => { ready = undefined; throw e; });
  }
  return ready;
}

module.exports = async (req, res) => {
  try {
    const handler = await init();
    return handler(req, res);
  } catch (e) {
    console.error('Startup failed:', e.message, '| code:', e.code || '-', '| cause:', (e.originalError && e.originalError.message) || (e.cause && e.cause.message) || '-');
    // Names only, never values: shows which settings this deployment actually received.
    const seen = Object.keys(process.env).filter((k) => /MSSQL|NODE_ENV|PUBLIC_ORIGIN/i.test(k)).map((k) => `${k}${process.env[k] ? '' : ' (empty)'}`);
    console.error('Env vars present:', seen.join(', ') || 'none', '| VERCEL_ENV:', process.env.VERCEL_ENV);
    res.statusCode = 500;
    res.setHeader('content-type', 'text/plain; charset=utf-8');
    res.end('Server is not configured. Check the environment variables and database connection.');
  }
};
