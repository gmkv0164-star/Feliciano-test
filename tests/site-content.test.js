'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const load = () => import('../public/js/site/content/index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));
const home = (doc) => doc.pages.find((p) => p.systemKey === 'home');

test('default site validates', async () => {
  const C = await load();
  const doc = C.defaultSite();
  const r = C.validateDocument(doc);
  assert.deepEqual(r.errors, {});
  assert.equal(r.ok, true);
  assert.deepEqual(Object.keys(C.SYSTEM_PAGES).sort(), doc.pages.map((p) => p.systemKey).sort());
  assert.equal(doc.settings.homepageId, home(doc).id);
  assert.deepEqual(C.defaultSite(), doc);
  assert.notEqual(C.defaultSite(), doc);
});

test('default site has no warnings', async () => {
  const C = await load();
  assert.deepEqual(C.documentWarnings(C.defaultSite()), []);
});

test("default home copy matches today's homepage", async () => {
  const C = await load();
  const views = fs.readFileSync(path.join(__dirname, '..', 'public/js/site/views.js'), 'utf8');
  const json = JSON.stringify(C.defaultSite());
  for (const s of ['Good Foods!', 'Great Moments!', 'How ordering works', 'What are you feeding?', 'Crowd-pleasing trays', 'Find us']) {
    assert.ok(views.includes(s), `views.js has ${s}`);
    assert.ok(json.includes(s), `default site has ${s}`);
  }
  const types = home(C.defaultSite()).sections.map((s) => s.type);
  assert.deepEqual(types, ['hero', 'infoBand', 'menuHighlight', 'menuHighlight', 'steps', 'contact']);
});

test('siteDiff of identical documents is empty', async () => {
  const C = await load();
  const d = C.siteDiff(C.defaultSite(), C.defaultSite());
  assert.equal(d.isEmpty, true);
  assert.equal(C.diffSummary(d), 'No changes');
});

test('siteDiff reports a changed field, an added page, a moved section', async () => {
  const C = await load();
  const a = C.defaultSite();
  const b = clone(a);
  const h = home(b);
  h.sections.find((s) => s.type === 'hero').settings.headingLine1 = 'Hello!';
  b.pages.push({ id: 'abcd1234', slug: 'about', title: 'About', kind: 'content', status: 'published', seo: { title: '', description: '', image: null, noindex: false }, sections: [] });
  const d = C.siteDiff(a, b);
  assert.equal(d.isEmpty, false);
  assert.deepEqual(d.pages.added, [{ id: 'abcd1234', title: 'About' }]);
  const changed = d.pages.changed.find((p) => p.title === 'Home');
  assert.deepEqual(changed.sections.changed, [{ id: h.sections[0].id, type: 'hero', fields: ['headingLine1'] }]);
  assert.equal(C.diffSummary(d), 'Home: changed hero (headingLine1); added page About');

  const c = clone(a);
  const hs = home(c).sections;
  [hs[1], hs[4]] = [hs[4], hs[1]];
  const m = C.siteDiff(a, c).pages.changed[0].sections.moved.map((s) => s.id);
  assert.ok(m.includes(home(a).sections[4].id));
  assert.ok(C.diffSummary(C.siteDiff(a, c)).includes('moved'));

  const t = clone(a);
  t.theme.colors.accent = '#000000';
  t.checkout.note = 'x';
  const dt = C.siteDiff(a, t);
  assert.deepEqual(dt.theme, ['colors.accent']);
  assert.equal(dt.checkout, true);
  assert.ok(C.diffSummary({ ...d, pages: { ...d.pages, changed: Array.from({ length: 400 }, (_, i) => ({ id: `x${i}`, title: 'Page '.repeat(5), sections: { added: [], removed: [], moved: [], changed: [] }, meta: ['title'] })) } }).length <= 2000);
});

test('collectMediaRefs finds ids in nested lists, style backgrounds, settings.logo, seo.image', async () => {
  const C = await load();
  const doc = C.defaultSite();
  doc.settings.logo = { mediaId: 9 };
  const p = home(doc);
  p.seo.image = { mediaId: 4 };
  p.sections[0].settings.images[0] = { mediaId: 2, alt: 'x' };
  p.sections[0].style.background = 'image';
  p.sections[0].style.backgroundImage = { mediaId: 7 };
  p.sections[5].settings.items = [{ title: 'a', text: '' }];
  doc.pages[1].sections[0].settings = { ...doc.pages[1].sections[0].settings };
  p.sections[4].settings.items[0].extra = { mediaId: 2 };
  assert.deepEqual(C.collectMediaRefs(doc), [2, 4, 7, 9]);
  assert.deepEqual(C.collectMediaRefs(C.defaultSite()), []);
});

test('contrast warning fires for #777777 on #888888 and not for defaults', async () => {
  const C = await load();
  const doc = C.defaultSite();
  doc.theme.colors.text = '#777777';
  doc.theme.colors.background = '#888888';
  doc.theme.colors.surface = '#000000';
  const w = C.documentWarnings(doc).filter((x) => x.path === 'theme.colors.text');
  assert.equal(w.length, 1);
  assert.equal(w[0].level, 'warning');
  assert.match(w[0].message, /background/);
});

test('documentWarnings: alt text, empty heading, hidden page link, empty items, hidden homepage', async () => {
  const C = await load();
  const doc = C.defaultSite();
  const h = home(doc);
  h.sections[0].settings.images[1] = { asset: '/assets/dish-spicypork.jpg' };
  h.sections[2].settings.heading = '';
  h.sections[4].settings.items = [];
  doc.pages.push({ id: 'zzzz0001', slug: 'old', title: 'Old', kind: 'content', status: 'hidden', seo: { title: '', description: '', image: null, noindex: false }, sections: [] });
  doc.navigation.header.push({ id: 'nvold001', label: 'Old', link: { kind: 'page', pageId: 'zzzz0001' } });
  const paths = C.documentWarnings(doc).map((x) => x.path);
  assert.ok(paths.includes('pages.0.sections.0.settings.images.1'));
  assert.ok(paths.includes('pages.0.sections.2.settings.heading'));
  assert.ok(paths.includes('pages.0.sections.4.settings.items'));
  assert.ok(paths.includes('navigation.header.4.link'));
  h.sections.forEach((s) => { s.hidden = true; });
  assert.ok(C.documentWarnings(doc).some((x) => x.path === 'pages.0.sections' && /homepage/.test(x.message)));
});
