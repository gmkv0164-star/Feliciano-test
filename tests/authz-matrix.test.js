'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/harness');
const { buildRoutes } = require('../server/routes');
const { can, ACTION_BY_METHOD } = require('../server/core/policy');
const { resources } = require('../server/core/resources');

const ROLES = ['customer', 'staff', 'admin', 'superadmin'];
const ok = (s) => s === 200 || s === 201;
let srv;
test.before(async () => { srv = await startServer(); });
test.after(async () => { await srv.close(); });

const routes = buildRoutes(new Proxy({}, { get: () => ({}) }));
const concretePath = (r) => r.path.replace(':resource', 'categories').replace(/:[A-Za-z]+/g, '1');

test('every route: unauthenticated callers are rejected unless the route is public', async () => {
  for (const r of routes) {
    const res = await srv.call(r.method, concretePath(r));
    if (r.auth === 'public') assert.ok(ok(res.status), `${r.method} ${r.path} should be public, got ${res.status}`);
    else assert.equal(res.status, 401, `${r.method} ${r.path} must return 401 without a session, got ${res.status}`);
  }
});

test('every route x every role matches the central permission matrix', async () => {
  for (const r of routes) {
    for (const role of ROLES) {
      // A raw-body route (media upload/replace) is sent one of its own types, as a real client would.
      const headers = r.opts && r.opts.rawBody ? { 'content-type': r.opts.rawBody.types[0] } : {};
      const res = await srv.call(r.method, concretePath(r), { as: role, headers });
      let allowed;
      if (r.auth === 'public' || r.auth === 'session') allowed = true;
      else if (r.auth === 'management') allowed = role !== 'customer';
      else if (r.auth === 'customer') allowed = role === 'customer';
      else {
        const need = typeof r.auth === 'function' ? r.auth({ resource: 'categories' }, r.method) : r.auth;
        allowed = can(role, need.resource, need.action);
      }
      assert.equal(ok(res.status), allowed, `${role} ${r.method} ${r.path} expected ${allowed ? 'allow' : 'deny'} got ${res.status}`);
      if (!allowed) assert.equal(res.status, 403);
    }
  }
});

test('a session carrying an unknown role is denied everywhere that needs a role', async () => {
  for (const r of routes.filter((x) => x.auth !== 'public' && x.auth !== 'session')) {
    const res = await srv.call(r.method, concretePath(r), { as: 'weird' });
    assert.equal(res.status, 403, `${r.method} ${r.path} -> ${res.status}`);
  }
});

const expectations = [
  // [role, method, path, expected]
  ['customer', 'GET', '/api/m/orders', 403], ['customer', 'GET', '/api/m/suppliers', 403], ['customer', 'GET', '/api/m/accounts', 403],
  ['customer', 'GET', '/api/m/meta', 403], ['customer', 'GET', '/api/me/orders', 200], ['customer', 'POST', '/api/me/orders', 201],
  ['staff', 'GET', '/api/m/orders', 200], ['staff', 'GET', '/api/m/production', 200], ['staff', 'GET', '/api/m/inventory', 200],
  ['staff', 'GET', '/api/m/orders/calendar', 200], ['staff', 'GET', '/api/m/production/board', 200], ['staff', 'GET', '/api/m/reports/food-variance', 403],
  ['admin', 'GET', '/api/m/reports/food-variance', 200], ['customer', 'GET', '/api/m/production/board', 403], ['customer', 'GET', '/api/m/orders/calendar', 403],
  ['staff', 'GET', '/api/m/suppliers', 403], ['staff', 'GET', '/api/m/customers', 403], ['staff', 'GET', '/api/m/reports/summary', 403],
  ['staff', 'GET', '/api/m/recipes/costing', 403], ['staff', 'GET', '/api/m/purchase-orders', 403], ['staff', 'GET', '/api/m/accounts', 403],
  ['staff', 'GET', '/api/m/ingredients', 403], ['staff', 'GET', '/api/m/stock-movements', 403], ['staff', 'GET', '/api/m/audit', 403],
  ['staff', 'POST', '/api/m/orders', 403], ['staff', 'POST', '/api/m/orders/1/events', 403], ['staff', 'POST', '/api/m/orders/1/payments', 403],
  ['staff', 'POST', '/api/m/products', 403], ['staff', 'POST', '/api/m/categories', 403], ['staff', 'PATCH', '/api/m/categories/1', 403], ['staff', 'DELETE', '/api/m/categories/1', 403],
  ['staff', 'POST', '/api/m/stock-movements', 403], ['staff', 'GET', '/api/me/orders', 403],
  ['admin', 'GET', '/api/m/orders', 200], ['admin', 'POST', '/api/m/orders', 201], ['admin', 'POST', '/api/m/orders/1/events', 201], ['admin', 'POST', '/api/m/orders/1/payments', 201],
  ['admin', 'POST', '/api/m/products', 201], ['admin', 'POST', '/api/m/suppliers', 201], ['admin', 'POST', '/api/m/purchase-orders', 201], ['admin', 'POST', '/api/m/purchase-orders/1/receive', 201],
  ['admin', 'POST', '/api/m/stock-movements', 201], ['admin', 'POST', '/api/m/recipes', 201], ['admin', 'GET', '/api/m/reports/summary', 200], ['admin', 'GET', '/api/m/purchasing/suggestions', 200],
  ['admin', 'PATCH', '/api/m/orders/1', 403], ['admin', 'DELETE', '/api/m/orders/1', 403], ['admin', 'PATCH', '/api/m/suppliers/1', 403], ['admin', 'DELETE', '/api/m/suppliers/1', 403],
  ['admin', 'PATCH', '/api/m/products/1', 403], ['admin', 'DELETE', '/api/m/products/1', 403], ['admin', 'PUT', '/api/m/recipes/1', 403], ['admin', 'DELETE', '/api/m/recipes/1', 403],
  ['admin', 'PATCH', '/api/m/purchase-orders/1', 403], ['admin', 'DELETE', '/api/m/purchase-orders/1', 403], ['admin', 'DELETE', '/api/m/stock-movements/1', 403],
  ['admin', 'GET', '/api/m/accounts', 403], ['admin', 'POST', '/api/m/accounts', 403], ['admin', 'POST', '/api/m/accounts/1/role', 403], ['admin', 'PATCH', '/api/m/accounts/1', 403],
  ['admin', 'DELETE', '/api/m/accounts/1', 403], ['admin', 'GET', '/api/m/settings', 403], ['admin', 'PUT', '/api/m/settings/orders.min_lead_hours', 403], ['admin', 'GET', '/api/m/audit', 403],
  ['superadmin', 'PATCH', '/api/m/orders/1', 200], ['superadmin', 'DELETE', '/api/m/orders/1', 200], ['superadmin', 'PATCH', '/api/m/suppliers/1', 200], ['superadmin', 'DELETE', '/api/m/suppliers/1', 200],
  ['superadmin', 'PUT', '/api/m/recipes/1', 200], ['superadmin', 'GET', '/api/m/accounts', 200], ['superadmin', 'POST', '/api/m/accounts', 201], ['superadmin', 'POST', '/api/m/accounts/1/role', 200],
  ['superadmin', 'GET', '/api/m/audit', 200], ['superadmin', 'PUT', '/api/m/settings/orders.min_lead_hours', 200], ['superadmin', 'GET', '/api/me/orders', 403],
];
for (const [role, method, path, expected] of expectations) {
  test(`${role} ${method} ${path} -> ${expected}`, async () => {
    const res = await srv.call(method, path, { as: role });
    assert.equal(res.status, expected);
  });
}

test('generic module routes use each resource\'s own permission', async () => {
  for (const [key, def] of Object.entries(resources)) {
    for (const [method, suffix] of [['GET', ''], ['POST', ''], ['PATCH', '/1'], ['DELETE', '/1']]) {
      for (const role of ROLES) {
        const res = await srv.call(method, `/api/m/${key}${suffix}`, { as: role });
        const allowed = can(role, def.perm, ACTION_BY_METHOD[method]);
        if (!allowed) assert.equal(res.status, 403, `${role} ${method} ${key}`);
      }
    }
  }
});

test('unknown module names are not reachable', async () => {
  assert.equal((await srv.call('GET', '/api/m/secrets', { as: 'superadmin' })).status, 403);
});
