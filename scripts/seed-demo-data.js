'use strict';
/**
 * Demo dataset for client walkthroughs: suppliers, supplier items, ingredients with Philippine
 * market costs, a recipe for every product on the menu, opening stock, purchase orders,
 * operating expenses and corporate customers.
 *
 * Idempotent: every insert is guarded, so running it twice changes nothing.
 * Refuses to run when NODE_ENV=production.
 *
 * Costs are realistic Metro Manila wholesale prices for a demonstration, not the shop's
 * audited figures. Replace them with real supplier prices before the system is used for
 * actual costing decisions.
 *
 *   node scripts/seed-demo-data.js
 */
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');
const { p } = require('../server/infra/params');

const day = (offset) => {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return d.toISOString().slice(0, 10);
};

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------
const SUPPLIERS = [
  ['Novaliches Meat Trading', 'Ronnie Bautista', '0917 412 8830', 'orders@novameat.ph', 'Stall 12, Novaliches Public Market, Quezon City', 'Deliveries Tue and Fri before 7am. Pays on delivery.'],
  ['Dagupan Fresh Seafoods', 'Liza Mangahas', '0918 330 7741', 'dagupanfresh@gmail.com', 'Blk 4, Commonwealth Market, Quezon City', 'Bangus and cream dory delivered iced. Order one day ahead.'],
  ['Balintawak Vegetable Trading', 'Mang Tonio Reyes', '0905 772 1164', null, 'Balintawak Market, Quezon City', 'Best prices before 5am. Price moves with the weather.'],
  ['Puregold Novaliches (Wholesale)', 'Store account', '(02) 8123 4567', null, 'Quirino Highway, Novaliches, Quezon City', 'Rice, sauces, dry goods and dairy. Wholesale account under the business name.'],
  ['QC Packaging Supplies', 'Grace Lim', '0920 118 9043', 'sales@qcpackaging.ph', 'Congressional Ave., Project 8, Quezon City', 'Trays, boxes and cutlery. Minimum order 100 pieces per item.'],
];

const SUPPLIER_BY_CATEGORY = {
  meat: 'Novaliches Meat Trading',
  poultry: 'Novaliches Meat Trading',
  seafood: 'Dagupan Fresh Seafoods',
  vegetable: 'Balintawak Vegetable Trading',
  rice: 'Puregold Novaliches (Wholesale)',
  sauce: 'Puregold Novaliches (Wholesale)',
  'dry goods': 'Puregold Novaliches (Wholesale)',
  dairy: 'Puregold Novaliches (Wholesale)',
  packaging: 'QC Packaging Supplies',
};

// ---------------------------------------------------------------------------
// Ingredients: [name, category, baseUnit, cost per base unit (PHP), par level, tracks expiry]
// ---------------------------------------------------------------------------
const INGREDIENTS = [
  ['Ox tongue (lengua)', 'meat', 'g', 0.78, 5000, true],
  ['Pork shoulder (kasim)', 'meat', 'g', 0.32, 6000, true],
  ['Pork belly (liempo)', 'meat', 'g', 0.38, 3000, true],
  ['Beef sirloin', 'meat', 'g', 0.52, 5000, true],
  ['Beef tapa slices', 'meat', 'g', 0.46, 2500, true],
  ['Ham slices', 'meat', 'g', 0.45, 1000, true],
  ['Chicken breast fillet', 'poultry', 'g', 0.26, 6000, true],
  ['Chicken quarter leg', 'poultry', 'g', 0.22, 6000, true],
  ['Bangus belly (boneless)', 'seafood', 'g', 0.30, 5000, true],
  ['Cream dory fillet', 'seafood', 'g', 0.28, 3000, true],
  ['Tuna flakes in oil', 'seafood', 'g', 0.35, 1200, true],
  ['Bell peppers', 'vegetable', 'g', 0.16, 1500, true],
  ['Red onion', 'vegetable', 'g', 0.09, 3000, true],
  ['Garlic (peeled)', 'vegetable', 'g', 0.18, 1500, true],
  ['Carrots', 'vegetable', 'g', 0.08, 2000, true],
  ['Potatoes', 'vegetable', 'g', 0.07, 3000, true],
  ['Button mushrooms', 'vegetable', 'g', 0.32, 2000, true],
  ['Green olives', 'vegetable', 'g', 0.65, 1200, true],
  ['Green papaya (for atsara)', 'vegetable', 'g', 0.06, 1500, true],
  ['Spinach', 'vegetable', 'g', 0.20, 500, true],
  ['Jasmine rice (raw)', 'rice', 'g', 0.058, 20000, false],
  ['Teriyaki sauce', 'sauce', 'ml', 0.14, 3000, false],
  ['Soy sauce', 'sauce', 'ml', 0.06, 3000, false],
  ['Cane vinegar', 'sauce', 'ml', 0.04, 3000, false],
  ['Oyster sauce', 'sauce', 'ml', 0.18, 1500, false],
  ['Tomato sauce', 'sauce', 'ml', 0.09, 4000, false],
  ['Calamansi juice', 'sauce', 'ml', 0.12, 1500, false],
  ['Silab sauce base', 'sauce', 'ml', 0.22, 2000, false],
  ['Curry sauce base', 'sauce', 'ml', 0.20, 1000, false],
  ['Asado sauce base', 'sauce', 'ml', 0.19, 2000, false],
  ['Gravy base', 'sauce', 'ml', 0.10, 1000, false],
  ['Mushroom cream sauce base', 'sauce', 'ml', 0.26, 2000, false],
  ['All-purpose cream', 'dairy', 'ml', 0.28, 2500, true],
  ['Butter', 'dairy', 'g', 0.52, 1000, true],
  ['Cheese slices', 'dairy', 'pc', 6.50, 200, true],
  ['Eggs', 'dairy', 'pc', 8.50, 400, true],
  ['Salted egg', 'dairy', 'pc', 14.00, 150, true],
  ['Cooking oil', 'dry goods', 'ml', 0.12, 6000, false],
  ['Spaghetti pasta', 'dry goods', 'g', 0.11, 5000, false],
  ['Sandwich loaf bread (per slice)', 'dry goods', 'pc', 3.20, 400, false],
  ['Pandesal', 'dry goods', 'pc', 4.00, 200, false],
  ['Brown sugar', 'dry goods', 'g', 0.07, 2000, false],
  ['Salt', 'dry goods', 'g', 0.03, 1000, false],
  ['Ground black pepper', 'dry goods', 'g', 0.90, 300, false],
  ['Coffee beans (cold brew)', 'dry goods', 'g', 1.10, 1000, false],
  ['Mango panna cotta cup', 'dry goods', 'pc', 22.00, 200, true],
  ['Bottled water 350ml', 'dry goods', 'pc', 9.50, 400, false],
  ['Aluminum tray with lid', 'packaging', 'pc', 32.00, 60, false],
  ['Bento box with lid', 'packaging', 'pc', 7.50, 400, false],
  ['Meal box (corporate)', 'packaging', 'pc', 6.80, 600, false],
  ['Merienda box', 'packaging', 'pc', 8.20, 400, false],
  ['Paper bag', 'packaging', 'pc', 2.50, 500, false],
  ['Plastic cup with lid 16oz', 'packaging', 'pc', 4.80, 300, false],
  ['Disposable cutlery set', 'packaging', 'pc', 3.50, 800, false],
  ['Sauce cup 2oz', 'packaging', 'pc', 1.20, 800, false],
];

// Opening stock is par level x this multiplier, except where listed in LOW_STOCK below.
// Six is chosen so that even a 50-pax party tray (the largest sellable unit) can be started
// without hitting the shortage guard during a demonstration.
const STOCK_MULTIPLIER = 6;

// Deliberately left below par so the Low stock panel and the par-level flags have something
// to show. None of these are used by any recipe in quantity, so no demo order can be blocked.
const LOW_STOCK = { Pandesal: 40, Spinach: 120, 'Coffee beans (cold brew)': 400 };

// ---------------------------------------------------------------------------
// Recipes: [category, product, yieldServings, labor/serving, overhead/serving, lines]
// Line basis: 'batch' = quantity feeds YieldServings and scales with servings sold.
//             'unit'  = quantity is per sellable pack or tray, regardless of pax.
// ---------------------------------------------------------------------------
const TRAY = 'Premium Group Tray';
const BENTO = 'Premium Bento';
const CORPORATE = 'Corporate and Staff Meals';
const MERIENDA = 'Merienda on the Go';
const ADDON = 'Add-ons';

const RECIPES = [
  // Party trays: quantities feed 10 servings; one tray per sellable unit.
  [TRAY, "Silab's Lengua Consetta", 10, 18, 8, [
    ['Ox tongue (lengua)', 2500, 'batch'], ['All-purpose cream', 500, 'batch'], ['Button mushrooms', 400, 'batch'],
    ['Green olives', 200, 'batch'], ['Red onion', 150, 'batch'], ['Butter', 100, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Teriyaki Chicken', 10, 14, 7, [
    ['Chicken breast fillet', 2400, 'batch'], ['Teriyaki sauce', 700, 'batch'], ['Bell peppers', 300, 'batch'],
    ['Red onion', 150, 'batch'], ['Cooking oil', 120, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Bangus Steak', 10, 15, 7, [
    ['Bangus belly (boneless)', 2600, 'batch'], ['Soy sauce', 250, 'batch'], ['Calamansi juice', 200, 'batch'],
    ['Red onion', 250, 'batch'], ['Cooking oil', 150, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Chicken Inasal', 10, 14, 8, [
    ['Chicken quarter leg', 3000, 'batch'], ['Silab sauce base', 500, 'batch'], ['Calamansi juice', 200, 'batch'],
    ['Garlic (peeled)', 100, 'batch'], ['Cooking oil', 120, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Pollo Guisado', 10, 15, 7, [
    ['Chicken breast fillet', 2300, 'batch'], ['Tomato sauce', 700, 'batch'], ['Potatoes', 500, 'batch'],
    ['Carrots', 400, 'batch'], ['Green olives', 150, 'batch'], ['Bell peppers', 200, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Beef w/ Mushroom', 10, 16, 8, [
    ['Beef sirloin', 2300, 'batch'], ['Button mushrooms', 500, 'batch'], ['Mushroom cream sauce base', 600, 'batch'],
    ['Green olives', 150, 'batch'], ['Butter', 100, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
  [TRAY, 'Pork Asado', 10, 14, 7, [
    ['Pork shoulder (kasim)', 2500, 'batch'], ['Asado sauce base', 600, 'batch'], ['Soy sauce', 200, 'batch'],
    ['Garlic (peeled)', 100, 'batch'], ['Brown sugar', 120, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],

  // Bento: one serving per pack, so batch quantities are per pack.
  [BENTO, 'Lengua Consetta', 1, 12, 5, [
    ['Ox tongue (lengua)', 160, 'batch'], ['All-purpose cream', 40, 'batch'], ['Button mushrooms', 30, 'batch'],
    ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Chicken Teriyaki', 1, 11, 5, [
    ['Chicken breast fillet', 170, 'batch'], ['Teriyaki sauce', 55, 'batch'], ['Bell peppers', 25, 'batch'],
    ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Pork Asado', 1, 11, 5, [
    ['Pork shoulder (kasim)', 170, 'batch'], ['Asado sauce base', 50, 'batch'], ['Jasmine rice (raw)', 90, 'batch'],
    ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Sweet and Sour Fish Fillet', 1, 11, 5, [
    ['Cream dory fillet', 170, 'batch'], ['Tomato sauce', 60, 'batch'], ['Bell peppers', 30, 'batch'],
    ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Beef w/ Mushroom', 1, 12, 5, [
    ['Beef sirloin', 160, 'batch'], ['Button mushrooms', 40, 'batch'], ['Mushroom cream sauce base', 50, 'batch'],
    ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Chicken Inasal', 1, 11, 5, [
    ['Chicken quarter leg', 200, 'batch'], ['Silab sauce base', 40, 'batch'], ['Jasmine rice (raw)', 90, 'batch'],
    ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Bangus Steak', 1, 11, 5, [
    ['Bangus belly (boneless)', 180, 'batch'], ['Soy sauce', 20, 'batch'], ['Calamansi juice', 15, 'batch'],
    ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [BENTO, 'Pork Kaldereta', 1, 11, 5, [
    ['Pork shoulder (kasim)', 170, 'batch'], ['Tomato sauce', 70, 'batch'], ['Potatoes', 40, 'batch'],
    ['Carrots', 30, 'batch'], ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],

  // Corporate and staff meals.
  [CORPORATE, 'Breakfast Combo', 1, 10, 4, [
    ['Beef tapa slices', 110, 'batch'], ['Eggs', 1, 'batch'], ['Green papaya (for atsara)', 40, 'batch'],
    ['Jasmine rice (raw)', 100, 'batch'], ['Garlic (peeled)', 8, 'batch'], ['Meal box (corporate)', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [CORPORATE, 'Lunch & Dinner Combo', 1, 11, 5, [
    ['Pork shoulder (kasim)', 140, 'batch'], ['Soy sauce', 30, 'batch'], ['Cane vinegar', 20, 'batch'],
    ['Button mushrooms', 30, 'batch'], ['Jasmine rice (raw)', 110, 'batch'], ['Meal box (corporate)', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [CORPORATE, '3 Sets Meal', 1, 30, 12, [
    ['Beef tapa slices', 110, 'batch'], ['Eggs', 1, 'batch'], ['Pork shoulder (kasim)', 280, 'batch'],
    ['Jasmine rice (raw)', 320, 'batch'], ['Meal box (corporate)', 3, 'unit'], ['Disposable cutlery set', 3, 'unit']]],
  [CORPORATE, '100 of a Kind', 1, 40, 16, [
    ['Beef tapa slices', 220, 'batch'], ['Eggs', 2, 'batch'], ['Pork shoulder (kasim)', 280, 'batch'],
    ['Jasmine rice (raw)', 420, 'batch'], ['Meal box (corporate)', 4, 'unit'], ['Disposable cutlery set', 4, 'unit']]],

  // Merienda on the go.
  [MERIENDA, 'Combo 1 (Pasta + Sandwich)', 1, 10, 4, [
    ['Spaghetti pasta', 90, 'batch'], ['Tomato sauce', 80, 'batch'], ['Pork shoulder (kasim)', 40, 'batch'],
    ['Sandwich loaf bread (per slice)', 2, 'batch'], ['Tuna flakes in oil', 40, 'batch'], ['Merienda box', 1, 'unit'], ['Disposable cutlery set', 1, 'unit']]],
  [MERIENDA, 'Combo 2 (Pasta + Sandwich + Dessert)', 1, 12, 5, [
    ['Spaghetti pasta', 90, 'batch'], ['Tomato sauce', 80, 'batch'], ['Pork shoulder (kasim)', 40, 'batch'],
    ['Sandwich loaf bread (per slice)', 2, 'batch'], ['Tuna flakes in oil', 40, 'batch'],
    ['Merienda box', 1, 'unit'], ['Disposable cutlery set', 1, 'unit'], ['Mango panna cotta cup', 1, 'unit']]],

  // Add-ons: costed so no sold line falls outside the profit report.
  [ADDON, 'Steamed Rice', 1, 2, 1, [['Jasmine rice (raw)', 100, 'batch']]],
  [ADDON, 'Garlic Rice', 1, 3, 1, [['Jasmine rice (raw)', 100, 'batch'], ['Garlic (peeled)', 10, 'batch'], ['Cooking oil', 10, 'batch']]],
  [ADDON, 'Atsara', 1, 2, 1, [['Green papaya (for atsara)', 60, 'batch'], ['Cane vinegar', 25, 'batch'], ['Brown sugar', 15, 'batch'], ['Sauce cup 2oz', 1, 'unit']]],
  [ADDON, 'Cold Brew Coffee', 1, 4, 2, [['Coffee beans (cold brew)', 22, 'batch'], ['Plastic cup with lid 16oz', 1, 'unit']]],
  [ADDON, 'Ham and Cheese Sandwich', 1, 4, 2, [['Sandwich loaf bread (per slice)', 2, 'batch'], ['Ham slices', 40, 'batch'], ['Cheese slices', 1, 'batch'], ['Paper bag', 1, 'unit']]],
  [ADDON, 'Tray Dessert (per pax)', 1, 2, 1, [['Mango panna cotta cup', 1, 'unit']]],
  [ADDON, '350ml Bottled Water', 1, 0, 0, [['Bottled water 350ml', 1, 'unit']]],
  [ADDON, 'Salted Egg Upgrade (Breakfast Combo)', 1, 1, 0, [['Salted egg', 1, 'batch']]],
];

// ---------------------------------------------------------------------------
// Purchase orders: [supplier, status, purchaseDate, notes, lines [ingredient, qty, unitPrice]]
// ---------------------------------------------------------------------------
const PURCHASE_ORDERS = [
  ['Novaliches Meat Trading', 'Received', day(-2), 'Demo seed: weekly meat delivery.', [
    ['Chicken breast fillet', 12000, 0.25], ['Pork shoulder (kasim)', 10000, 0.31], ['Beef sirloin', 6000, 0.51]]],
  ['Balintawak Vegetable Trading', 'Ordered', day(0), 'Demo seed: vegetables for this week, not yet received.', [
    ['Bell peppers', 3000, 0.15], ['Red onion', 5000, 0.09], ['Carrots', 4000, 0.08], ['Potatoes', 5000, 0.07]]],
];

// Labor is deliberately absent: recipes already allocate it per serving, and recording it here
// as well would double-count it in the profit report.
const EXPENSES = [
  [day(-13), 'rent', 25000, 'Commissary rent for the month.'],
  [day(-9), 'electricity', 8420, 'Meralco bill.'],
  [day(-6), 'gas', 3250, 'LPG refill, 3 tanks.'],
  [day(-3), 'other', 1800, 'Business permit renewal fee.'],
];

const CUSTOMERS = [
  ['Sta. Lucia Dental Clinic', '09171234567', 'Sta. Lucia Dental Clinic', 'Quirino Highway, Novaliches, Quezon City',
    'Weekly Friday meal packs. Two staff do not eat pork, label those boxes.', true, 'Every Friday, 30 Lunch & Dinner Combo, delivery by 11:30am.'],
  ['Bright Minds Learning Center', '09285558812', 'Bright Minds Learning Center', 'Susano Road, Deparo, Caloocan City',
    'Orders merienda for teacher training days. Always asks for extra sauce cups.', true, 'First Monday of the month, 40 Merienda Combo 2.'],
  ['Dela Cruz Family', '09399904471', null, 'Phase 3, Northview Subdivision, Novaliches, Quezon City',
    'Repeat customer for family reunions. Prefers Lengua Consetta and Chicken Inasal.', false, null],
];

// ---------------------------------------------------------------------------

async function seedSuppliers() {
  for (const [name, contact, phone, email, address, notes] of SUPPLIERS) {
    await db.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Suppliers WHERE Name = @n)
       INSERT INTO dbo.Suppliers (Name, ContactPerson, Phone, Email, Address, Notes) VALUES (@n, @c, @p, @e, @a, @no)`,
      { n: name, c: p.str(contact), p: p.str(phone), e: p.str(email), a: p.str(address), no: p.str(notes) });
  }
  console.log(`suppliers: ${SUPPLIERS.length}`);
}

async function seedIngredients() {
  for (const [name, category, unit, cost, par, tracksExpiry] of INGREDIENTS) {
    await db.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Ingredients WHERE Name = @n)
       INSERT INTO dbo.Ingredients (Name, Category, BaseUnit, UnitCost, ParLevel, TracksExpiry) VALUES (@n, @c, @u, @co, @pa, @te)`,
      { n: name, c: category, u: unit, co: p.dec(cost), pa: p.dec(par), te: p.bit(tracksExpiry) });
  }
  console.log(`ingredients: ${INGREDIENTS.length}`);
}

async function idMaps() {
  const ingredients = new Map((await db.query('SELECT IngredientId, Name FROM dbo.Ingredients')).map((r) => [r.Name, r.IngredientId]));
  const suppliers = new Map((await db.query('SELECT SupplierId, Name FROM dbo.Suppliers')).map((r) => [r.Name, r.SupplierId]));
  return { ingredients, suppliers };
}

async function seedSupplierItems({ ingredients, suppliers }) {
  let n = 0;
  for (const [name, category, , cost] of INGREDIENTS) {
    const supplierId = suppliers.get(SUPPLIER_BY_CATEGORY[category]);
    const ingredientId = ingredients.get(name);
    if (!supplierId || !ingredientId) continue;
    await db.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.SupplierIngredients WHERE SupplierId = @s AND IngredientId = @i)
       INSERT INTO dbo.SupplierIngredients (SupplierId, IngredientId, UnitPrice, IsPreferred) VALUES (@s, @i, @u, 1)`,
      { s: p.int(supplierId), i: p.int(ingredientId), u: p.dec(cost) });
    n += 1;
  }
  console.log(`supplier items: ${n}`);
}

async function seedRecipes({ ingredients }) {
  let made = 0;
  let skipped = 0;
  for (const [category, product, yieldServings, labor, overhead, lines] of RECIPES) {
    const pr = await db.one(
      `SELECT p.ProductId FROM dbo.Products p JOIN dbo.Categories c ON c.CategoryId = p.CategoryId WHERE c.Name = @c AND p.Name = @n`,
      { c: category, n: product });
    if (!pr) { console.warn(`  ! product not found, skipped: ${category} / ${product}`); skipped += 1; continue; }
    if (await db.one('SELECT 1 AS x FROM dbo.Recipes WHERE ProductId = @p', { p: p.int(pr.ProductId) })) { skipped += 1; continue; }

    await db.tx(async (t) => {
      const r = await t.one(
        `INSERT INTO dbo.Recipes (ProductId, YieldServings, LaborCostPerServing, OverheadCostPerServing, Notes)
         OUTPUT INSERTED.RecipeId AS Id VALUES (@p, @y, @l, @o, @no)`,
        { p: p.int(pr.ProductId), y: p.dec(yieldServings), l: p.dec(labor), o: p.dec(overhead),
          no: p.str('Demo dataset. Verify quantities and costs against the kitchen before using for pricing.') });
      for (const [ingredientName, quantity, basis] of lines) {
        const ingredientId = ingredients.get(ingredientName);
        if (!ingredientId) throw new Error(`Unknown ingredient in recipe "${product}": ${ingredientName}`);
        await t.query(
          'INSERT INTO dbo.RecipeLines (RecipeId, IngredientId, Quantity, Basis) VALUES (@r, @i, @q, @b)',
          { r: p.int(r.Id), i: p.int(ingredientId), q: p.dec(quantity), b: basis });
      }
    });
    made += 1;
  }
  console.log(`recipes: ${made} created, ${skipped} already present or unmatched`);
}

async function seedOpeningStock({ ingredients }) {
  let n = 0;
  for (const [name, , , , par, tracksExpiry] of INGREDIENTS) {
    const id = ingredients.get(name);
    if (!id) continue;
    if (await db.one('SELECT 1 AS x FROM dbo.StockMovements WHERE IngredientId = @i', { i: p.int(id) })) continue;
    const quantity = Object.prototype.hasOwnProperty.call(LOW_STOCK, name) ? LOW_STOCK[name] : par * STOCK_MULTIPLIER;
    await db.query(
      `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, ExpiryDate, Note)
       VALUES (@i, 'received', @q, @e, @n)`,
      { i: p.int(id), q: p.dec(quantity), e: p.date(tracksExpiry ? day(7) : null), n: p.str('Opening stock count (demo dataset)') });
    n += 1;
  }
  console.log(`opening stock: ${n} ingredients`);
}

async function seedPurchaseOrders({ ingredients, suppliers }) {
  let n = 0;
  for (const [supplierName, status, purchaseDate, notes, lines] of PURCHASE_ORDERS) {
    const supplierId = suppliers.get(supplierName);
    if (!supplierId) continue;
    if (await db.one('SELECT 1 AS x FROM dbo.PurchaseOrders WHERE Notes = @no', { no: notes })) continue;

    await db.tx(async (t) => {
      const seq = await t.one('SELECT NEXT VALUE FOR dbo.PurchaseOrderSeq AS n');
      const poNumber = `PO-${purchaseDate.replace(/-/g, '')}-${String(seq.n).padStart(4, '0')}`;
      const po = await t.one(
        `INSERT INTO dbo.PurchaseOrders (PoNumber, SupplierId, PurchaseDate, Status, Notes, ReceivedAt)
         OUTPUT INSERTED.PurchaseOrderId AS Id
         VALUES (@pn, @s, @d, @st, @no, @ra)`,
        { pn: poNumber, s: p.int(supplierId), d: p.date(purchaseDate), st: status, no: p.str(notes),
          ra: status === 'Received' ? p.dt(new Date(`${purchaseDate}T02:00:00Z`).toISOString()) : p.dt(null) });

      for (const [ingredientName, quantity, unitPrice] of lines) {
        const ingredientId = ingredients.get(ingredientName);
        if (!ingredientId) throw new Error(`Unknown ingredient in purchase order: ${ingredientName}`);
        await t.query(
          'INSERT INTO dbo.PurchaseOrderLines (PurchaseOrderId, IngredientId, Quantity, UnitPrice) VALUES (@po, @i, @q, @u)',
          { po: p.int(po.Id), i: p.int(ingredientId), q: p.dec(quantity), u: p.dec(unitPrice) });

        // A received order puts its lines into stock, exactly as the Receive button does.
        if (status === 'Received') {
          await t.query(
            `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, Note, PurchaseOrderId)
             VALUES (@i, 'received', @q, @n, @po)`,
            { i: p.int(ingredientId), q: p.dec(quantity), n: p.str(`Received ${poNumber}`), po: p.int(po.Id) });
        }
      }
    });
    n += 1;
  }
  console.log(`purchase orders: ${n}`);
}

async function seedExpenses() {
  let n = 0;
  for (const [date, category, amount, note] of EXPENSES) {
    if (await db.one('SELECT 1 AS x FROM dbo.Expenses WHERE Note = @n', { n: note })) continue;
    await db.query(
      'INSERT INTO dbo.Expenses (ExpenseDate, Category, Amount, Note) VALUES (@d, @c, @a, @n)',
      { d: p.date(date), c: category, a: p.dec(amount), n: p.str(note) });
    n += 1;
  }
  console.log(`expenses: ${n}`);
}

async function seedCustomers() {
  let n = 0;
  for (const [name, phone, company, address, notes, isCorporate, recurring] of CUSTOMERS) {
    if (await db.one('SELECT 1 AS x FROM dbo.Customers WHERE Name = @n AND AccountId IS NULL', { n: name })) continue;
    await db.query(
      `INSERT INTO dbo.Customers (Name, Phone, Company, DeliveryAddress, Notes, IsCorporate, RecurringOrderDetails)
       VALUES (@n, @ph, @co, @a, @no, @ic, @r)`,
      { n: name, ph: phone, co: p.str(company), a: p.str(address), no: p.str(notes), ic: p.bit(isCorporate), r: p.str(recurring) });
    n += 1;
  }
  console.log(`customers: ${n}`);
}

(async () => {
  const cfg = loadConfig();
  if (cfg.production) throw new Error('Refusing to load demo data when NODE_ENV=production.');
  await connect(cfg.mssql);

  const menu = await db.one('SELECT COUNT(*) AS n FROM dbo.Products');
  if (!menu.n) throw new Error('No products found. Run "npm run migrate" and "npm run seed" first.');

  await seedSuppliers();
  await seedIngredients();
  const maps = await idMaps();
  await seedSupplierItems(maps);
  await seedRecipes(maps);
  await seedOpeningStock(maps);
  await seedPurchaseOrders(maps);
  await seedExpenses();
  await seedCustomers();

  const without = await db.query(
    `SELECT p.Name FROM dbo.Products p LEFT JOIN dbo.Recipes r ON r.ProductId = p.ProductId WHERE r.RecipeId IS NULL AND p.IsActive = 1`);
  console.log(without.length ? `products still without a recipe: ${without.map((r) => r.Name).join(', ')}` : 'every active product has a recipe');
  console.log('Demo dataset loaded. Costs are realistic placeholders - replace them with the shop\'s real supplier prices.');

  await close();
})().catch((e) => { console.error('Demo seed failed:', e.message); process.exit(1); });
