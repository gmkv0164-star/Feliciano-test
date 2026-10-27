'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const { products, categories } = require('../db/menuData');
const { resources } = require('../server/core/resources');
const { SAFE_COLUMNS } = require('../server/repositories/accountRepo');
const { startServer } = require('./helpers/harness');

const walk = (dir, exts, out = []) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out); else if (exts.some((x) => p.endsWith(x))) out.push(p);
  }
  return out;
};
const read = (p) => fs.readFileSync(p, 'utf8');

test('menu data matches the supplied menu images', () => {
  const byName = (cat) => products.filter((p) => p.category === cat);
  const prices = (n) => Object.fromEntries(products.find((p) => p.category === 'Premium Group Tray' && p.name === n).variants.map((v) => [v.pax, v.price]));
  assert.deepEqual(prices("Silab's Lengua Consetta"), { 10: 1890, 20: 3800, 30: 5590, 50: 9200 });
  assert.deepEqual(prices('Teriyaki Chicken'), { 10: 1260, 20: 2520, 30: 3760, 50: 6270 });
  assert.deepEqual(prices('Bangus Steak'), { 10: 1750, 20: 3450, 30: 5150, 50: 7560 });
  assert.deepEqual(prices('Chicken Inasal'), { 10: 1260, 20: 2520, 30: 3670, 50: 6270 });
  assert.deepEqual(prices('Pollo Guisado'), { 10: 1680, 20: 3400, 30: 4990, 50: 8200 });
  assert.deepEqual(prices('Beef w/ Mushroom'), { 10: 1760, 20: 3520, 30: 5260, 50: 8770 });
  assert.deepEqual(prices('Pork Asado'), { 10: 1260, 20: 2520, 30: 3670, 50: 6270 });
  assert.equal(byName('Premium Group Tray').length, 7);
  const bento = byName('Premium Bento'); assert.equal(bento.length, 8);
  assert.ok(bento.every((b) => b.variants.length === 1 && b.variants[0].price === 230 && b.minQuantity === 10));
  const one = (cat, n) => products.find((p) => p.category === cat && p.name === n);
  assert.equal(one('Corporate and Staff Meals', 'Breakfast Combo').variants[0].price, 120);
  assert.equal(one('Corporate and Staff Meals', 'Lunch & Dinner Combo').variants[0].price, 140);
  assert.equal(one('Corporate and Staff Meals', '3 Sets Meal').variants[0].price, 380);
  assert.equal(one('Corporate and Staff Meals', '100 of a Kind').variants[0].price, 500);
  assert.equal(one('Merienda on the Go', 'Combo 1 (Pasta + Sandwich)').variants[0].price, 120);
  assert.equal(one('Merienda on the Go', 'Combo 2 (Pasta + Sandwich + Dessert)').variants[0].price, 140);
  assert.ok(byName('Corporate and Staff Meals').concat(byName('Merienda on the Go')).every((p) => p.minQuantity === 30));
  const addon = Object.fromEntries(byName('Add-ons').map((p) => [p.name, p.variants[0].price]));
  assert.deepEqual(addon, { 'Steamed Rice': 15, 'Garlic Rice': 25, Atsara: 15, 'Cold Brew Coffee': 50, 'Ham and Cheese Sandwich': 80, 'Tray Dessert (per pax)': 15, '350ml Bottled Water': 25, 'Salted Egg Upgrade (Breakfast Combo)': 20 });
  for (const p of products) assert.ok(categories.some((c) => c.name === p.category), p.name);
  assert.equal(new Set(products.map((p) => `${p.category}|${p.name}`)).size, products.length, 'no duplicate products');
  for (const p of products) { assert.ok(p.description === undefined || p.description.length <= 600); assert.ok(!p.imageUrl || /^\/assets\/[A-Za-z0-9_./-]+$/.test(p.imageUrl)); }
});

test('schema: only the retained tables exist and excluded features are absent', () => {
  const sql = read(path.join(root, 'db/migrations/001_schema.sql'));
  const tables = [...sql.matchAll(/CREATE TABLE dbo\.(\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(tables, ['Accounts', 'AppSettings', 'AuditLog', 'CartItems', 'Carts', 'Categories', 'Customers', 'Expenses', 'Ingredients', 'OrderItems', 'OrderPayments', 'OrderStatusEvents', 'Orders', 'ProductVariants', 'Products', 'PurchaseOrderLines', 'PurchaseOrders', 'RecipeLines', 'Recipes', 'Sessions', 'StockMovements', 'SupplierIngredients', 'Suppliers']);
  assert.match(sql, /CK_Accounts_Role CHECK \(Role IN \('customer','staff','admin','superadmin'\)\)/);
  assert.match(sql, /CREATE UNIQUE INDEX UX_Accounts_LoginId/);
  assert.match(sql, /TR_Accounts_KeepSuperadmin/);
  assert.match(sql, /CK_Stock_Sign/);
});

test('excluded features are absent from code, schema and UI', () => {
  const banned = /supplier[\s_-]?balance|outstanding|price[\s_-]?compar|compare[\s_-]?price|delivery[\s_-]?track|track(ing)?[\s_-]?delivery|\brider\b|proof[\s_-]?of[\s_-]?delivery|delivery[\s_-]?fee|pickup[\s_-]?time|payment[\s_-]?collection/i;
  const files = [...walk(path.join(root, 'server'), ['.js']), ...walk(path.join(root, 'db'), ['.js', '.sql']), ...walk(path.join(root, 'public'), ['.js', '.html', '.css']), ...walk(path.join(root, 'scripts'), ['.js'])];
  assert.ok(files.length > 20);
  for (const f of files) { const m = banned.exec(read(f)); assert.equal(m, null, `${path.relative(root, f)} mentions excluded feature "${m && m[0]}"`); }
});

test('only permitted modules exist as generic resources (no supplier balance / comparison / delivery modules)', () => {
  assert.deepEqual(Object.keys(resources).sort(), ['categories', 'customers', 'expenses', 'ingredients', 'ingredientUnits', 'products', 'suppliers', 'supplierIngredients', 'variants'].sort());
});

test('account listings never select secrets', () => {
  for (const banned of ['PasswordHash', 'TokenVersion', 'FailedLogins', 'LockedUntil', 'CsrfToken', 'TokenHash']) assert.ok(!SAFE_COLUMNS.includes(banned), banned);
  const mentioning = walk(path.join(root, 'server'), ['.js']).filter((f) => /PasswordHash/.test(read(f))).map((f) => path.basename(f)).sort();
  assert.deepEqual(mentioning, ['accountRepo.js', 'accountService.js', 'authService.js']);
  const repo = read(path.join(root, 'server/repositories/accountRepo.js'));
  const listFn = repo.slice(repo.indexOf('async list('), repo.indexOf('insert(exec'));
  assert.ok(!/PasswordHash/.test(listFn));
});

test('SQL injection audit: every ${} inside a SQL string is on the reviewed allowlist', () => {
  const allow = new Set(['ABSOLUTE_HOURS', 'IDLE_MINUTES', 'HEADER_FROM', 'HEADER_SELECT', 'SAFE', "cols.join(', ')", 'def.from', 'def.pk', 'def.pkCol', 'def.select', 'def.table', 'filter', 'from', 'l.sql', 'l2.sql', "lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''", 'orderBy', 'w', "where.join(' AND ')"]);
  const found = new Set();
  for (const f of walk(path.join(root, 'server'), ['.js'])) {
    for (const m of read(f).matchAll(/`([^`]*)`/g)) {
      if (!/\b(SELECT|INSERT INTO|UPDATE|DELETE|WHERE|OUTPUT)\b/.test(m[1])) continue;
      for (const x of m[1].matchAll(/\$\{([^}]*)\}/g)) found.add(x[1].trim());
    }
  }
  for (const expr of found) assert.ok(allow.has(expr), `Unreviewed interpolation in SQL: \${${expr}}`);
});

test('no secrets are hard-coded and .env.example only holds placeholders', () => {
  const env = read(path.join(root, '.env.example'));
  assert.ok(!/^\s*\.env\s*$/m.test(env));
  // Split on CRLF too: with core.autocrlf=true a Windows checkout writes .env.example with \r\n.
  for (const line of env.split(/\r?\n/).filter((l) => /(PASSWORD|SECRET|USER)=/.test(l))) assert.match(line, /=<[^>]+>$|=$/, line);
  for (const f of walk(path.join(root, 'server'), ['.js'])) assert.ok(!/(password|secret|token|apikey)\s*[:=]\s*['"][^'"\s]{8,}['"]/i.test(read(f)), f);
});

test('inherited object keys cannot be used to pick modules or sort columns', async () => {
  const srv = await startServer();
  for (const name of ['constructor', '__proto__', 'toString', 'hasOwnProperty']) {
    assert.ok([403, 404].includes((await srv.call('GET', `/api/m/${name}`, { as: 'superadmin' })).status), name);
    assert.equal((await srv.call('GET', `/api/m/${name}`, { as: 'staff' })).status, 403);
  }
  await srv.close();
});
