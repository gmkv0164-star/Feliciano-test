'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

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
  // The hand-written homeView these strings were once checked against was removed when the public
  // site switched to the published document (task 9); the strings below are the text it showed.
  const json = JSON.stringify(C.defaultSite());
  for (const s of ['Good Foods!', 'Great Moments!', 'How ordering works', 'What are you feeding?', 'Crowd-pleasing trays', 'Find us']) {
    assert.ok(json.includes(s), `default site has ${s}`);
  }
  for (const s of [
    'Catering · Food Packs · Food Trays · Grazing Table · Coffee Bar',
    'Freshly cooked with quality ingredients. Party trays for 10 to 50, premium bento, and corporate meals — ordered in minutes.',
    'Chicken Inasal in a foil tray with calamansi', 'Sweet and spicy pork with bell peppers', "Silab's Lengua Consetta in a foil tray", 'Chicken teriyaki bento with rice and slaw',
    'Choose your menu', 'Pick trays, bento or meal packs and add them to your cart.', 'Set the date and address', 'Tell us when and where, plus any special instructions.',
    'We confirm and cook', 'We confirm your order and price with you, cook fresh, pack and deliver.',
    'Plates and utensils', 'Order ahead:',
  ]) {
    assert.ok(json.includes(s), `default site has ${s}`);
  }
  const band = home(C.defaultSite()).sections[1].settings.items;
  assert.equal(band[0].text, 'are free with every tray.');
  assert.equal(band[1].text, 'at least {minLeadHours} hours before delivery.');
  assert.deepEqual(band[2], { kind: 'phone' });
  assert.ok(C.TEXT_TOKENS.includes('minLeadHours'));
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
  assert.equal(C.diffSummary(d), 'Home: changed Hero (Heading line 1); added page About');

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

test('documentWarnings: a link to a hidden section, or a section on an unpublished page, is flagged', async () => {
  const C = await load();
  const doc = C.defaultSite();
  const h = home(doc);
  const sid = h.sections[4].id;
  h.sections[4].hidden = true;
  doc.settings.announcement = { enabled: true, text: 'Steps', link: { kind: 'anchor', sectionId: sid }, tone: 'info' };
  doc.navigation.header.push({ id: 'nvstep01', label: 'Steps', link: { kind: 'anchor', sectionId: sid } });
  const w = C.documentWarnings(doc);
  const hit = (path) => w.find((x) => x.path === path);
  assert.ok(hit('settings.announcement.link'), JSON.stringify(w));
  assert.match(hit('settings.announcement.link').message, /hidden section/);
  assert.ok(hit(`navigation.header.${doc.navigation.header.length - 1}.link`));
  h.sections[4].hidden = false;
  assert.equal(C.documentWarnings(doc).filter((x) => /hidden section/.test(x.message)).length, 0, 'a visible section is fine');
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
