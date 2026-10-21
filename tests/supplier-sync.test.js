'use strict';
/**
 * Supplier prices flowing through to costing: what a requote does to every margin, which
 * supplier gets to set an ingredient's cost, and the line that must never be crossed - purchases
 * are cash out, not an expense to subtract from profit a second time.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { SupplierSyncService } = require('../server/services/supplierSyncService');
const { summarize, costSources } = require('../server/services/reportMath');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

// Chicken is bought by the kilo from the preferred supplier and by the 5 kg box from another.
const ITEMS = [
  { SupplierIngredientId: 1, SupplierId: 10, SupplierName: 'Novaliches Meat Supply', IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', CurrentBaseCost: 0.32, CurrentPrice: 320, IsPreferred: true, IngredientUnitId: 5, UnitLabel: 'kg', BaseQtyPerUnit: 1000 },
  { SupplierIngredientId: 2, SupplierId: 11, SupplierName: 'Balintawak Produce', IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', CurrentBaseCost: 0.32, CurrentPrice: 1540, IsPreferred: false, IngredientUnitId: 6, UnitLabel: 'box of 5 kg', BaseQtyPerUnit: 5000 },
  // Quoted per base unit: no purchase unit, so the factor is one.
  { SupplierIngredientId: 3, SupplierId: 11, SupplierName: 'Balintawak Produce', IngredientId: 2, IngredientName: 'Garlic', BaseUnit: 'g', CurrentBaseCost: 0.16, CurrentPrice: 0.16, IsPreferred: true, IngredientUnitId: null, UnitLabel: null, BaseQtyPerUnit: null },
];
const INGREDIENTS = new Map([
  [1, { IngredientId: 1, Name: 'Chicken breast fillet', BaseUnit: 'g', UnitCost: 0.32 }],
  [2, { IngredientId: 2, Name: 'Garlic', BaseUnit: 'g', UnitCost: 0.16 }],
  [3, { IngredientId: 3, Name: 'Aluminum tray', BaseUnit: 'pc', UnitCost: 11.5 }],
]);

function service() {
  const written = [];
  const audit = { entries: [], record: async (_, e) => { audit.entries.push(e); } };
  const exec = {
    async query(sql, params) {
      if (/FROM dbo\.SupplierIngredients si/.test(sql)) {
        const ids = Object.values(params).map((v) => v.v);
        return ITEMS.filter((i) => ids.includes(i.SupplierIngredientId)).map((i) => ({ ...i }));
      }
      written.push({ sql, params });
      return [];
    },
  };
  const svc = new SupplierSyncService({
    db: { ...exec, tx: async (fn) => fn(exec) },
    recipes: {
      loadForProducts: async () => new Map([[7, {
        recipe: { YieldServings: 10, OverheadCostPerServing: 8 },
        lines: [
          { IngredientId: 1, Quantity: 1800, Basis: 'batch' },
          { IngredientId: 3, Quantity: 1, Basis: 'unit' },
        ],
      }]]),
      variantsForProducts: async () => [
        { VariantId: 11, ProductId: 7, ProductName: 'Teriyaki Chicken Tray', Label: '10 Pax', Pax: 10, Price: 1650 },
        { VariantId: 12, ProductId: 7, ProductName: 'Teriyaki Chicken Tray', Label: '20 Pax', Pax: 20, Price: 3150 },
      ],
      ingredientsById: async () => INGREDIENTS,
    },
    settings: { getInt: async () => 30, getDecimal: async () => 14 },
    audit,
  });
  return { svc, written, audit };
}

test('a price quoted per kilo is converted before it touches a cost per gram', async () => {
  const { svc } = service();
  const d = await svc.requoteImpact({ changes: [{ supplierIngredientId: 1, unitPrice: 395 }] });
  const row = d.items[0];
  assert.equal(row.quotedIn, 'kg');
  assert.equal(row.baseQtyPerUnit, 1000);
  assert.equal(row.perBaseBefore, 0.32);
  // P395 a kilo is P0.395 a gram, not P395 a gram.
  assert.equal(row.perBaseAfter, 0.395);
  assert.equal(row.percentChange, 23.44);
});

test('a price already quoted per base unit passes through with a factor of one', async () => {
  const { svc } = service();
  const d = await svc.requoteImpact({ changes: [{ supplierIngredientId: 3, unitPrice: 0.19 }] });
  assert.equal(d.items[0].baseQtyPerUnit, 1);
  assert.equal(d.items[0].perBaseAfter, 0.19);
});

test('the requote moves every variant that uses the ingredient', async () => {
  const { svc } = service();
  const d = await svc.requoteImpact({ changes: [{ supplierIngredientId: 1, unitPrice: 395 }] });
  const ten = d.variants.find((v) => v.Pax === 10);
  const twenty = d.variants.find((v) => v.Pax === 20);
  // 1,800 g moving from P0.32 to P0.395 is P135 more on a 10-pax tray.
  assert.equal(ten.costDelta, 135);
  assert.equal(twenty.costDelta, 270);
  assert.ok(ten.marginAfter < ten.marginBefore);
  assert.equal(d.ingredientsAffected, 1);
  assert.equal(d.productsAffected, 1);
});

test('only the preferred supplier sets what an ingredient costs', async () => {
  const { svc } = service();
  // Item 2 is the same ingredient from a supplier that is not preferred.
  const d = await svc.requoteImpact({ changes: [{ supplierIngredientId: 2, unitPrice: 1800 }] });
  assert.equal(d.items[0].setsStandardCost, false);
  assert.equal(d.ingredientsAffected, 0);
  assert.equal(d.variants.length, 0);
  assert.ok(d.warnings.some((w) => /not the preferred supplier/.test(w.message)));
});

test('a margin falling under the floor is named with the threshold', async () => {
  const { svc } = service();
  const d = await svc.requoteImpact({ changes: [{ supplierIngredientId: 1, unitPrice: 900 }] });
  const ten = d.variants.find((v) => v.Pax === 10);
  assert.ok(ten.belowFloor);
  assert.ok(d.warnings.some((w) => w.kind === 'margin' && /30%/.test(w.message)));
});

test('the preview writes nothing', async () => {
  const { svc, written } = service();
  await svc.requoteImpact({ changes: [{ supplierIngredientId: 1, unitPrice: 395 }] });
  assert.equal(written.length, 0);
});

test('applying writes the supplier price, and the ingredient cost only when preferred', async () => {
  const { svc, written, audit } = service();
  const r = await svc.applyRequote({ AccountId: 4 }, { changes: [
    { supplierIngredientId: 1, unitPrice: 395 },
    { supplierIngredientId: 2, unitPrice: 1800 },
  ] }, null);
  assert.equal(r.applied, 2);
  assert.equal(r.standardCostsUpdated, 1);
  const supplierWrites = written.filter((w) => /UPDATE dbo\.SupplierIngredients/.test(w.sql));
  const ingredientWrites = written.filter((w) => /UPDATE dbo\.Ingredients/.test(w.sql));
  assert.equal(supplierWrites.length, 2);
  assert.equal(ingredientWrites.length, 1);
  // The stored rate keeps full precision: P395 / 1000 is exactly 0.395.
  assert.equal(ingredientWrites[0].params.cost.v, 0.395);
  assert.equal(audit.entries[0].action, 'supplierItems.requote');
});

test('applying never restates stock already received', async () => {
  const { svc, written } = service();
  await svc.applyRequote({ AccountId: 4 }, { changes: [{ supplierIngredientId: 1, unitPrice: 395 }] }, null);
  // No lot is touched. A lot keeps the price it was bought at, so past orders stay reconcilable.
  assert.equal(written.filter((w) => /IngredientLots/.test(w.sql)).length, 0);
});

test('two preferred suppliers for one ingredient is a conflict, not a coin toss', async () => {
  const { svc } = service();
  const items = [...ITEMS];
  items[1] = { ...items[1], IsPreferred: true };
  svc.db.query = async (sql, params) => {
    if (/FROM dbo\.SupplierIngredients si/.test(sql)) {
      const ids = Object.values(params).map((v) => v.v);
      return items.filter((i) => ids.includes(i.SupplierIngredientId)).map((i) => ({ ...i }));
    }
    return [];
  };
  const d = await svc.requoteImpact({ changes: [
    { supplierIngredientId: 1, unitPrice: 395 },
    { supplierIngredientId: 2, unitPrice: 1800 },
  ] });
  assert.ok(d.warnings.some((w) => w.kind === 'conflict' && /preferred supplier/.test(w.message)));
});

test('the batch is validated before anything is read', async () => {
  const { svc } = service();
  await rejects(svc.requoteImpact({ changes: [] }), 400, /between 1 and 200/);
  await rejects(svc.requoteImpact({}), 400);
  await rejects(svc.requoteImpact({ changes: [{ supplierIngredientId: 1, unitPrice: -5 }] }), 400);
  // The same supplier item twice would make the result depend on ordering.
  await rejects(svc.requoteImpact({ changes: [
    { supplierIngredientId: 1, unitPrice: 395 },
    { supplierIngredientId: 1, unitPrice: 400 },
  ] }), 400, /only once/);
});

test('an unknown supplier item is refused rather than silently skipped', async () => {
  const { svc } = service();
  await rejects(svc.requoteImpact({ changes: [{ supplierIngredientId: 999, unitPrice: 10 }] }), 404);
});

test('purchases are cash out and never reduce profit a second time', () => {
  // The report hands summarize() only what was sold. A month of heavy stocking up must not make
  // the shop look unprofitable: the stock is on the shelf and becomes a cost when it is cooked.
  const rows = [{ at: '2026-10-10', revenue: 1650, food: 800, packaging: 12, labor: 140, overhead: 80 }];
  const s = summarize(rows, { labor: 0, other: 0 });
  assert.equal(s.revenue, 1650);
  assert.equal(s.foodCost, 800);
  assert.equal(s.netProfitEstimate, 618);
  // Whatever was spent on suppliers, none of these figures move. Purchases live beside them.
  const c = costSources(rows, { labor: 0, other: 0, productionOverhead: 0 });
  assert.equal(c.laborFromExpenses, 0);
  assert.equal(c.doubleCounted.labor, false);
});

test('the report never posts purchases through the expense path', async () => {
  // A guard on intent: if someone later routes received purchase orders into dbo.Expenses, the
  // operating figures summarize() reads would start carrying food cost that is already in `food`.
  const fs = require('node:fs');
  const src = fs.readFileSync(require('node:path').join(__dirname, '..', 'server', 'services', 'reportService.js'), 'utf8');
  // Exactly the block that builds `operating`, which is the only thing summarize() subtracts
  // besides the recipe costs of what was sold. Purchases must never appear inside it.
  const start = src.indexOf('const operating =');
  const end = src.indexOf('// What actually left the bank');
  assert.ok(start > 0 && end > start, 'could not locate the operating-expense block');
  const operatingBlock = src.slice(start, end);
  assert.ok(!/PurchaseOrder/i.test(operatingBlock), 'purchases must not feed the operating-expense totals');
  // And the figure is reported, just not deducted.
  assert.match(src, /purchases,/);
  assert.match(src, /Not deducted from profit/);
});
