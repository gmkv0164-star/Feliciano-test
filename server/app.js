'use strict';
const crypto = require('node:crypto');
const path = require('node:path');
const { pipeline } = require('node:stream');
const { Router } = require('./http/router');
const { RateLimiter } = require('./http/rateLimit');
const { applySecurityHeaders, safeEqual, originAllowed, parseCookies, serializeCookie, PREVIEW_PATH } = require('./http/security');
const { createStaticHandler } = require('./http/static');
const { AppError, badRequest, unauthorized, forbidden, tooMany } = require('./core/errors');
const { can } = require('./core/policy');
const { Reply } = require('./http/reply');
const { Navigation } = require('./http/navigation');

const UNSAFE = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const ALLOWED_WHEN_PASSWORD_CHANGE_PENDING = new Set(['/api/auth/me', '/api/auth/logout', '/api/auth/change-password']);
const MAX_BODY = 256 * 1024;
/** Public media files, served by id (GET/HEAD only). */
const MEDIA_PATH = /^\/media\/(\d{1,9})$/;

/**
 * One byte range from a Range header against a file of `size` bytes: { start, end } (inclusive),
 * 'unsatisfiable', or null to ignore the header and send the whole file (malformed, not bytes, or
 * several ranges, which are not supported).
 */
function parseRange(header, size) {
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(header).trim());
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const suffix = Number(m[2]);
    if (suffix === 0 || size === 0) return 'unsatisfiable';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? Infinity : Number(m[2]);
  if (!Number.isSafeInteger(start) || (end !== Infinity && !Number.isSafeInteger(end)) || end < start) return null;
  if (start >= size) return 'unsatisfiable';
  return { start, end: Math.min(end, size - 1) };
}

/**
 * Buffers the request body up to `limit` bytes. Over the limit it rejects with 413, stops buffering and
 * discards the rest rather than destroying the socket, so the error response can still be delivered;
 * the error path then closes the connection (see `replyThenDrain`).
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

/** A JSON body, up to MAX_BODY bytes unless the route sets its own cap (`opts.maxJsonBytes`). */
async function readJson(req, limit = MAX_BODY) {
  const buf = await readBody(req, limit);
  if (buf.length === 0) return {};
  try { return JSON.parse(buf.toString('utf8')); } catch { throw new AppError(400, 'BAD_JSON', 'Request body must be valid JSON.'); }
}

/**
 * Raw-body routes (`opts.rawBody = { maxBytes: number | (type) => number, types: [mime] }`).
 * Called only after the Origin, session, authorize, password-change and CSRF checks have passed.
 * Type and declared size are checked before a single body byte is read.
 */
async function readRawBody(req, spec) {
  const type = mediaType(req);
  if (!type || !spec.types.includes(type)) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', `Send one of: ${spec.types.join(', ')}.`);
  const max = rawCap(spec, type);
  const declared = req.headers['content-length'];
  if (declared !== undefined && Number(declared) > max) throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
  const buf = await readBody(req, max);
  if (buf.length === 0) throw badRequest('Send the file in the request body.');
  return buf;
}

/**
 * Media type of the request (before any `;`, lower-cased), and the byte cap a raw-body spec gives it.
 * A cap that is not a positive finite number fails closed: rather than reading without a limit, the
 * request ends in a 500 (a server misconfiguration, logged) before any body byte is read.
 */
const mediaType = (req) => String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
function rawCap(spec, type) {
  const cap = typeof spec.maxBytes === 'function' ? spec.maxBytes(type) : spec.maxBytes;
  if (typeof cap !== 'number' || !Number.isFinite(cap) || cap <= 0) throw new Error(`Raw-body cap for ${type} is not a positive finite number.`);
  return cap;
}

/**
 * How many bytes, and for how long, we keep discarding the rest of an upload we refused before
 * reading it. Raw routes allow max(their own cap, 1 MB); every other route 1 MB.
 */
const DRAIN_MIN = 1024 * 1024;
const DRAIN_MS = 10000;

/**
 * Sends an error reply for a request whose body was not (fully) read - an upload refused with
 * 401/403/413/415 - without making the client wait and without buffering the body.
 *
 * The whole reply (status, headers with Content-Length and `Connection: close`, JSON) is written at
 * once, so the client has a complete response immediately. `res.end()` is held back while the rest of
 * the body is read and thrown away, because closing a socket that still has unread bytes makes the OS
 * send a TCP reset, which can wipe the reply before the client has read it.
 *  - The body ends: `res.end()`, and Node closes the connection normally.
 *  - More than `cap` bytes arrive: we stop reading (TCP flow control then stalls the client) and
 *    half-close with `socket.end()`. A normal client already has the full reply and closes its side.
 *  - Still open after `ms`: the socket is destroyed.
 */
function replyThenDrain(req, res, payload, cap, ms) {
  const buf = Buffer.from(payload, 'utf8');
  res.setHeader('Connection', 'close');
  res.setHeader('Content-Length', buf.length);
  res.write(buf);
  const socket = req.socket;
  let seen = 0; let reading = true;
  const timer = setTimeout(() => socket.destroy(), ms);
  timer.unref();
  socket.once('close', () => clearTimeout(timer));
  const stopReading = () => { reading = false; req.removeListener('data', onData); req.pause(); };
  function onData(c) {
    seen += c.length;
    if (seen > cap) { stopReading(); socket.end(); }
  }
  req.on('data', onData);
  req.once('end', () => { if (!reading) return; stopReading(); clearTimeout(timer); res.end(); });
  req.resume();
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
 *  - config: { publicOrigin, secureCookies, trustProxy, trustedProxyHops, cookieName, publicDir, apiRateLimit, mediaRateLimit, unreadBodyDrainMs }
 *  - limiters: { api, media } (each optional; in-process limiters otherwise)
 *  - logger
 *  - media: { open(id) -> { mime, bytes, stream } | null } for GET /media/:id (absent: every id is 404)
 */
function createApp({ routes, resolveSession, config, logger = console, limiters = {}, media = null }) {
  const router = new Router();
  for (const r of routes) router.add(r.method, r.path, r.auth, r.handler, r.opts);
  const serveStatic = createStaticHandler(config.publicDir || path.join(__dirname, '..', 'public'));
  // Injected by the composition root so the counter can live in the database and be shared by
  // every instance. Falls back to the in-process limiter, which is what the tests use.
  const apiLimiter = limiters.api || new RateLimiter({ windowMs: 60000, max: config.apiRateLimit || 600 });
  // Public media has its own, larger allowance: one page can show dozens of pictures and video ranges.
  const mediaLimiter = limiters.media || new RateLimiter({ windowMs: 60000, max: config.mediaRateLimit || 3000 });
  const cookieName = config.cookieName || 'fts_sid';

  // Rate limits key on this, so it must not be something the client can choose. Each trusted proxy
  // appends one entry on the right; count back that many. The left-most entry is client-supplied.
  const proxyHops = config.trustedProxyHops ?? (config.trustProxy ? 1 : 0);
  const clientIp = (req) => {
    const xff = req.headers['x-forwarded-for'];
    if (proxyHops > 0 && xff) {
      const chain = String(xff).split(',').map((s) => s.trim()).filter(Boolean);
      const ip = chain.length >= proxyHops ? chain[chain.length - proxyHops] : chain[0];
      if (ip) return ip.slice(0, 64);
    }
    return req.socket.remoteAddress || 'unknown';
  };

  function send(res, status, body, extraHeaders = {}) {
    const payload = body === undefined ? '' : JSON.stringify(body);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    for (const [k, v] of Object.entries(extraHeaders)) res.setHeader(k, v);
    res.end(payload);
  }

  /** An error reply; when the request body is still unread it is drained after the reply (see replyThenDrain). */
  function sendError(req, res, state, status, body) {
    if (req.complete || res.headersSent || !req.socket || req.socket.destroyed) return send(res, status, body);
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    replyThenDrain(req, res, JSON.stringify(body), state.drainCap, config.unreadBodyDrainMs || DRAIN_MS);
  }

  function notFoundText(res) {
    res.statusCode = 404;
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.end('Not found');
  }

  /**
   * Public, no session, counted against its own per-IP allowance (not the /api one). Archived media is still
   * served so old revisions and restores render. A single byte range gets 206 (video seeking).
   */
  async function serveMedia(req, res, id) {
    if (!(await mediaLimiter.take(clientIp(req)))) throw tooMany();
    const header = req.headers.range;
    const file = media ? await media.open(id, header ? (size) => parseRange(header, size) : null) : null;
    if (!file) return notFoundText(res);
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=300');
    if (file.unsatisfiable) {
      res.statusCode = 416;
      res.setHeader('Cache-Control', 'no-store'); // the answer depends on the Range header, so it must not be cached
      res.setHeader('Content-Range', `bytes */${file.bytes}`);
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      return res.end('Range not satisfiable');
    }
    res.setHeader('Content-Type', file.mime);
    res.setHeader('Content-Disposition', 'inline');
    if (file.range) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${file.range.start}-${file.range.end}/${file.bytes}`);
      res.setHeader('Content-Length', file.range.end - file.range.start + 1);
    } else {
      res.statusCode = 200;
      res.setHeader('Content-Length', file.bytes);
    }
    if (req.method === 'HEAD') { file.stream.destroy(); return res.end(); }
    pipeline(file.stream, res, (err) => {
      if (err && err.code !== 'ERR_STREAM_PREMATURE_CLOSE') logger.error(`media ${id}: stream failed:`, err.message);
    });
  }

  async function handleApi(req, res, url, state) {
    const ip = clientIp(req);
    if (!(await apiLimiter.take(ip))) throw tooMany();
    const m = router.match(req.method, url.pathname);
    if (m.notFound) throw new AppError(404, 'NOT_FOUND', 'Unknown endpoint.');
    if (m.methodNotAllowed) throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.');
    const { route, params } = m;
    const rawSpec = route.opts.rawBody;
    if (rawSpec) {
      const type = mediaType(req);
      if (rawSpec.types.includes(type)) state.drainCap = Math.max(rawCap(rawSpec, type), DRAIN_MIN);
    }
    const jsonCap = route.opts.maxJsonBytes || MAX_BODY;
    if (!rawSpec && jsonCap > DRAIN_MIN) state.drainCap = jsonCap;

    if (UNSAFE.has(req.method) && !originAllowed(req, config.allowedOrigins || config.publicOrigin)) throw forbidden('Cross-site request blocked.');

    const token = parseCookies(req.headers.cookie)[cookieName];
    const session = token ? await resolveSession(token) : null;
    const account = session ? session.account : null;

    authorize(route.auth, params, req.method, account);
    if (account && account.MustChangePassword && !ALLOWED_WHEN_PASSWORD_CHANGE_PENDING.has(url.pathname)) throw forbidden('Change your temporary password first.');
    if (UNSAFE.has(req.method) && session && route.auth !== 'public' && !safeEqual(req.headers['x-csrf-token'], session.csrf)) throw forbidden('Missing or invalid CSRF token.');

    let body = {};
    let rawBody;
    if (rawSpec) {
      rawBody = await readRawBody(req, rawSpec);
    } else if (UNSAFE.has(req.method)) {
      const ct = String(req.headers['content-type'] || '');
      if (!ct.toLowerCase().startsWith('application/json') && Number(req.headers['content-length'] || 0) > 0) throw new AppError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send application/json.');
      if (Number(req.headers['content-length'] || 0) > jsonCap) throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Request body is too large.');
      body = await readJson(req, jsonCap);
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
    // The Google sign-in start/callback routes are page navigations: a redirect or a small landing page.
    if (result instanceof Navigation) {
      const cookies = [...cookiesOut, ...result.cookies];
      res.statusCode = result.status;
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      if (cookies.length) res.setHeader('Set-Cookie', cookies);
      if (result.location) res.setHeader('Location', result.location);
      return res.end(result.html);
    }
    const status = result instanceof Reply ? result.status : 200;
    const payload = result instanceof Reply ? result.body : result;
    send(res, status, payload, cookiesOut.length ? { 'Set-Cookie': cookiesOut } : {});
  }

  return async function handler(req, res) {
    const requestId = crypto.randomBytes(4).toString('hex');
    const state = { drainCap: DRAIN_MIN };
    let pathname = '';
    try { pathname = new URL(req.url, 'http://local').pathname; } catch { /* malformed URL: not framable */ }
    applySecurityHeaders(res, { secure: config.secureCookies, framable: pathname === PREVIEW_PATH });
    try {
      const url = new URL(req.url, 'http://local');
      if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url, state);
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { code: 'METHOD_NOT_ALLOWED', message: 'Method not allowed.' } });
      const mediaMatch = MEDIA_PATH.exec(url.pathname);
      if (mediaMatch) return await serveMedia(req, res, Number(mediaMatch[1]));
      return await serveStatic(req, res, url.pathname);
    } catch (err) {
      if (err instanceof AppError) return sendError(req, res, state, err.status, { error: { code: err.code, message: err.message, details: err.details } });
      logger.error(`[${requestId}] unhandled error:`, err && err.message);
      return sendError(req, res, state, 500, { error: { code: 'INTERNAL', message: `Something went wrong. Reference ${requestId}.` } });
    }
  };
}
module.exports = { createApp, authorize };
