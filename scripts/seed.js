'use strict';
// Idempotent development seed: menu (always), sample costing data and demo accounts (only when SEED_DEMO_DATA=true).
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig, assertProductionReady } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');
const { buildContainer } = require('../server/container');
const { categories, products } = require('../db/menuData');
const { SETTING_KEYS } = require('../server/core/constants');
const { validatePassword } = require('../server/infra/passwordHasher');

async function seedMenu() {
  for (const c of categories) {
    await db.query(`IF NOT EXISTS (SELECT 1 FROM dbo.Categories WHERE Name = @n) INSERT INTO dbo.Categories (Name, Kind, SortOrder) VALUES (@n, @k, @s)`, { n: c.name, k: c.kind, s: c.sort });
  }
  for (const pr of products) {
    const cat = await db.one('SELECT CategoryId FROM dbo.Categories WHERE Name = @n', { n: pr.category });
    await db.query(`IF NOT EXISTS (SELECT 1 FROM dbo.Products WHERE CategoryId = @c AND Name = @n)
                    INSERT INTO dbo.Products (CategoryId, Name, Description, MinQuantity, ImageUrl) VALUES (@c, @n, @d, @m, @i)`,
      { c: cat.CategoryId, n: pr.name, d: pr.description || '', m: pr.minQuantity, i: pr.imageUrl || '' });
    const row = await db.one('SELECT ProductId FROM dbo.Products WHERE CategoryId = @c AND Name = @n', { c: cat.CategoryId, n: pr.name });
    for (const v of pr.variants) {
      await db.query(`IF NOT EXISTS (SELECT 1 FROM dbo.ProductVariants WHERE ProductId = @p AND Label = @l) INSERT INTO dbo.ProductVariants (ProductId, Label, Pax, Price) VALUES (@p, @l, @x, @pr)`,
        { p: row.ProductId, l: v.label, x: v.pax, pr: { __t: 'dec', v: v.price } });
    }
  }
  await db.query(`UPDATE dbo.Products SET ImageUrl = NULL WHERE ImageUrl = ''`);
  await db.query(`UPDATE dbo.Products SET Description = NULL WHERE Description = ''`);
  for (const [k, spec] of Object.entries(SETTING_KEYS)) await db.query(`IF NOT EXISTS (SELECT 1 FROM dbo.AppSettings WHERE SettingKey = @k) INSERT INTO dbo.AppSettings (SettingKey, SettingValue) VALUES (@k, @v)`, { k, v: spec.default });
  console.log(`menu: ${categories.length} categories, ${products.length} products`);
}

// SAMPLE VALUES ONLY: replace with the business's real supplier prices and recipes.
const SAMPLE_INGREDIENTS = [
  ['Chicken breast fillet', 'poultry', 'g', 0.26, 5000], ['Pork shoulder', 'meat', 'g', 0.30, 5000], ['Teriyaki sauce', 'sauce', 'ml', 0.12, 2000],
  ['Jasmine rice (raw)', 'rice', 'g', 0.06, 10000], ['Bell peppers', 'vegetable', 'g', 0.15, 1000], ['Bento box with lid', 'packaging', 'pc', 6.5, 50], ['Aluminum tray with lid', 'packaging', 'pc', 28, 10],
];
async function seedSampleCosting() {
  for (const [name, cat, unit, cost, par] of SAMPLE_INGREDIENTS) {
    await db.query(`IF NOT EXISTS (SELECT 1 FROM dbo.Ingredients WHERE Name = @n) INSERT INTO dbo.Ingredients (Name, Category, BaseUnit, UnitCost, ParLevel) VALUES (@n, @c, @u, @co, @p)`,
      { n: name, c: cat, u: unit, co: { __t: 'dec', v: cost }, p: { __t: 'dec', v: par } });
  }
  const ing = Object.fromEntries((await db.query('SELECT IngredientId, Name FROM dbo.Ingredients')).map((r) => [r.Name, r.IngredientId]));
  const recipes = [
    ['Premium Group Tray', 'Teriyaki Chicken', 10, [['Chicken breast fillet', 2200, 'batch'], ['Teriyaki sauce', 600, 'batch'], ['Bell peppers', 300, 'batch'], ['Aluminum tray with lid', 1, 'unit']]],
    ['Premium Bento', 'Chicken Teriyaki', 1, [['Chicken breast fillet', 200, 'batch'], ['Teriyaki sauce', 60, 'batch'], ['Jasmine rice (raw)', 90, 'batch'], ['Bento box with lid', 1, 'unit']]],
  ];
  for (const [cat, prod, yieldS, lines] of recipes) {
    const pr = await db.one('SELECT p.ProductId FROM dbo.Products p JOIN dbo.Categories c ON c.CategoryId = p.CategoryId WHERE c.Name = @c AND p.Name = @n', { c: cat, n: prod });
    if (!pr || await db.one('SELECT 1 AS x FROM dbo.Recipes WHERE ProductId = @p', { p: pr.ProductId })) continue;
    const r = await db.one(`INSERT INTO dbo.Recipes (ProductId, YieldServings, LaborCostPerServing, OverheadCostPerServing, Notes) OUTPUT INSERTED.RecipeId AS Id VALUES (@p, @y, 12, 6, 'SAMPLE DATA - replace with real costs')`, { p: pr.ProductId, y: { __t: 'dec', v: yieldS } });
    for (const [n, q, b] of lines) await db.query('INSERT INTO dbo.RecipeLines (RecipeId, IngredientId, Quantity, Basis) VALUES (@r, @i, @q, @b)', { r: r.Id, i: ing[n], q: { __t: 'dec', v: q }, b });
  }
  for (const id of Object.values(ing)) {
    if (!(await db.one('SELECT 1 AS x FROM dbo.StockMovements WHERE IngredientId = @i', { i: id }))) await db.query(`INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, Note) VALUES (@i, 'received', 20000, 'Sample opening stock')`, { i: id });
  }
  console.log('sample costing data: ingredients, 2 recipes, opening stock (SAMPLE VALUES)');
}

async function seedDemoAccounts(c) {
  const pw = process.env.SEED_DEMO_PASSWORD;
  validatePassword(pw || '');
  for (const [role, name] of [['staff', 'Demo Staff'], ['admin', 'Demo Admin'], ['customer', 'Demo Customer']]) {
    const exists = await db.one('SELECT 1 AS x FROM dbo.Accounts WHERE DisplayName = @n AND Role = @r', { n: name, r: role });
    if (exists) continue;
    const hash = await c.hasher.hash(pw);
    const acc = await db.tx(async (t) => {
      const a = await c.accountService.insertAccount(t, { displayName: name, role, passwordHash: hash, mustChangePassword: false, contactEmail: null, createdBy: null });
      if (role === 'customer') await c.customers.create(t, { accountId: a.AccountId, name, phone: '09170000000', address: 'Sample address, Novaliches, Quezon City' });
      return a;
    });
    console.log(`demo ${role}: login ID ${acc.LoginId}  (password from SEED_DEMO_PASSWORD)`);
  }
}

(async () => {
  const cfg = loadConfig(); assertProductionReady(cfg);
  if (cfg.production && process.env.SEED_DEMO_DATA === 'true') throw new Error('Refusing to seed demo data when NODE_ENV=production.');
  await connect(cfg.mssql);
  await seedMenu();
  if (process.env.SEED_DEMO_DATA === 'true') { await seedSampleCosting(); await seedDemoAccounts(buildContainer(cfg)); }
  await close();
})().catch((e) => { console.error('Seed failed:', e.message); process.exit(1); });
