'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { Router } = require('./http/router');
const { RateLimiter } = require('./http/rateLimit');
const { applySecurityHeaders, safeEqual, originAllowed, parseCookies, serializeCookie, PREVIEW_PATH } = require('./http/security');
const { createStaticHandler } = require('./http/static');
const { AppError, badRequest, unauthorized, forbidden, tooMany } = require('./core/errors');
const { can } = require('./core/policy');
const { Reply } = require('./http/reply');

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_WHEN_PASSWORD_CHANGE_PENDING = new Set(['/api/auth/me', '/api/auth/logout', '/api/auth/change-password']);
const MAX_BODY = 256 * 1024;

/**
 * Buffers the request body up to `limit` bytes. Over the limit it rejects with 413, stops buffering and
 * discards the rest rather than destroying the socket, so the error response can still be delivered;
 * the error path then closes the connection (see `closeIfUnread`).
 */
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; let done = false; const chunks = [];
    const fail = (err) => { if (done) return; done = true; req.removeListener('data', onData); req.resume(); reject(err); };
    function onData(c) {
      size += c.length;
      if (size > limit) fail(new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.'));
      else chunks.push(c);
    }
    req.on('data', onData);
    req.on('end', () => { if (!done) { done = true; resolve(Buffer.concat(chunks, size)); } });
    req.on('error', fail);
  });
}

async function readJson(req) {
  const buf = await readBody(req, MAX_BODY);
  if (buf.length === 0) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new AppError(400, 'BAD_JSON', 'Request body must be valid JSON.'); }
}

/**
 * Raw-body routes (`opts.rawBody = { maxBytes: number | (type) => number, types: [mime] }`).
 * Called only after the Origin, session, authorize, password-change and CSRF checks have passed.
 * Type and declared size are checked before a single body byte is read.
 */
async function readRawBody(req, spec) {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  if (!type || !spec.types.includes(type)) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', `Send one of: ${spec.types.join(', ')}.`);
  const max = typeof spec.maxBytes === 'function' ? spec.maxBytes(type) : spec.maxBytes;
  const declared = req.headers['content-length'];
  if (declared !== undefined && Number(declared) > max) throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  const buf = await readBody(req, max);
  if (buf.length === 0) throw badRequest('Send the file in the request body.');
  return buf;
}

/**
 * A request refused before its body was fully read (401/403/413/415 on an upload) must neither keep
 * the client waiting nor make us buffer the body. The response says `Connection: close`; once it is
 * flushed, Node would normally destroy the socket at once, and closing a socket with unread bytes
 * sends a TCP reset that can wipe the response before the client reads it. So instead we half-close
 * (FIN after the response) and discard whatever the client is still sending - never buffering it -
 * until it finishes, or until DRAIN_MAX bytes or DRAIN_MS have passed, then destroy the socket.
 */
const DRAIN_MAX = 32 * 1024 * 1024;
const DRAIN_MS = 10000;
function closeIfUnread(req, res) {
  if (req.complete || res.headersSent) return;
  res.setHeader('Connection', 'close');
  const socket = req.socket;
  if (!socket || socket.destroyed) return;
  // Discard (never buffer) the rest of the body while the request is still attached to the socket,
  // so Node keeps reading it even if it had paused the socket for backpressure.
  let drained = 0;
  req.removeAllListeners('data');
  req.on('data', (c) => { drained += c.length; if (drained > DRAIN_MAX) socket.destroy(); });
  req.resume();
  socket.destroySoon = function destroySoonAfterDrain() {
    const timer = setTimeout(() => socket.destroy(), DRAIN_MS);
    timer.unref();
    socket.once('close', () => clearTimeout(timer));
    socket.end();
  };
}

/**
 * Authorization decision for a matched route. Deny by default.
 * auth: 'public' | 'session' | 'management' | 'customer' | {resource, action} | (params, method) => {resource, action}
 */
function authorize(auth, params, method, account) {
  if (auth === 'public') return;
  if (!account) throw unauthorized();
  if (auth === 'session') return;
  if (auth === 'management') { if (!['staff', 'admin', 'superadmin'].includes(account.Role)) throw forbidden(); return; }
  if (auth === 'customer') { if (account.Role !== 'customer') throw forbidden('This area is for customer accounts.'); return; }
  const need = typeof auth === 'function' ? auth(params, method) : auth;
  if (!need || !need.resource || !need.action || !can(account.Role, need.resource, need.action)) throw forbidden();
}

/**
 * @param {object} deps
 *  - routes: [{method, path, auth, handler}]
 *  - resolveSession(token) -> Promise<{account, csrf} | null>
 *  - config: { publicOrigin, secureCookies, trustProxy, cookieName, publicDir, apiRateLimit }
 *  - logger
 */
function createApp({ routes, resolveSession, config, logger = console, limiters = {} }) {
  const router = new Router();
  for (const r of routes) router.add(r.method, r.path, r.auth, r.handler, r.opts);
  const serveStatic = createStaticHandler(config.publicDir || path.join(__dirname, '..', 'public'));
  // Injected by the composition root so the counter can live in the database and be shared by
  // every instance. Falls back to the in-process limiter, which is what the tests use.
  const apiLimiter = limiters.api || new RateLimiter({ windowMs: 60000, max: config.apiRateLimit || 600 });
  const cookieName = config.cookieName || 'fts_sid';

  const clientIp = (req) => (config.trustProxy && req.headers['x-forwarded-for'] ? String(req.headers['x-forwarded-for']).split(',')[0].trim() : req.socket.remoteAddress) || 'unknown';

  function send(res, status, body, extraHeaders = {}) {
    const payload = body === undefined ? '' : JSON.stringify(body);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    res.end(payload);
  }

  async function handleApi(req, res, url) {
    const ip = clientIp(req);
    if (!(await apiLimiter.take(ip))) throw tooMany();
    const m = router.match(req.method, url.pathname);
    if (m.notFound) throw new AppError(404, 'NOT_FOUND', 'Unknown endpoint.');
    if (m.methodNotAllowed) throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    const { route, params } = m;

    if (UNSAFE.has(req.method) && !originAllowed(req, config.publicOrigin)) throw forbidden('Cross-site request blocked.');

    const token = parseCookies(req.headers.cookie)[cookieName];
    const session = token ? await resolveSession(token) : null;
    const account = session ? session.account : null;

    authorize(route.auth, params, req.method, account);
    if (account && account.MustChangePassword && !ALLOWED_WHEN_PASSWORD_CHANGE_PENDING.has(url.pathname)) throw forbidden('Change your temporary password first.');
    if (UNSAFE.has(req.method) && session && route.auth !== 'public' && !safeEqual(req.headers['x-csrf-token'], session.csrf)) throw forbidden('Missing or invalid CSRF token.');

    let body = {};
    let rawBody;
    if (route.opts.rawBody) {
      rawBody = await readRawBody(req, route.opts.rawBody);
    } else if (UNSAFE.has(req.method)) {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.toLowerCase().startsWith('application/json') && Number(req.headers['content-length'] || 0) > 0) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
      body = await readJson(req);
    }
    const query = Object.fromEntries(url.searchParams);
    const cookiesOut = [];
    const ctx = {
      req, params, query, body, ...(rawBody ? { rawBody } : {}), ip, actor: account, session, sessionToken: token,
      userAgent: String(req.headers['user-agent'] || '').slice(0, 200),
      setSessionCookie: (value, maxAgeSec) => cookiesOut.push(serializeCookie(cookieName, value, { secure: config.secureCookies, maxAgeSec })),
      clearSessionCookie: () => cookiesOut.push(serializeCookie(cookieName, '', { secure: config.secureCookies, maxAgeSec: 0 })),
    };
    const result = await route.handler(ctx);
    const status = result instanceof Reply ? result.status : 200;
    const payload = result instanceof Reply ? result.body : result;
    send(res, status, payload, cookiesOut.length ? { 'Set-Cookie': cookiesOut } : {});
  }

  return async function handler(req, res) {
    const requestId = crypto.randomBytes(4).toString('hex');
    let pathname = '';
    try { pathname = new URL(req.url, 'http://local').pathname; } catch { /* malformed URL: not framable */ }
    applySecurityHeaders(res, { secure: config.secureCookies, framable: pathname === PREVIEW_PATH });
    try {
      const url = new URL(req.url, 'http://local');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } });
      return await serveStatic(req, res, url.pathname);
    } catch (err) {
      closeIfUnread(req, res);
      if (err instanceof AppError) return send(res, err.status, { error: { code: err.code, message: err.message, details: err.details } });
      logger.error(`[${requestId}] unhandled error:`, err && err.message);
      return send(res, 500, { error: { code: 'INTERNAL', message: `Something went wrong. Reference ${requestId}.` } });
    }
  };
}
module.exports = { createApp, authorize };
