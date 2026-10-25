'use strict';
// Optional browser test (needs `npm i -D playwright` and the preview server: node scripts/preview-server.js).
// Part 1: the public website draws from the published site document.
// Part 2: the editor's preview frame draws a draft it is sent by postMessage, and nothing else.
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

  // ---- Part 2: the preview frame draws a draft sent by its same-origin parent ----
  const pv = await ctx.newPage();
  pv.on('console', (m) => { if (['error', 'warning'].includes(m.type())) errors.push(`[preview console.${m.type()}] ${m.text()}`); });
  pv.on('pageerror', (e) => errors.push(`[preview pageerror] ${e.message}`));
  // Test-only blank pages, served by Playwright (never by the app): a same-origin sibling frame and,
  // inside it, a frame on another origin. Both try to drive the preview and must be ignored.
  const OTHER = BASE.replace('localhost', '127.0.0.1');
  assert.notEqual(new URL(OTHER).origin, new URL(BASE).origin, 'the other origin differs');
  await ctx.route('**/__e2e/blank.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>e2e</title>' }));
  const draftCalls = [];
  pv.on('request', (r) => { if (r.frame().url().includes('/site/preview.html') && r.url().includes('/api/m/')) draftCalls.push(r.url()); });

  await pv.goto(`${BASE}/`, { waitUntil: 'networkidle' });
  const cartBefore = await pv.evaluate(() => localStorage.getItem('fts_cart_v1'));
  await pv.evaluate(() => {
    window.__msgs = [];
    window.addEventListener('message', (e) => { if (e.origin === location.origin) window.__msgs.push(e.data); });
    const f = document.createElement('iframe');
    f.id = 'pv'; f.title = 'Preview'; f.src = '/site/preview.html';
    document.body.append(f);
  });
  await pv.waitForFunction(() => window.__msgs.some((m) => m && m.type === 'ready'), null, { timeout: 10000 });
  const frame = pv.frames().find((f) => f.url().endsWith('/site/preview.html'));
  assert.ok(frame, 'the preview frame loaded');

  const doc = await pv.evaluate(async () => (await (await fetch('/api/public/site')).json()).document);
  const homeId = doc.settings.homepageId;
  const draftHero = hero(doc);
  draftHero.settings.headingLine1 = 'Draft heading only in preview';
  const send = (msg) => pv.evaluate((m) => document.getElementById('pv').contentWindow.postMessage(m, location.origin), msg);
  await send({ type: 'render', document: doc, pageId: homeId, device: 'desktop' });
  await frame.waitForSelector('.hero .h1-a:has-text("Draft heading only in preview")', { timeout: 5000 });
  assert.equal((await frame.locator('.preview-ribbon').innerText()).trim(), 'Preview — nothing here is saved or sent', 'the ribbon shows');
  assert.ok(await frame.locator('body.is-preview').count(), 'body is marked as preview');

  // Cart buttons are disabled, and even a forced click changes no cart.
  await frame.waitForSelector('article.product');
  const addButtons = frame.locator('article.product .product-buy .btn-primary');
  assert.ok(await addButtons.count() > 0, 'product cards are drawn');
  for (const d of await addButtons.evaluateAll((els) => els.map((e) => e.disabled))) assert.equal(d, true, 'Add to cart is disabled');
  await addButtons.first().evaluate((btn) => { btn.disabled = false; btn.click(); });
  await pv.waitForTimeout(300);
  assert.equal(await pv.evaluate(() => localStorage.getItem('fts_cart_v1')), cartBefore, 'the cart in storage is unchanged');
  assert.equal(await frame.locator('.toast').count(), 0, 'no "Added" toast');

  // Clicking a field selects it in the parent.
  await frame.locator('.hero .h1-a').click();
  await pv.waitForFunction(() => window.__msgs.some((m) => m && m.type === 'select'), null, { timeout: 5000 });
  const sel = await pv.evaluate(() => window.__msgs.filter((m) => m.type === 'select').pop());
  assert.deepEqual(sel, { type: 'select', sectionId: draftHero.id, path: 'headingLine1' }, 'select message');
  assert.ok(await frame.locator('.hero .h1-a.edit-selected').count(), 'the clicked field is outlined');
  await send({ type: 'highlight', sectionId: draftHero.id, path: 'lead' });
  await frame.waitForSelector('.hero .lead.edit-selected', { timeout: 5000 });
  assert.equal(await frame.locator('.edit-selected').count(), 1, 'one element is outlined');

  // An internal link asks the parent to switch pages; the frame itself stays put.
  await frame.locator('.main-nav a', { hasText: 'Menu' }).first().click();
  await pv.waitForFunction(() => window.__msgs.some((m) => m && m.type === 'navigate'), null, { timeout: 5000 });
  const nav = await pv.evaluate(() => window.__msgs.filter((m) => m.type === 'navigate').pop());
  assert.equal(nav.pageId, doc.pages.find((p) => p.systemKey === 'menu').id, 'navigate names the menu page');
  assert.ok(frame.url().endsWith('/site/preview.html'), `the frame did not navigate (${frame.url()})`);
  await pv.screenshot({ path: `${SHOTS}/site_preview_frame.png` });

  // Malformed messages, and messages from anyone but the parent, are ignored.
  await send('not an object');
  await send({ type: 'render' });
  await send({ type: 'render', document: null, pageId: homeId });
  const hacked = JSON.parse(JSON.stringify(doc));
  hero(hacked).settings.headingLine1 = 'Hacked heading';
  const hackedMsg = { type: 'render', document: hacked, pageId: homeId, device: 'desktop' };
  await pv.evaluate(() => new Promise((res) => { const s = document.createElement('iframe'); s.id = 'sib'; s.src = '/__e2e/blank.html'; s.onload = res; document.body.append(s); }));
  const sib = pv.frames().find((f) => f.url().endsWith('/__e2e/blank.html') && f.url().startsWith(BASE));
  await sib.evaluate((m) => window.top.frames[0].postMessage(m, location.origin), hackedMsg);
  await sib.evaluate((src) => new Promise((res) => { const f = document.createElement('iframe'); f.src = src; f.onload = res; document.body.append(f); }), `${OTHER}/__e2e/blank.html`);
  const evil = pv.frames().find((f) => f.url().startsWith(OTHER));
  assert.ok(evil, 'the other-origin frame loaded');
  await evil.evaluate((m) => window.top.frames[0].postMessage(m, '*'), hackedMsg);
  await evil.evaluate((m) => window.top.frames[0].postMessage(m, '*'), { type: 'highlight', sectionId: draftHero.id, path: 'headingLine1' });
  await pv.waitForTimeout(500);
  assert.equal(await frame.getByText('Hacked heading').count(), 0, 'messages from a sibling or another origin are ignored');
  assert.ok(await frame.locator('.hero .h1-a:has-text("Draft heading only in preview")').count(), 'the draft is still shown');
  assert.ok(await frame.locator('.hero .lead.edit-selected').count(), 'the highlight from another origin was ignored');
  assert.deepEqual(draftCalls, [], 'the preview frame never calls /api/m/*');
  await pv.close();

  // The lead image "x" may 404 if it were ever created; it was not, so there must be no errors at all.
  assert.deepEqual(errors, [], `console errors / CSP violations:\n${errors.join('\n')}`);
  console.log('SITE E2E PASSED'); console.log('no console errors / CSP violations');
  await b.close();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
