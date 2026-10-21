'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateObject, validateId } = require('../server/core/validate');
const { sanitize, summaryJson } = require('../server/infra/sanitize');
const { RateLimiter } = require('../server/http/rateLimit');
const { dayRangeUtc, weekStartKey, toLocalDateKey } = require('../server/core/dates');
const { toCentavos, lineTotal, sumMoney } = require('../server/core/money');
const { redactOrder, can, capabilitiesFor } = require('../server/core/policy');
const { validatePassword, generateTempPassword } = require('../server/infra/passwordHasher');
const { IdentifierGenerator, GmailStyleStrategy, WorkspaceDomainStrategy, normalizeName, strategyFromConfig } = require('../server/services/identifier');

test('validator rejects unknown fields (mass assignment) and createOnly changes', () => {
  const schema = { Name: { type: 'string', required: true, max: 5 }, ProductId: { type: 'int', createOnly: true } };
  assert.throws(() => validateObject(schema, { Name: 'a', Role: 'superadmin' }), (e) => e.details.Role === 'Unknown field.');
  assert.throws(() => validateObject(schema, { ProductId: 3 }, { partial: true }), (e) => /cannot be changed/.test(e.details.ProductId));
  assert.throws(() => validateObject(schema, {}, { partial: true }), (e) => e.status === 400);
  assert.throws(() => validateObject(schema, { Name: 'toolong' }), (e) => e.status === 400);
  assert.deepEqual(validateObject(schema, { Name: ' ab ' }), { Name: 'ab' });
});
test('validator types: decimal scale, enum, dates, ints, booleans', () => {
  const s = { d: { type: 'decimal', scale: 2, min: 0 }, e: { type: 'enum', values: ['a', 'b'] }, dt: { type: 'date' }, i: { type: 'int', min: 1 }, b: { type: 'bool' } };
  assert.throws(() => validateObject(s, { d: 1.234 }));
  assert.throws(() => validateObject(s, { d: -1 }));
  assert.throws(() => validateObject(s, { e: 'c' }));
  assert.throws(() => validateObject(s, { dt: '2026-02-30' }));
  assert.throws(() => validateObject(s, { i: 1.5 }));
  assert.throws(() => validateObject(s, { b: 'true' }));
  assert.throws(() => validateObject(s, [1]));
  assert.deepEqual(validateObject(s, { d: '12.50', e: 'a', dt: '2026-02-28', i: '3', b: true }), { d: 12.5, e: 'a', dt: '2026-02-28', i: 3, b: true });
  assert.throws(() => validateObject({ t: { type: 'string' } }, { t: 'a\u0000b' }));
});
test('validateId only accepts positive integers', () => {
  assert.equal(validateId('42'), 42);
  for (const bad of ['0', '-1', '1; DROP TABLE Orders', 'abc', 1.5, null, undefined, '99999999999']) assert.throws(() => validateId(bad));
});
test('money maths uses integer centavos', () => {
  assert.equal(toCentavos(19.99), 1999);
  assert.equal(lineTotal(0.1, 3), 0.3);
  assert.equal(sumMoney([0.1, 0.2]), 0.3);
  assert.equal(lineTotal(1890, 3), 5670);
});
test('audit sanitizer strips credentials and truncates', () => {
  const out = sanitize({ password: 'x', nested: { accessToken: 't', PasswordHash: 'h', csrfToken: 'c', ok: 'fine' }, list: [{ secret: 's' }] });
  assert.equal(out.password, '[redacted]'); assert.equal(out.nested.accessToken, '[redacted]'); assert.equal(out.nested.PasswordHash, '[redacted]');
  assert.equal(out.nested.csrfToken, '[redacted]'); assert.equal(out.nested.ok, 'fine'); assert.equal(out.list[0].secret, '[redacted]');
  assert.ok(summaryJson({ a: 'x'.repeat(5000) }).length <= 2000);
  assert.ok(!summaryJson({ password: 'hunter2hunter2' }).includes('hunter2'));
});
test('rate limiter blocks after max and recovers after the window', () => {
  let now = 0; const rl = new RateLimiter({ windowMs: 1000, max: 3, now: () => now });
  assert.ok(rl.take('k') && rl.take('k') && rl.take('k')); assert.equal(rl.take('k'), false); assert.ok(rl.isBlocked('k'));
  assert.ok(rl.take('other')); now = 1001; assert.ok(rl.take('k'));
});
test('Philippine business-day helpers', () => {
  assert.equal(dayRangeUtc('2026-10-10').start, '2026-10-09T16:00:00.000Z');
  assert.equal(dayRangeUtc('2026-10-10').end, '2026-10-10T16:00:00.000Z');
  assert.equal(toLocalDateKey('2026-10-09T17:00:00Z'), '2026-10-10');
  assert.equal(weekStartKey('2026-10-10'), '2026-10-05');
});
test('staff order view hides money, payments and private contact data; admin keeps them', () => {
  const order = { OrderNo: 'X', Total: 10, Subtotal: 10, AmountPaid: 0, Balance: 10, PaymentMethod: 'Cash', CustomerPhone: '0917', CustomerName: 'Ana', payments: [{ Amount: 1 }], items: [{ ProductName: 'T', UnitPrice: 1, LineTotal: 2, Quantity: 2 }] };
  const s = redactOrder(order, 'staff');
  for (const f of ['Total', 'Subtotal', 'AmountPaid', 'Balance', 'PaymentMethod', 'CustomerPhone', 'payments']) assert.ok(!(f in s), f);
  assert.equal(s.CustomerName, 'Ana'); assert.ok(!('UnitPrice' in s.items[0])); assert.equal(s.items[0].Quantity, 2);
  assert.equal(redactOrder(order, 'admin').Total, 10);
  assert.ok('Total' in order, 'original must not be mutated');
});
test('permission matrix: exact rules from the specification', () => {
  const writes = ['create', 'update', 'delete'];
  for (const resource of ['products', 'orders', 'suppliers', 'ingredients', 'customers', 'accounts', 'settings']) for (const a of writes) assert.equal(can('staff', resource, a), false, `staff ${resource} ${a}`);
  for (const resource of ['products', 'orders', 'suppliers', 'ingredients', 'customers', 'purchaseOrders']) { assert.equal(can('admin', resource, 'update'), false); assert.equal(can('admin', resource, 'delete'), false); assert.equal(can('admin', resource, 'create'), true); }
  for (const a of ['view', 'create', 'update', 'delete']) assert.equal(can('superadmin', 'accounts', a), true);
  for (const a of ['view', 'create', 'update', 'delete']) { assert.equal(can('admin', 'accounts', a), false); assert.equal(can('admin', 'settings', a), false); assert.equal(can('admin', 'audit', a), false); }
  assert.deepEqual(capabilitiesFor('customer'), {});
  assert.equal(can('hacker', 'products', 'view'), false); assert.equal(can('superadmin', 'nonexistent', 'view'), false);
  assert.equal(can('__proto__', 'products', 'view'), false); assert.equal(can('constructor', 'x', 'view'), false);
  assert.equal(can('staff', 'costing', 'view'), false);
});
test('password policy and temporary passwords', () => {
  assert.throws(() => validatePassword('short'));
  assert.throws(() => validatePassword('aaaaaaaaaaaaaaaa'));
  assert.throws(() => validatePassword('my-staff.juan1234-pass', { loginId: 'staff.juan1234@gmail.com' }));
  assert.doesNotThrow(() => validatePassword('correct horse battery'));
  const a = generateTempPassword(); const b = generateTempPassword();
  assert.match(a, /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}-[A-Za-z0-9]{6}$/); assert.notEqual(a, b);
});

test('identifier: role prefix, normalisation, Gmail local-part rules', () => {
  const gen = new IdentifierGenerator(new GmailStyleStrategy());
  assert.equal(normalizeName('José María'), 'josemaria'); assert.equal(normalizeName('***'), 'user'); assert.equal(normalizeName(null), 'user');
  for (const role of ['customer', 'staff', 'admin', 'superadmin']) {
    const { loginId, kind } = gen.generate(role, 'Juan Dela Cruz-Santos Extremely Long Name');
    assert.match(loginId, new RegExp(`^${role}\\.[a-z0-9]+@gmail\\.com$`));
    const local = loginId.split('@')[0];
    assert.ok(local.length <= 30 && local.length >= 6, local);
    assert.equal(kind, 'generated-gmail-style');
    assert.equal(loginId, loginId.toLowerCase());
  }
  assert.throws(() => gen.generate('owner', 'x'));
});
test('identifier: unique across many generations and suffix grows on retry', () => {
  const gen = new IdentifierGenerator(new GmailStyleStrategy());
  const seen = new Set(); for (let i = 0; i < 300; i++) seen.add(gen.generate('customer', 'Ana', 3).loginId);
  assert.ok(seen.size > 290, `only ${seen.size} unique`);
  const digits = (a) => gen.generate('staff', 'Bo', a).loginId.match(/\d+/)[0].length;
  assert.ok(digits(0) === 4 && digits(3) >= 7);
  let calls = 0; const fixed = new IdentifierGenerator(new GmailStyleStrategy(), () => ++calls + 1000);
  assert.notEqual(fixed.generate('staff', 'Bo').loginId, fixed.generate('staff', 'Bo').loginId);
});
test('identifier: workspace strategy needs a valid domain and is labelled unprovisioned', () => {
  assert.throws(() => new WorkspaceDomainStrategy('not a domain')); assert.throws(() => strategyFromConfig({ strategy: 'bogus' }));
  const gen = new IdentifierGenerator(strategyFromConfig({ strategy: 'workspace', domain: 'feliciano.example.ph' }));
  const r = gen.generate('admin', 'Maria');
  assert.match(r.loginId, /^admin\.maria\d{4}@feliciano\.example\.ph$/); assert.equal(r.kind, 'workspace-domain-unprovisioned');
});
test('identifier never confers a role: policy ignores login IDs entirely', () => {
  assert.equal(can('customer', 'accounts', 'view'), false); // role comes from the DB column, not from "superadmin.x@gmail.com"
  const gen = new IdentifierGenerator(new GmailStyleStrategy());
  const { loginId } = gen.generate('superadmin', 'sneaky');
  assert.ok(loginId.startsWith('superadmin.')); assert.equal(can('customer', 'accounts', 'create'), false);
});
