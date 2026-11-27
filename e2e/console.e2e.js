'use strict';
// Optional browser test (needs `npm i -D playwright` and the preview server: node scripts/preview-server.js).
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.env.E2E_BASE || 'http://localhost:3100';
const SHOTS = process.env.E2E_SHOTS || '/tmp/shots';
const PW = 'demo-password-123';

const NAV = {
  staff: { has: ['Dashboard', 'Orders', 'Production', 'Inventory', 'Products', 'Categories'], lacks: ['Suppliers', 'Customers', 'Accounts & roles', 'Sales & profit', 'Recipes & costing', 'Purchasing', 'Settings', 'Audit log', 'Expenses', 'Ingredients', 'Website', 'Pages & navigation', 'Content', 'Appearance', 'SEO', 'Time Machine', 'Media library'] },
  admin: { has: ['Dashboard', 'Orders', 'Production', 'Inventory', 'Products', 'Ingredients', 'Recipes & costing', 'Purchasing', 'Suppliers', 'Customers', 'Expenses', 'Sales & profit'], lacks: ['Accounts & roles', 'Settings', 'Audit log', 'Website', 'Pages & navigation', 'Content', 'Appearance', 'SEO', 'Time Machine', 'Media library'] },
  superadmin: { has: ['Dashboard', 'Orders', 'Production', 'Inventory', 'Products', 'Ingredients', 'Recipes & costing', 'Purchasing', 'Suppliers', 'Customers', 'Expenses', 'Sales & profit', 'Accounts & roles', 'Settings', 'Audit log', 'Website', 'Pages & navigation', 'Content', 'Appearance', 'SEO', 'Time Machine', 'Media library'], lacks: [] },
};

(async () => {
  const b = await chromium.launch(); const errors = [];
  async function session(role) {
    const ctx = await b.newContext({ viewport: { width: 1360, height: 900 } }); const page = await ctx.newPage();
    page.on('console', (m) => { if (m.type() === 'error' && !/40[13]/.test(m.text())) errors.push(`[${role}] ${m.text()}`); });
    page.on('pageerror', (e) => errors.push(`[${role}] pageerror ${e.message}`));
    await page.goto(`${BASE}/${role}/`, { waitUntil: 'networkidle' });
    await page.fill('#cid', `${role}.demo@gmail.com`); await page.fill('#cpw', PW);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await page.waitForSelector('.console'); await page.waitForTimeout(600);
    return page;
  }
  const nav = (page) => page.locator('.side-nav a').allTextContents();
  const go = async (page, id, name) => { await page.goto(`${page.url().split('#')[0]}#/${id}`); await page.waitForTimeout(700); if (name) await page.screenshot({ path: `${SHOTS}/${name}.png` }); };

  for (const role of ['staff', 'admin', 'superadmin']) {
    const page = await session(role); const items = await nav(page);
    for (const n of NAV[role].has) assert.ok(items.includes(n), `${role} should see "${n}" (has: ${items.join(', ')})`);
    for (const n of NAV[role].lacks) assert.ok(!items.includes(n), `${role} must NOT see "${n}"`);
    await page.screenshot({ path: `${SHOTS}/${role}_dashboard.png` });

    // Orders list
    await go(page, 'orders', `${role}_orders`);
    const hasNew = await page.getByRole('button', { name: 'New order' }).count();
    assert.equal(hasNew > 0, role !== 'staff', `${role} New order button`);
    const headers = await page.locator('.tbl th').allInnerTexts();
    assert.equal(headers.some((t) => /total/i.test(t)), role !== 'staff', `${role} money columns`);
    // Order dialog actions
    await page.locator('.tbl tbody tr').first().click(); await page.waitForSelector('dialog.dlg[open] .order-detail .panel'); await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${role}_order_dialog.png` });
    const btn = (t) => page.locator('dialog.dlg[open]').getByRole('button', { name: t });
    assert.equal(await btn(/^Mark as/).count() > 0, role !== 'staff', `${role} status action`);
    assert.equal(await btn('Delete order').count() > 0, role === 'superadmin', `${role} delete order`);
    assert.equal(await btn('Edit delivery details').count() > 0, role === 'superadmin', `${role} edit order`);
    await page.keyboard.press('Escape');

    // Direct API probes from the browser (CSRF token present => failures are authorization, not CSRF)
    const probe = (method, path) => page.evaluate(async ({ method, path }) => { const me = await (await fetch('/api/auth/session')).json(); return (await fetch(path, { method, headers: { 'content-type': 'application/json', 'x-csrf-token': me.csrfToken }, body: method === 'GET' ? undefined : '{}' })).status; }, { method, path });
    if (role === 'staff') { assert.equal(await probe('POST', '/api/m/categories'), 403); assert.equal(await probe('GET', '/api/m/suppliers'), 403); assert.equal(await probe('DELETE', '/api/m/orders/1'), 403); }
    if (role === 'admin') { assert.equal(await probe('PATCH', '/api/m/categories/1'), 403); assert.equal(await probe('DELETE', '/api/m/suppliers/1'), 403); assert.equal(await probe('GET', '/api/m/accounts'), 403); assert.equal(await probe('PUT', '/api/m/settings/orders.min_lead_hours'), 403); }
    if (role !== 'superadmin') assert.equal(await probe('PUT', '/api/m/site/draft'), 403, `${role} cannot save the site draft`);
    if (role === 'superadmin') { assert.equal(await probe('GET', '/api/m/accounts'), 200); assert.equal(await probe('GET', '/api/m/audit'), 200); }

    // Wrong console for this role
    const other = role === 'superadmin' ? 'admin' : 'superadmin';
    await page.goto(`${BASE}/${other}/`, { waitUntil: 'networkidle' }); await page.waitForSelector('text=This area is not for your account');
    await page.goto(`${BASE}/${role}/`, { waitUntil: 'networkidle' }); await page.waitForSelector('.console');
    if (role === 'staff') { await go(page, 'production', 'staff_production'); await go(page, 'inventory', 'staff_inventory'); await go(page, 'products', 'staff_products'); }
    if (role === 'admin') { await go(page, 'production', 'admin_production'); await go(page, 'recipes', 'admin_recipes'); await go(page, 'purchasing', 'admin_purchasing'); await go(page, 'reports', 'admin_reports'); await go(page, 'customers', 'admin_customers'); await go(page, 'suppliers', 'admin_suppliers'); await go(page, 'inventory', 'admin_inventory'); }
    if (role === 'superadmin') {
      await go(page, 'accounts', 'super_accounts'); await go(page, 'audit', 'super_audit'); await go(page, 'settings', 'super_settings'); await go(page, 'suppliers', 'super_suppliers');
      await go(page, 'accounts'); await page.getByRole('button', { name: 'New account' }).click(); await page.waitForSelector('dialog.dlg[open]'); await page.screenshot({ path: `${SHOTS}/super_new_account.png` }); await page.keyboard.press('Escape');
    }
    if (role !== 'staff') { // CRUD affordances follow the matrix
      await go(page, 'suppliers'); const edit = await page.locator('.row-actions .link-btn').count(); assert.equal(edit > 0, role === 'superadmin', `${role} edit/delete row actions`);
      assert.equal(await page.getByRole('button', { name: /^Add supplier/ }).count() > 0, true, `${role} Add supplier`);
    }
    await page.context().close();
  }
  console.log('CONSOLE E2E PASSED'); console.log(errors.length ? errors.join('\n') : 'no console errors / CSP violations');
  await b.close();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
