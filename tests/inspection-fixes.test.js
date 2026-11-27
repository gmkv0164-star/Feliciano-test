'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { OrderService } = require('../server/services/orderService');
const { parseCookies } = require('../server/http/security');

const INTERNAL = ['LaborCost', 'LaborRatePerPax', 'LaborerCount', 'LaborNote', 'LaborRecordedAt', 'CreatedByAccountId', 'Source'];

test('D-01: a customer never receives internal order fields', async () => {
  const row = {
    OrderId: 7, OrderNo: 'FTC-1', Total: 100, AmountPaid: 0, Balance: 100, CurrentStatus: 'Pending',
    LaborCost: 42, LaborRatePerPax: 14, LaborerCount: 3, LaborNote: 'two helpers late', LaborRecordedAt: 'x', CreatedByAccountId: 2, Source: 'online',
    items: [{ OrderItemId: 1, VariantId: 9, ProductName: 'Inasal', UnitPrice: 50, Quantity: 2, LineTotal: 100 }],
    events: [{ EventId: 1, Status: 'Pending', Note: null, CreatedAt: 'x' }], payments: [],
  };
  const orders = { detail: async () => structuredClone(row), ownedBy: async () => ({ rows: [structuredClone(row)], total: 1, page: 1, pageSize: 25 }) };
  const svc = new OrderService({ orders });
  const one = await svc.getForCustomer({ CustomerId: 1 }, '7');
  const list = await svc.listForCustomer({ CustomerId: 1 }, {});
  for (const o of [one, list.rows[0]]) {
    for (const f of INTERNAL) assert.equal(f in o, false, `${f} must not reach a customer`);
    assert.equal(o.Total, 100);
    assert.equal(o.OrderNo, 'FTC-1');
  }
  assert.equal(one.items[0].ProductName, 'Inasal');
});

test('D-02: a malformed cookie is skipped, the others still parse', () => {
  const c = parseCookies('other=%E0%A4%A; fts_sid=abc123; __proto__=x');
  assert.equal(c.fts_sid, 'abc123');
  assert.equal('other' in c, false);
  assert.equal(Object.getPrototypeOf(c), null);
});

// ---- Fixes for the remaining inspection defects (D-03 deliberately left as it was) ----
const { startServer } = require('./helpers/harness');
const { loadConfig } = require('../server/config');
const { RateLimiter } = require('../server/http/rateLimit');
const { likeContains, likePrefix } = require('../server/infra/sqlutil');
const { AuditService } = require('../server/repositories/auditRepo');
const { AccountRepo } = require('../server/repositories/accountRepo');
const { CustomerRepo } = require('../server/repositories/customerRepo');
const { AuthService } = require('../server/services/authService');
const { SettingsService } = require('../server/services/settingsService');

const rejectsWith = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

test('D-04: the limiter key is counted from the right of X-Forwarded-For', async () => {
  const routes = [{ method: 'GET', path: '/api/ip', auth: 'public', handler: (ctx) => ({ ip: ctx.ip }) }];
  const xff = { 'x-forwarded-for': '6.6.6.6, 203.0.113.9' }; // client wrote 6.6.6.6, our proxy appended 203.0.113.9
  for (const [config, want] of [[{ trustedProxyHops: 1 }, '203.0.113.9'], [{ trustedProxyHops: 2 }, '6.6.6.6'], [{ trustedProxyHops: 0 }, '127.0.0.1'], [{ trustProxy: true }, '203.0.113.9']]) {
    const s = await startServer({ routes, config });
    try { assert.equal((await s.call('GET', '/api/ip', { headers: xff })).json.ip, want, JSON.stringify(config)); } finally { await s.close(); }
  }
  assert.equal(loadConfig({ TRUST_PROXY: 'true' }).trustedProxyHops, 1);
  assert.equal(loadConfig({}).trustedProxyHops, 0);
  assert.equal(loadConfig({ TRUST_PROXY: 'true', TRUSTED_PROXY_HOPS: '2' }).trustedProxyHops, 2);
  assert.equal(loadConfig({ TRUSTED_PROXY_HOPS: '-3' }).trustedProxyHops, 0);
});

test('D-07: cancelled and refunded orders do not count towards a customer\'s value', async () => {
  const seen = [];
  const db = { one: async (sql) => { seen.push(sql); return /FROM dbo\.Customers/.test(sql) ? { CustomerId: 1 } : { Orders: 0 }; }, query: async () => [] };
  await new CustomerRepo(db).profile(1);
  const stats = seen.find((s) => /LifetimeValue/.test(s));
  assert.match(stats, /CurrentStatus NOT IN \('Pending', 'Cancelled', 'Refunded'\)/);
});

test('D-08: a customer profile id that is not a whole number is a 400, not a database error', async () => {
  const s = await startServer();
  try {
    for (const bad of ['abc', '1.5', '-1', '0']) assert.equal((await s.call('GET', `/api/m/customers/${bad}/profile`, { as: 'admin' })).status, 400, bad);
    assert.equal((await s.call('GET', '/api/m/customers/12/profile', { as: 'admin' })).status, 200);
  } finally { await s.close(); }
});

test('D-09: search text cannot act as a LIKE wildcard', async () => {
  assert.equal(likeContains('50%_off[1]\\'), '%50\\%\\_off\\[1]\\\\%');
  assert.equal(likePrefix('orders.'), 'orders.%');
  assert.equal(likePrefix('%'), '\\%%');
  const calls = [];
  const db = { one: async (sql, params) => { calls.push({ sql, params }); return { n: 0 }; }, query: async () => [] };
  await new AuditService(db).list({ q: '100%', action: 'auth_' });
  await new AccountRepo(db).list({ q: '_' });
  for (const { sql } of calls) for (const m of sql.matchAll(/LIKE @\w+(.{0,12})/g)) assert.match(m[1], /^ ESCAPE '\\'/, sql);
  assert.equal(calls[0].params.q, '%100\\%%');
  assert.equal(calls[0].params.action, 'auth\\_%');
  assert.equal(calls[1].params.q, '%\\_%');
});

test('D-10: guessing the current password on a session is throttled', async () => {
  const me = { AccountId: 2, LoginId: 'staff.2@gmail.com', Role: 'staff', PasswordHash: 'H:correct-password-1', TokenVersion: 1 };
  const accounts = { findAuthById: async () => me, setPassword: async () => {}, findForLogin: async () => me };
  const hasher = { hash: async (pw) => `H:${pw}`, verify: async (h, pw) => h === `H:${pw}` };
  const sessions = { revokeAllForAccount: async () => {}, create: async () => ({ token: 't', csrf: 'c' }) };
  const idFails = new RateLimiter({ windowMs: 60000, max: 3 });
  const auth = new AuthService({ db: { tx: async (fn) => fn({}) }, accounts, sessions, audit: { record: async () => {} }, hasher, limiters: { idFails } });
  const actor = { AccountId: 2, Role: 'staff' };
  for (let i = 0; i < 3; i++) await rejectsWith(auth.changePassword(actor, { currentPassword: `wrong-guess-${i}`, newPassword: 'brand-new-password-9' }, { ip: 'x' }), 400);
  // Even the right password is refused once the guesses are used up.
  await rejectsWith(auth.changePassword(actor, { currentPassword: 'correct-password-1', newPassword: 'brand-new-password-9' }, { ip: 'x' }), 429);
});

test('D-11: an expired lock restarts the failure count instead of re-locking at once', async () => {
  let sql = '';
  await new AccountRepo({ query: async (s) => { sql = s; } }).recordFailure(1);
  assert.match(sql, /FailedLogins = CASE WHEN LockedUntil IS NOT NULL AND LockedUntil <= SYSUTCDATETIME\(\) THEN 1 ELSE FailedLogins \+ 1 END/);
  assert.match(sql, /LockedUntil\s+= CASE WHEN LockedUntil IS NOT NULL AND LockedUntil <= SYSUTCDATETIME\(\) THEN NULL/);
});

test('D-12: an order with payments cannot be deleted', async () => {
  const ran = [];
  const t = {
    one: async (sql) => (/FROM dbo\.OrderPayments/.test(sql) ? { n: 1 } : { OrderId: 3, OrderNo: 'FTC-3', CurrentStatus: 'Paid', Total: 500 }),
    query: async (sql) => { ran.push(sql); },
  };
  const svc = new OrderService({ db: { tx: async (fn) => fn(t) }, audit: { record: async () => {} } });
  await rejectsWith(svc.remove({ AccountId: 4, Role: 'superadmin' }, '3', 'x'), 409, /payments/);
  assert.equal(ran.some((s) => /DELETE/.test(s)), false);
  const t2 = { ...t, one: async (sql) => (/FROM dbo\.OrderPayments/.test(sql) ? { n: 0 } : { OrderId: 3 }) };
  const svc2 = new OrderService({ db: { tx: async (fn) => fn(t2) }, audit: { record: async () => {} } });
  assert.deepEqual(await svc2.remove({ AccountId: 4, Role: 'superadmin' }, '3', 'x'), { deleted: true });
  assert.equal(ran.some((s) => /DELETE FROM dbo\.Orders/.test(s)), true);
});

test('D-13: flooding the limiter with new keys does not reset an existing count', () => {
  let now = 1000;
  const rl = new RateLimiter({ windowMs: 60000, max: 3, maxKeys: 5, now: () => now });
  for (let i = 0; i < 3; i++) assert.equal(rl.take('id:victim'), true);
  assert.equal(rl.isBlocked('id:victim'), true);
  for (let i = 0; i < 100; i++) rl.take(`id:junk${i}`);
  assert.equal(rl.hits.size <= 6, true, 'memory stays bounded');
  assert.equal(rl.isBlocked('id:victim'), true);
  assert.equal(rl.take('id:victim'), false);
  // Once the window passes, expired keys are swept and new keys get their own bucket again.
  now += 61000;
  assert.equal(rl.take('id:fresh'), true);
  assert.equal(rl.hits.has('id:fresh'), true);
});

test('D-14: setting names from the URL never resolve through the prototype chain', async () => {
  const db = { query: async () => [], tx: async (fn) => fn({ query: async () => {} }) };
  const svc = new SettingsService({ db, audit: { record: async () => {} } });
  for (const key of ['__proto__', 'constructor', 'toString', 'hasOwnProperty']) await rejectsWith(svc.set({ AccountId: 4, Role: 'superadmin' }, key, { value: '1' }, 'x'), 404, /Unknown setting/);
  assert.equal(await svc.getDecimal('constructor'), 0);
});

test('D-15: an online order cannot be booked years ahead', async () => {
  const svc = new OrderService({ settings: { getInt: async () => 24 } });
  const input = (ms) => ({ deliveryAt: new Date(Date.now() + ms).toISOString(), deliveryAddress: '12 President St, Novaliches', paymentMethod: 'GCash', items: [{ variantId: 1, quantity: 1 }] });
  await rejectsWith(svc.placeOnline({ AccountId: 1, Role: 'customer' }, { CustomerId: 5 }, input(365 * 86400000)), 400, /6 months/);
  // Inside the window it gets past the date checks (and fails later only because this fake has no database).
  await assert.rejects(svc.placeOnline({ AccountId: 1, Role: 'customer' }, { CustomerId: 5 }, input(30 * 86400000)), (e) => !/6 months|notice/.test(`${e.message} ${JSON.stringify(e.details || {})}`));
});
