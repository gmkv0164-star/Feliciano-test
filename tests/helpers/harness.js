'use strict';
const http = require('node:http');
const { createApp } = require('../../server/app');
const { buildRoutes } = require('../../server/routes');

const SESSION_RESULT = { session: { token: 'new-token', maxAgeSec: 60 }, account: { id: 1 } };
const stubServices = () => new Proxy({}, { get: (_, svc) => new Proxy({}, { get: (__, fn) => async () => (svc === 'auth' && ['login', 'registerCustomer', 'changePassword'].includes(fn) ? SESSION_RESULT : { ok: true }) }) });
const sessions = {
  customer: { account: { AccountId: 1, LoginId: 'customer.a1234@gmail.com', DisplayName: 'C', Role: 'customer', MustChangePassword: false }, csrf: 'csrf-customer' },
  staff: { account: { AccountId: 2, LoginId: 'staff.a1234@gmail.com', DisplayName: 'S', Role: 'staff', MustChangePassword: false }, csrf: 'csrf-staff' },
  admin: { account: { AccountId: 3, LoginId: 'admin.a1234@gmail.com', DisplayName: 'A', Role: 'admin', MustChangePassword: false }, csrf: 'csrf-admin' },
  superadmin: { account: { AccountId: 4, LoginId: 'superadmin.a1234@gmail.com', DisplayName: 'O', Role: 'superadmin', MustChangePassword: false }, csrf: 'csrf-superadmin' },
  pwchange: { account: { AccountId: 5, LoginId: 'staff.b1234@gmail.com', DisplayName: 'P', Role: 'staff', MustChangePassword: true }, csrf: 'csrf-pw' },
  // A forged/unknown role stored in a session must never gain access.
  weird: { account: { AccountId: 6, LoginId: 'superadmin.x@gmail.com', DisplayName: 'W', Role: 'owner', MustChangePassword: false }, csrf: 'csrf-weird' },
};

async function startServer({ routes, services = stubServices(), config = {}, media = null } = {}) {
  const app = createApp({
    routes: routes || buildRoutes(services),
    resolveSession: async (t) => sessions[t] || null,
    config: { publicOrigin: null, secureCookies: false, trustProxy: false, cookieName: 'fts_sid', apiRateLimit: 100000, publicDir: require('node:path').join(__dirname, '..', '..', 'public'), ...config },
    logger: { error() {} },
    media,
  });
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  async function call(method, path, { as, csrf, body, headers = {} } = {}) {
    const h = { ...headers };
    if (as) h.cookie = `fts_sid=${as}`;
    if (as && csrf !== false && method !== 'GET') h['x-csrf-token'] = csrf || sessions[as]?.csrf || 'x';
    if ((body !== undefined || method !== 'GET') && !h['content-type']) h['content-type'] = 'application/json';
    const res = await fetch(base + path, { method, headers: h, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    let json = null; try { json = await res.clone().json(); } catch { /* not json */ }
    return { status: res.status, json, headers: res.headers, res };
  }
  return { call, base, close: () => new Promise((r) => server.close(r)) };
}
module.exports = { startServer, sessions, stubServices };
