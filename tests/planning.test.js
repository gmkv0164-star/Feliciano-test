'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { costVariant, requirementsForItem } = require('../server/services/costing');
const { buildPlan } = require('../server/services/productionPlanner');
const { suggestPurchases } = require('../server/services/purchasingPlanner');
const { groupSales, summarize } = require('../server/services/reportMath');

const recipe = { RecipeId: 1, ProductId: 10, YieldServings: 10, LaborCostPerServing: 5, OverheadCostPerServing: 3 };
const lines = [
  { IngredientId: 1, Quantity: 2000, Basis: 'batch' }, { IngredientId: 2, Quantity: 500, Basis: 'batch' }, { IngredientId: 3, Quantity: 1, Basis: 'unit' },
];
const ings = new Map([
  [1, { IngredientId: 1, Name: 'Chicken', Category: 'poultry', BaseUnit: 'g', UnitCost: 0.25 }],
  [2, { IngredientId: 2, Name: 'Sauce', Category: 'sauce', BaseUnit: 'ml', UnitCost: 0.1 }],
  [3, { IngredientId: 3, Name: 'Tray container', Category: 'packaging', BaseUnit: 'pc', UnitCost: 12 }],
]);

// Labour is no longer taken from the recipe. It is one business-wide rate per pax, passed in
// from the 'labor.cost_per_pax' setting, so that raising it is a single edit rather than a pass
// over every recipe. The old per-recipe figure here was 5 per serving; the rate replaces it.
const LABOR_RATE = 5;

test('costing: tray (10 pax) food, packaging, labor, overhead, profit, food-cost %, margin %', () => {
  const c = costVariant(recipe, lines, ings, { Pax: 10, Price: 1260 }, LABOR_RATE);
  assert.equal(c.food, 550); assert.equal(c.packaging, 12); assert.equal(c.labor, 50); assert.equal(c.overhead, 30);
  assert.equal(c.total, 642); assert.equal(c.grossProfit, 618); assert.equal(c.foodCostPct, 43.65); assert.equal(c.marginPct, 49.05); assert.equal(c.costPerServing, 64.2);
});
test('costing: single pack (pax 1)', () => {
  const c = costVariant(recipe, lines, ings, { Pax: 1, Price: 230 }, LABOR_RATE);
  assert.equal(c.total, 75); assert.equal(c.grossProfit, 155); assert.equal(c.marginPct, 67.39);
});
test('costing: zero price does not divide by zero', () => {
  const c = costVariant(recipe, lines, ings, { Pax: 1, Price: 0 }, LABOR_RATE); assert.equal(c.marginPct, null); assert.equal(c.foodCostPct, null);
});
test('requirements scale by servings (batch lines) and by units (unit lines)', () => {
  const need = requirementsForItem(recipe, lines, 20, 2);
  assert.equal(need.get(1), 8000); assert.equal(need.get(2), 2000); assert.equal(need.get(3), 2);
});

const row = (o) => ({ OrderId: 1, OrderNo: 'FTC-1', CustomerName: 'Ana', DeliveryAt: '2026-10-11T02:00:00Z', SpecialInstructions: null, Customization: null, ProductId: 10, ProductName: 'Teriyaki Chicken', CategoryKind: 'tray', VariantLabel: '10 Pax', Pax: 10, Quantity: 1, ...o });
test('production: consolidates multiple orders into one list', () => {
  const items = [
    row({ OrderId: 1, OrderNo: 'A', Pax: 20, VariantLabel: '20 Pax', Quantity: 2 }),
    row({ OrderId: 2, OrderNo: 'B', CustomerName: 'Ben', DeliveryAt: '2026-10-11T01:00:00Z', SpecialInstructions: 'No peppers', Pax: 10, Quantity: 1 }),
    row({ OrderId: 2, OrderNo: 'B', ProductId: 11, ProductName: 'Chicken Bento', CategoryKind: 'meal', VariantLabel: 'Per pack', Pax: 1, Quantity: 30, Customization: 'extra rice' }),
    row({ OrderId: 2, OrderNo: 'B', ProductId: 12, ProductName: 'Mystery', CategoryKind: 'meal', VariantLabel: 'Per pack', Pax: 1, Quantity: 5 }),
  ];
  const recipes = new Map([[10, { recipe, lines }], [11, { recipe: { ...recipe, ProductId: 11, YieldServings: 1 }, lines: [{ IngredientId: 1, Quantity: 150, Basis: 'batch' }] }]]);
  const plan = buildPlan(items, recipes, ings, new Map([[1, 10000]]));
  assert.deepEqual(plan.summary, { orders: 2, trays: 3, mealPacks: 35, totalServings: 40 + 10 + 30 + 5 });
  const chicken = plan.requirements.find((r) => r.IngredientId === 1);
  assert.equal(chicken.required, 2000 / 10 * 50 + 150 * 30); // 10000 + 4500
  assert.equal(chicken.onHand, 10000); assert.equal(chicken.shortage, 4500);
  assert.equal(plan.cookingList.find((c) => c.ProductId === 10).totalServings, 50);
  assert.deepEqual(plan.productsWithoutRecipe, ['Mystery']);
  assert.equal(plan.packingList[0].OrderNo, 'B'); // earlier delivery first
  assert.equal(plan.orderNotes.length, 1); assert.ok(plan.orderNotes[0].customizations[0].includes('extra rice'));
  assert.ok(plan.sauceAndSideRequirements.some((r) => r.Name === 'Sauce')); assert.ok(plan.packagingRequirements.some((r) => r.Name === 'Tray container'));
  assert.ok(plan.prepList.every((r) => ['meat', 'poultry', 'seafood', 'vegetable', 'dairy'].includes(r.Category)));
  assert.ok(!JSON.stringify(plan).includes('UnitCost'), 'no costs in the kitchen plan');
});

test('purchasing: need + par - stock, grouped by preferred supplier, no price comparison', () => {
  const inv = [
    { IngredientId: 1, Name: 'Chicken', BaseUnit: 'g', Category: 'poultry', ParLevel: 500 },
    { IngredientId: 2, Name: 'Sauce', BaseUnit: 'ml', Category: 'sauce', ParLevel: 500 },
    { IngredientId: 3, Name: 'Tray', BaseUnit: 'pc', Category: 'packaging', ParLevel: 10 },
    { IngredientId: 4, Name: 'Plenty', BaseUnit: 'g', Category: 'dry goods', ParLevel: 10 },
  ];
  const r = suggestPurchases(inv, new Map([[1, 8000]]), new Map([[1, 3000], [2, 100], [3, 50], [4, 5000]]), new Map([[1, { SupplierId: 7, SupplierName: 'Meat Co', UnitPrice: 0.22 }]]));
  const byName = Object.fromEntries(r.lines.map((l) => [l.Name, l]));
  assert.equal(byName.Chicken.suggestedQuantity, 5500); assert.equal(byName.Chicken.reason, 'shortage');
  assert.equal(byName.Sauce.suggestedQuantity, 400); assert.equal(byName.Sauce.reason, 'below par');
  assert.ok(!byName.Tray && !byName.Plenty);
  assert.equal(r.shoppingList.length, 2); assert.equal(r.shoppingList.find((g) => g.SupplierId === 7).lines.length, 1);
  assert.equal(r.shoppingList.find((g) => g.SupplierId === null).SupplierName, 'No preferred supplier');
});

test('reports: day/week/month grouping in Philippine time, gross and net profit', () => {
  const rows = [
    { at: '2026-10-09T17:00:00Z', revenue: 1000, food: 300, packaging: 50, labor: 100, overhead: 50 }, // 10 Oct 01:00 PHT
    { at: '2026-10-10T03:00:00Z', revenue: 500, food: 150, packaging: 25, labor: 50, overhead: 25 },
    { at: '2026-10-04T03:00:00Z', revenue: 200, food: 60, packaging: 10, labor: 20, overhead: 10 },
  ];
  const daily = groupSales(rows, 'day'); assert.deepEqual(daily.map((d) => [d.period, d.revenue, d.orders]), [['2026-10-04', 200, 1], ['2026-10-10', 1500, 2]]);
  assert.deepEqual(groupSales(rows, 'week').map((d) => d.period), ['2026-09-28', '2026-10-05']);
  assert.deepEqual(groupSales(rows, 'month').map((d) => [d.period, d.revenue]), [['2026-10', 1700]]);
  const s = summarize(rows.slice(0, 1), { labor: 20, other: 30 });
  assert.deepEqual(s, { revenue: 1000, foodCost: 300, packagingCost: 50, laborCost: 120, overhead: 80, grossProfit: 530, netProfitEstimate: 450 });
});

test('costing: the labour rate is the only source of labour, not the recipe', () => {
  // The recipe still carries LaborCostPerServing (dropping the column would destroy history),
  // but nothing reads it. Passing no rate must yield no labour, whatever the recipe says.
  const withRecipeOnly = costVariant(recipe, lines, ings, { Pax: 10, Price: 1260 });
  assert.equal(withRecipeOnly.labor, 0);
  // And the rate scales by pax, which is what "P14 per pax" means.
  assert.equal(costVariant(recipe, lines, ings, { Pax: 10, Price: 1260 }, 14).labor, 140);
  assert.equal(costVariant(recipe, lines, ings, { Pax: 50, Price: 6000 }, 14).labor, 700);
});

// ---- Stock flags and the look-ahead ----
const { flagStock, buildOutlook } = require('../server/services/productionPlanner');
const { ProductionService } = require('../server/services/productionService');

test('production: dishes and orders that use a short ingredient are flagged', () => {
  const recipes = new Map([[10, { recipe, lines }], [11, { recipe: { ...recipe, ProductId: 11, YieldServings: 1 }, lines: [{ IngredientId: 2, Quantity: 50, Basis: 'batch' }] }]]);
  const items = [row({ OrderId: 1, OrderNo: 'A', CurrentStatus: 'Confirmed' }), row({ OrderId: 2, OrderNo: 'B', CurrentStatus: 'Confirmed', ProductId: 11, ProductName: 'Sauce Cup', CategoryKind: 'meal', Pax: 1, Quantity: 2 })];
  // Chicken (1) is out entirely; sauce (2) and trays (3) are plentiful.
  const plan = flagStock(buildPlan(items, recipes, ings, new Map([[2, 99999], [3, 50]])), recipes);
  assert.deepEqual(plan.cookingList.find((c) => c.ProductId === 10).blockedBy, ['Chicken']);
  assert.deepEqual(plan.cookingList.find((c) => c.ProductId === 11).blockedBy, []);
  assert.deepEqual(plan.packingList.find((o) => o.OrderNo === 'A').atRisk, ['Teriyaki Chicken']);
  assert.deepEqual(plan.packingList.find((o) => o.OrderNo === 'B').atRisk, []);
  assert.deepEqual(plan.stockAlerts, { outOfStock: ['Chicken'], short: [], dishesAtRisk: ['Teriyaki Chicken'] });
});

test('production: an order already Preparing is never flagged, because its stock already left', () => {
  const recipes = new Map([[10, { recipe, lines }]]);
  const items = [row({ OrderId: 1, OrderNo: 'A', CurrentStatus: 'Preparing' })];
  const plan = flagStock(buildPlan(items, recipes, ings, new Map()), recipes);
  assert.deepEqual(plan.packingList[0].atRisk, []);
  assert.deepEqual(plan.cookingList[0].blockedBy, []);
});

const lot = (qty, expiresOn = null) => ({ qty, expiresOn });
const chickenOnly = new Map([[10, { recipe, lines: [{ IngredientId: 1, Quantity: 2000, Basis: 'batch' }] }]]); // 200 g per serving

test('look-ahead: stock runs forward, so the second day sees what the first day used', () => {
  const day = (date, status) => ({ date, items: [row({ OrderId: date.length, CurrentStatus: status })] }); // 10 pax = 2000 g
  const out = buildOutlook([day('2026-11-09', 'Confirmed'), day('2026-11-10', 'Confirmed')], chickenOnly, ings, new Map([[1, [lot(3000)]]]));
  assert.deepEqual(out[0].shortages, []);
  assert.equal(out[1].shortages.length, 1);
  assert.equal(out[1].shortages[0].available, 1000); assert.equal(out[1].shortages[0].shortage, 1000);
});

test('look-ahead: a lot that expires before the day is not counted for that day', () => {
  const lots = new Map([[1, [lot(5000, '2026-11-09')]]]);
  const out = buildOutlook([
    { date: '2026-11-09', items: [] },
    { date: '2026-11-10', items: [row({ CurrentStatus: 'Confirmed' })] },
  ], chickenOnly, ings, lots);
  assert.equal(out[1].shortages[0].available, 0, 'expired on the 9th, so unusable on the 10th');
  assert.equal(lots.get(1)[0].qty, 5000, 'the caller\'s lots are never mutated');
});

test('look-ahead: pending orders are counted and warned about, but never draw stock', () => {
  const out = buildOutlook([
    { date: '2026-11-09', items: [row({ OrderId: 1, CurrentStatus: 'Pending' })] },
    { date: '2026-11-10', items: [row({ OrderId: 2, CurrentStatus: 'Confirmed' })] },
  ], chickenOnly, ings, new Map([[1, [lot(2500)]]]));
  assert.equal(out[0].orders, 0); assert.equal(out[0].pendingOrders, 1);
  assert.deepEqual(out[0].shortages, []); assert.deepEqual(out[0].ifPendingConfirmed, []);
  assert.deepEqual(out[1].shortages, [], 'the pending order on the 9th did not take the 10th\'s chicken');
});

test('look-ahead: preparing and packed orders are counted but already drew their stock', () => {
  const out = buildOutlook([{ date: '2026-11-09', items: [row({ OrderId: 1, CurrentStatus: 'Preparing' }), row({ OrderId: 2, CurrentStatus: 'Packed' })] }], chickenOnly, ings, new Map());
  assert.equal(out[0].orders, 2); assert.equal(out[0].servings, 20); assert.deepEqual(out[0].shortages, []);
  assert.deepEqual(out[0].byStatus, { Pending: 0, Confirmed: 0, Preparing: 1, Packed: 1 });
});

test('look-ahead: contains no prices or costs (staff can see it)', () => {
  const out = buildOutlook([{ date: '2026-11-09', items: [row({ CurrentStatus: 'Confirmed' })] }], new Map([[10, { recipe, lines }]]), ings, new Map());
  assert.ok(!/UnitCost|Price|Total|Cost/.test(JSON.stringify(out)));
});

test('look-ahead service: groups orders by the Philippine delivery day and caps the range', async () => {
  const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
  // 23:30 PHT tonight is still today in Manila, even though it is a different UTC date at some hours.
  const lateTonight = new Date(`${today}T15:30:00Z`).toISOString();
  const calls = [];
  const db = { query: async (sql, params) => { calls.push({ sql, params }); return [row({ OrderId: 7, CurrentStatus: 'Confirmed', DeliveryAt: lateTonight })]; } };
  const svc = new ProductionService({
    db,
    recipes: { loadForProducts: async () => chickenOnly, ingredientsById: async () => ings, onHand: async () => new Map([[1, 5000]]) },
    lots: { openLots: async () => [{ IngredientId: 1, QtyRemainingBase: 5000, ExpiresOn: null, ReceivedOn: new Date('2026-11-01') }] },
  });
  const r = await svc.upcoming('999');
  assert.equal(r.days, 14); assert.equal(r.outlook.length, 14); assert.equal(r.from, today);
  assert.equal(r.outlook[0].orders, 1);
  assert.ok(calls[0].sql.includes("'Pending'"), 'pending orders are fetched for the look-ahead');
  assert.ok(!calls[0].sql.includes('Cancelled'), 'cancelled orders never reach the kitchen');
  assert.equal((await svc.upcoming('abc')).days, 7, 'nonsense falls back to a week');
});

test('daily sheet: expired lots are not counted as on hand', async () => {
  const svc = new ProductionService({
    db: { query: async () => [row({ CurrentStatus: 'Confirmed' })], one: async () => ({ n: 0 }) },
    recipes: { loadForProducts: async () => chickenOnly, ingredientsById: async () => ings, onHand: async () => new Map([[1, 9000]]) },
    lots: { balances: async () => new Map([[1, { usable: 500, expired: 8500 }]]) },
  });
  const p = await svc.plan('2026-11-09');
  const chicken = p.requirements.find((r) => r.IngredientId === 1);
  assert.equal(chicken.onHand, 500); assert.equal(chicken.expired, 8500); assert.equal(chicken.shortage, 1500);
  assert.deepEqual(p.cookingList[0].blockedBy, ['Chicken']);
});
