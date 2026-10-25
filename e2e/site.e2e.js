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
    assert.ok((await ed.locator('.side-nav a').allInnerTexts()).includes('Website'), 'superadmin sees Website');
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
    await tabB.locator('dialog.dlg[open]').getByText('Home: changed hero (headingLine2)').waitFor({ timeout: 5000 });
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

  // The lead image "x" may 404 if it were ever created; it was not, so there must be no errors at all.
  assert.deepEqual(errors, [], `console errors / CSP violations:\n${errors.join('\n')}`);
  console.log('SITE E2E PASSED'); console.log('no console errors / CSP violations');
  await b.close();
})().catch((e) => { console.error('E2E FAILED:', e.message); process.exit(1); });
