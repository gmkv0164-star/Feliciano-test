'use strict';
/**
 * Weekly team orders and the menu behind them.
 *
 * What is being proved here is mostly that the gaps the Google Form left open are closed: a week
 * with no meals chosen, a dish that is not on that day's menu, a week that has already started,
 * and a total nobody can see until somebody adds it up by hand. The database is faked; where the
 * point of a test is the SQL itself, the SQL is inspected directly.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { TeamOrderService, TIME_SLOTS, dateForDay, deliveryAt } = require('../server/services/teamOrderService');
const { WeeklyMenuService, MAX_OPTIONS_PER_DAY } = require('../server/services/weeklyMenuService');
const { OrderService } = require('../server/services/orderService');
const { NON_SALES_STATUSES } = require('../server/core/constants');
const { buildRoutes } = require('../server/routes');
const { Router } = require('../server/http/router');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
const MONDAY_AHEAD = (() => { // the next Monday, so no test is ever accidentally booking the past
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + ((8 - (((d.getUTCDay() + 6) % 7) + 1)) % 7 || 7));
  return d.toISOString().slice(0, 10);
})();

/** A fake database that answers by what the SQL touches and records every write. */
function fakeDb({ menu = [], customers = [1], teamOrder = null, days = [] } = {}) {
  const db = {
    sql: [], writes: [], nextId: 7,
    async query(sql, params) {
      db.sql.push(sql); db.writes.push({ sql, params });
      if (/FROM dbo\.WeeklyMenuOptions m/.test(sql)) return menu;
      if (/FROM dbo\.TeamOrderDays d/.test(sql)) return days;
      return [];
    },
    async one(sql, params) {
      db.sql.push(sql); db.writes.push({ sql, params });
      if (/FROM dbo\.Customers WHERE CustomerId/.test(sql)) return customers.includes(params.c.v) ? { x: 1 } : null;
      if (/INSERT INTO dbo\.TeamOrders/.test(sql)) return { Id: db.nextId };
      if (/FROM dbo\.TeamOrders t JOIN/.test(sql)) return teamOrder;
      if (/COUNT\(\*\) AS n/.test(sql)) return { n: 0 };
      return null;
    },
    async tx(fn) { return fn(db); },
  };
  return db;
}
const audit = { async record() {} };
/** Records what the order service was asked to do, without touching the database. */
function fakeOrderService() {
  const svc = {
    placed: [], events: [], nextOrder: 500,
    async placeForTeamOrder(actor, o) {
      svc.nextOrder += 1; svc.placed.push(o);
      return { OrderId: svc.nextOrder, OrderNo: `ORD-${svc.nextOrder}`, Total: 100 };
    },
    async addEvent(actor, id, input) { svc.events.push({ id, ...input }); return { ok: true }; },
  };
  return svc;
}
const MENU = [{ DayOfWeek: 1, VariantId: 11 }, { DayOfWeek: 2, VariantId: 22 }, { DayOfWeek: 3, VariantId: 33 }];

// ---------------------------------------------------------------------------
// The gaps the form left open
// ---------------------------------------------------------------------------

test('a week with nothing chosen is refused, which the form could not do', async () => {
  // The form makes every quantity required but every dish optional, so it accepts a week of
  // quantities with no meals. That arrives as a request nobody can fulfil.
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD, days: [],
  }), 400, /at least one day/i);
});

test('a dish that is not on that day’s menu is refused even though the form offered the radio button', async () => {
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    // 33 is Wednesday's dish, posted against Monday.
    days: [{ dayOfWeek: 1, variantId: 33, quantity: 10 }],
  }), 400, /not on the menu/i);
});

test('a week that has already started is refused', async () => {
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: day(-14),
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 10 }],
  }), 400, /already started/i);
});

test('the same day cannot be submitted twice', async () => {
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 5 }, { dayOfWeek: 1, variantId: 11, quantity: 9 }],
  }), 400, /only once/i);
});

test('a customer that does not exist cannot have a week booked for them', async () => {
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU, customers: [1] }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 99, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 5 }],
  }), 400, /does not exist/i);
});

test('an unknown delivery slot is refused: the seven on the form are the seven offered', async () => {
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU }), orderService: fakeOrderService(), audit });
  await rejects(svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '3:30 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 5 }],
  }), 400, /deliveryTime/);
  assert.equal(TIME_SLOTS.length, 7);
});

// ---------------------------------------------------------------------------
// What a submission books
// ---------------------------------------------------------------------------

test('a submitted week books one order per chosen day, and only the chosen days', async () => {
  const orders = fakeOrderService();
  const db = fakeDb({ menu: MENU, teamOrder: { TeamOrderId: 7, CustomerId: 1, Status: 'Submitted', WeekStartsOn: MONDAY_AHEAD } });
  const svc = new TeamOrderService({ db, orderService: orders, audit });
  await svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 10 }, { dayOfWeek: 3, variantId: 33, quantity: 4 }],
  });
  assert.equal(orders.placed.length, 2, 'Tuesday was not chosen, so Tuesday gets no order');
  assert.deepEqual(orders.placed.map((o) => o.items[0].variantId), [11, 33]);
  assert.deepEqual(orders.placed.map((o) => o.items[0].quantity), [10, 4]);
  for (const o of orders.placed) assert.equal(o.teamOrderId, 7, 'every order must point back at the week');
});

test('each day becomes an order on its own date at the chosen slot', async () => {
  const orders = fakeOrderService();
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU, teamOrder: { TeamOrderId: 7, Status: 'Submitted' } }), orderService: orders, audit });
  await svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '8:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 10 }, { dayOfWeek: 3, variantId: 33, quantity: 4 }],
  });
  const at = orders.placed.map((o) => o.deliveryAt);
  assert.match(at[0], /T08:00:00/);
  assert.equal(at[0].slice(0, 10), MONDAY_AHEAD);
  // Wednesday is two days after Monday, not "whenever the week was submitted".
  assert.equal(new Date(at[1]) - new Date(at[0]), 2 * 86400000);
});

test('the days are booked in weekday order however they arrive', async () => {
  const orders = fakeOrderService();
  const svc = new TeamOrderService({ db: fakeDb({ menu: MENU, teamOrder: { TeamOrderId: 7, Status: 'Submitted' } }), orderService: orders, audit });
  await svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 3, variantId: 33, quantity: 4 }, { dayOfWeek: 1, variantId: 11, quantity: 10 }],
  });
  assert.deepEqual(orders.placed.map((o) => o.items[0].variantId), [11, 33]);
});

test('each day is linked back to the order it became', async () => {
  const orders = fakeOrderService();
  const db = fakeDb({ menu: MENU, teamOrder: { TeamOrderId: 7, Status: 'Submitted' } });
  const svc = new TeamOrderService({ db, orderService: orders, audit });
  await svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 2, variantId: 22, quantity: 6 }],
  });
  const link = db.writes.find((w) => /UPDATE dbo\.TeamOrderDays SET OrderId/.test(w.sql));
  assert.ok(link, 'without this, a day can never be traced to its order');
  assert.equal(link.params.o.v, 501);
  assert.equal(link.params.d.v, 2);
});

test('the week’s orders are created outside the submission transaction', async () => {
  // One transaction per order, so a failure on Thursday does not throw away Monday to Wednesday.
  const orders = fakeOrderService();
  const db = fakeDb({ menu: MENU, teamOrder: { TeamOrderId: 7, Status: 'Submitted' } });
  let openTx = false; let placedInsideTx = false;
  db.tx = async (fn) => { openTx = true; try { return await fn(db); } finally { openTx = false; } };
  const inner = orders.placeForTeamOrder;
  orders.placeForTeamOrder = async (...a) => { if (openTx) placedInsideTx = true; return inner.apply(orders, a); };
  const svc = new TeamOrderService({ db, orderService: orders, audit });
  await svc.submit({ AccountId: 3 }, 1, {
    deliveryAddress: 'Unit 4, Mandaue', deliveryTime: '11:00 am', weekStartsOn: MONDAY_AHEAD,
    days: [{ dayOfWeek: 1, variantId: 11, quantity: 2 }],
  });
  assert.equal(placedInsideTx, false);
});

// ---------------------------------------------------------------------------
// Pending, and why it matters
// ---------------------------------------------------------------------------

test('a team order’s day is placed as Pending with no payment method asserted', async () => {
  const placed = [];
  const svc = new OrderService({
    db: { async tx(fn) { return fn({ async one() { return { x: 1 }; }, async query() { return []; } }); } },
    orders: { async insert(t, o) { placed.push(o); return { OrderId: 9, OrderNo: 'ORD-9' }; }, async detail() { return { OrderId: 9 }; } },
    settings: { async getDecimal() { return 14; } }, audit,
  });
  // _priceLines is the database's job; here only the head matters.
  svc._priceLines = async () => ({ lines: [{ lineTotal: 100 }], total: 100 });
  await svc.placeForTeamOrder({ AccountId: 3 }, {
    teamOrderId: 7, customerId: 1, deliveryAt: `${MONDAY_AHEAD}T11:00:00.000Z`,
    deliveryAddress: 'Unit 4, Mandaue', items: [{ variantId: 11, quantity: 10 }],
  }, '1.2.3.4');
  const o = placed[0];
  assert.equal(o.status, 'Pending', 'a submitted week is received, not confirmed');
  assert.equal(o.teamOrderId, 7);
  // dbo.Orders.PaymentMethod is NOT NULL but nothing has been collected, so the stand-in must be
  // the one method that asserts exactly that.
  assert.equal(o.paymentMethod, 'Cash on Delivery');
  assert.equal(o.laborRatePerPax, 14, 'the week is stamped with today’s labour rate like any order');
});

test('Pending keeps a submitted-but-unpaid week out of sales', () => {
  // The whole design rests on this: orders are created at submission so the kitchen can see them,
  // and that is only safe because Pending is not revenue.
  assert.ok(NON_SALES_STATUSES.includes('Pending'));
});

test('placeForTeamOrder refuses a day with no items', async () => {
  const svc = new OrderService({ db: {}, orders: {}, settings: { async getDecimal() { return 14; } }, audit });
  await rejects(svc.placeForTeamOrder({ AccountId: 3 }, {
    teamOrderId: 7, customerId: 1, deliveryAt: `${MONDAY_AHEAD}T11:00:00.000Z`,
    deliveryAddress: 'Unit 4, Mandaue', items: [],
  }), 400, /items/);
});

test('the order insert carries TeamOrderId, so the link is not lost at the last step', () => {
  const src = require('node:fs').readFileSync(require.resolve('../server/repositories/orderRepo'), 'utf8');
  const insert = src.slice(src.indexOf('INSERT INTO dbo.Orders'), src.indexOf('INSERT INTO dbo.Orders') + 600);
  assert.match(insert, /TeamOrderId/);
  assert.match(insert, /@team/);
});

// ---------------------------------------------------------------------------
// Review
// ---------------------------------------------------------------------------

const SUBMITTED = (days) => ({
  TeamOrderId: 7, CustomerId: 1, CustomerName: 'HR Team', Status: 'Submitted',
  WeekStartsOn: MONDAY_AHEAD, Notes: null, DeliveryAddress: 'Unit 4', DeliveryTime: '11:00 am', Department: 'HR',
  days,
});

test('confirming a week advances its Pending orders one legal step, and skips the rest', async () => {
  const orders = fakeOrderService();
  const db = fakeDb({ teamOrder: SUBMITTED([]), days: [
    { DayOfWeek: 1, OrderId: 501, OrderNo: 'ORD-501', CurrentStatus: 'Pending', Quantity: 10, Total: 100 },
    { DayOfWeek: 2, OrderId: 502, OrderNo: 'ORD-502', CurrentStatus: 'Preparing', Quantity: 4, Total: 50 },
    { DayOfWeek: 3, OrderId: null, OrderNo: null, CurrentStatus: null, Quantity: 2, Total: null },
  ] });
  const svc = new TeamOrderService({ db, orderService: orders, audit });
  const out = await svc.confirm({ AccountId: 3 }, 7, { paymentMethod: 'GCash' }, '1.2.3.4');
  assert.deepEqual(orders.events.map((e) => e.id), [501], 'only the Pending day moves');
  assert.equal(orders.events[0].status, 'Confirmed');
  assert.deepEqual(out.advanced, ['ORD-501']);
});

test('confirming writes the agreed payment method onto the orders, not just the week', async () => {
  // Otherwise a week paid by bank transfer reads as cash on delivery on every delivery sheet.
  const db = fakeDb({ teamOrder: SUBMITTED([]), days: [] });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await svc.confirm({ AccountId: 3 }, 7, { paymentMethod: 'Bank Transfer' }, '1.2.3.4');
  const w = db.writes.find((x) => /UPDATE dbo\.Orders SET PaymentMethod/.test(x.sql));
  assert.ok(w, 'the placeholder method must be replaced once one is agreed');
  assert.equal(w.params.m, 'Bank Transfer');
  assert.match(w.sql, /TeamOrderId = @id/, 'and only for this week’s orders');
});

test('a week can only be reviewed once', async () => {
  const db = fakeDb({ teamOrder: { ...SUBMITTED([]), Status: 'Confirmed' }, days: [] });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await rejects(svc.confirm({ AccountId: 3 }, 7, { paymentMethod: 'Cash' }), 409, /already confirmed/i);
  await rejects(svc.decline({ AccountId: 3 }, 7, { reason: 'no' }), 409, /already confirmed/i);
});

test('confirming requires a payment method: that is what confirming means', async () => {
  const db = fakeDb({ teamOrder: SUBMITTED([]), days: [] });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await rejects(svc.confirm({ AccountId: 3 }, 7, {}), 400, /paymentMethod/);
});

test('declining cancels the week’s orders without returning stock, and keeps them', async () => {
  const orders = fakeOrderService();
  const db = fakeDb({ teamOrder: SUBMITTED([]), days: [
    { DayOfWeek: 1, OrderId: 501, OrderNo: 'ORD-501', CurrentStatus: 'Pending', Quantity: 10, Total: 100 },
    { DayOfWeek: 2, OrderId: 502, OrderNo: 'ORD-502', CurrentStatus: 'Delivered', Quantity: 4, Total: 50 },
  ] });
  const svc = new TeamOrderService({ db, orderService: orders, audit });
  const out = await svc.decline({ AccountId: 3 }, 7, { reason: 'Kitchen is full that week' }, '1.2.3.4');
  assert.deepEqual(orders.events.map((e) => e.id), [501]);
  assert.equal(orders.events[0].status, 'Cancelled');
  // Nothing was ever issued for a Pending order, so returning stock would invent it.
  assert.equal(orders.events[0].returnStock, false);
  assert.match(orders.events[0].note, /Kitchen is full/);
  assert.deepEqual(out.cancelled, ['ORD-501']);
  assert.ok(!db.sql.some((s) => /DELETE FROM dbo\.Orders/.test(s)), 'a declined week keeps its history');
});

// ---------------------------------------------------------------------------
// Repeat, which stands in for a subscription
// ---------------------------------------------------------------------------

test('a repeat must land on a later week', async () => {
  const db = fakeDb({ menu: MENU, teamOrder: SUBMITTED([{ DayOfWeek: 1, VariantId: 11, Quantity: 10, Total: 100 }]), days: [{ DayOfWeek: 1, VariantId: 11, Quantity: 10, Total: 100 }] });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await rejects(svc.repeat({ AccountId: 3 }, 7, { weekStartsOn: MONDAY_AHEAD }), 400, /after the one it copies/i);
  await rejects(svc.repeat({ AccountId: 3 }, 7, { weekStartsOn: 'next week' }), 400, /YYYY-MM-DD/);
});

test('a repeat is re-validated against the menu as it stands now', async () => {
  // A dish Chef Bryan has taken off since must be refused, not quietly booked again.
  const later = new Date(new Date(`${MONDAY_AHEAD}T00:00:00Z`).getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const db = fakeDb({
    menu: [{ DayOfWeek: 2, VariantId: 22 }], // Monday's dish is gone
    teamOrder: SUBMITTED([]), days: [{ DayOfWeek: 1, VariantId: 11, Quantity: 10, Total: 100 }],
  });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await rejects(svc.repeat({ AccountId: 3 }, 7, { weekStartsOn: later }), 400, /not on the menu/i);
});

test('a repeated week records what it was copied from', async () => {
  const later = new Date(new Date(`${MONDAY_AHEAD}T00:00:00Z`).getTime() + 7 * 86400000).toISOString().slice(0, 10);
  const db = fakeDb({ menu: MENU, teamOrder: SUBMITTED([]), days: [{ DayOfWeek: 1, VariantId: 11, Quantity: 10, Total: 100 }] });
  const svc = new TeamOrderService({ db, orderService: fakeOrderService(), audit });
  await svc.repeat({ AccountId: 3 }, 7, { weekStartsOn: later }, '1.2.3.4');
  const w = db.writes.find((x) => /SET RepeatedFromTeamOrderId/.test(x.sql));
  assert.ok(w); assert.equal(w.params.src.v, 7);
});

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

test('a weekday is placed on its real date, counting forward from the week’s start', () => {
  // Monday 2026-01-05 as the start.
  assert.equal(dateForDay('2026-01-05', 1).toISOString().slice(0, 10), '2026-01-05');
  assert.equal(dateForDay('2026-01-05', 5).toISOString().slice(0, 10), '2026-01-09');
  // A coordinator who picks a Wednesday as the week's start still gets Friday on the Friday, and
  // Monday on the following Monday rather than three days in the past.
  assert.equal(dateForDay('2026-01-07', 3).toISOString().slice(0, 10), '2026-01-07');
  assert.equal(dateForDay('2026-01-07', 5).toISOString().slice(0, 10), '2026-01-09');
  assert.equal(dateForDay('2026-01-07', 1).toISOString().slice(0, 10), '2026-01-12');
});

test('every slot on the form maps to a real time of day', () => {
  for (const slot of TIME_SLOTS) {
    const iso = deliveryAt('2026-01-05', 1, slot);
    assert.match(iso, /^2026-01-0[56]T\d\d:00:00/, slot);
  }
  assert.match(deliveryAt('2026-01-05', 1, '6:00 am'), /T06:00/);
  assert.match(deliveryAt('2026-01-05', 1, '2:00 pm'), /T14:00/);
  assert.match(deliveryAt('2026-01-05', 1, '11:00 pm'), /T23:00/);
});

// ---------------------------------------------------------------------------
// The menu Chef Bryan owns
// ---------------------------------------------------------------------------

function menuDb(variants = []) {
  const db = {
    writes: [], deleted: [],
    async query(sql, params) {
      db.writes.push({ sql, params });
      if (/FROM dbo\.ProductVariants v/.test(sql) && /WHERE v\.VariantId IN/.test(sql)) {
        return Object.values(params).filter((x) => x && typeof x === 'object' && 'v' in x)
          .map((x) => variants.find((vv) => vv.VariantId === x.v)).filter(Boolean);
      }
      if (/DELETE FROM dbo\.WeeklyMenuOptions/.test(sql)) { db.deleted.push(params.d.v); return []; }
      return [];
    },
    async one() { return null; },
    async tx(fn) { return fn(db); },
  };
  return db;
}
const LIVE = (id) => ({ VariantId: id, Label: `${id} pax`, ProductName: `Dish ${id}`, VariantActive: true, ProductActive: true, HasRecipe: 1 });

test('setting a day replaces it with exactly what is on screen', async () => {
  const db = menuDb([LIVE(11), LIVE(22)]);
  const svc = new WeeklyMenuService({ db, audit });
  const out = await svc.setDay({ AccountId: 4 }, '3', { options: [{ variantId: 22 }, { variantId: 11 }] }, '1.2.3.4');
  assert.equal(out.dayName, 'Wednesday');
  assert.deepEqual(db.deleted, [3], 'the day is cleared first, so what he sees is what is stored');
  const inserted = db.writes.filter((w) => /INSERT INTO dbo\.WeeklyMenuOptions/.test(w.sql));
  assert.equal(inserted.length, 2);
  // Sort order follows the order he arranged them in, not the ids.
  assert.deepEqual(inserted.map((w) => [w.params.v.v, w.params.s.v]), [[22, 1], [11, 2]]);
});

test('a day can be emptied, and nothing is inserted', async () => {
  const db = menuDb([]);
  const svc = new WeeklyMenuService({ db, audit });
  await svc.setDay({ AccountId: 4 }, 6, { options: [] }, '1.2.3.4');
  assert.deepEqual(db.deleted, [6]);
  assert.equal(db.writes.filter((w) => /INSERT INTO dbo\.WeeklyMenuOptions/.test(w.sql)).length, 0);
});

test('the same dish cannot be offered twice on one day', async () => {
  const svc = new WeeklyMenuService({ db: menuDb([LIVE(11)]), audit });
  await rejects(svc.setDay({ AccountId: 4 }, 1, { options: [{ variantId: 11 }, { variantId: 11 }] }), 400, /twice on one day/i);
});

test('a dish that is not on sale cannot be put on the menu', async () => {
  const dead = { ...LIVE(11), ProductActive: false };
  const svc = new WeeklyMenuService({ db: menuDb([dead]), audit });
  await rejects(svc.setDay({ AccountId: 4 }, 1, { options: [{ variantId: 11 }] }), 400, /not on sale/i);
});

test('a dish that does not exist cannot be put on the menu', async () => {
  const svc = new WeeklyMenuService({ db: menuDb([LIVE(11)]), audit });
  await rejects(svc.setDay({ AccountId: 4 }, 1, { options: [{ variantId: 11 }, { variantId: 999 }] }), 400, /no longer exists/i);
});

test('a day is 1 to 7 and nothing else', async () => {
  const svc = new WeeklyMenuService({ db: menuDb([]), audit });
  for (const bad of [0, 8, 'monday', -1, 1.5]) {
    await rejects(svc.setDay({ AccountId: 4 }, bad, { options: [] }), 400, /Day must be/);
  }
});

test('a day cannot be filled with more choices than the form can show', async () => {
  const svc = new WeeklyMenuService({ db: menuDb([]), audit });
  const many = Array.from({ length: MAX_OPTIONS_PER_DAY + 1 }, (_, i) => ({ variantId: i + 1 }));
  await rejects(svc.setDay({ AccountId: 4 }, 1, { options: many }), 400, /at most/);
});

test('the menu is not a list of names and prices of its own', () => {
  // The whole point of the table: a dish is a ProductVariant, so it has a recipe, deducts stock
  // and costs something. A dish stored as text would be invisible to all of that.
  const sql = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'db', 'migrations', '006_weekly_team_orders.sql'), 'utf8');
  const block = sql.slice(sql.indexOf('CREATE TABLE dbo.WeeklyMenuOptions'), sql.indexOf('CONSTRAINT UQ_WMO'));
  assert.match(block, /VariantId\s+INT\s+NOT NULL/);
  assert.ok(!/\bPrice\b/.test(block), 'a price here would be a second copy of one that already exists');
  assert.ok(!/NVARCHAR/.test(block), 'a dish name here would be a dish the kitchen cannot cost');
});

// ---------------------------------------------------------------------------
// Routing
// ---------------------------------------------------------------------------

test('the literal review paths are not swallowed by :id', () => {
  // Router.match is first-match-wins, so 'confirm' registered after ':id' would be read as an id.
  const router = new Router();
  for (const r of buildRoutes(new Proxy({}, { get: () => new Proxy({}, { get: () => () => {} }) }))) {
    router.add(r.method, r.path, r.auth, r.handler);
  }
  const hit = (m, p) => router.match(m, p);
  assert.equal(hit('POST', '/api/m/team-orders/7/confirm').route.pattern, '/api/m/team-orders/:id/confirm');
  assert.equal(hit('POST', '/api/m/team-orders/7/decline').route.pattern, '/api/m/team-orders/:id/decline');
  assert.equal(hit('POST', '/api/m/team-orders/7/repeat').route.pattern, '/api/m/team-orders/:id/repeat');
  assert.equal(hit('GET', '/api/m/team-orders/7').route.pattern, '/api/m/team-orders/:id');
  assert.equal(hit('POST', '/api/me/team-orders/7/repeat').route.pattern, '/api/me/team-orders/:id/repeat');
  assert.equal(hit('GET', '/api/m/weekly-menu/problems').route.pattern, '/api/m/weekly-menu/problems');
});
