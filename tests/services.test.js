'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { AccountService } = require('../server/services/accountService');
const { AuthService } = require('../server/services/authService');
const { OrderService } = require('../server/services/orderService');
const { IdentifierGenerator, GmailStyleStrategy } = require('../server/services/identifier');
const { RateLimiter } = require('../server/http/rateLimit');

function world() {
  const state = { accounts: new Map(), revoked: [], audit: [], customers: [], nextId: 10, sessionsCreated: 0, failures: [] };
  const add = (id, role, extra = {}) => state.accounts.set(id, { AccountId: id, LoginId: `${role}.${id}@gmail.com`, Role: role, IsActive: true, DisplayName: role + id, TokenVersion: 1, PasswordHash: 'H:correct-password-1', ...extra });
  const accounts = {
    findById: async (_, id) => { const a = state.accounts.get(id); return a ? { ...a } : null; },
    findAuthById: async (_, id) => state.accounts.get(id) || null,
    findForLogin: async (loginId) => { const a = [...state.accounts.values()].find((x) => x.LoginId === loginId); return a ? { ...a, IsLocked: a.locked ? 1 : 0 } : null; },
    countOtherActiveSuperadmins: async (_, id) => [...state.accounts.values()].filter((a) => a.Role === 'superadmin' && a.IsActive && a.AccountId !== id).length,
    setRole: async (_, id, role) => { const a = state.accounts.get(id); a.Role = role; a.TokenVersion++; },
    setActive: async (_, id, v) => { state.accounts.get(id).IsActive = v; },
    remove: async (_, id) => { state.accounts.delete(id); },
    setPassword: async (_, id, h) => { state.accounts.get(id).PasswordHash = h; },
    updateProfile: async () => {},
    insert: async (_, a) => { const id = state.nextId++; const row = { AccountId: id, LoginId: a.loginId, Role: a.role, DisplayName: a.displayName, IsActive: true, MustChangePassword: a.mustChangePassword, TokenVersion: 1 }; state.accounts.set(id, row); return row; },
    recordFailure: async (id) => { state.failures.push(id); }, recordSuccess: async () => {},
  };
  const hasher = { hash: async (pw) => `H:${pw}`, verify: async (h, pw) => h === `H:${pw}` };
  const sessions = { revokeAllForAccount: async (_, id) => { state.revoked.push(id); }, create: async () => { state.sessionsCreated++; return { token: 't', csrf: 'c', maxAgeSec: 1 }; }, revoke: async () => {} };
  const audit = { record: async (_, e) => { state.audit.push(e); } };
  const customers = { create: async (_, c) => { state.customers.push(c); } };
  const db = { tx: async (fn) => fn({}) };
  const identifiers = new IdentifierGenerator(new GmailStyleStrategy());
  const accountService = new AccountService({ db, accounts, customers, sessions, audit, hasher, identifiers });
  const auth = new AuthService({ db, accounts, customers, sessions, audit, hasher, accountService });
  return { state, add, accountService, auth, actor: (id) => ({ AccountId: id, Role: state.accounts.get(id)?.Role || 'superadmin', LoginId: 'x' }) };
}
const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

test('role change: needs step-up password, revokes sessions, audited without secrets', async () => {
  const w = world(); w.add(1, 'superadmin'); w.add(2, 'staff');
  await rejects(w.accountService.changeRole(w.actor(1), 2, { role: 'admin', currentPassword: 'wrong-password-1' }), 403);
  const r = await w.accountService.changeRole(w.actor(1), 2, { role: 'admin', currentPassword: 'correct-password-1' });
  assert.equal(r.Role, 'admin'); assert.deepEqual(w.state.revoked, [2]); assert.equal(w.state.accounts.get(2).TokenVersion, 2);
  const e = w.state.audit.find((x) => x.action === 'account.role_change');
  assert.deepEqual([e.summary.from, e.summary.to], ['staff', 'admin']);
  assert.ok(!JSON.stringify(w.state.audit).includes('correct-password-1'));
});
test('login ID stays stable when the role changes', async () => {
  const w = world(); w.add(1, 'superadmin'); w.add(2, 'staff'); const before = w.state.accounts.get(2).LoginId;
  await w.accountService.changeRole(w.actor(1), 2, { role: 'admin', currentPassword: 'correct-password-1' });
  assert.equal(w.state.accounts.get(2).LoginId, before);
});
test('nobody can change their own role', async () => {
  const w = world(); w.add(1, 'superadmin');
  await rejects(w.accountService.changeRole(w.actor(1), 1, { role: 'admin', currentPassword: 'correct-password-1' }), 403);
});
test('the last active superadmin cannot be demoted, disabled or deleted', async () => {
  const w = world(); w.add(1, 'superadmin'); const stale = { AccountId: 99, Role: 'superadmin', LoginId: 'x' }; w.add(99, 'superadmin', { IsActive: false });
  await rejects(w.accountService.changeRole(stale, 1, { role: 'admin', currentPassword: 'correct-password-1' }), 409, /last active superadmin/);
  await rejects(w.accountService.setActive(stale, 1, { isActive: false, currentPassword: 'correct-password-1' }), 409, /last active superadmin/);
  await rejects(w.accountService.remove(stale, 1, { currentPassword: 'correct-password-1' }), 409, /last active superadmin/);
  assert.equal(w.state.accounts.get(1).Role, 'superadmin'); assert.ok(w.state.accounts.get(1).IsActive);
  w.add(2, 'superadmin'); // with a second active superadmin the same demotion is allowed
  await w.accountService.changeRole(w.actor(2), 1, { role: 'admin', currentPassword: 'correct-password-1' });
});
test('superadmin cannot disable or delete themselves', async () => {
  const w = world(); w.add(1, 'superadmin'); w.add(2, 'superadmin');
  await rejects(w.accountService.setActive(w.actor(1), 1, { isActive: false }), 403);
  await rejects(w.accountService.remove(w.actor(1), 1, { currentPassword: 'correct-password-1' }), 403);
});
test('creating a superadmin requires re-entering the actor\'s password; roles must be valid', async () => {
  const w = world(); w.add(1, 'superadmin');
  await rejects(w.accountService.create(w.actor(1), { displayName: 'Boss Two', role: 'superadmin' }), 403);
  const r = await w.accountService.create(w.actor(1), { displayName: 'Boss Two', role: 'superadmin', currentPassword: 'correct-password-1' });
  assert.match(r.account.LoginId, /^superadmin\./); assert.ok(r.temporaryPassword); assert.ok(r.account.MustChangePassword);
  await rejects(w.accountService.create(w.actor(1), { displayName: 'X Y', role: 'owner' }), 400);
  await rejects(w.accountService.create(w.actor(1), { displayName: 'Cust', role: 'customer' }), 400); // phone required
  await rejects(w.accountService.create(w.actor(1), { displayName: 'Ok Name', role: 'staff', loginId: 'admin.hack@gmail.com' }), 400); // login ID not settable
});
test('account update cannot touch login ID or role', async () => {
  const w = world(); w.add(1, 'superadmin'); w.add(2, 'staff');
  for (const bad of [{ loginId: 'superadmin.x@gmail.com' }, { role: 'superadmin' }, { Role: 'superadmin' }, { IsActive: true }]) await rejects(w.accountService.update(w.actor(1), 2, bad), 400);
});
test('password reset issues a one-time temporary password and revokes sessions', async () => {
  const w = world(); w.add(1, 'superadmin'); w.add(2, 'staff');
  const r = await w.accountService.resetPassword(w.actor(1), 2);
  assert.ok(r.temporaryPassword); assert.deepEqual(w.state.revoked, [2]); assert.equal(w.state.accounts.get(2).PasswordHash, `H:${r.temporaryPassword}`);
  assert.ok(!JSON.stringify(w.state.audit).includes(r.temporaryPassword));
});

test('public registration always creates a customer and rejects role injection', async () => {
  const w = world();
  for (const extra of [{ role: 'superadmin' }, { Role: 'admin' }, { isAdmin: true }, { loginId: 'superadmin.me@gmail.com' }]) {
    await rejects(w.auth.registerCustomer({ name: 'Mallory', phone: '09171234567', password: 'a-long-password-1', ...extra }, { ip: '1.1.1.1' }), 400, /invalid/);
  }
  const r = await w.auth.registerCustomer({ name: 'Ana Reyes', phone: '09171234567', password: 'a-long-password-1' }, { ip: '1.1.1.1' });
  assert.equal(r.account.role, 'customer'); assert.match(r.account.loginId, /^customer\./); assert.equal(w.state.customers.length, 1);
  assert.deepEqual(Object.keys(r.account.capabilities), []);
});
test('registration is rate limited per network', async () => {
  const w = world(); let last;
  for (let i = 0; i < 12; i++) last = await w.auth.registerCustomer({ name: 'Ana Reyes', phone: '09171234567', password: 'a-long-password-1' }, { ip: '9.9.9.9' }).catch((e) => e);
  assert.equal(last.status, 429);
});
test('login: identical generic error for unknown account and wrong password; success sets session', async () => {
  const w = world(); w.add(2, 'staff');
  const a = await w.auth.login({ loginId: 'nobody@gmail.com', password: 'whatever-123456' }, { ip: '2.2.2.2' }).catch((e) => e);
  const b = await w.auth.login({ loginId: 'staff.2@gmail.com', password: 'wrong-password-1' }, { ip: '2.2.2.2' }).catch((e) => e);
  assert.equal(a.status, 401); assert.equal(b.status, 401); assert.equal(a.message, b.message); assert.equal(a.code, b.code);
  assert.deepEqual(w.state.failures, [2]);
  const ok = await w.auth.login({ loginId: 'STAFF.2@gmail.com', password: 'correct-password-1' }, { ip: '2.2.2.2' });
  assert.equal(ok.account.role, 'staff'); assert.ok(!('PasswordHash' in ok.account)); assert.ok(!JSON.stringify(ok).includes('H:correct'));
  assert.ok(!JSON.stringify(w.state.audit).includes('wrong-password-1'));
});
test('login: disabled and locked accounts get the same generic error even with the right password', async () => {
  const w = world(); w.add(2, 'staff', { IsActive: false }); w.add(3, 'staff', { locked: true });
  const x = await w.auth.login({ loginId: 'staff.2@gmail.com', password: 'correct-password-1' }, { ip: '3.3.3.3' }).catch((e) => e);
  const y = await w.auth.login({ loginId: 'staff.3@gmail.com', password: 'correct-password-1' }, { ip: '3.3.3.3' }).catch((e) => e);
  assert.equal(x.status, 401); assert.equal(y.status, 401); assert.equal(x.message, y.message);
});
test('login: repeated failures trigger 429 throttling (brute-force protection)', async () => {
  const w = world(); w.add(2, 'staff'); let last;
  for (let i = 0; i < 12; i++) last = await w.auth.login({ loginId: 'staff.2@gmail.com', password: 'wrong-password-1' }, { ip: '4.4.4.4' }).catch((e) => e);
  assert.equal(last.status, 429);
  const right = await w.auth.login({ loginId: 'staff.2@gmail.com', password: 'correct-password-1' }, { ip: '4.4.4.4' }).catch((e) => e);
  assert.equal(right.status, 429, 'even the right password is refused while throttled');
});
test('change password: verifies the current password, enforces policy, revokes sessions', async () => {
  const w = world(); w.add(2, 'staff');
  await rejects(w.auth.changePassword(w.actor(2), { currentPassword: 'nope-nope-nope', newPassword: 'brand-new-password-9' }, { ip: 'x' }), 400);
  await rejects(w.auth.changePassword(w.actor(2), { currentPassword: 'correct-password-1', newPassword: 'short' }, { ip: 'x' }), 400);
  await w.auth.changePassword(w.actor(2), { currentPassword: 'correct-password-1', newPassword: 'brand-new-password-9' }, { ip: 'x' });
  assert.deepEqual(w.state.revoked, [2]); assert.equal(w.state.accounts.get(2).PasswordHash, 'H:brand-new-password-9');
});

// ---------- Orders: the server decides prices and totals ----------
function orderWorld(variants) {
  const inserted = [];
  const t = {
    one: async () => ({ x: 1 }),
    query: async (sql) => (/FROM dbo\.ProductVariants v/.test(sql) ? variants : []),
  };
  const db = { tx: async (fn) => fn(t) };
  const orders = { insert: async (_, o) => { inserted.push(o); return { OrderId: 1, OrderNo: 'FTC-1' }; }, detail: async () => ({ OrderId: 1 }) };
  const svc = new OrderService({ db, orders, inventory: {}, settings: { getInt: async () => 24, getDecimal: async () => 14 }, audit: { record: async () => {} } });
  return { svc, inserted };
}
const V = [
  { VariantId: 1, Label: '20 Pax', Pax: 20, Price: '2520.00', ProductId: 10, ProductName: 'Teriyaki Chicken', MinQuantity: 1 },
  { VariantId: 2, Label: 'Per pack', Pax: 1, Price: '230.00', ProductId: 11, ProductName: 'Chicken Teriyaki Bento', MinQuantity: 10 },
];
const future = () => new Date(Date.now() + 3 * 86400000).toISOString();
const base = (items, extra = {}) => ({ deliveryAt: future(), deliveryAddress: '12 President St, Novaliches', paymentMethod: 'GCash', items, ...extra });
const actor = { AccountId: 1, Role: 'customer' }; const customer = { CustomerId: 5 };

test('order total is computed on the server from database prices', async () => {
  const { svc, inserted } = orderWorld(V);
  await svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 2 }, { variantId: 2, quantity: 10 }]));
  assert.equal(inserted[0].total, 2520 * 2 + 230 * 10);
  assert.deepEqual(inserted[0].lines.map((l) => l.unitPrice), [2520, 230]);
  assert.equal(inserted[0].status, 'Pending'); assert.equal(inserted[0].source, 'online'); assert.equal(inserted[0].customerId, 5);
});
test('client-supplied prices, totals, status, customer and role fields are rejected', async () => {
  const { svc, inserted } = orderWorld(V);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 1, price: 1 }])), 400);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 1, unitPrice: 1 }])), 400);
  for (const extra of [{ total: 1 }, { subtotal: 1 }, { status: 'Paid' }, { customerId: 99 }, { CurrentStatus: 'Paid' }, { source: 'manual' }]) await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 1 }], extra)), 400);
  assert.equal(inserted.length, 0);
});
test('minimum quantities, unavailable items, quantity bounds and lead time are enforced', async () => {
  const { svc } = orderWorld(V);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 2, quantity: 9 }])), 400, /minimum of 10/);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 999, quantity: 1 }])), 400);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 0 }])), 400);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: -3 }])), 400);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 100000 }])), 400);
  await rejects(svc.placeOnline(actor, customer, base([])), 400);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 1 }], { deliveryAt: new Date(Date.now() + 3600000).toISOString() })), 400, /notice/);
  await rejects(svc.placeOnline(actor, customer, base([{ variantId: 1, quantity: 1 }], { paymentMethod: 'Bitcoin' })), 400);
});
test('manual orders by staff are created as Confirmed and need a customer id', async () => {
  const { svc, inserted } = orderWorld(V);
  await rejects(svc.placeManual({ AccountId: 3, Role: 'admin' }, base([{ variantId: 1, quantity: 1 }])), 400);
  await svc.placeManual({ AccountId: 3, Role: 'admin' }, base([{ variantId: 1, quantity: 1 }], { customerId: 5 }));
  assert.equal(inserted[0].status, 'Confirmed'); assert.equal(inserted[0].source, 'manual');
});
test('order status flow only moves one step forward and Paid needs full payment', async () => {
  const state = { status: 'Confirmed', paid: 0, events: [] };
  const t = { query: async (sql, p) => { if (/INSERT INTO dbo.OrderStatusEvents/.test(sql)) state.events.push(p.s); return []; }, one: async () => null };
  const orders = { lockHeader: async () => ({ OrderNo: 'X', CurrentStatus: state.status, Total: 100, Paid: state.paid }), detail: async () => ({}) };
  const inventory = { consumeForOrder: async () => { state.consumed = true; return {}; } };
  const svc = new OrderService({ db: { tx: async (fn) => fn(t) }, orders, inventory, settings: { getDecimal: async () => 14 }, audit: { record: async () => {} } });
  const a = { AccountId: 3, Role: 'admin' };
  await rejects(svc.addEvent(a, 1, { status: 'Packed' }), 409, /next status must be "Preparing"/);
  await rejects(svc.addEvent(a, 1, { status: 'Confirmed' }), 409);
  await svc.addEvent(a, 1, { status: 'Preparing' }); assert.ok(state.consumed, 'stock is deducted when preparing starts');
  state.status = 'Delivered';
  await rejects(svc.addEvent(a, 1, { status: 'Paid' }), 409, /remaining payment/);
  state.paid = 100; await svc.addEvent(a, 1, { status: 'Paid' });
  state.status = 'Paid'; await rejects(svc.addEvent(a, 1, { status: 'Paid' }), 409, /already complete/);
});
