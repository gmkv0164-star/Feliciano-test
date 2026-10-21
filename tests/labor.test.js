'use strict';
/**
 * Labour costing: one business-wide rate per pax, stamped on each order when it is placed, and
 * the actual headcount recorded afterwards replacing that estimate in Sales & profit.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { OrderService } = require('../server/services/orderService');
const { costSources, summarize } = require('../server/services/reportMath');
const { costVariant } = require('../server/services/costing');
const { SETTING_KEYS } = require('../server/core/constants');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

/** An order service over a fake transaction, with one order and a known serving count. */
function world({ order, servings }) {
  const written = [];
  const audit = { entries: [], record: async (_, e) => { audit.entries.push(e); } };
  const t = {
    async one(sql) {
      if (/FROM dbo\.Orders WITH \(UPDLOCK/.test(sql)) return order;
      if (/SUM\(Pax \* Quantity\)/.test(sql)) return { Servings: servings };
      return null;
    },
    async query(sql, params) { written.push({ sql, params }); return []; },
  };
  const svc = new OrderService({
    db: { tx: async (fn) => fn(t) }, orders: {}, inventory: {},
    settings: { getInt: async () => 24, getDecimal: async () => 14 }, audit,
  });
  return { svc, written, audit };
}
const actor = { AccountId: 3, Role: 'admin' };

test('labour is the rate times servings times helpers', async () => {
  // Three helpers on a 10-pax tray at P14 is P420, not P140.
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-1', CurrentStatus: 'Delivered', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  const r = await w.svc.recordLabor(actor, 1, { laborerCount: 3 }, null);
  assert.equal(r.servings, 10);
  assert.equal(r.ratePerPax, 14);
  assert.equal(r.laborCost, 420);
  const upd = w.written.find((x) => /UPDATE dbo\.Orders/.test(x.sql));
  assert.equal(upd.params.n.v, 3);
  assert.equal(upd.params.c.v, 420);
});

test('servings come from the whole order, not from one tray', async () => {
  // Two 20-pax trays is 40 servings of work, so two helpers cost 40 x 2 x 14.
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-2', CurrentStatus: 'Delivered', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 40 });
  const r = await w.svc.recordLabor(actor, 1, { laborerCount: 2 }, null);
  assert.equal(r.laborCost, 1120);
});

test('the stamped rate is used, never the rate in force today', async () => {
  // The setting now says 14, but this order was placed when it was 11. It stays at 11, which is
  // what stops a past profit report changing every time the rate is adjusted.
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-OLD', CurrentStatus: 'Paid', LaborRatePerPax: 11, LaborerCount: null, LaborCost: null }, servings: 10 });
  const r = await w.svc.recordLabor(actor, 1, { laborerCount: 1 }, null);
  assert.equal(r.ratePerPax, 11);
  assert.equal(r.laborCost, 110);
});

test('zero helpers is a real answer that costs nothing, and is not the same as unrecorded', async () => {
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-3', CurrentStatus: 'Delivered', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  const r = await w.svc.recordLabor(actor, 1, { laborerCount: 0 }, null);
  assert.equal(r.laborCost, 0);
  const upd = w.written.find((x) => /UPDATE dbo\.Orders/.test(x.sql));
  // Zero is written, not left null. NULL means nobody has answered; 0 means nobody was needed.
  assert.equal(upd.params.n.v, 0);
  assert.equal(upd.params.c.v, 0);
});

test('a headcount can be corrected until the order is paid, then only by a superadmin', async () => {
  const paid = { OrderId: 1, OrderNo: 'FTC-4', CurrentStatus: 'Paid', LaborRatePerPax: 14, LaborerCount: 2, LaborCost: 280 };
  const w = world({ order: paid, servings: 10 });
  await rejects(w.svc.recordLabor(actor, 1, { laborerCount: 3 }, null, false), 409, /already paid/);
  // The same call with the superadmin capability goes through.
  const r = await w.svc.recordLabor({ AccountId: 4, Role: 'superadmin' }, 1, { laborerCount: 3 }, null, true);
  assert.equal(r.laborCost, 420);
});

test('a delivered order that has not been recorded yet is freely editable', async () => {
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-5', CurrentStatus: 'Paid', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  const r = await w.svc.recordLabor(actor, 1, { laborerCount: 2 }, null, false);
  assert.equal(r.laborCost, 280);
});

test('a cancelled order has no labour to record', async () => {
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-6', CurrentStatus: 'Cancelled', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  await rejects(w.svc.recordLabor(actor, 1, { laborerCount: 3 }, null), 409, /cancelled/);
});

test('the headcount is validated, not trusted', async () => {
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-7', CurrentStatus: 'Delivered', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  for (const bad of [-1, 1.5, 999, 'three', null]) {
    await rejects(w.svc.recordLabor(actor, 1, { laborerCount: bad }, null), 400);
  }
  await rejects(w.svc.recordLabor(actor, 1, { laborerCount: 2, surprise: 1 }, null), 400, /Unknown field/);
});

test('recording labour is audited with the arithmetic that produced it', async () => {
  const w = world({ order: { OrderId: 1, OrderNo: 'FTC-8', CurrentStatus: 'Delivered', LaborRatePerPax: 14, LaborerCount: null, LaborCost: null }, servings: 10 });
  await w.svc.recordLabor(actor, 1, { laborerCount: 3, note: 'Two cooks and a server' }, null);
  const e = w.audit.entries.find((x) => x.action === 'order.labor');
  assert.deepEqual(
    [e.summary.laborers, e.summary.servings, e.summary.rate, e.summary.cost],
    [3, 10, 14, 420]);
  assert.equal(e.summary.note, 'Two cooks and a server');
});

test('the rate is stamped on an order the moment it is placed', async () => {
  let stamped;
  const svc = new OrderService({
    db: { tx: async (fn) => fn({ one: async () => ({ x: 1 }), query: async () => [] }) },
    orders: {
      insert: async (_, o) => { stamped = o.laborRatePerPax; return { OrderId: 1, OrderNo: 'FTC-9' }; },
      detail: async () => ({ OrderId: 1, OrderNo: 'FTC-9', items: [] }),
    },
    inventory: {}, settings: { getInt: async () => 24, getDecimal: async () => 16.5 },
    audit: { record: async () => {} },
  });
  svc._priceLines = async () => ({ lines: [{ variantId: 1, pax: 10, quantity: 1 }], total: 1000 });
  svc.get = async () => ({ ok: true });
  await svc._place(actor, { source: 'manual', status: 'Confirmed', customerId: 1 }, [], null, false);
  assert.equal(stamped, 16.5);
});

test('the labour rate is a setting, so a superadmin can change it', () => {
  const spec = SETTING_KEYS['labor.cost_per_pax'];
  assert.ok(spec, 'labor.cost_per_pax must exist as a setting');
  assert.equal(spec.default, '14');
  assert.equal(spec.type, 'decimal');
  // Settings are written through PUT /api/m/settings/:key, which the matrix gives to superadmin
  // only. Nothing else in the system may rewrite what labour costs.
  assert.equal(spec.min, 0);
});

test('Sales & profit uses the recorded labour instead of the estimate, never both', () => {
  // Two orders, same shape. One had its helpers recorded at P420, the other has not been
  // recorded and still carries the P140 estimate.
  const rows = [
    { at: '2026-10-10', revenue: 1650, food: 800, packaging: 12, labor: 420, overhead: 80, laborMeasured: true, laborEstimate: 140 },
    { at: '2026-10-10', revenue: 1650, food: 800, packaging: 12, labor: 140, overhead: 80, laborMeasured: false, laborEstimate: 140 },
  ];
  const s = summarize(rows);
  // 420 + 140, not 420 + 140 + 140 + 140. The actual replaced the estimate for the first order.
  assert.equal(s.laborCost, 560);
  const c = costSources(rows);
  assert.equal(c.laborActual, 420);
  assert.equal(c.laborEstimated, 140);
  assert.equal(c.laborWouldHaveBeenEstimated, 140);
  assert.equal(c.ordersWithLaborRecorded, 1);
  assert.equal(c.ordersAwaitingLabor, 1);
  // The gap is the point: this order was priced assuming P140 of labour and really took P420.
  assert.equal(c.laborActual - c.laborWouldHaveBeenEstimated, 280);
});

test('labour recorded against orders still raises the double-counting flag against Expenses', () => {
  // The old trap has not gone away: labour allocated per order and a labour row in Expenses are
  // the same peso counted twice, and the report has to keep saying so.
  const rows = [{ at: '2026-10-10', revenue: 1000, food: 300, packaging: 10, labor: 420, overhead: 50, laborMeasured: true, laborEstimate: 140 }];
  const c = costSources(rows, { labor: 5000, other: 0, productionOverhead: 0 });
  assert.equal(c.doubleCounted.labor, true);
  const clean = costSources(rows, { labor: 0, other: 0, productionOverhead: 0 });
  assert.equal(clean.doubleCounted.labor, false);
});

test('the estimate assumes one person, which is why it reads low whenever helpers are added', () => {
  // Worth being explicit about: costVariant prices a tray at rate x pax. An order that took
  // three helpers costs three times that. The two are directly comparable only because the
  // report shows them side by side.
  const recipe = { YieldServings: 10, LaborCostPerServing: 5, OverheadCostPerServing: 3 };
  const estimate = costVariant(recipe, [], new Map(), { Pax: 10, Price: 1650 }, 14).labor;
  assert.equal(estimate, 140);
  assert.equal(estimate * 3, 420);
});
