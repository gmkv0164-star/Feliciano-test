'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startServer, sessions, stubServices } = require('./helpers/harness');
const { buildRoutes } = require('../server/routes');

const MAX = 64 * 1024;
const calls = [];
const mediaRoute = {
  method: 'POST', path: '/api/m/media', auth: 'management',
  opts: { rawBody: { maxBytes: (type) => (type === 'video/mp4' ? MAX * 2 : MAX), types: ['image/png', 'image/jpeg', 'video/mp4'] } },
  handler: (ctx) => { calls.push({ rawBody: ctx.rawBody, body: ctx.body }); return { size: ctx.rawBody.length, bodyKeys: Object.keys(ctx.body) }; },
};

let srv;
test.before(async () => { srv = await startServer({ routes: [mediaRoute, ...buildRoutes(stubServices())] }); });
test.after(async () => { await srv.close(); });
test.beforeEach(() => { calls.length = 0; });

/**
 * Low-level request so the test controls Content-Length vs chunked and can observe an early response
 * while the upload is still being written. Resolves with the response even if the server closes the
 * socket mid-upload (that is an allowed way to refuse an unread body).
 */
function raw(path, { as, csrf, type, body = Buffer.alloc(0), chunked = false, headers = {} } = {}) {
  const url = new URL(srv.base + path);
  const h = { ...headers };
  if (type) h['content-type'] = type;
  if (as) { h.cookie = `fts_sid=${as}`; if (csrf !== false) h['x-csrf-token'] = csrf || sessions[as].csrf; }
  if (chunked) h['transfer-encoding'] = 'chunked'; else h['content-length'] = String(body.length);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const req = http.request({ host: url.hostname, port: url.port, path: url.pathname + url.search, method: 'POST', headers: h, agent: false }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        let json = null; try { json = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* not json */ }
        resolve({ status: res.statusCode, json, headers: res.headers, elapsed: Date.now() - started });
      });
      res.on('error', reject);
    });
    req.on('error', (e) => { if (!['EPIPE', 'ECONNRESET'].includes(e.code)) reject(e); });
    const step = 64 * 1024;
    let i = 0;
    const pump = () => {
      while (i < body.length) {
        const ok = req.write(body.subarray(i, i + step)); i += step;
        if (!ok) return req.once('drain', pump);
      }
      req.end();
    };
    pump();
  });
}

test('anonymous raw upload is 401 and the body is never read', async () => {
  const r = await raw('/api/m/media', { type: 'image/png', body: Buffer.alloc(10 * 1024 * 1024, 1) });
  assert.equal(r.status, 401);
  assert.equal(calls.length, 0);
  assert.ok(r.elapsed < 3000, `took ${r.elapsed} ms`);
});

test('a role that is not allowed is refused before the body is read', async () => {
  const r = await raw('/api/m/media', { as: 'customer', type: 'image/png', body: Buffer.alloc(10 * 1024 * 1024, 1) });
  assert.equal(r.status, 403);
  assert.equal(calls.length, 0);
  assert.ok(r.elapsed < 3000, `took ${r.elapsed} ms`);
});

test('missing CSRF is 403', async () => {
  const r = await raw('/api/m/media', { as: 'superadmin', csrf: false, type: 'image/png', body: Buffer.alloc(1024, 1) });
  assert.equal(r.status, 403);
  assert.match(r.json.error.message, /CSRF/);
  assert.equal(calls.length, 0);
});

test('cross-site Origin is refused before the body is read', async () => {
  const s2 = await startServer({ routes: [mediaRoute], config: { publicOrigin: 'https://shop.example' } });
  const url = new URL(s2.base);
  const r = await new Promise((resolve) => {
    const req = http.request({ host: url.hostname, port: url.port, path: '/api/m/media', method: 'POST', agent: false, headers: { origin: 'https://evil.example', cookie: 'fts_sid=superadmin', 'x-csrf-token': 'csrf-superadmin', 'content-type': 'image/png', 'content-length': '4' } }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode)); });
    req.on('error', () => {});
    req.end(Buffer.from('abcd'));
  });
  await s2.close();
  assert.equal(r, 403);
  assert.equal(calls.length, 0);
});

test('declared size over the cap is 413', async () => {
  const r = await raw('/api/m/media', { as: 'superadmin', type: 'image/png', body: Buffer.alloc(MAX + 1, 1) });
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(calls.length, 0);
});

test('maxBytes can depend on the content type', async () => {
  const r = await raw('/api/m/media', { as: 'superadmin', type: 'video/mp4', body: Buffer.alloc(MAX + 1, 1) });
  assert.equal(r.status, 200);
  assert.equal(r.json.size, MAX + 1);
  const r2 = await raw('/api/m/media', { as: 'superadmin', type: 'video/mp4', body: Buffer.alloc(MAX * 2 + 1, 1) });
  assert.equal(r2.status, 413);
});

test('streamed size over the cap is 413', async () => {
  const r = await raw('/api/m/media', { as: 'superadmin', type: 'image/png', chunked: true, body: Buffer.alloc(MAX * 4, 1) });
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
  assert.equal(calls.length, 0);
});

test('wrong content type is 415', async () => {
  for (const type of ['image/svg+xml', 'application/json', 'text/plain', undefined]) {
    const r = await raw('/api/m/media', { as: 'superadmin', type, body: Buffer.alloc(16, 1) });
    assert.equal(r.status, 415, String(type));
    assert.equal(r.json.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  }
  assert.equal(calls.length, 0);
});

test('an empty body is 400', async () => {
  const r = await raw('/api/m/media', { as: 'superadmin', type: 'image/png', body: Buffer.alloc(0) });
  assert.equal(r.status, 400);
  assert.equal(r.json.error.code, 'BAD_REQUEST');
  assert.equal(r.json.error.message, 'Send the file in the request body.');
  assert.equal(calls.length, 0);
});

test('a valid upload reaches the handler as ctx.rawBody, exact bytes, with ctx.body empty', async () => {
  const bytes = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 256));
  const r = await raw('/api/m/media?name=x', { as: 'superadmin', type: 'Image/PNG; charset=binary', chunked: true, body: bytes });
  assert.equal(r.status, 200);
  assert.equal(calls.length, 1);
  assert.ok(Buffer.isBuffer(calls[0].rawBody));
  assert.ok(calls[0].rawBody.equals(bytes));
  assert.deepEqual(calls[0].body, {});
});

test('existing JSON routes unchanged: a 256 KB+ JSON body is still 413', async () => {
  const big = Buffer.from(JSON.stringify({ x: 'a'.repeat(256 * 1024) }));
  const r = await raw('/api/m/orders', { as: 'admin', type: 'application/json', body: big });
  assert.equal(r.status, 413);
  assert.equal(r.json.error.code, 'PAYLOAD_TOO_LARGE');
  const ok = await srv.call('POST', '/api/m/orders', { as: 'admin', body: { a: 1 } });
  assert.equal(ok.status, 201);
  const notJson = await raw('/api/m/orders', { as: 'admin', type: 'image/png', body: Buffer.alloc(8, 1) });
  assert.equal(notJson.status, 415);
});

test('JSON routes never expose ctx.rawBody', async () => {
  let seen = 'unset';
  const s2 = await startServer({ routes: [{ method: 'POST', path: '/api/echo', auth: 'public', handler: (ctx) => { seen = ctx.rawBody; return ctx.body; } }] });
  const r = await s2.call('POST', '/api/echo', { body: { a: 1 } });
  await s2.close();
  assert.deepEqual(r.json, { a: 1 });
  assert.equal(seen, undefined);
});

test('router.add stores opts; routes without opts get {}', () => {
  const { Router } = require('../server/http/router');
  const router = new Router();
  const opts = { rawBody: { maxBytes: 1, types: ['image/png'] } };
  router.add('POST', '/api/x', 'public', () => {}, opts);
  router.add('POST', '/api/y', 'public', () => {});
  assert.equal(router.match('POST', '/api/x').route.opts, opts);
  assert.deepEqual(router.match('POST', '/api/y').route.opts, {});
});
