'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/harness');
const { Router } = require('../server/http/router');

let srv;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); });

test('unsafe requests without a CSRF token are rejected', async () => {
  const r = await srv.call('POST', '/api/m/orders', { as: 'admin', csrf: false });
  assert.equal(r.status, 403);
  assert.match(r.json.error.message, /CSRF/);
});
test('wrong CSRF token is rejected; correct one passes', async () => {
  assert.equal((await srv.call('POST', '/api/m/orders', { as: 'admin', csrf: 'nope' })).status, 403);
  assert.equal((await srv.call('POST', '/api/m/orders', { as: 'admin' })).status, 201);
});
test('another user\'s CSRF token does not work', async () => {
  assert.equal((await srv.call('POST', '/api/m/orders', { as: 'admin', csrf: 'csrf-superadmin' })).status, 403);
});
test('cross-site Origin is blocked even on public POST routes', async () => {
  const r = await srv.call('POST', '/api/auth/login', { headers: { origin: 'https://evil.example' }, body: { loginId: 'a', password: 'b' } });
  assert.equal(r.status, 403);
});
test('same-origin Origin header is accepted', async () => {
  const r = await srv.call('POST', '/api/auth/login', { headers: { origin: srv.base }, body: { loginId: 'a', password: 'b' } });
  assert.equal(r.status, 200);
});
test('public routes (login) work for a browser that already holds a session cookie but sends no CSRF header', async () => {
  const r = await srv.call('POST', '/api/auth/login', { as: 'admin', csrf: false, body: { loginId: 'a', password: 'b' } });
  assert.equal(r.status, 200);
  assert.equal((await srv.call('POST', '/api/auth/logout', { as: 'admin', csrf: false })).status, 403, 'authenticated routes still require CSRF');
});
test('account that must change its password can only use me/logout/change-password', async () => {
  assert.equal((await srv.call('GET', '/api/auth/me', { as: 'pwchange' })).status, 200);
  assert.equal((await srv.call('POST', '/api/auth/change-password', { as: 'pwchange' })).status, 200);
  assert.equal((await srv.call('GET', '/api/m/orders', { as: 'pwchange' })).status, 403);
});
test('unknown endpoints 404 and wrong methods 405', async () => {
  assert.equal((await srv.call('GET', '/api/nope')).status, 404);
  assert.equal((await srv.call('PUT', '/api/health', {})).status, 405);
});
test('non-JSON bodies are refused and malformed JSON is a 400', async () => {
  const r1 = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: 'x=1' });
  assert.equal(r1.status, 415);
  const r2 = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{bad' });
  assert.equal(r2.status, 400);
});
test('security headers are set on API and static responses', async () => {
  for (const path of ['/api/health', '/']) {
    const r = await srv.call('GET', path);
    assert.match(r.headers.get('content-security-policy'), /default-src 'self'/);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal((await srv.call('GET', '/api/health')).headers.get('cache-control'), 'no-store');
});
test('static server refuses path traversal and dotfiles', async () => {
  for (const p of ['/..%2f..%2fpackage.json', '/%2e%2e/package.json', '/.env', '/js/../../package.json']) {
    const r = await fetch(srv.base + p);
    assert.notEqual(r.status, 200, p);
    const text = await r.text();
    assert.ok(!text.includes('felicianos-trays'), p);
  }
});
test('unhandled errors never leak internals', async () => {
  const router = [{ method: 'GET', path: '/api/boom', auth: 'public', handler: () => { throw new Error('SELECT * FROM secret_table failed at C:\\prod\\db.js'); } }];
  const s2 = await startServer({ routes: router });
  const r = await s2.call('GET', '/api/boom');
  assert.equal(r.status, 500);
  assert.ok(!JSON.stringify(r.json).includes('secret_table'));
  assert.match(r.json.error.message, /Reference [0-9a-f]{8}/);
  await s2.close();
});
test('API rate limiting returns 429', async () => {
  const s2 = await startServer({ config: { apiRateLimit: 5 } });
  let last; for (let i = 0; i < 8; i++) last = await s2.call('GET', '/api/health');
  assert.equal(last.status, 429);
  await s2.close();
});
test('router decodes params safely', () => {
  const r = new Router(); r.add('GET', '/x/:id', 'public', () => {});
  assert.equal(r.match('GET', '/x/%E0%A4%A').notFound, true);
  assert.equal(r.match('GET', '/x/5').params.id, '5');
});

test('preview page may be framed by same origin only', async () => {
  const r = await srv.call('GET', '/site/preview.html');
  assert.equal(r.status, 200);
  const csp = r.headers.get('content-security-policy');
  assert.match(csp, /frame-ancestors 'self'/);
  assert.doesNotMatch(csp, /frame-ancestors 'none'/);
  assert.match(csp, /script-src 'self'/);
  assert.match(csp, /style-src 'self'/);
  assert.equal(r.headers.get('x-frame-options'), 'SAMEORIGIN');
});
test('every other page still refuses framing', async () => {
  for (const path of ['/', '/superadmin/', '/api/health']) {
    const r = await srv.call('GET', path);
    assert.match(r.headers.get('content-security-policy'), /frame-ancestors 'none'/, path);
    assert.equal(r.headers.get('x-frame-options'), 'DENY', path);
  }
});
test('preview page contains no draft data', async () => {
  const r = await fetch(`${srv.base}/site/preview.html`);
  const html = await r.text();
  assert.doesNotMatch(html, /"sections"/);
  assert.match(html, /noindex/);
});
