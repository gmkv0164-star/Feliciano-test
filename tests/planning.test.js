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
