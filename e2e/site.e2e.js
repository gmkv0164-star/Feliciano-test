'use strict';
// Optional browser test (needs `npm i -D playwright` and the preview server: node scripts/preview-server.js).
// Part 1: the public website draws from the published site document.
// Part 2: the editor's preview frame draws a draft it is sent by postMessage, and nothing else.
// Part 3: the Website editor. Part 4: the Time Machine (history, compare, preview, restore).
// Part 5: the media library and the editor's media picker.
// Part 6: Pages & navigation, Appearance, Content search, checkout methods and the dashboard card.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const BASE = process.env.E2E_BASE || 'http://localhost:3100';
const SHOTS = process.env.E2E_SHOTS || '/tmp/shots';
const PW = 'demo-password-123';
const XSS = '<img src=x onerror="window.__xss=1">';

/** A valid RGB PNG of one flat colour, built here so no binary is committed. */
function makePng(w, h, [r, g, bl]) {
  const zlib = require('node:zlib');
  const table = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const x of buf) c = table[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type, 'latin1'), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, bl]).flat())]);
  const raw = Buffer.concat(Array.from({ length: h }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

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

  // An internal link asks the parent to switch pages; the frame itself stays put. (Header nav items
  // are editable text in the preview, so a menu category card is the link clicked here.)
  await frame.locator('a.cat-card').first().click();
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

  // ---- Part 3: the Website editor (superadmin console) ----
  const ectx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  // The stale-tab check below answers 409 on purpose; the browser logs that response, nothing else is allowed.
  const watch = (p, name) => {
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/status of 409/.test(m.text())) errors.push(`[${name} console.${m.type()}] ${m.text()}`); });
    p.on('pageerror', (e) => errors.push(`[${name} pageerror] ${e.message}`));
  };
  const ed = await ectx.newPage();
  watch(ed, 'editor');
  const papi = await b.newContext({ baseURL: BASE });
  const plogin = await papi.request.post('/api/auth/login', { data: { loginId: 'superadmin.demo@gmail.com', password: PW } });
  const pheaders = { 'X-CSRF-Token': (await plogin.json()).csrfToken, Origin: BASE };
  const originalDoc = (await (await papi.request.get('/api/m/site/draft')).json()).document;
  const NEW_HEADING = 'Fresh Trays Daily!';
  try {
    await ed.goto(`${BASE}/superadmin/`, { waitUntil: 'networkidle' });
    await ed.fill('#cid', 'superadmin.demo@gmail.com'); await ed.fill('#cpw', PW);
    await ed.getByRole('button', { name: 'Sign in' }).click();
    await ed.waitForSelector('.console');
    assert.ok((await ed.locator('.side-nav a').allTextContents()).includes('Website'), 'superadmin sees Website');
    const openEditor = async (p) => {
      await p.goto(`${BASE}/superadmin/#/website`, { waitUntil: 'networkidle' });
      await p.waitForSelector('.site-editor iframe.se-frame');
      const f = p.frames().find((x) => x.url().endsWith('/site/preview.html'));
      assert.ok(f, 'the editor shows the preview frame');
      await f.waitForSelector('.hero .h1-a', { timeout: 10000 });
      return f;
    };
    const status = (p) => p.locator('.se-status');
    const waitStatus = (p, text, timeout = 8000) => p.waitForFunction((t) => document.querySelector('.se-status')?.textContent.trim() === t, text, { timeout });
    const rowTypes = (p) => p.locator('.se-structure .se-row').evaluateAll((rows) => rows.map((r) => r.getAttribute('data-type')));

    // 1. Clicking the hero heading in the frame focuses "Heading line 1" in the settings panel.
    let ef = await openEditor(ed);
    await ef.locator('.hero .h1-a').click();
    await ed.waitForFunction(() => document.activeElement?.labels?.[0]?.textContent.startsWith('Heading line 1'), null, { timeout: 5000 });
    assert.equal(await ed.evaluate(() => document.activeElement.value), 'Good Foods!', 'the focused input holds the heading');
    assert.ok(await ef.locator('.hero .h1-a.edit-selected').count(), 'the heading is outlined in the frame');
    await ed.screenshot({ path: `${SHOTS}/editor_select.png` });

    // 2. Typing shows "Unsaved changes", the frame follows, then autosave reaches "Saved".
    await ed.locator(':focus').fill(NEW_HEADING);
    assert.equal((await status(ed).innerText()).trim(), 'Unsaved changes');
    await ef.waitForSelector(`.hero .h1-a:has-text("${NEW_HEADING}")`, { timeout: 5000 });
    await waitStatus(ed, 'Saved');

    // 3. The draft survives a reload.
    ef = await openEditor(ed);
    await ef.waitForSelector(`.hero .h1-a:has-text("${NEW_HEADING}")`, { timeout: 5000 });

    // 4. The public site still shows the published heading.
    const visitorCtx = await b.newContext({ viewport: { width: 1280, height: 900 } });
    const visitor = await visitorCtx.newPage();
    watch(visitor, 'visitor');
    await visitor.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await visitor.waitForSelector('.hero h1');
    assert.equal((await visitor.locator('.hero .h1-a').innerText()).trim(), 'Good Foods!', 'the public site is unchanged before publishing');

    // 5. Section builder: insert, move, duplicate, hide, delete.
    const home = ['hero', 'infoBand', 'menuHighlight', 'menuHighlight', 'steps', 'contact'];
    assert.deepEqual(await rowTypes(ed), home, 'structure list of the homepage');
    await ed.locator('.se-insert[data-index="1"]').click();
    await ed.locator('dialog.dlg[open]').getByRole('button', { name: 'Questions and answers' }).click();
    await ed.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
    assert.deepEqual(await rowTypes(ed), ['hero', 'faq', ...home.slice(1)], 'FAQ inserted between hero and band');
    const faqRow = (n = 0) => ed.locator('.se-structure .se-row[data-type="faq"]').nth(n);
    await faqRow().getByRole('button', { name: /down$/ }).click();
    assert.deepEqual(await rowTypes(ed), ['hero', 'infoBand', 'faq', ...home.slice(2)], 'FAQ moved down');
    await faqRow().getByRole('button', { name: /^Duplicate/ }).click();
    assert.deepEqual(await rowTypes(ed), ['hero', 'infoBand', 'faq', 'faq', ...home.slice(2)], 'FAQ duplicated');
    await faqRow(1).getByRole('button', { name: /^Hide/ }).click();
    assert.equal(await faqRow(1).getAttribute('data-hidden'), 'true', 'the copy is hidden');
    assert.equal(await faqRow(0).getAttribute('data-hidden'), 'false', 'the original is shown');
    await faqRow(1).getByRole('button', { name: /^Delete/ }).click();
    await ed.locator('dialog.dlg[open]').getByRole('button', { name: 'Delete' }).click();
    await ed.waitForFunction(() => document.querySelectorAll('.se-structure .se-row[data-type="faq"]').length === 1);
    assert.deepEqual(await rowTypes(ed), ['hero', 'infoBand', 'faq', ...home.slice(2)], 'the hidden copy was deleted');

    // 6. Device widths.
    const frameWidth = () => ed.locator('iframe.se-frame').evaluate((el) => el.offsetWidth);
    const canvasScrolls = () => ed.locator('.se-canvas').evaluate((el) => el.scrollWidth > el.clientWidth);
    assert.equal(await frameWidth(), 1280, 'desktop width');
    assert.equal(await canvasScrolls(), false, 'the desktop frame is scaled to fit: no horizontal scroll');
    await ed.screenshot({ path: `${SHOTS}/editor_desktop.png` });
    await ed.getByRole('button', { name: 'Mobile', exact: true }).click();
    assert.equal(await ed.getByRole('button', { name: 'Mobile', exact: true }).getAttribute('aria-pressed'), 'true');
    assert.equal(await ed.getByRole('button', { name: 'Desktop', exact: true }).getAttribute('aria-pressed'), 'false');
    assert.equal(await frameWidth(), 390, 'mobile width');
    assert.equal(await canvasScrolls(), false, 'no horizontal scroll on mobile');
    await ed.screenshot({ path: `${SHOTS}/editor_mobile.png` });
    await ed.getByRole('button', { name: 'Tablet', exact: true }).click();
    assert.equal(await frameWidth(), 820, 'tablet width');
    await ed.getByRole('button', { name: 'Desktop', exact: true }).click();

    // Site-wide text: clicking the "Menu" header item in the (scaled) frame opens Site settings on its label.
    await ef.locator('.main-nav a', { hasText: 'Menu' }).first().click();
    await ed.waitForFunction(() => document.activeElement?.getAttribute('data-path') === 'navigation.header.0.label', null, { timeout: 5000 });
    assert.equal(await ed.evaluate(() => document.activeElement.value), 'Menu', 'the nav label input is focused');
    assert.equal((await ed.locator('.se-right .se-title').first().innerText()).trim(), 'Site settings');
    assert.ok(await ef.locator('.main-nav a.edit-selected').count(), 'the nav item is outlined');
    assert.ok(ef.url().endsWith('/site/preview.html'), 'the frame did not navigate');

    // 7. Publish: the dialog saves first, then the public site shows the new heading.
    await ed.getByRole('button', { name: 'Publish', exact: true }).click();
    const dlg = ed.locator('dialog.dlg[open]');
    await dlg.locator('.se-publish-summary').waitFor({ timeout: 8000 });
    assert.ok(await dlg.getByText(/Home: /).count(), 'the change summary names the homepage');
    const anyway = dlg.getByLabel('Publish anyway');
    if (await anyway.count()) await anyway.check();
    await dlg.getByRole('button', { name: 'Publish now' }).click();
    await ed.waitForSelector('text=/Published version \\d+/', { timeout: 8000 });
    await waitStatus(ed, 'Saved');
    await visitor.reload({ waitUntil: 'networkidle' });
    await visitor.waitForSelector('.hero h1');
    assert.equal((await visitor.locator('.hero .h1-a').innerText()).trim(), NEW_HEADING, 'the public site shows the published heading');
    await visitorCtx.close();

    // 8. Stale tab: tab B saves over a version tab A already replaced, and gets the conflict dialog.
    const tabB = await ectx.newPage();
    watch(tabB, 'editor tab B');
    const bf = await openEditor(tabB);
    for (const [p, f, text] of [[ed, ef, 'Tab A line two'], [tabB, bf, 'Tab B line two']]) {
      await f.locator('.hero .h1-b').click();
      await p.waitForFunction(() => document.activeElement?.labels?.[0]?.textContent.startsWith('Heading line 2'), null, { timeout: 5000 });
      await p.locator(':focus').fill(text);
      await p.getByRole('button', { name: 'Save draft' }).click();
      if (p === ed) await waitStatus(ed, 'Saved');
    }
    await waitStatus(tabB, 'Conflict');
    const cdlg = tabB.locator('dialog.dlg[open]');
    await cdlg.getByRole('button', { name: 'Load the newer draft' }).waitFor({ timeout: 5000 });
    assert.ok(await cdlg.getByRole('button', { name: 'Keep my version' }).count(), 'the conflict dialog offers to keep mine');
    await tabB.screenshot({ path: `${SHOTS}/editor_conflict.png` });
    await cdlg.getByRole('button', { name: 'Load the newer draft' }).click();
    await tabB.locator('dialog.dlg[open]').getByRole('button', { name: 'Load it' }).click();
    await waitStatus(tabB, 'Saved');
    await bf.waitForSelector('.hero .h1-b:has-text("Tab A line two")', { timeout: 5000 });

    // Discard from a stale, clean tab: nothing is discarded, and "Keep my version" really saves
    // tab B's document (a PUT even though tab B has no unsaved edits).
    await ef.locator('.hero .h1-b').click();
    await ed.waitForFunction(() => document.activeElement?.labels?.[0]?.textContent.startsWith('Heading line 2'), null, { timeout: 5000 });
    await ed.locator(':focus').fill('Tab A again');
    await ed.getByRole('button', { name: 'Save draft' }).click();
    await waitStatus(ed, 'Saved');
    await tabB.getByRole('button', { name: 'Discard', exact: true }).click();
    await tabB.locator('dialog.dlg[open]').getByRole('button', { name: 'Discard changes' }).click();
    await waitStatus(tabB, 'Conflict');
    const ddlg = tabB.locator('dialog.dlg[open]');
    await ddlg.getByText(/Nothing was discarded/).waitFor({ timeout: 5000 });
    const puts = [];
    tabB.on('request', (r) => { if (r.method() === 'PUT' && r.url().endsWith('/api/m/site/draft')) puts.push(r.url()); });
    await ddlg.getByRole('button', { name: 'Keep my version' }).click();
    await tabB.locator('dialog.dlg[open]').getByText('Home: changed Hero (Heading line 2)').waitFor({ timeout: 5000 });
    await tabB.locator('dialog.dlg[open]').getByRole('button', { name: 'Save my version' }).click();
    await waitStatus(tabB, 'Saved');
    assert.equal(puts.length, 1, 'keeping my version sends one PUT');
    const kept = await tabB.evaluate(async () => (await (await fetch('/api/m/site/draft')).json()).document.pages[0].sections[0].settings.headingLine2);
    assert.equal(kept, 'Tab A line two', 'the server draft holds the version tab B kept');
    await tabB.close();
  } finally {
    // Put the published site back as it was, so the suite can run again on the same server.
    const draft = await (await papi.request.get('/api/m/site/draft')).json();
    const saved = await papi.request.put('/api/m/site/draft', { headers: pheaders, data: { document: originalDoc, baseVersion: draft.version } });
    if (saved.status() === 200) {
      await papi.request.post('/api/m/site/publish', { headers: pheaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
    }
    await papi.close();
    await ectx.close();
  }

  // ---- Part 4: the Time Machine (superadmin console) ----
  // Self-contained: it publishes its own newer version first, so it holds on a server where the parts
  // above already published several times. "old" is the version that was live when it started.
  const tctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  const tapi = await b.newContext({ baseURL: BASE });
  const tlogin = await tapi.request.post('/api/auth/login', { data: { loginId: 'superadmin.demo@gmail.com', password: PW } });
  const theaders = { 'X-CSRF-Token': (await tlogin.json()).csrfToken, Origin: BASE };
  const revisions = async () => (await tapi.request.get('/api/m/site/revisions?pageSize=100')).json();
  const revisionDoc = async (id) => (await (await tapi.request.get(`/api/m/site/revisions/${id}`)).json()).document;
  const tStartDoc = (await (await tapi.request.get('/api/m/site/draft')).json()).document;
  const TM_HEADING = 'Time Machine heading';
  try {
    const before = await revisions();
    const old = before.rows.find((r) => r.isCurrent);
    assert.ok(old, 'a revision is live');
    const oldHeading = hero(await revisionDoc(old.RevisionId)).settings.headingLine1;
    assert.notEqual(oldHeading, TM_HEADING);
    {
      const draft = await (await tapi.request.get('/api/m/site/draft')).json();
      hero(draft.document).settings.headingLine1 = TM_HEADING;
      const saved = await tapi.request.put('/api/m/site/draft', { headers: theaders, data: { document: draft.document, baseVersion: draft.version } });
      assert.equal(saved.status(), 200, `save draft: ${await saved.text()}`);
      const pub = await tapi.request.post('/api/m/site/publish', { headers: theaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
      assert.equal(pub.status(), 200, `publish: ${await pub.text()}`);
    }
    const mid = await revisions();
    const live = mid.rows.find((r) => r.isCurrent);
    assert.equal(live.VersionNo, old.VersionNo + 1, 'the new publish is the next version');
    const oldDoc = await revisionDoc(old.RevisionId);
    const liveDoc = await revisionDoc(live.RevisionId);

    const tm = await tctx.newPage();
    watch(tm, 'time machine');
    await tm.goto(`${BASE}/superadmin/`, { waitUntil: 'networkidle' });
    await tm.fill('#cid', 'superadmin.demo@gmail.com'); await tm.fill('#cpw', PW);
    await tm.getByRole('button', { name: 'Sign in' }).click();
    await tm.waitForSelector('.console');
    assert.ok((await tm.locator('.side-nav a').allTextContents()).includes('Time Machine'), 'superadmin sees Time Machine');

    // 1. The list shows v1 (initial), the old version and the new one, and only the new one is Live.
    await tm.goto(`${BASE}/superadmin/#/history`, { waitUntil: 'networkidle' });
    await tm.waitForSelector('.tm-list .tbl tbody tr');
    const rowOf = (n) => tm.locator(`.tm-list .tbl tbody tr[data-version="${n}"]`);
    for (const n of [1, old.VersionNo, live.VersionNo]) assert.equal(await rowOf(n).count(), 1, `the list has v${n}`);
    assert.ok(await rowOf(1).getByText('Initial', { exact: true }).count(), 'v1 is the initial version');
    assert.ok(await rowOf(live.VersionNo).getByText('Live', { exact: true }).count(), 'the new version is Live');
    assert.equal(await rowOf(old.VersionNo).getByText('Live', { exact: true }).count(), 0, 'the old version is not Live');
    assert.equal(await tm.locator('.tm-list .badge', { hasText: /^Live$/ }).count(), 1, 'exactly one Live badge');
    await tm.screenshot({ path: `${SHOTS}/time_machine_list.png` });

    // 2. Opening the old version compares it with the live one: the hero heading changed.
    await rowOf(old.VersionNo).click();
    await tm.waitForFunction((id) => location.hash === `#/history/${id}`, old.RevisionId, { timeout: 5000 });
    await tm.waitForSelector('.tm-detail .tm-diff');
    assert.equal(await tm.locator('#tm-compare').inputValue(), 'current', 'compares with the live version by default');
    await tm.locator('.tm-diff').getByText('Hero (Heading line 1)').waitFor({ timeout: 5000 });
    // The preview draws the old version, read-only.
    const tf = tm.frames().find((x) => x.url().endsWith('/site/preview.html'));
    assert.ok(tf, 'the detail shows the preview frame');
    await tf.waitForSelector(`.hero .h1-a:has-text("${oldHeading}")`, { timeout: 10000 });
    await tf.locator('.hero .h1-a').click(); // a select message from the frame changes nothing here
    assert.ok(tm.url().endsWith(`#/history/${old.RevisionId}`), 'clicking in the preview does not leave the detail');
    const tFrameWidth = () => tm.locator('iframe.se-frame').evaluate((el) => el.offsetWidth);
    assert.equal(await tFrameWidth(), 1280, 'desktop width');
    await tm.getByRole('button', { name: 'Mobile', exact: true }).click();
    assert.equal(await tFrameWidth(), 390, 'mobile width');
    await tm.getByRole('button', { name: 'Desktop', exact: true }).click();
    // Against the draft (which matches the live version now) the same change shows.
    await tm.locator('#tm-compare').selectOption('draft');
    await tm.locator('.tm-diff').getByText('Hero (Heading line 1)').waitFor({ timeout: 5000 });
    await tm.locator('#tm-compare').selectOption('current');
    await tm.locator('.tm-diff').getByText('Hero (Heading line 1)').waitFor({ timeout: 5000 });
    await tm.screenshot({ path: `${SHOTS}/time_machine_detail.png` });

    // 3. Restore asks first, then opens the editor on the old heading; the public site keeps the live one.
    await tm.getByRole('button', { name: 'Restore to draft' }).click();
    const rdlg = tm.locator('dialog.dlg[open]');
    await rdlg.getByText('This replaces your current draft. Published history is kept.', { exact: true }).waitFor({ timeout: 5000 });
    await rdlg.getByRole('button', { name: 'Restore to draft' }).click();
    await tm.waitForFunction(() => location.hash === '#/website', null, { timeout: 8000 });
    await tm.waitForSelector('.site-editor iframe.se-frame');
    const ef2 = tm.frames().find((x) => x.url().endsWith('/site/preview.html'));
    await ef2.waitForSelector(`.hero .h1-a:has-text("${oldHeading}")`, { timeout: 10000 });
    const pubVisitor = await (await b.newContext()).newPage();
    watch(pubVisitor, 'time machine visitor');
    await pubVisitor.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pubVisitor.waitForSelector('.hero h1');
    assert.equal((await pubVisitor.locator('.hero .h1-a').innerText()).trim(), TM_HEADING, 'the public site still shows the live version');

    // 4. Publishing makes a new version of kind "restore" from the old one; history is unchanged.
    await tm.getByRole('button', { name: 'Publish', exact: true }).click();
    const pdlg = tm.locator('dialog.dlg[open]');
    await pdlg.locator('.se-publish-summary').waitFor({ timeout: 8000 });
    const anyway2 = pdlg.getByLabel('Publish anyway');
    if (await anyway2.count()) await anyway2.check();
    await pdlg.getByRole('button', { name: 'Publish now' }).click();
    await tm.waitForSelector(`text=Published version ${live.VersionNo + 1}`, { timeout: 8000 });
    const after = await revisions();
    assert.equal(after.total, before.total + 2, 'two new versions in this part');
    const top = after.rows[0];
    assert.equal(top.VersionNo, live.VersionNo + 1);
    assert.equal(top.Kind, 'restore', 'the new version is a restore');
    assert.equal(top.SourceRevisionId, old.RevisionId, 'restored from the old version');
    assert.equal(top.isCurrent, true);
    assert.deepEqual(await revisionDoc(old.RevisionId), oldDoc, 'the old version is unchanged');
    assert.deepEqual(await revisionDoc(live.RevisionId), liveDoc, 'the replaced version is unchanged');
    await pubVisitor.reload({ waitUntil: 'networkidle' });
    await pubVisitor.waitForSelector('.hero h1');
    assert.equal((await pubVisitor.locator('.hero .h1-a').innerText()).trim(), oldHeading, 'the public site shows the restored heading');
    await pubVisitor.context().close();

    await tm.goto(`${BASE}/superadmin/#/history`, { waitUntil: 'networkidle' });
    await tm.waitForSelector(`.tm-list .tbl tbody tr[data-version="${top.VersionNo}"]`);
    assert.ok(await rowOf(top.VersionNo).getByText(`Restored from v${old.VersionNo}`).count(), 'the list says where the restore came from');
    assert.ok(await rowOf(top.VersionNo).getByText('Live', { exact: true }).count(), 'the restore is Live');
    await tm.screenshot({ path: `${SHOTS}/time_machine_restored.png` });
    assert.equal(await tm.locator('.tm-list .tbl tbody tr').count(), Math.min(after.total, 25), 'one row per version on the first page');
  } finally {
    // Leave the published site as this part found it.
    const draft = await (await tapi.request.get('/api/m/site/draft')).json();
    const current = (await revisions()).rows.find((x) => x.isCurrent);
    if (!current || JSON.stringify(await revisionDoc(current.RevisionId)) !== JSON.stringify(tStartDoc)) {
      const saved = await tapi.request.put('/api/m/site/draft', { headers: theaders, data: { document: tStartDoc, baseVersion: draft.version } });
      if (saved.status() === 200) {
        await tapi.request.post('/api/m/site/publish', { headers: theaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
      }
    }
    await tapi.close();
    await tctx.close();
  }

  // ---- Part 5: the media library and the editor's media picker ----
  // Two PNGs are built here (no binary is committed). The item is uploaded in the library, given alt
  // text, picked as a hero collage image in the editor and published; delete is then refused (in
  // use), a replacement keeps the id, and an SVG upload is refused with the server's message.
  const mctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  const mapi = await b.newContext({ baseURL: BASE });
  const mlogin = await mapi.request.post('/api/auth/login', { data: { loginId: 'superadmin.demo@gmail.com', password: PW } });
  const mheaders = { 'X-CSRF-Token': (await mlogin.json()).csrfToken, Origin: BASE };
  const mStartDoc = (await (await mapi.request.get('/api/m/site/draft')).json()).document;
  const PNG_A = makePng(48, 32, [200, 80, 40]);
  const PNG_B = makePng(64, 40, [40, 120, 200]);
  const ALT = 'E2E tray of grilled chicken';
  let mediaId = null;
  // The refusals below (409 in use, 415 SVG) are answered on purpose; the browser logs those responses.
  const watchMedia = (p, name) => {
    p.on('console', (m) => { if (['error', 'warning'].includes(m.type()) && !/status of (409|415)/.test(m.text())) errors.push(`[${name} console.${m.type()}] ${m.text()}`); });
    p.on('pageerror', (e) => errors.push(`[${name} pageerror] ${e.message}`));
  };
  try {
    const mp = await mctx.newPage();
    watchMedia(mp, 'media');
    await mp.goto(`${BASE}/superadmin/`, { waitUntil: 'networkidle' });
    await mp.fill('#cid', 'superadmin.demo@gmail.com'); await mp.fill('#cpw', PW);
    await mp.getByRole('button', { name: 'Sign in' }).click();
    await mp.waitForSelector('.console');
    assert.ok((await mp.locator('.side-nav a').allTextContents()).includes('Media library'), 'superadmin sees Media library');

    // 1. Upload a PNG from the library's toolbar.
    await mp.goto(`${BASE}/superadmin/#/media`, { waitUntil: 'networkidle' });
    await mp.waitForSelector('.media-lib');
    await mp.locator('.media-toolbar input[type="file"]').setInputFiles({ name: 'e2e-tray.png', mimeType: 'image/png', buffer: PNG_A });
    const card = mp.locator('.media-card', { hasText: 'e2e-tray' });
    await card.waitFor({ timeout: 8000 });
    mediaId = Number(await card.getAttribute('data-media-id'));
    assert.ok(mediaId > 0, 'the card carries its media id');
    assert.equal(await card.locator(`img[src="/media/${mediaId}"]`).count(), 1, 'the card shows the thumbnail');
    assert.ok(await card.getByText('48 × 32').count(), 'the card shows the dimensions');
    assert.ok(await card.getByText('Add alt text').count(), 'missing alt text is flagged');

    // 2. Alt text through "Edit details".
    await card.getByRole('button', { name: 'Edit details' }).click();
    const edlg = mp.locator('dialog.dlg[open]');
    await edlg.getByLabel('Alt text').fill(ALT);
    await edlg.getByRole('button', { name: 'Save' }).click();
    await mp.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
    await card.getByText(ALT).waitFor({ timeout: 5000 });
    assert.equal(await card.getByText('Add alt text').count(), 0, 'the flag is gone once alt text is set');
    assert.equal(await card.locator('img').getAttribute('alt'), ALT, 'the thumbnail uses the alt text');

    // 3. An SVG is refused, with the server's message beside the file name.
    await mp.locator('.media-toolbar input[type="file"]').setInputFiles({ name: 'bad.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') });
    const upErr = mp.locator('.media-upload-errors');
    await upErr.getByText(/bad\.svg/).waitFor({ timeout: 5000 });
    assert.match(await upErr.innerText(), /bad\.svg[\s\S]*Send one of: image\/png/, 'the refusal names the file and gives the reason');
    assert.equal(await mp.locator('.media-card', { hasText: 'bad' }).count(), 0, 'nothing was added');
    await mp.screenshot({ path: `${SHOTS}/task-20-media.png` });

    // 4. The editor's picker: choose the item as the first hero collage image, save and publish.
    await mp.goto(`${BASE}/superadmin/#/website`, { waitUntil: 'networkidle' });
    await mp.waitForSelector('.site-editor iframe.se-frame');
    const mf = mp.frames().find((x) => x.url().endsWith('/site/preview.html'));
    await mf.waitForSelector('.hero .h1-a', { timeout: 10000 });
    await mf.locator('.hero .h1-a').click();
    await mp.waitForFunction(() => document.activeElement?.labels?.[0]?.textContent.startsWith('Heading line 1'), null, { timeout: 5000 });
    const collage = mp.locator('fieldset', { has: mp.locator('legend', { hasText: 'Collage images' }) });
    await collage.getByRole('button', { name: 'Choose…' }).first().click();
    const pdlg = mp.locator('dialog.dlg[open]');
    await pdlg.locator('.media-picker').waitFor({ timeout: 5000 });
    const pick = pdlg.locator(`.media-card[data-media-id="${mediaId}"]`);
    await pick.waitFor({ timeout: 5000 });
    assert.ok(await pdlg.getByRole('tab', { name: 'Site photos' }).count(), 'the built-in photos stay pickable');
    await mp.waitForTimeout(400); // let the dialog finish fading in
    await mp.screenshot({ path: `${SHOTS}/task-20-picker.png` });
    await pick.getByRole('button', { name: /^Choose/ }).click();
    await mp.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
    await collage.locator(`img[src="/media/${mediaId}"]`).first().waitFor({ timeout: 5000 });
    await mf.locator(`.hero img[src="/media/${mediaId}"]`).waitFor({ timeout: 5000 });
    await mp.getByRole('button', { name: 'Save draft' }).click();
    await mp.waitForFunction(() => document.querySelector('.se-status')?.textContent.trim() === 'Saved', null, { timeout: 8000 });
    await mp.getByRole('button', { name: 'Publish', exact: true }).click();
    const pubDlg = mp.locator('dialog.dlg[open]');
    await pubDlg.locator('.se-publish-summary').waitFor({ timeout: 8000 });
    const anyway3 = pubDlg.getByLabel('Publish anyway');
    if (await anyway3.count()) await anyway3.check();
    await pubDlg.getByRole('button', { name: 'Publish now' }).click();
    await mp.waitForSelector('text=/Published version \\d+/', { timeout: 8000 });
    const mv = await (await b.newContext()).newPage();
    watchMedia(mv, 'media visitor');
    await mv.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    const pubImg = mv.locator(`.hero img[src="/media/${mediaId}"]`);
    await pubImg.waitFor({ timeout: 8000 });
    assert.equal(await pubImg.getAttribute('alt'), ALT, 'the public image carries the alt text');
    assert.equal(await pubImg.evaluate((img) => img.naturalWidth), 48, 'the public page shows the uploaded file');

    // 5. Delete is refused while the draft and the live site use it.
    await mp.goto(`${BASE}/superadmin/#/media`, { waitUntil: 'networkidle' });
    const card2 = mp.locator(`.media-card[data-media-id="${mediaId}"]`);
    await card2.waitFor({ timeout: 8000 });
    assert.ok(await card2.getByText('In draft').count(), 'usage badge: in draft');
    assert.ok(await card2.getByText('Live', { exact: true }).count(), 'usage badge: live');
    await card2.getByRole('button', { name: 'Delete' }).click();
    const ddlg = mp.locator('dialog.dlg[open]');
    await ddlg.getByText(/used by the draft and the live site/).waitFor({ timeout: 5000 });
    await ddlg.getByRole('button', { name: 'Delete' }).click();
    await mp.locator('dialog.dlg[open]').getByText(/in use/i).first().waitFor({ timeout: 5000 });
    await mp.locator('dialog.dlg[open]').getByRole('button', { name: 'OK' }).click();
    assert.equal((await mapi.request.get(`/media/${mediaId}`)).status(), 200, 'the item is still served');

    // 6. Replace the file: asked first (where it is used, cannot be undone); cancelling changes
    // nothing. Then same id, the served bytes and the public image change.
    await card2.locator('input[type="file"]').setInputFiles({ name: 'e2e-tray-2.png', mimeType: 'image/png', buffer: PNG_B });
    const rdlg2 = mp.locator('dialog.dlg[open]');
    await rdlg2.getByText(/used on the live site and in your draft — replacing the file changes them immediately and cannot be undone/).waitFor({ timeout: 5000 });
    await rdlg2.getByRole('button', { name: 'Cancel' }).click();
    await mp.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
    assert.deepEqual(Buffer.from(await (await mapi.request.get(`/media/${mediaId}`)).body()), PNG_A, 'cancelled: the old file is still served');
    await card2.locator('input[type="file"]').setInputFiles({ name: 'e2e-tray-2.png', mimeType: 'image/png', buffer: PNG_B });
    await mp.locator('dialog.dlg[open]').getByRole('button', { name: 'Replace file' }).click();
    await card2.getByText('64 × 40').waitFor({ timeout: 8000 });
    assert.equal(Number(await card2.getAttribute('data-media-id')), mediaId, 'the id is kept');
    const served = await mapi.request.get(`/media/${mediaId}`);
    assert.deepEqual(Buffer.from(await served.body()), PNG_B, 'the new bytes are served');
    // A new visitor (empty cache: /media/:id is cacheable for 5 minutes) sees the new file at the same URL.
    const mv2 = await (await b.newContext()).newPage();
    watchMedia(mv2, 'media visitor 2');
    await mv2.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await mv2.waitForFunction((id) => { const i = document.querySelector(`.hero img[src="/media/${id}"]`); return i && i.complete && i.naturalWidth === 64; }, mediaId, { timeout: 8000 });

    // 7. Byte ranges (video seeking): one range answers 206 with that slice.
    const ranged = await mapi.request.get(`/media/${mediaId}`, { headers: { Range: 'bytes=0-7' } });
    assert.equal(ranged.status(), 206);
    assert.equal(ranged.headers()['content-range'], `bytes 0-7/${PNG_B.length}`);
    assert.deepEqual(Buffer.from(await ranged.body()), PNG_B.subarray(0, 8));
    await mv.context().close();
    await mv2.context().close();

    // 8. Archive and un-archive: once the live site stops using it, Delete archives it (old versions
    // still do); the library opened at #/media?archived=1 shows it with an Un-archive button.
    {
      const draft = await (await mapi.request.get('/api/m/site/draft')).json();
      const saved = await mapi.request.put('/api/m/site/draft', { headers: mheaders, data: { document: mStartDoc, baseVersion: draft.version } });
      assert.equal(saved.status(), 200);
      const pub = await mapi.request.post('/api/m/site/publish', { headers: mheaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
      assert.equal(pub.status(), 200);
      const del = await mapi.request.delete(`/api/m/media/${mediaId}`, { headers: mheaders, data: { confirm: true } });
      assert.deepEqual(await del.json(), { archived: true });
    }
    await mp.goto(`${BASE}/superadmin/#/media?archived=1`, { waitUntil: 'networkidle' });
    await mp.reload({ waitUntil: 'networkidle' });
    assert.equal(await mp.locator('#media-archived').isChecked(), true, 'the link opens with archived items shown');
    const card3 = mp.locator(`.media-card[data-media-id="${mediaId}"]`);
    await card3.waitFor({ timeout: 8000 });
    assert.ok(await card3.getByText('Archived', { exact: true }).count(), 'shown as archived');
    await card3.getByRole('button', { name: 'Un-archive' }).click();
    await mp.waitForSelector('text=/is back in the library/', { timeout: 8000 });
    await mp.locator(`.media-card[data-media-id="${mediaId}"]`).getByRole('button', { name: 'Replace file' }).waitFor({ timeout: 8000 });
    assert.equal(await mp.locator(`.media-card[data-media-id="${mediaId}"]`).getByText('Archived', { exact: true }).count(), 0, 'no longer archived');
  } finally {
    // Put the published site back, then remove the test item (archived: an old version used it).
    const draft = await (await mapi.request.get('/api/m/site/draft')).json();
    const saved = await mapi.request.put('/api/m/site/draft', { headers: mheaders, data: { document: mStartDoc, baseVersion: draft.version } });
    if (saved.status() === 200) {
      await mapi.request.post('/api/m/site/publish', { headers: mheaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
    }
    if (mediaId) await mapi.request.delete(`/api/m/media/${mediaId}`, { headers: mheaders, data: { confirm: true } });
    await mapi.close();
    await mctx.close();
  }

  // ---- Part 6: Pages & navigation, Appearance, Content search, checkout methods, dashboard ----
  // Every screen edits the same draft and saves through the same PUT; the public state is put back
  // in `finally`, so the suite can run again on the same server.
  const sctx = await b.newContext({ viewport: { width: 1600, height: 1000 } });
  const sapi = await b.newContext({ baseURL: BASE });
  const slogin = await sapi.request.post('/api/auth/login', { data: { loginId: 'superadmin.demo@gmail.com', password: PW } });
  const sheaders = { 'X-CSRF-Token': (await slogin.json()).csrfToken, Origin: BASE };
  const sStartDoc = (await (await sapi.request.get('/api/m/site/draft')).json()).document;
  const waitSaved = (p) => p.waitForFunction(() => document.querySelector('.se-status')?.textContent.trim() === 'Saved', null, { timeout: 8000 });
  const publishHere = async (p) => {
    await p.getByRole('button', { name: 'Publish', exact: true }).click();
    const d = p.locator('dialog.dlg[open]');
    await d.locator('.se-publish-summary').waitFor({ timeout: 8000 });
    const anywayBox = d.getByLabel('Publish anyway');
    if (await anywayBox.count()) await anywayBox.check();
    await d.getByRole('button', { name: 'Publish now' }).click();
    await p.waitForSelector('text=/Published version \\d+/', { timeout: 8000 });
    await p.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
  };
  try {
    const sp = await sctx.newPage();
    watch(sp, 'site screens');
    await sp.goto(`${BASE}/superadmin/`, { waitUntil: 'networkidle' });
    await sp.fill('#cid', 'superadmin.demo@gmail.com'); await sp.fill('#cpw', PW);
    await sp.getByRole('button', { name: 'Sign in' }).click();
    await sp.waitForSelector('.console');
    const sideNav = await sp.locator('.side-nav a').allTextContents();
    for (const n of ['Pages & navigation', 'Content', 'Appearance', 'SEO']) assert.ok(sideNav.includes(n), `superadmin sees "${n}"`);

    // 6. The dashboard has a website card with the live version.
    await sp.goto(`${BASE}/superadmin/#/dashboard`, { waitUntil: 'networkidle' });
    await sp.locator('.site-card').getByText('Live version').waitFor({ timeout: 8000 });
    assert.ok(await sp.locator('.site-card a[href="#/website"]').count(), 'the card links to the editor');
    await sp.screenshot({ path: `${SHOTS}/task-21-dashboard.png` });

    // 1. Pages: add "About" (created hidden), publish it, add it to the header menu.
    await sp.goto(`${BASE}/superadmin/#/pages`, { waitUntil: 'networkidle' });
    await sp.waitForSelector('.sp-pages .sp-page');
    await sp.locator('#sp-new-title').fill('About');
    assert.equal(await sp.locator('#sp-new-slug').inputValue(), 'about', 'the address follows the title');
    await sp.getByRole('button', { name: 'Add page' }).click();
    const aboutRow = sp.locator('.sp-page[data-slug="about"]');
    await aboutRow.waitFor({ timeout: 5000 });
    assert.ok(await aboutRow.getByText('Hidden', { exact: true }).count(), 'a new page starts hidden');
    const aboutId = await aboutRow.getAttribute('data-page-id');
    await aboutRow.getByRole('button', { name: 'Publish About' }).click();
    await aboutRow.getByText('Published', { exact: true }).waitFor({ timeout: 5000 });

    // 2. System pages are locked: no delete or archive for "Menu"; a content page can be deleted.
    const menuRow = sp.locator('.sp-page[data-slug="menu"]');
    assert.ok(await menuRow.getByText('System page', { exact: true }).count(), 'Menu shows the lock badge');
    assert.equal(await menuRow.getByRole('button', { name: /^Delete/ }).count(), 0, 'Menu has no delete');
    assert.equal(await menuRow.getByRole('button', { name: /^Archive/ }).count(), 0, 'Menu has no archive');
    assert.ok(await aboutRow.getByRole('button', { name: 'Delete About' }).count(), 'a content page has delete');

    const navGroup = sp.locator('.sp-nav');
    const n = await navGroup.locator('[data-path^="navigation.header."][data-path$=".label"]').count();
    await navGroup.getByRole('button', { name: '+ Add menu item' }).click();
    const item = `navigation.header.${n}`;
    await sp.locator(`[data-path="${item}.label"]`).fill('About');
    await sp.locator(`[data-path="${item}.link.kind"]`).selectOption('page');
    await sp.locator(`[data-path="${item}.link.pageId"]`).selectOption(aboutId);
    await sp.getByRole('button', { name: 'Save draft' }).click();
    await waitSaved(sp);
    await sp.screenshot({ path: `${SHOTS}/task-21-pages.png`, fullPage: true });
    // The saved draft now differs from the live site, and the dashboard says so.
    await sp.goto(`${BASE}/superadmin/#/dashboard`, { waitUntil: 'networkidle' });
    await sp.locator('.site-card').getByText('Unpublished changes').waitFor({ timeout: 8000 });
    await sp.goto(`${BASE}/superadmin/#/pages`, { waitUntil: 'networkidle' });
    await aboutRow.waitFor({ timeout: 8000 });

    // The page gets a text block in the editor (via its "Edit content" link), then everything is published.
    await aboutRow.getByRole('link', { name: 'Edit the content of About' }).click();
    await sp.waitForSelector('.site-editor iframe.se-frame');
    await sp.waitForFunction((id) => document.querySelector('#se-page')?.value === id, aboutId, { timeout: 5000 });
    await sp.locator('.se-insert[data-index="0"]').click();
    await sp.locator('dialog.dlg[open]').getByRole('button', { name: 'Text block' }).click();
    await sp.waitForFunction(() => !document.querySelector('dialog.dlg[open]'));
    await sp.locator('.se-right input[data-path$=".settings.heading"]').fill('Our story');
    await sp.locator('.se-right textarea[data-path$=".settings.body.0.children"]').fill('Family cooking since 2019.');
    await publishHere(sp);
    const pv6 = await (await b.newContext()).newPage();
    watch(pv6, 'part 6 visitor');
    await pv6.goto(`${BASE}/#/p/about`, { waitUntil: 'networkidle' });
    await pv6.locator('#main').getByText('Our story', { exact: true }).waitFor({ timeout: 8000 });
    assert.ok(await pv6.locator('#main').getByText('Family cooking since 2019.').count(), 'the text block is on the public page');
    assert.ok((await pv6.locator('.main-nav a').allInnerTexts()).map((s) => s.trim()).includes('About'), 'the public nav shows About');

    // 3. Appearance: a new primary colour reaches the public site's --brand-primary.
    await sp.goto(`${BASE}/superadmin/#/appearance`, { waitUntil: 'networkidle' });
    const primary = sp.locator('input.se-hex[data-path="theme.colors.primary"]');
    await primary.waitFor({ timeout: 8000 });
    await primary.fill('#1f4e79');
    assert.equal(await sp.locator('.ap-preview').evaluate((el) => el.style.getPropertyValue('--brand-primary').trim()), '#1f4e79', 'the swatch preview follows the colour');
    await sp.screenshot({ path: `${SHOTS}/task-21-appearance.png` });
    await publishHere(sp);
    await pv6.goto(`${BASE}/`, { waitUntil: 'networkidle' });
    await pv6.reload({ waitUntil: 'networkidle' });
    await pv6.waitForSelector('.hero h1');
    assert.equal(await pv6.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--brand-primary').trim()), '#1f4e79', 'the public primary colour');

    // SEO: About has no description yet; writing one clears the warning and counts the characters.
    await sp.goto(`${BASE}/superadmin/#/seo`, { waitUntil: 'networkidle' });
    const seoRow = sp.locator(`.seo-row[data-page-id="${aboutId}"]`);
    await seoRow.getByText(/^No description/).waitFor({ timeout: 8000 });
    const DESC = 'How our family kitchen cooks for your table.';
    await seoRow.locator('textarea[data-path$=".seo.description"]').fill(DESC);
    assert.equal(await seoRow.getByText(/^No description/).count(), 0, 'the warning is gone');
    assert.ok(await seoRow.getByText(`${DESC.length}/160`).count(), 'the description counter');
    await sp.screenshot({ path: `${SHOTS}/site_seo.png`, fullPage: true });

    // Leaving right after an edit: the SEO screen's pending save lands before Pages reads the draft,
    // so a change saved on Pages meets no conflict and the SEO edit is kept.
    const DESC2 = 'Family cooking, ready for your table.';
    await seoRow.locator('textarea[data-path$=".seo.description"]').fill(DESC2);
    await sp.locator('.side-nav a', { hasText: 'Pages & navigation' }).click(); // well within the 3 s autosave
    await aboutRow.waitFor({ timeout: 8000 });
    await aboutRow.getByRole('button', { name: 'About, page settings' }).click();
    await sp.locator('.sp-panel input[data-path$=".seo.title"]').fill('About our kitchen');
    await sp.getByRole('button', { name: 'Save draft' }).click();
    await waitSaved(sp);
    assert.equal(await sp.locator('dialog.dlg[open]').count(), 0, 'no conflict dialog');
    const afterLeave = (await (await sapi.request.get('/api/m/site/draft')).json()).document.pages.find((p) => p.id === aboutId).seo;
    assert.equal(afterLeave.description, DESC2, 'the SEO edit made just before leaving is in the draft');
    assert.equal(afterLeave.title, 'About our kitchen', 'and so is the change made on Pages');

    // 4. Content search finds the contact heading; its Edit link focuses that input in the editor.
    await sp.goto(`${BASE}/superadmin/#/content`, { waitUntil: 'networkidle' });
    await sp.locator('#ct-search').fill('Find us');
    const hit = sp.locator('.ct-results .ct-row', { hasText: 'Find us' }).filter({ hasText: 'Heading' }).first();
    await hit.waitFor({ timeout: 5000 });
    assert.ok(await hit.getByText('Home', { exact: true }).count(), 'the row names the page');
    assert.ok(await hit.getByText('Contact', { exact: true }).count(), 'the row names the section');
    await hit.getByRole('link', { name: /^Edit/ }).click();
    await sp.waitForFunction(() => /settings\.heading$/.test(document.activeElement?.getAttribute('data-path') || ''), null, { timeout: 8000 });
    assert.equal(await sp.evaluate(() => document.activeElement.value), 'Find us', 'the contact heading input is focused');
    assert.ok(sp.url().includes('#/website?page='), 'the link opened the editor');

    // 5. Site settings → Checkout: turn Bank Transfer off and publish; the public checkout drops it.
    await sp.locator('.se-left').getByRole('button', { name: 'Site settings' }).click();
    await sp.locator('.se-right').getByRole('tab', { name: 'Checkout' }).click();
    await sp.locator('.se-right').getByLabel('Offer Bank Transfer').uncheck();
    await publishHere(sp);
    await pv6.goto(`${BASE}/#/menu/1`, { waitUntil: 'networkidle' });
    await pv6.reload({ waitUntil: 'networkidle' }); // a hash change keeps the document loaded before the publish
    await pv6.locator('article.product').first().getByRole('button', { name: 'Add to cart' }).click();
    await pv6.waitForSelector('.toast');
    await pv6.goto(`${BASE}/#/login`, { waitUntil: 'networkidle' });
    await pv6.fill('#li', 'customer.demo@gmail.com'); await pv6.fill('#lp', PW);
    await pv6.getByRole('button', { name: 'Sign in' }).click();
    await pv6.waitForSelector('h1:has-text("Your orders")');
    await pv6.goto(`${BASE}/#/checkout`, { waitUntil: 'networkidle' });
    await pv6.waitForSelector('h1:has-text("Checkout")');
    const left = (await pv6.locator('form select option:not([value=""])').allInnerTexts()).map((m) => m.trim());
    assert.deepEqual(left, ['Cash on Delivery', 'GCash', 'Cash'], 'Bank Transfer is gone from checkout');
    await pv6.context().close();
  } finally {
    const draft = await (await sapi.request.get('/api/m/site/draft')).json();
    const saved = await sapi.request.put('/api/m/site/draft', { headers: sheaders, data: { document: sStartDoc, baseVersion: draft.version } });
    if (saved.status() === 200) {
      await sapi.request.post('/api/m/site/publish', { headers: sheaders, data: { draftVersion: (await saved.json()).version, expectedRevisionId: draft.publishedRevisionId, confirm: true } });
    }
    await sapi.close();
    await sctx.close();
  }

  // The lead image "x" may 404 if it were ever created; it was not, so there must be no errors at all.
  assert.deepEqual(errors, [], `console errors / CSP violations:\n${errors.join('\n')}`);
  console.log('SITE E2E PASSED'); console.log('no console errors / CSP violations');
  await b.close();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
