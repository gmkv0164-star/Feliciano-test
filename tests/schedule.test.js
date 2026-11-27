'use strict';
/**
 * Order calendar, daily party-tray limit, kitchen board and food cost variance.
 * Pure rules are tested directly; the services run over fake databases that answer by SQL shape.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { roomFor, dayLoad, buildCalendar, buildVariance, isDateKey, daysOfMonth, shiftMonth } = require('../server/services/scheduleMath');
const { ScheduleService } = require('../server/services/scheduleService');
const { FoodVarianceService } = require('../server/services/foodVarianceService');
const { OrderService } = require('../server/services/orderService');
const { SETTING_KEYS } = require('../server/core/constants');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

// ---------- pure rules ----------
test('roomFor: 0 means no limit', () => {
  assert.deepEqual(roomFor({ max: 0, booked: 999, adding: 50 }), { ok: true, remaining: null });
});
test('roomFor: exactly filling the day is allowed, one more is not', () => {
  assert.deepEqual(roomFor({ max: 20, booked: 17, adding: 3 }), { ok: true, remaining: 3 });
  assert.deepEqual(roomFor({ max: 20, booked: 17, adding: 4 }), { ok: false, remaining: 3 });
  assert.deepEqual(roomFor({ max: 20, booked: 25, adding: 1 }), { ok: false, remaining: 0 });
});
test('dayLoad: open, busy at 75%, full at the limit', () => {
  assert.equal(dayLoad(14, 20), 'open');
  assert.equal(dayLoad(15, 20), 'busy');
  assert.equal(dayLoad(20, 20), 'full');
  assert.equal(dayLoad(500, 0), 'open');
});
test('date helpers reject impossible dates and roll months over the year end', () => {
  assert.equal(isDateKey('2026-02-31'), false);
  assert.equal(isDateKey('2026-11-12'), true);
  assert.equal(isDateKey("2026-11-12'; DROP TABLE x--"), false);
  assert.equal(daysOfMonth('2028-02').length, 29);
  assert.equal(shiftMonth('2026-12', 1), '2027-01');
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
});
test('buildCalendar fills empty days and hides money unless allowed', () => {
  const rows = [{ Day: '2026-11-14', Orders: 3, Pending: 1, Trays: 20, MealPacks: 4, Sales: 12345.5 }];
  const staff = buildCalendar({ month: '2026-11', rows, max: 20, todayKey: '2026-11-12', showMoney: false });
  assert.equal(staff.days.length, 30);
  const d14 = staff.days.find((d) => d.date === '2026-11-14');
  assert.equal(d14.load, 'full'); assert.equal(d14.remaining, 0);
  assert.equal('sales' in d14, false, 'staff must not receive a sales key at all');
  assert.equal('upcomingSales' in staff.summary, false);
  assert.equal(staff.summary.fullDays, 1);
  assert.equal(staff.days.find((d) => d.date === '2026-11-01').past, true);
  const admin = buildCalendar({ month: '2026-11', rows, max: 20, todayKey: '2026-11-12', showMoney: true });
  assert.equal(admin.days.find((d) => d.date === '2026-11-14').sales, 12345.5);
});
test('buildVariance: recipe use is expected, waste, spoilage and missing stock are the gap', () => {
  const v = buildVariance([
    // 10 kg used by orders, 1 kg returned from a cancelled order, 0.5 kg wasted, 0.4 kg counted missing.
    { IngredientId: 1, Name: 'Beef tongue', Category: 'meat', BaseUnit: 'g', UsedQty: 10000, UsedValue: 5200, ReturnedQty: 1000, ReturnedValue: 520, WasteQty: 500, WasteValue: 260, SpoilageQty: 0, SpoilageValue: 0, CountAdjQty: -400, CountAdjValue: -208 },
    // Nothing went wrong with rice.
    { IngredientId: 2, Name: 'Rice', Category: 'rice', BaseUnit: 'g', UsedQty: 20000, UsedValue: 1100, ReturnedQty: 0, ReturnedValue: 0, WasteQty: 0, WasteValue: 0, SpoilageQty: 0, SpoilageValue: 0, CountAdjQty: 0, CountAdjValue: 0 },
    // An ingredient with no movement of interest is dropped.
    { IngredientId: 3, Name: 'Salt', Category: 'dry goods', BaseUnit: 'g', UsedQty: 0, UsedValue: 0, ReturnedQty: 0, ReturnedValue: 0, WasteQty: 0, WasteValue: 0, SpoilageQty: 0, SpoilageValue: 0, CountAdjQty: 0, CountAdjValue: 0 },
  ]);
  assert.equal(v.rows.length, 2);
  const beef = v.rows[0];
  assert.equal(beef.name, 'Beef tongue');
  assert.equal(beef.expectedQty, 9000);
  assert.equal(beef.gapQty, 900);
  assert.equal(beef.actualQty, 9900);
  assert.equal(beef.gapValue, 468);
  assert.equal(beef.gapPct, 10);
  assert.equal(beef.flag, 'check');
  assert.equal(v.rows[1].flag, 'ok');
  assert.equal(v.totals.expectedValue, 5780);
  assert.equal(v.totals.gapValue, 468);
  assert.equal(v.totals.toCheck, 1);
});
test('buildVariance: stock found in a count reduces the gap instead of adding to it', () => {
  const v = buildVariance([{ IngredientId: 1, Name: 'Garlic', BaseUnit: 'g', UsedQty: 1000, UsedValue: 140, CountAdjQty: 50, CountAdjValue: 7 }]);
  assert.equal(v.rows[0].gapQty, -50);
  assert.equal(v.rows[0].flag, 'ok');
});

// ---------- the limit is a setting, off by default ----------
test('the daily tray limit is a superadmin setting that defaults to "no limit"', () => {
  const s = SETTING_KEYS['orders.max_trays_per_day'];
  assert.ok(s, 'setting exists');
  assert.equal(s.default, '0');
  assert.equal(s.type, 'int'); assert.equal(s.min, 0);
});

// ---------- checkout enforces the limit inside the transaction ----------
function checkoutWorld({ max, bookedTrays, kind = 'tray' }) {
  const seen = [];
  const t = {
    async one(sql, params) {
      seen.push({ sql, params });
      if (/FROM dbo\.Customers WHERE CustomerId/.test(sql)) return { x: 1 };
      if (/SUM\(oi\.Quantity\), 0\) AS Trays/.test(sql)) return { Trays: bookedTrays };
      return null;
    },
    async query(sql) {
      seen.push({ sql });
      if (/FROM dbo\.ProductVariants v JOIN dbo\.Products p/.test(sql)) return [{ VariantId: 7, Label: 'Large tray', Pax: 25, Price: 3400, ProductId: 1, ProductName: 'Chicken Inasal', MinQuantity: 1, CategoryKind: kind }];
      return [];
    },
  };
  let inserted = null;
  const settings = { getInt: async (k) => (k === 'orders.max_trays_per_day' ? max : 24), getDecimal: async () => 14 };
  const svc = new OrderService({
    db: { tx: async (fn) => fn(t) },
    orders: { insert: async (_, o) => { inserted = o; return { OrderId: 1, OrderNo: 'FTC-1' }; }, detail: async () => ({ OrderId: 1 }) },
    settings, audit: { record: async () => {} }, schedule: new ScheduleService({ db: {}, settings }),
  });
  const input = (qty) => ({ deliveryAt: new Date(Date.now() + 3 * 86400000).toISOString(), deliveryAddress: '12 Mabini St, QC', paymentMethod: 'GCash', items: [{ variantId: 7, quantity: qty }] });
  return { svc, seen, input, inserted: () => inserted };
}
const customer = { AccountId: 9, Role: 'customer' };

test('checkout: a full day refuses the order with a message on the date field', async () => {
  const w = checkoutWorld({ max: 20, bookedTrays: 18 });
  await rejects(w.svc.placeOnline(customer, { CustomerId: 5 }, w.input(3), null), 400, /Only 2 more party trays/);
  assert.equal(w.inserted(), null, 'nothing is inserted');
  const lock = w.seen.find((x) => /AS Trays/.test(x.sql));
  assert.match(lock.sql, /WITH \(UPDLOCK, HOLDLOCK\)/, 'the count must lock the day so two checkouts cannot both take the last slot');
  assert.equal(lock.params.s.__t, 'dt', 'dates are bound as parameters, never concatenated');
});
test('checkout: an order that fits is placed', async () => {
  const w = checkoutWorld({ max: 20, bookedTrays: 17 });
  await w.svc.placeOnline(customer, { CustomerId: 5 }, w.input(3), null);
  assert.ok(w.inserted());
});
test('checkout: no limit set means no capacity query at all', async () => {
  const w = checkoutWorld({ max: 0, bookedTrays: 999 });
  await w.svc.placeOnline(customer, { CustomerId: 5 }, w.input(30), null);
  assert.ok(w.inserted());
  assert.equal(w.seen.some((x) => /AS Trays/.test(x.sql)), false);
});
test('checkout: meal packs do not use party-tray capacity', async () => {
  const w = checkoutWorld({ max: 20, bookedTrays: 20, kind: 'meal' });
  await w.svc.placeOnline(customer, { CustomerId: 5 }, w.input(10), null);
  assert.ok(w.inserted());
});
test('manual orders by the office are not blocked by the limit', async () => {
  const w = checkoutWorld({ max: 20, bookedTrays: 20 });
  const { deliveryAt, deliveryAddress, paymentMethod, items } = w.input(5);
  await w.svc.placeManual({ AccountId: 3, Role: 'admin' }, { customerId: 5, deliveryAt, deliveryAddress, paymentMethod, items }, null);
  assert.ok(w.inserted());
});

// ---------- calendar and board ----------
test('calendar: staff get counts but no sales; a bad month falls back to this month', async () => {
  let params = null;
  const svc = new ScheduleService({ db: { query: async (sql, p) => { params = p; return [{ Day: '2026-11-14', Orders: 2, Pending: 0, Trays: 5, MealPacks: 0, Sales: 9000 }]; } }, settings: { getInt: async () => 20 } });
  const r = await svc.calendar({ Role: 'staff' }, "2026-11' OR 1=1");
  assert.match(r.month, /^\d{4}-\d{2}$/);
  assert.equal(params.tz.v, 480);
  assert.ok(r.days.every((d) => !('sales' in d)));
  const a = await svc.calendar({ Role: 'admin' }, '2026-11');
  assert.equal(a.month, '2026-11');
  assert.equal(a.days.find((d) => d.date === '2026-11-14').sales, 9000);
});
test('board: staff never receive totals, balances or phone numbers', async () => {
  const db = {
    async query(sql) {
      if (/FROM dbo\.OrderItems oi/.test(sql)) return [{ OrderId: 1, ProductName: 'Lengua', VariantLabel: 'Large', Pax: 25, Quantity: 1, UnitPrice: 4950, LineTotal: 4950, Customization: null, CategoryKind: 'tray' }];
      return [{ OrderId: 1, OrderNo: 'FTC-1', DeliveryAt: '2026-11-14T04:00:00Z', CurrentStatus: 'Confirmed', Total: 4950, Balance: 4950, CustomerName: 'Ana', CustomerPhone: '0917', CustomerCompany: null, SpecialInstructions: null, DeliveryAddress: 'QC' }];
    },
  };
  const svc = new ScheduleService({ db });
  const staff = await svc.board({ Role: 'staff' }, '2026-11-14');
  const o = staff.orders[0];
  for (const f of ['Total', 'Balance', 'CustomerPhone']) assert.equal(f in o, false, `${f} leaked to staff`);
  assert.equal('UnitPrice' in o.items[0], false); assert.equal('LineTotal' in o.items[0], false);
  assert.equal(o.items[0].ProductName, 'Lengua');
  const admin = await svc.board({ Role: 'admin' }, '2026-11-14');
  assert.equal(admin.orders[0].Total, 4950);
});

// ---------- variance date range ----------
test('variance: dates are validated, ordered and capped at 92 days', () => {
  const svc = new FoodVarianceService({ db: {} });
  assert.throws(() => svc.range({ from: '2026-11-10', to: '2026-11-01' }), (e) => e.status === 400);
  assert.throws(() => svc.range({ from: '2026-01-01', to: '2026-12-31' }), (e) => e.status === 400);
  assert.throws(() => svc.range({ from: "1' OR 1=1--", to: '2026-11-01' }), (e) => e.status === 400);
  const r = svc.range({ from: '2026-11-03', to: '2026-11-09' });
  assert.equal(r.from, '2026-11-03');
  assert.equal(r.start, '2026-11-02T16:00:00.000Z', 'Manila midnight is 16:00 UTC the day before');
});
test('variance: the report is computed from one parameterized ledger query', async () => {
  const calls = [];
  const db = {
    async query(sql, params) { calls.push({ sql, params }); return [{ IngredientId: 1, Name: 'Pork', Category: 'meat', BaseUnit: 'g', UsedQty: 1000, UsedValue: 300, WasteQty: 100, WasteValue: 30 }]; },
    async one() { return { Sales: 10000 }; },
  };
  const r = await new FoodVarianceService({ db }).report({ from: '2026-11-03', to: '2026-11-09' });
  assert.equal(r.sales, 10000);
  assert.equal(r.rows[0].gapPct, 10);
  assert.match(calls[0].sql, /IsDurable = 0/);
  assert.equal(calls[0].params.s.__t, 'dt');
});

test('board SQL lists exactly the BOARD_STATUSES, as literals', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const src = fs.readFileSync(path.join(__dirname, '../server/services/scheduleService.js'), 'utf8');
  const { BOARD_STATUSES } = require('../server/services/scheduleService');
  assert.ok(src.includes(`IN (${BOARD_STATUSES.map((x) => `'${x}'`).join(',')})`));
});
