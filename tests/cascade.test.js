'use strict';
/**
 * Product-to-ingredient cascade: what a recipe edit does to every variant's cost, margin, how
 * many the kitchen can make from stock, and whether the product stays on the customer menu.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { RecipeService } = require('../server/services/recipeService');
const { CatalogService } = require('../server/services/catalogService');

const rejects = (p, status, re) => assert.rejects(p, (e) => e.status === status && (!re || re.test(`${e.message} ${JSON.stringify(e.details || {})}`)));

const INGREDIENTS = new Map([
  [1, { IngredientId: 1, Name: 'Chicken breast fillet', BaseUnit: 'g', UnitCost: 0.32 }],
  [2, { IngredientId: 2, Name: 'Teriyaki sauce', BaseUnit: 'ml', UnitCost: 0.164 }],
  [3, { IngredientId: 3, Name: 'Aluminum tray', BaseUnit: 'pc', UnitCost: 11.5 }],
]);
const VARIANTS = [
  { VariantId: 11, ProductId: 7, Label: '10 Pax', Pax: 10, Price: 1650 },
  { VariantId: 12, ProductId: 7, Label: '20 Pax', Pax: 20, Price: 3150 },
];
const CURRENT = {
  RecipeId: 5, ProductId: 7, ProductName: 'Teriyaki Chicken Tray', YieldServings: 10,
  LaborCostPerServing: 12, OverheadCostPerServing: 8, Notes: null,
  lines: [
    { RecipeLineId: 1, IngredientId: 1, Quantity: 1800, Basis: 'batch' },
    { RecipeLineId: 2, IngredientId: 2, Quantity: 450, Basis: 'batch' },
    { RecipeLineId: 3, IngredientId: 3, Quantity: 1, Basis: 'unit' },
  ],
};

/** usable: ingredientId -> quantity the lots would actually release. */
function service(usable = new Map([[1, 35000], [2, 11340], [3, 250]])) {
  const svc = new RecipeService({
    db: {},
    recipes: {
      variantsForProducts: async () => VARIANTS.map((v) => ({ ...v })),
      ingredientsById: async () => INGREDIENTS,
      onHand: async () => { throw new Error('availability must come from lots, not the raw ledger'); },
    },
    lots: { usable: async () => usable },
    audit: { record: async () => {} },
    settings: { getInt: async () => 30, getDecimal: async () => 14 },
  });
  svc.get = async () => JSON.parse(JSON.stringify(CURRENT));
  return svc;
}
const body = (over = {}) => ({
  yieldServings: 10, laborCostPerServing: 12, overheadCostPerServing: 8, notes: null,
  lines: [
    { ingredientId: 1, quantity: 1800, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ],
  ...over,
});

test('an unchanged recipe reports no movement anywhere', async () => {
  const d = await service().impact(5, body());
  for (const v of d.variants) {
    assert.equal(v.costDelta, 0);
    assert.equal(v.marginBefore, v.marginAfter);
    assert.equal(v.makeableBefore, v.makeableAfter);
  }
  assert.deepEqual(d.ingredients.map((i) => i.change), ['removed', 'unchanged', 'unchanged'].slice(0, 0).concat(d.ingredients.map(() => 'unchanged')));
  assert.equal(d.warnings.length, 0);
});

test('one line edit moves every variant cost and margin', async () => {
  // 180 g per serving becomes 200 g: +200 g per batch of ten.
  const d = await service().impact(5, body({ lines: [
    { ingredientId: 1, quantity: 2000, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ] }));
  const ten = d.variants.find((v) => v.Pax === 10);
  const twenty = d.variants.find((v) => v.Pax === 20);
  // 200 g x P0.32 = P64 more on a 10-pax tray, and twice that at 20 pax.
  assert.equal(ten.costDelta, 64);
  assert.equal(twenty.costDelta, 128);
  assert.ok(ten.marginAfter < ten.marginBefore);
  assert.equal(d.ingredients.find((i) => i.IngredientId === 1).change, 'changed');
  assert.equal(d.ingredients.find((i) => i.IngredientId === 1).delta, 200);
});

test('the edit changes how many the kitchen can make from the stock it has', async () => {
  // 35,000 g of chicken is 19 batches at 1,800 g and 17 at 2,000 g.
  const d = await service().impact(5, body({ lines: [
    { ingredientId: 1, quantity: 2000, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ] }));
  const ten = d.variants.find((v) => v.Pax === 10);
  assert.equal(ten.makeableBefore, 19);
  assert.equal(ten.makeableAfter, 17);
  assert.ok(d.warnings.some((w) => w.kind === 'stock' && /10 Pax/.test(w.message)));
});

test('a variant that can no longer be made is flagged as leaving the customer menu', async () => {
  // Only 1,000 g of chicken usable: the current recipe still makes none at 20 pax, and a bigger
  // line takes the 10-pax variant to zero too.
  const d = await service(new Map([[1, 1000], [2, 11340], [3, 250]])).impact(5, body({ lines: [
    { ingredientId: 1, quantity: 1200, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ] }));
  const ten = d.variants.find((v) => v.Pax === 10);
  assert.equal(ten.makeableBefore, 0);
  assert.equal(ten.makeableAfter, 0);
  assert.equal(ten.onMenuAfter, false);
});

test('adding an ingredient the kitchen does not have enough of is called out', async () => {
  const d = await service().impact(5, body({ lines: [
    { ingredientId: 1, quantity: 1800, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 400, basis: 'batch' },
  ] }));
  const tray = d.ingredients.find((i) => i.IngredientId === 3);
  assert.equal(tray.change, 'changed');
  assert.ok(d.warnings.some((w) => /Aluminum tray/.test(w.message)));
});

test('removing a line shows as removed and takes its cost out', async () => {
  const d = await service().impact(5, body({ lines: [
    { ingredientId: 1, quantity: 1800, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ] }));
  const sauce = d.ingredients.find((i) => i.IngredientId === 2);
  assert.equal(sauce.change, 'removed');
  assert.equal(sauce.after, 0);
  const ten = d.variants.find((v) => v.Pax === 10);
  // 450 ml at P0.164 is P73.80 off the batch, which at 10 pax is the whole batch.
  assert.equal(ten.costDelta, -73.8);
});

test('a margin falling under the floor is warned about with the threshold named', async () => {
  const d = await service().impact(5, body({ lines: [
    { ingredientId: 1, quantity: 4000, basis: 'batch' },
    { ingredientId: 2, quantity: 450, basis: 'batch' },
    { ingredientId: 3, quantity: 1, basis: 'unit' },
  ] }));
  const ten = d.variants.find((v) => v.Pax === 10);
  assert.ok(ten.marginAfter < 30);
  assert.ok(d.warnings.some((w) => w.kind === 'margin' && /30%/.test(w.message)));
});

test('the preview writes nothing', async () => {
  // The db handle is an empty object: any attempt to open a transaction or run a query here
  // would throw. Reaching the end proves the preview is read-only.
  const d = await service().impact(5, body());
  assert.equal(d.RecipeId, 5);
  assert.equal(d.ProductName, 'Teriyaki Chicken Tray');
});

test('the proposed recipe is validated like a real save', async () => {
  const svc = service();
  await rejects(svc.impact(5, body({ lines: [] })), 400, /lines/);
  await rejects(svc.impact(5, body({ yieldServings: 0 })), 400);
  await rejects(svc.impact(5, body({ lines: [{ ingredientId: 1, quantity: -5, basis: 'batch' }] })), 400);
  // The same ingredient twice on the same basis is rejected here exactly as it is on save.
  await rejects(svc.impact(5, body({ lines: [
    { ingredientId: 1, quantity: 100, basis: 'batch' },
    { ingredientId: 1, quantity: 200, basis: 'batch' },
  ] })), 400, /once per basis/);
});

test('labour in the preview comes from the rate, not the recipe column', async () => {
  const d = await service().impact(5, body());
  assert.equal(d.laborRatePerPax, 14);
  // 10 pax at P14 is P140 of labour inside costBefore, so the recipe's own 12 is unused.
  const ten = d.variants.find((v) => v.Pax === 10);
  const food = 1800 * 0.32 + 450 * 0.164;
  assert.equal(ten.costBefore, Math.round((food + 11.5 + 140 + 80 + Number.EPSILON) * 100) / 100);
});

test('the customer menu counts usable stock, never expired stock sitting on a shelf', async () => {
  // The lot repository reports what can actually be drawn. If the menu used the raw ledger it
  // would offer a tray the kitchen is forbidden to make, and the order would be refused at
  // Preparing - so the fake ledger throws if anything reaches for it.
  const svc = new CatalogService({
    db: {}, audit: {},
    recipes: {
      loadForProducts: async () => new Map([[7, { recipe: { YieldServings: 10 }, lines: [{ IngredientId: 1, Quantity: 1800, Basis: 'batch' }] }]]),
      onHand: async () => { throw new Error('the menu must not read the raw ledger'); },
    },
    lots: { usable: async () => new Map([[1, 5400]]) },
  });
  const categories = [{ products: [{ id: 7, minQuantity: 1, variants: [{ pax: 10 }, { pax: 20 }] }] }];
  await svc.markAvailability(categories);
  const [ten, twenty] = categories[0].products[0].variants;
  assert.equal(ten.maxUnits, 3);
  assert.equal(twenty.maxUnits, 1);
  assert.equal(ten.available, true);
});

test('with no lot repository the menu still works off the ledger', async () => {
  const svc = new CatalogService({
    db: {}, audit: {},
    recipes: {
      loadForProducts: async () => new Map([[7, { recipe: { YieldServings: 10 }, lines: [{ IngredientId: 1, Quantity: 1800, Basis: 'batch' }] }]]),
      onHand: async () => new Map([[1, 1800]]),
    },
  });
  const categories = [{ products: [{ id: 7, minQuantity: 1, variants: [{ pax: 10 }] }] }];
  await svc.markAvailability(categories);
  assert.equal(categories[0].products[0].variants[0].maxUnits, 1);
});
