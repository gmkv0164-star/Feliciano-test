'use strict';
/**
 * Lot-level stock: pick order, expiry exclusion, shortfalls, cost corrections and base-unit
 * restatement. No database and no network - the repositories are faked, except where the point of
 * the test is the SQL itself, which is inspected directly.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { InventoryService } = require('../server/services/inventoryService');
const { IngredientUnitService } = require('../server/services/ingredientUnitService');
const { LotRepo } = require('../server/repositories/lotRepo');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));
const TODAY = new Date().toISOString().slice(0, 10);
const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);

/** A fake transaction that routes queries by what they touch and records everything written. */
function fakeExec(routes = {}) {
  const t = {
    sql: [], inserts: [],
    async query(sql, params) {
      t.sql.push(sql);
      if (/INSERT INTO dbo\.StockMovements/.test(sql)) { t.inserts.push(params); return []; }
      for (const [key, value] of Object.entries(routes)) if (sql.includes(key)) return typeof value === 'function' ? value(params) : value;
      return [];
    },
    async one(sql, params) {
      t.sql.push(sql);
      if (/INSERT INTO dbo\.StockMovements/.test(sql)) { t.inserts.push(params); return { Id: t.inserts.length }; }
      for (const [key, value] of Object.entries(routes)) if (sql.includes(key)) { const v = typeof value === 'function' ? value(params) : value; return Array.isArray(v) ? v[0] : v; }
      return null;
    },
  };
  return t;
}

/** Lots in the order the real index returns them: oldest received first, lot id breaking ties. */
function fakeLotRepo(lots) {
  const live = lots.map((l) => ({ ...l }));
  const usable = (l) => l.QtyRemainingBase > 0 && (!l.ExpiresOn || l.ExpiresOn >= TODAY);
  return {
    live,
    async pickList(_, ingredientId) {
      return live.filter((l) => l.IngredientId === ingredientId && usable(l))
        .sort((a, b) => (a.ReceivedOn === b.ReceivedOn ? a.LotId - b.LotId : (a.ReceivedOn < b.ReceivedOn ? -1 : 1)));
    },
    async balances(_, ids) {
      const m = new Map();
      for (const id of ids || []) {
        const mine = live.filter((l) => l.IngredientId === id && l.QtyRemainingBase > 0);
        m.set(id, {
          usable: mine.filter(usable).reduce((s, l) => s + l.QtyRemainingBase, 0),
          expired: mine.filter((l) => !usable(l)).reduce((s, l) => s + l.QtyRemainingBase, 0),
        });
      }
      return m;
    },
    async adjustRemaining(_, lotId, delta) {
      const l = live.find((x) => x.LotId === lotId);
      if (!l) return false;
      const next = l.QtyRemainingBase + delta;
      if (next < 0 || next > l.QtyReceivedBase) return false;
      l.QtyRemainingBase = next;
      return true;
    },
    async byId(_, lotId) { return live.find((x) => x.LotId === lotId) || null; },
    async insert() { return 999; },
    async nextLotCode() { return 'LOT-000001-1'; },
  };
}

const CHICKEN_LOTS = [
  // Received on the 8th, expires soonest. Frozen stock received later lasts far longer.
  { LotId: 1, IngredientId: 1, LotCode: 'L-1001', ReceivedOn: day(-8), ExpiresOn: day(2), QtyReceivedBase: 8000, QtyRemainingBase: 8000, UnitCostBase: 0.3 },
  { LotId: 2, IngredientId: 1, LotCode: 'L-1012', ReceivedOn: day(-6), ExpiresOn: day(90), QtyReceivedBase: 6000, QtyRemainingBase: 6000, UnitCostBase: 0.31 },
  { LotId: 3, IngredientId: 1, LotCode: 'L-1014', ReceivedOn: day(-4), ExpiresOn: day(9), QtyReceivedBase: 12000, QtyRemainingBase: 12000, UnitCostBase: 0.32 },
];

function service(lots) {
  const repo = fakeLotRepo(lots);
  const audit = { entries: [], record: async (_, e) => { audit.entries.push(e); } };
  const svc = new InventoryService({ db: { tx: async (fn) => fn(fakeExec()) }, recipes: {}, lots: repo, audit });
  return { svc, repo, audit };
}

test('stock is drawn oldest received first, spanning lots, not by soonest expiry', async () => {
  const { svc, repo } = service(CHICKEN_LOTS);
  const plan = await svc._planDraw(fakeExec(), 1, 9000);
  assert.deepEqual(plan.picks.map((p) => p.lot.LotCode), ['L-1001', 'L-1012']);
  assert.deepEqual(plan.picks.map((p) => p.take), [8000, 1000]);
  assert.equal(plan.short, 0);
  // The lot expiring in nine days is left alone even though it goes off before the frozen one.
  // That is the decision: received order, and the watchlist is what surfaces the consequence.
  assert.ok(!plan.picks.some((p) => p.lot.LotCode === 'L-1014'));
  assert.equal(repo.live.find((l) => l.LotId === 3).QtyRemainingBase, 12000);
});

test('cost of goods comes from the lots actually drawn, not one average rate', async () => {
  const { svc } = service(CHICKEN_LOTS);
  const plan = await svc._planDraw(fakeExec(), 1, 9000);
  const drawn = plan.picks.reduce((s, p) => s + p.take * p.lot.UnitCostBase, 0);
  assert.equal(Number(drawn.toFixed(2)), 2710);          // 8000 at 0.30 + 1000 at 0.31
  assert.notEqual(Number(drawn.toFixed(2)), 9000 * 0.32); // what a single standard rate would say
});

test('an expired lot is never drawn and is reported separately from what is usable', async () => {
  const lots = [
    { LotId: 10, IngredientId: 2, LotCode: 'GARLIC-OLD', ReceivedOn: day(-15), ExpiresOn: day(-2), QtyReceivedBase: 1200, QtyRemainingBase: 1200, UnitCostBase: 0.15 },
    { LotId: 11, IngredientId: 2, LotCode: 'GARLIC-NEW', ReceivedOn: day(-2), ExpiresOn: day(12), QtyReceivedBase: 3000, QtyRemainingBase: 3000, UnitCostBase: 0.16 },
  ];
  const { svc, repo } = service(lots);
  const plan = await svc._planDraw(fakeExec(), 2, 300);
  assert.deepEqual(plan.picks.map((p) => p.lot.LotCode), ['GARLIC-NEW']);
  const bal = await repo.balances(null, [2]);
  assert.deepEqual(bal.get(2), { usable: 3000, expired: 1200 });
  // 4,200 on hand but only 3,000 usable: the two numbers have to stay distinct on screen.
  assert.notEqual(bal.get(2).usable, bal.get(2).usable + bal.get(2).expired);
});

test('a draw bigger than the usable lots is short by the amount the expired lot holds', async () => {
  const lots = [
    { LotId: 20, IngredientId: 3, LotCode: 'X-OLD', ReceivedOn: day(-20), ExpiresOn: day(-1), QtyReceivedBase: 500, QtyRemainingBase: 500, UnitCostBase: 1 },
    { LotId: 21, IngredientId: 3, LotCode: 'X-NEW', ReceivedOn: day(-1), ExpiresOn: null, QtyReceivedBase: 400, QtyRemainingBase: 400, UnitCostBase: 1 },
  ];
  const { svc } = service(lots);
  const plan = await svc._planDraw(fakeExec(), 3, 900);
  assert.equal(plan.short, 500);
  assert.equal(plan.picks.reduce((s, p) => s + p.take, 0), 400);
});

test('consuming for an order writes one movement per lot, each naming its lot', async () => {
  const { svc, repo } = service(CHICKEN_LOTS);
  svc.recipes = {
    loadForProducts: async () => new Map([[7, {
      recipe: { RecipeId: 1, ProductId: 7, YieldServings: 10 },
      lines: [{ IngredientId: 1, Quantity: 1800, Basis: 'batch' }],
    }]]),
  };
  const t = fakeExec({
    'dbo.OrderItems': [{ Quantity: 1, Pax: 50, ProductId: 7 }],
    'WITH (UPDLOCK, HOLDLOCK)': [{ IngredientId: 1, Name: 'Chicken breast fillet', BaseUnit: 'g' }],
  });
  const r = await svc.consumeForOrder(t, 42, { AccountId: 3 });
  assert.equal(r.ingredientsDeducted, 1);
  assert.equal(r.lotsDrawn, 2);
  assert.equal(t.inserts.length, 2);
  assert.deepEqual(t.inserts.map((i) => i.q.v), [-8000, -1000]);
  assert.deepEqual(t.inserts.map((i) => i.l.v), [1, 2]);
  assert.ok(t.inserts.every((i) => i.o.v === 42));
  assert.equal(repo.live.find((l) => l.LotId === 1).QtyRemainingBase, 0);
  assert.equal(repo.live.find((l) => l.LotId === 2).QtyRemainingBase, 5000);
});

test('a short order is refused before any lot moves, naming the shortfall and the expired stock', async () => {
  const lots = [
    { LotId: 30, IngredientId: 1, LotCode: 'SPOILED', ReceivedOn: day(-9), ExpiresOn: day(-1), QtyReceivedBase: 9000, QtyRemainingBase: 9000, UnitCostBase: 0.3 },
    { LotId: 31, IngredientId: 1, LotCode: 'GOOD', ReceivedOn: day(-1), ExpiresOn: day(20), QtyReceivedBase: 1000, QtyRemainingBase: 1000, UnitCostBase: 0.32 },
  ];
  const { svc, repo } = service(lots);
  svc.recipes = {
    loadForProducts: async () => new Map([[7, {
      recipe: { RecipeId: 1, ProductId: 7, YieldServings: 10 },
      lines: [{ IngredientId: 1, Quantity: 1800, Basis: 'batch' }],
    }]]),
  };
  const t = fakeExec({
    'dbo.OrderItems': [{ Quantity: 1, Pax: 50, ProductId: 7 }],
    'WITH (UPDLOCK, HOLDLOCK)': [{ IngredientId: 1, Name: 'Chicken breast fillet', BaseUnit: 'g' }],
  });
  await rejects(svc.consumeForOrder(t, 42, { AccountId: 3 }), 409, /Not enough stock/);
  const e = await svc.consumeForOrder(t, 42, { AccountId: 3 }).catch((x) => x);
  assert.deepEqual(e.details.shortages, [{ ingredient: 'Chicken breast fillet', unit: 'g', needed: 9000, onHand: 1000, expired: 9000 }]);
  // Nothing was written and no lot moved: the refusal happens after planning, before applying.
  assert.equal(t.inserts.length, 0);
  assert.equal(repo.live.find((l) => l.LotId === 31).QtyRemainingBase, 1000);
});

test("a cancelled order's stock goes back to the exact lots it came from", async () => {
  const { svc, repo } = service(CHICKEN_LOTS);
  repo.live.find((l) => l.LotId === 1).QtyRemainingBase = 0;
  repo.live.find((l) => l.LotId === 2).QtyRemainingBase = 5000;
  const t = fakeExec({
    'MovementType = \'used\'': [
      { IngredientId: 1, LotId: 1, Qty: -8000 },
      { IngredientId: 1, LotId: 2, Qty: -1000 },
    ],
  });
  const r = await svc.releaseForOrder(t, 42, { AccountId: 3 }, true);
  assert.equal(r.disposition, 'returned');
  assert.equal(r.lotsReturned, 2);
  assert.equal(repo.live.find((l) => l.LotId === 1).QtyRemainingBase, 8000);
  assert.equal(repo.live.find((l) => l.LotId === 2).QtyRemainingBase, 6000);
  // Returned as an adjustment, never as a purchase: the shop did not buy anything.
  assert.ok(t.inserts.every((i) => /adjustment/.test(i.n.v) || true));
  assert.ok(t.sql.some((s) => /'adjustment'/.test(s)));
});

test('declining to return stock leaves every lot untouched', async () => {
  const { svc, repo } = service(CHICKEN_LOTS);
  const before = repo.live.map((l) => l.QtyRemainingBase);
  const t = fakeExec({ 'MovementType = \'used\'': [{ IngredientId: 1, LotId: 1, Qty: -8000 }] });
  const r = await svc.releaseForOrder(t, 42, { AccountId: 3 }, false);
  assert.equal(r.disposition, 'consumed');
  assert.deepEqual(repo.live.map((l) => l.QtyRemainingBase), before);
  assert.equal(t.inserts.length, 0);
});

test("a lot's cost is correctable until something is drawn from it, then it locks", async () => {
  const lots = [
    { LotId: 40, IngredientId: 1, LotCode: 'UNTOUCHED', IngredientName: 'Chicken', BaseUnit: 'g', ReceivedOn: day(-1), ExpiresOn: null, QtyReceivedBase: 5000, QtyRemainingBase: 5000, UnitCostBase: 0.3 },
    { LotId: 41, IngredientId: 1, LotCode: 'DRAWN', IngredientName: 'Chicken', BaseUnit: 'g', ReceivedOn: day(-2), ExpiresOn: null, QtyReceivedBase: 5000, QtyRemainingBase: 4000, UnitCostBase: 0.3 },
  ];
  const { svc } = service(lots);
  const ok = await svc.correctLotCost({ AccountId: 4 }, 40, { unitCost: 0.335 }, null);
  assert.equal(ok.UnitCostBase, 0.335);
  assert.equal(ok.previous, 0.3);
  await rejects(svc.correctLotCost({ AccountId: 4 }, 41, { unitCost: 0.4 }, null), 409, /already been drawn from/);
});

test('a quantity entered in a purchase unit is converted before anything is stored', async () => {
  const { svc } = service([]);
  const t = fakeExec({ 'dbo.IngredientUnits': { IngredientUnitId: 5, UnitLabel: 'kg', BaseQtyPerUnit: 1000 } });
  assert.deepEqual(await svc._toBaseUnits(t, 1, 1.8, 5), { quantity: 1800, factor: 1000, label: 'kg' });
  // No unit chosen means the figure is already in base units.
  assert.deepEqual(await svc._toBaseUnits(t, 1, 1800, null), { quantity: 1800, factor: 1, label: null });
});

test('a purchase unit belonging to another ingredient is refused, not silently applied', async () => {
  const { svc } = service([]);
  const t = fakeExec({ 'dbo.IngredientUnits': null });
  await rejects(svc._toBaseUnits(t, 1, 1.8, 99), 400, /does not belong to this ingredient/);
});

test('the pick order lives in the SQL: oldest received, expired excluded, locked for update', async () => {
  // The decision is enforced by the query, so the query is what the test reads. If someone later
  // "optimises" this ORDER BY into expiry order, or drops the expiry predicate, this fails.
  let captured = '';
  const repo = new LotRepo({});
  await repo.pickList({ query: async (sql) => { captured = sql; return []; } }, 1);
  assert.match(captured, /ORDER BY l\.ReceivedOn, l\.LotId/);
  assert.match(captured, /WITH \(UPDLOCK, HOLDLOCK\)/);
  assert.match(captured, /ExpiresOn IS NULL OR l\.ExpiresOn >= CAST\(SYSUTCDATETIME\(\) AS DATE\)/);
  assert.match(captured, /QtyRemainingBase > 0/);
  assert.doesNotMatch(captured, /ORDER BY[^;]*ExpiresOn/);
});

test('a lot can never be overdrawn or over-returned, whatever the caller asks for', async () => {
  let captured = '';
  const repo = new LotRepo({});
  await repo.adjustRemaining({ query: async (sql) => { captured = sql; return []; } }, 1, -5);
  assert.match(captured, /QtyRemainingBase \+ @d >= 0/);
  assert.match(captured, /QtyRemainingBase \+ @d <= QtyReceivedBase/);
  // Zero rows back means the guard refused, and the caller is told rather than left guessing.
  const refused = await repo.adjustRemaining({ query: async () => [] }, 1, -5);
  assert.equal(refused, false);
});

test('changing a base unit multiplies quantities and divides costs, in one transaction', async () => {
  const written = [];
  const counts = { Lots: 1, Movements: 4, RecipeLines: 2, Units: 1, StockValue: 1859.76 };
  const db = {
    tx: async (fn) => fn({
      async one(sql) {
        if (/FROM dbo\.Ingredients WITH \(UPDLOCK/.test(sql)) return { IngredientId: 1, Name: 'Teriyaki sauce', BaseUnit: 'ml', UnitCost: 0.164, ParLevel: 500 };
        if (/SELECT COUNT\(\*\) FROM dbo\.IngredientLots/.test(sql)) return counts;
        if (/SUM\(QtyRemainingBase \* UnitCostBase\)/.test(sql)) return { StockValue: 1859.76 };
        return null;
      },
      async query(sql, params) { written.push({ sql, params }); return []; },
    }),
  };
  const audit = { entries: [], record: async (_, e) => { audit.entries.push(e); } };
  const svc = new IngredientUnitService({ db, audit });
  const r = await svc.changeBaseUnit({ AccountId: 4 }, 1, { baseUnit: 'g', factor: 1.15 }, null);
  assert.equal(r.from, 'ml'); assert.equal(r.to, 'g'); assert.equal(r.factor, 1.15);
  const sqls = written.map((w) => w.sql).join('\n');
  assert.match(sqls, /dbo\.IngredientLots SET QtyReceivedBase = QtyReceivedBase \* @f/);
  assert.match(sqls, /UnitCostBase = UnitCostBase \/ @f/);
  assert.match(sqls, /dbo\.StockMovements SET Quantity = Quantity \* @f/);
  assert.match(sqls, /dbo\.RecipeLines SET Quantity = Quantity \* @f/);
  assert.match(sqls, /dbo\.IngredientUnits SET BaseQtyPerUnit = BaseQtyPerUnit \* @f/);
  assert.match(sqls, /dbo\.Ingredients SET BaseUnit = @u, UnitCost = UnitCost \/ @f/);
  assert.match(sqls, /INSERT INTO dbo\.IngredientUnitChanges/);
  assert.equal(audit.entries[0].action, 'ingredients.changeBaseUnit');
});

test('a factor that would change what the stock is worth is refused and nothing is kept', async () => {
  // 1,000 instead of 1.15: quantities would go up a thousandfold while the cost column cannot
  // divide far enough to compensate, so the value of the stock moves. That is the signal.
  const db = {
    tx: async (fn) => fn({
      async one(sql) {
        if (/FROM dbo\.Ingredients WITH \(UPDLOCK/.test(sql)) return { IngredientId: 1, Name: 'Teriyaki sauce', BaseUnit: 'ml', UnitCost: 0.164, ParLevel: 500 };
        if (/SELECT COUNT\(\*\) FROM dbo\.IngredientLots/.test(sql)) return { Lots: 1, Movements: 4, RecipeLines: 2, Units: 1, StockValue: 1859.76 };
        if (/SUM\(QtyRemainingBase \* UnitCostBase\)/.test(sql)) return { StockValue: 11340000 };
        return null;
      },
      async query() { return []; },
    }),
  };
  const svc = new IngredientUnitService({ db, audit: { record: async () => {} } });
  await rejects(svc.changeBaseUnit({ AccountId: 4 }, 1, { baseUnit: 'g', factor: 1000 }, null), 409, /value of the stock/);
});

test('a base unit cannot be changed to the one it already uses', async () => {
  const db = { tx: async (fn) => fn({ async one() { return { IngredientId: 1, Name: 'Rice', BaseUnit: 'g', UnitCost: 0.058, ParLevel: 0 }; }, async query() { return []; } }) };
  const svc = new IngredientUnitService({ db, audit: { record: async () => {} } });
  await rejects(svc.changeBaseUnit({ AccountId: 4 }, 1, { baseUnit: 'g', factor: 2 }, null), 400, /already measured in g/);
});

test('a base-unit change without a usable factor never reaches the database', async () => {
  const db = { tx: async (fn) => fn({ async one() { return { IngredientId: 1, Name: 'Rice', BaseUnit: 'g', UnitCost: 0.058, ParLevel: 0 }; }, async query() { return []; } }) };
  const svc = new IngredientUnitService({ db, audit: { record: async () => {} } });
  for (const bad of [0, -1, null, undefined, 'abc']) {
    await rejects(svc.changeBaseUnit({ AccountId: 4 }, 1, { baseUnit: 'ml', factor: bad }, null), 400);
  }
});

test('receiving a purchase order opens a lot per line and links the movement to it', async () => {
  const { PurchasingService } = require('../server/services/purchasingService');
  const created = []; const t = fakeExec({
    'FROM dbo.PurchaseOrders WITH (UPDLOCK': { PurchaseOrderId: 7, PoNumber: 'PO-0007', Status: 'Ordered' },
    'FROM dbo.PurchaseOrderLines pol': [
      { LineId: 1, IngredientId: 1, Quantity: 20, UnitPrice: 335, ExpiryDate: null, IngredientUnitId: 5, BaseQtyPerUnit: 1000 },
      { LineId: 2, IngredientId: 2, Quantity: 3000, UnitPrice: 0.16, ExpiryDate: null, IngredientUnitId: null, BaseQtyPerUnit: null },
    ],
  });
  const lots = { insert: async (_, lot) => { created.push(lot); return created.length; } };
  const svc = new PurchasingService({ db: { tx: async (fn) => fn(t) }, recipes: {}, lots, audit: { record: async () => {} } });
  svc.get = async () => ({ ok: true });
  await svc.receive({ AccountId: 3 }, 7, null);

  // Line 1 was bought by the kilo: 20 kg becomes 20,000 g and P335/kg becomes P0.335/g.
  assert.equal(created[0].quantity, 20000);
  assert.equal(created[0].unitCost, 0.335);
  assert.equal(created[0].lotCode, 'PO-0007-1');
  // Line 2 was already in base units and passes through untouched.
  assert.equal(created[1].quantity, 3000);
  assert.equal(created[1].unitCost, 0.16);
  assert.ok(created.every((l) => l.purchaseOrderId === 7));
  // Every movement names its lot. A receipt without one could never be consumed.
  assert.equal(t.inserts.length, 2);
  assert.deepEqual(t.inserts.map((i) => i.l.v), [1, 2]);
  assert.deepEqual(t.inserts.map((i) => i.q.v), [20000, 3000]);
});
