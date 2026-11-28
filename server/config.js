'use strict';
const path = require('node:path');
const bool = (v, d) => (v === undefined ? d : String(v).toLowerCase() === 'true');

// 'strict' is TDS 8.0: TLS is negotiated before any SQL Server traffic, like HTTPS. Azure SQL supports
// it, and it is the mode that works from hosts that only allow modern TLS handshakes (e.g. Vercel).
// Azure hosts default to strict; set MSSQL_ENCRYPT=tds7 to force the older in-protocol encryption.
function encryptMode(env) {
  const v = String(env.MSSQL_ENCRYPT ?? '').trim().toLowerCase();
  if (v === 'strict') return 'strict';
  if (v === 'false') return false;
  if (v === 'tds7') return true;
  if (/\.database\.windows\.net$/i.test(String(env.MSSQL_SERVER || '').trim())) return 'strict';
  return true;
}

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';
  // On Vercel, fall back to the project's production domain when PUBLIC_ORIGIN is not set.
  const vercelOrigin = env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${env.VERCEL_PROJECT_PRODUCTION_URL}` : '';
  const publicOrigin = (String(env.PUBLIC_ORIGIN || '').trim() || vercelOrigin).replace(/\/+$/, '');
  // Browsers may also reach a Vercel deployment by its own URL or its branch URL; accept those too.
  const allowedOrigins = [...new Set([publicOrigin, vercelOrigin,
    env.VERCEL_BRANCH_URL && `https://${env.VERCEL_BRANCH_URL}`, env.VERCEL_URL && `https://${env.VERCEL_URL}`].filter(Boolean))];
  const secureCookies = production || publicOrigin.startsWith('https://');
  const cfg = {
    production,
    port: Number(env.PORT || 3000),
    publicOrigin: publicOrigin || null,
    allowedOrigins: allowedOrigins.length ? allowedOrigins : null,
    secureCookies,
    trustProxy: bool(env.TRUST_PROXY, Boolean(env.VERCEL)),
    // How many reverse proxies you run in front of Node. Each proxy appends the address it saw to
    // X-Forwarded-For, so the real client is that many entries from the right; anything further
    // left was written by the client and cannot be trusted. TRUST_PROXY=true alone means one proxy.
    trustedProxyHops: Math.max(0, parseInt(env.TRUSTED_PROXY_HOPS ?? (bool(env.TRUST_PROXY, Boolean(env.VERCEL)) ? '1' : '0'), 10) || 0),
    cookieName: secureCookies ? '__Host-fts_sid' : 'fts_sid',
    publicDir: path.join(__dirname, '..', 'public'),
    // Uploaded website media, outside public/ and served only through GET /media/:id.
    mediaDir: env.MEDIA_DIR || path.join(__dirname, '..', 'storage', 'media'),
    apiRateLimit: 600,
    // GET /media/:id per IP per minute, apart from the API allowance (a page can hold many pictures).
    mediaRateLimit: 3000,
    // 'sql' counts rate limits in dbo.RateLimits so every instance shares one allowance;
    // 'memory' keeps the old per-process Map. Either way the SQL limiter falls back to memory
    // if the database cannot be reached, so this is a preference, not a single point of failure.
    rateLimitStore: (env.RATE_LIMIT_STORE || 'sql').toLowerCase() === 'memory' ? 'memory' : 'sql',
    // Sign in with Google (OpenID Connect). OFF unless GOOGLE_CLIENT_ID is set. The secret stays on
    // the server; the redirect URI must match the one registered in Google Cloud Console exactly.
    google: env.GOOGLE_CLIENT_ID
      ? { clientId: env.GOOGLE_CLIENT_ID, clientSecret: env.GOOGLE_CLIENT_SECRET, redirectUri: env.GOOGLE_REDIRECT_URI }
      : null,
    identifier: { strategy: env.IDENTIFIER_STRATEGY || 'gmail_style', domain: env.IDENTIFIER_DOMAIN || 'gmail.com' },
    mssql: {
      server: (env.MSSQL_SERVER || 'localhost').trim(),
      port: Number(env.MSSQL_PORT || 1433),
      database: env.MSSQL_DATABASE || 'FelicianoTrays',
      user: env.MSSQL_USER,
      password: env.MSSQL_PASSWORD,
      options: { encrypt: encryptMode(env), trustServerCertificate: bool(env.MSSQL_TRUST_SERVER_CERT, false), enableArithAbort: true },
      // Azure SQL serverless can take 30+ seconds to wake from auto-pause.
      connectionTimeout: 45000,
      pool: { max: 10, min: 0, idleTimeoutMillis: 30000 },
    },
  };
  return cfg;
}
function assertProductionReady(cfg) {
  const problems = [];
  if (cfg.production && !cfg.publicOrigin) problems.push('PUBLIC_ORIGIN must be set in production.');
  if (cfg.production && cfg.publicOrigin && !cfg.publicOrigin.startsWith('https://')) problems.push('PUBLIC_ORIGIN must use https:// in production.');
  if (!cfg.mssql.user || !cfg.mssql.password) problems.push('MSSQL_USER and MSSQL_PASSWORD must be set.');
  if (problems.length) throw new Error(`Invalid configuration:\n- ${problems.join('\n- ')}`);
}
module.exports = { loadConfig, assertProductionReady };
