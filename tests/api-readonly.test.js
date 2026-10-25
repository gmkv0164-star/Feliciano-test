'use strict';
// The editor preview turns the browser API client read-only: GETs still go out, nothing else does.
const test = require('node:test');
const assert = require('node:assert/strict');

test('setReadOnly(true) refuses every non-GET call before it reaches fetch', async (t) => {
  const api = await import('../public/js/core/api.js');
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (path, init) => { calls.push([init.method, path]); return { ok: true, status: 200, json: async () => ({ ok: 1 }) }; };
  t.after(() => { globalThis.fetch = realFetch; api.setReadOnly(false); });

  api.setReadOnly(true);
  assert.equal(api.isReadOnly(), true);
  assert.deepEqual(await api.get('/api/public/menu'), { ok: 1 });
  for (const call of [() => api.post('/api/orders', {}), () => api.put('/api/me/cart', {}), () => api.patch('/api/x', {}), () => api.del('/api/x')]) {
    await assert.rejects(call(), (e) => e instanceof api.ApiError && e.status === 0 && e.message === 'Preview mode: nothing is saved or sent.');
  }
  assert.deepEqual(calls, [['GET', '/api/public/menu']], 'only the GET reached fetch');

  api.setReadOnly(false);
  assert.deepEqual(await api.post('/api/x', {}), { ok: 1 }, 'writes work again when switched off');
});
