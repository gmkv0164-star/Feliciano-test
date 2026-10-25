'use strict';
// Optional browser test (needs `npm i -D playwright` and the preview server: node scripts/preview-server.js).
// Part 1: the public website draws from the published site document.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.env.E2E_BASE || 'http://localhost:3100';
const SHOTS = process.env.E2E_SHOTS || '/tmp/shots';
const PW = 'demo-password-123';
const XSS = '<img src=x onerror="window.__xss=1">';

(async () => {
  const b = await chromium.launch();
  const errors = [];
  const ctx = await b.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[console.${m.type()}] ${m.text()}`); });
  page.on('pageerror', (e) => errors.push(`[pageerror] ${e.message}`));
  const shot = (n) => page.screenshot({ path: `${SHOTS}/${n}.png` });

  // ---- Home page from the document ----
  await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  await page.waitForSelector('.hero h1');
  const main = page.locator('#main');
  for (const t of ['Good Foods!', 'How ordering works', 'Find us']) assert.ok(await main.getByText(t, { exact: true }).count() > 0, `home shows "${t}"`);
  const navText = await page.locator('.main-nav a').allInnerTexts();
  for (const t of ['Menu', 'Weekly meals', 'How it works', 'Contact']) assert.ok(navText.map((s) => s.trim()).includes(t), `nav has "${t}" (has: ${navText.join(', ')})`);
  assert.equal(await page.title(), "Feliciano's Trays & Coffee Bar");
  await shot('site_home');

  // ---- Tab titles match the site of before ----
  // The preview server has no weekly menu (its /api/public/weekly-menu answers 500), so this check
  // serves an empty week: only the page title is under test here.
  await page.route('**/api/public/weekly-menu', (r) => r.fulfill({ json: { days: [] } }));
  for (const [hash, title] of [['#/menu', "Menu · Feliciano's"], ['#/weekly', "Weekly team meals · Feliciano's"]]) {
    await page.goto(`${BASE}/${hash}`, { waitUntil: 'networkidle' });
    await page.waitForFunction((t) => document.title === t, title, { timeout: 5000 }).catch(() => {});
    assert.equal(await page.title(), title, `title of ${hash}`);
  }
  await page.unroute('**/api/public/weekly-menu');

  // ---- Unknown content page ----
  await page.goto(`${BASE}/#/p/does-not-exist`, { waitUntil: 'networkidle' });
  await page.waitForSelector('h1:has-text("Page not found")');

  // ---- Checkout lists the four enabled payment methods ----
  await page.goto(`${BASE}/#/menu/1`, { waitUntil: 'networkidle' });
  await page.locator('article.product').first().getByRole('button', { name: 'Add to cart' }).click();
  await page.waitForSelector('.toast');
  await page.goto(`${BASE}/#/login`, { waitUntil: 'networkidle' });
  await page.fill('#li', 'customer.demo@gmail.com'); await page.fill('#lp', PW);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.waitForSelector('h1:has-text("Your orders")');
  await page.goto(`${BASE}/#/checkout`, { waitUntil: 'networkidle' });
  await page.waitForSelector('h1:has-text("Checkout")');
  const methods = await page.locator('form select option:not([value=""])').allInnerTexts();
  assert.equal(methods.length, 4, `four payment methods (got ${methods.join(', ')})`);
  assert.deepEqual(methods.map((m) => m.trim()), ['Cash on Delivery', 'GCash', 'Bank Transfer', 'Cash'], 'checkout option order');
  assert.equal(await page.locator('form select').filter({ has: page.locator('option[value="Cash"]') }).inputValue(), 'Cash on Delivery', 'Cash on Delivery is pre-selected');
  await shot('site_checkout');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.waitForSelector('a:has-text("Sign in")');

  // ---- Security: document text is never markup ----
  const api = await b.newContext({ baseURL: BASE });
  const login = await api.request.post('/api/auth/login', { data: { loginId: 'superadmin.demo@gmail.com', password: PW } });
  assert.equal(login.status(), 200, 'superadmin login');
  const { csrfToken } = await login.json();
  const headers = { 'X-CSRF-Token': csrfToken, Origin: BASE };
  async function publishWith(mutate) {
    const draft = await (await api.request.get('/api/m/site/draft')).json();
    const doc = draft.document;
    mutate(doc);
    const saved = await api.request.put('/api/m/site/draft', { headers, data: { document: doc, baseVersion: draft.version } });
    assert.equal(saved.status(), 200, `save draft: ${await saved.text()}`);
    const { version } = await saved.json();
    const pub = await api.request.post('/api/m/site/publish', { headers, data: { draftVersion: version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
    assert.equal(pub.status(), 200, `publish: ${await pub.text()}`);
  }
  const hero = (doc) => doc.pages.find((p) => p.systemKey === 'home').sections.find((s) => s.type === 'hero');
  let originalLead;
  try {
    await publishWith((doc) => { originalLead = hero(doc).settings.lead; hero(doc).settings.lead = XSS; });
    await page.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForSelector('.hero .lead');
    assert.equal((await page.locator('.hero .lead').innerText()).trim(), XSS, 'the lead shows the text literally');
    assert.equal(await page.locator('.hero img[src="x"]').count(), 0, 'no image element was created');
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => typeof window.__xss), 'undefined', 'window.__xss stays undefined');
    await shot('site_xss');
  } finally {
    // Never leave the test text published, even when an assertion above failed.
    if (originalLead !== undefined && originalLead !== XSS) await publishWith((doc) => { hero(doc).settings.lead = originalLead; });
    await api.close();
  }

  // The lead image "x" may 404 if it were ever created; it was not, so there must be no errors at all.
  assert.deepEqual(errors, [], `console errors / CSP violations:\n${errors.join('\n')}`);
  console.log('SITE E2E PASSED'); console.log('no console errors / CSP violations');
  await b.close();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
