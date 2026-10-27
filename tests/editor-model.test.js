'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const loadM = () => import('../public/js/console/site/model.js');
const loadC = () => import('../public/js/site/content/index.js');
const clone = (o) => JSON.parse(JSON.stringify(o));

async function make(opts = {}) {
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const clock = { t: 1000 };
  const changes = [];
  const ed = createEditor(defaultSite(), { onChange: (d) => changes.push(d), now: () => clock.t, ...opts });
  return { ed, clock, changes };
}
async function assertValid(doc, msg) {
  const { validateDocument } = await loadC();
  const r = validateDocument(doc);
  assert.deepEqual(r.errors, {}, msg);
}
function allIds(node, out = []) {
  if (Array.isArray(node)) node.forEach((n) => allIds(n, out));
  else if (node && typeof node === 'object') {
    if (typeof node.id === 'string') out.push(node.id);
    Object.values(node).forEach((v) => allIds(v, out));
  }
  return out;
}
const unique = (a) => new Set(a).size === a.length;
const HOME = 'pghome01';

test('does not mutate the input document', async () => {
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const input = defaultSite();
  const before = JSON.stringify(input);
  const ed = createEditor(input);
  ed.set('settings.siteName', 'Changed');
  assert.equal(JSON.stringify(input), before);
  assert.equal(ed.doc.settings.siteName, 'Changed');
});

test('insert, move, duplicate, hide, remove a section, ids stay unique', async () => {
  const { ed } = await make();
  const n = ed.page(HOME).sections.length;
  const id = ed.insertSection(HOME, 1, 'faq');
  assert.match(id, /^[a-z0-9]{8}$/);
  assert.equal(ed.page(HOME).sections[1].id, id);
  assert.equal(ed.page(HOME).sections.length, n + 1);
  const s = ed.page(HOME).sections[1];
  assert.equal(s.type, 'faq');
  assert.equal(s.hidden, false);
  assert.ok(s.style && s.settings);
  ed.moveSection(HOME, id, 4);
  assert.equal(ed.page(HOME).sections[4].id, id);
  const copy = ed.duplicateSection(HOME, id);
  const secs = ed.page(HOME).sections;
  assert.equal(secs[secs.findIndex((x) => x.id === id) + 1].id, copy);
  ed.toggleHidden(HOME, id);
  assert.equal(ed.page(HOME).sections.find((x) => x.id === id).hidden, true);
  ed.toggleHidden(HOME, id);
  assert.equal(ed.page(HOME).sections.find((x) => x.id === id).hidden, false);
  ed.removeSection(HOME, copy);
  ed.removeSection(HOME, id);
  assert.equal(ed.page(HOME).sections.length, n);
  assert.ok(unique(allIds(ed.doc)));
});

test('insertSection refuses system types and unknown types', async () => {
  const { ed } = await make();
  for (const t of ['menuFull', 'weeklyForm', 'checkoutForm', 'accountArea']) {
    assert.throws(() => ed.insertSection(HOME, 0, t), /That section belongs to a system page\./);
  }
  assert.throws(() => ed.insertSection(HOME, 0, 'nope'));
});

test('fixed system sections cannot be removed or duplicated', async () => {
  const { ed } = await make();
  const sid = ed.page('pgmenu01').sections[0].id;
  assert.throws(() => ed.removeSection('pgmenu01', sid), (e) => e.message === 'This section is part of a system page.');
  assert.throws(() => ed.duplicateSection('pgmenu01', sid), /system page/);
  assert.equal(ed.page('pgmenu01').sections.length, 1);
});

test('duplicateSection gives fresh ids to nested items too', async () => {
  const { ed } = await make();
  const id = ed.insertSection(HOME, 0, 'cards');
  const sec = () => ed.page(HOME).sections.find((s) => s.id === id);
  ed.set('pages.0.sections.0.settings.items.0.id', 'itemaaaa');
  const copy = ed.duplicateSection(HOME, id);
  const copied = ed.page(HOME).sections.find((s) => s.id === copy);
  assert.notEqual(copied.id, id);
  assert.notEqual(copied.settings.items[0].id, sec().settings.items[0].id);
  assert.match(copied.settings.items[0].id, /^[a-z0-9]{8}$/);
  assert.ok(unique(allIds(ed.doc)));
});

test('get and set use dotted paths', async () => {
  const { ed } = await make();
  assert.equal(ed.get('pages.0.id'), HOME);
  ed.set('pages.0.sections.0.settings.headingLine1', 'Hello');
  assert.equal(ed.get('pages.0.sections.0.settings.headingLine1'), 'Hello');
  assert.equal(ed.get('pages.99.id'), undefined);
  assert.throws(() => ed.set('pages.99.title', 'x'));
  assert.throws(() => ed.set('nothing.here.deep', 'x'));
});

test('list helpers add, remove and move items', async () => {
  const { ed } = await make();
  ed.insertSection(HOME, 0, 'cards');
  const path = 'pages.0.sections.0.settings.items';
  const base = ed.get(path).length;
  ed.addItem(path);
  assert.equal(ed.get(path).length, base + 1);
  assert.equal(typeof ed.get(path)[base], 'object');
  ed.addItem(path, { title: 'Custom', text: '' });
  assert.equal(ed.get(path)[base + 1].title, 'Custom');
  ed.moveItem(path, base + 1, 0);
  assert.equal(ed.get(path)[0].title, 'Custom');
  ed.removeItem(path, 0);
  assert.equal(ed.get(path).length, base + 1);
  assert.throws(() => ed.addItem('pages.0.id'));
  assert.throws(() => ed.removeItem(path, 99));
});

test('addPage creates a hidden empty content page', async () => {
  const { ed } = await make();
  const id = ed.addPage({ title: 'About', slug: 'about' });
  const p = ed.page(id);
  assert.deepEqual([p.kind, p.status, p.slug, p.title, p.sections], ['content', 'hidden', 'about', 'About', []]);
  assert.deepEqual(p.seo, { title: 'About', description: '', image: null, noindex: false });
  assert.throws(() => ed.addPage({ title: 'X', slug: 'about' }), /address/i);
  assert.throws(() => ed.addPage({ title: 'X', slug: 'menu' }), /address/i);
  assert.throws(() => ed.addPage({ title: 'X', slug: 'Bad Slug' }), /address/i);
  assert.throws(() => ed.addPage({ title: 'X', slug: '' }), /address/i);
});

test('duplicatePage copies content pages with fresh ids and a free slug', async () => {
  const { ed } = await make();
  const id = ed.addPage({ title: 'About', slug: 'about' });
  ed.insertSection(id, 0, 'faq');
  const c1 = ed.duplicatePage(id);
  const c2 = ed.duplicatePage(id);
  assert.equal(ed.page(c1).slug, 'about-copy');
  assert.equal(ed.page(c2).slug, 'about-copy-2');
  assert.equal(ed.page(c1).title, 'About (copy)');
  assert.equal(ed.page(c1).status, 'hidden');
  assert.equal(ed.page(c1).sections.length, 1);
  assert.ok(unique(allIds(ed.doc)));
  assert.throws(() => ed.duplicatePage('pgmenu01'), /system/i);
  assert.throws(() => ed.duplicatePage(HOME), /system/i);
});

test('setPageStatus and movePage', async () => {
  const { ed } = await make();
  const id = ed.addPage({ title: 'About', slug: 'about' });
  ed.setPageStatus(id, 'published');
  assert.equal(ed.page(id).status, 'published');
  ed.setPageStatus(id, 'archived');
  assert.equal(ed.page(id).status, 'archived');
  assert.throws(() => ed.setPageStatus('pgmenu01', 'hidden'), /system/i);
  assert.throws(() => ed.setPageStatus('pgmenu01', 'archived'), /system/i);
  assert.throws(() => ed.setPageStatus(id, 'bogus'));
  const hp = ed.addPage({ title: 'Landing', slug: 'landing' });
  ed.setPageStatus(hp, 'published');
  ed.set('settings.homepageId', hp);
  assert.throws(() => ed.setPageStatus(hp, 'hidden'), /home/i);
  assert.throws(() => ed.setPageStatus(hp, 'archived'), /home/i);
  ed.movePage(hp, 0);
  assert.equal(ed.doc.pages[0].id, hp);
});

test('undo and redo restore exact documents; new change clears redo', async () => {
  const { ed, changes } = await make();
  const d0 = clone(ed.doc);
  assert.equal(ed.canUndo, false);
  ed.insertSection(HOME, 0, 'faq');
  const d1 = clone(ed.doc);
  ed.addPage({ title: 'About', slug: 'about' });
  const d2 = clone(ed.doc);
  assert.equal(ed.canUndo, true);
  ed.undo();
  assert.deepEqual(ed.doc, d1);
  assert.equal(ed.canRedo, true);
  ed.undo();
  assert.deepEqual(ed.doc, d0);
  assert.equal(ed.canUndo, false);
  ed.undo();
  assert.deepEqual(ed.doc, d0);
  ed.redo(); ed.redo();
  assert.deepEqual(ed.doc, d2);
  assert.equal(ed.canRedo, false);
  ed.undo();
  ed.set('settings.siteName', 'New');
  assert.equal(ed.canRedo, false);
  assert.ok(changes.length >= 6);
  assert.equal(changes.at(-1).settings.siteName, 'New');
});

test('typing on one field coalesces into one undo step', async () => {
  const { ed, clock } = await make();
  const orig = ed.doc.settings.siteName;
  ed.set('settings.siteName', 'A');
  clock.t += 100; ed.set('settings.siteName', 'Ab');
  clock.t += 100; ed.set('settings.siteName', 'Abc');
  ed.undo();
  assert.equal(ed.doc.settings.siteName, orig);
  assert.equal(ed.canUndo, false);
  ed.redo();
  assert.equal(ed.doc.settings.siteName, 'Abc');
  // a gap over 600 ms starts a new step
  clock.t += 700; ed.set('settings.siteName', 'Abcd');
  ed.undo();
  assert.equal(ed.doc.settings.siteName, 'Abc');
  // a different path starts a new step
  clock.t += 10; ed.set('settings.tagline', 'T');
  clock.t += 10; ed.set('settings.siteName', 'Z');
  ed.undo();
  assert.equal(ed.doc.settings.siteName, 'Abc');
});

test('history keeps at most 100 snapshots', async () => {
  const { ed, clock } = await make();
  for (let i = 0; i < 130; i++) { clock.t += 1000; ed.set('settings.siteName', 'n' + i); }
  let steps = 0;
  while (ed.canUndo) { ed.undo(); steps++; }
  assert.equal(steps, 100);
});

test('dirty tracks markSaved', async () => {
  const { ed } = await make();
  assert.equal(ed.dirty, false);
  ed.set('settings.siteName', 'X');
  assert.equal(ed.dirty, true);
  ed.markSaved();
  assert.equal(ed.dirty, false);
  ed.set('settings.siteName', 'Y');
  assert.equal(ed.dirty, true);
  ed.undo();
  assert.equal(ed.dirty, false);
});

test('replaceDocument resets history and saved snapshot', async () => {
  const { ed, changes } = await make();
  const { defaultSite } = await loadC();
  ed.set('settings.siteName', 'X');
  const next = defaultSite();
  next.settings.siteName = 'From server';
  ed.replaceDocument(next);
  assert.equal(ed.doc.settings.siteName, 'From server');
  assert.equal(ed.canUndo, false);
  assert.equal(ed.canRedo, false);
  assert.equal(ed.dirty, false);
  assert.equal(changes.at(-1).settings.siteName, 'From server');
  next.settings.siteName = 'mutated';
  assert.equal(ed.doc.settings.siteName, 'From server');
});

test('every operation result passes validateDocument', async () => {
  const { ed } = await make();
  const check = (m) => assertValid(ed.doc, m);
  await check('initial');
  const a = ed.insertSection(HOME, 2, 'banner'); await check('insert');
  ed.moveSection(HOME, a, 0); await check('move');
  const b = ed.duplicateSection(HOME, a); await check('dup');
  ed.toggleHidden(HOME, b); await check('hide');
  ed.set('pages.0.sections.0.settings.heading', 'Hello'); await check('set');
  const c = ed.insertSection(HOME, 0, 'cards'); await check('cards');
  ed.addItem('pages.0.sections.0.settings.items'); await check('addItem');
  ed.moveItem('pages.0.sections.0.settings.items', 0, 1); await check('moveItem');
  ed.removeItem('pages.0.sections.0.settings.items', 0); await check('removeItem');
  const p = ed.addPage({ title: 'About', slug: 'about' }); await check('addPage');
  ed.insertSection(p, 0, 'richText'); await check('page section');
  ed.setPageStatus(p, 'published'); await check('publish');
  const p2 = ed.duplicatePage(p); await check('dupPage');
  ed.movePage(p2, 1); await check('movePage');
  ed.setPageStatus(p2, 'archived'); await check('archive');
  ed.removeSection(HOME, c); await check('remove');
  ed.undo(); await check('undo');
  ed.redo(); await check('redo');
});

test('toggleHidden refuses fixed system sections and leaves history untouched', async () => {
  const { ed } = await make();
  const sid = ed.page('pgmenu01').sections[0].id;
  assert.throws(() => ed.toggleHidden('pgmenu01', sid), (e) => e.message === 'This section is part of a system page.');
  assert.equal(ed.page('pgmenu01').sections[0].hidden, false);
  assert.equal(ed.canUndo, false);
});

test('a failed op leaves document and history untouched', async () => {
  const { ed, changes } = await make();
  ed.set('settings.siteName', 'X');
  const before = JSON.stringify(ed.doc);
  const n = changes.length;
  assert.throws(() => ed.addPage({ title: 'A', slug: 'menu' }));
  assert.equal(JSON.stringify(ed.doc), before);
  assert.equal(changes.length, n);
  ed.undo();
  assert.notEqual(ed.doc.settings.siteName, 'X');
  assert.equal(ed.canUndo, false);
});

test('the sections-per-page limit is refused', async () => {
  const { ed } = await make();
  const id = ed.addPage({ title: 'Long', slug: 'long' });
  for (let i = 0; i < 40; i++) ed.insertSection(id, i, 'richText');
  assert.throws(() => ed.insertSection(id, 0, 'richText'), /at most 40/);
  assert.throws(() => ed.duplicateSection(id, ed.page(id).sections[0].id), /at most 40/);
  assert.equal(ed.page(id).sections.length, 40);
});

test('removePage deletes a content page as one undo step and keeps the document valid', async () => {
  const { ed } = await make();
  const id = ed.addPage({ title: 'About', slug: 'about' });
  const before = clone(ed.doc);
  ed.removePage(id);
  assert.equal(ed.page(id), undefined, 'the page is gone');
  await assertValid(ed.doc, 'valid after delete');
  ed.undo();
  assert.deepEqual(ed.doc, before, 'undo brings it back');
});

test('removePage refuses system pages, the homepage and pages something links to', async () => {
  const { ed } = await make();
  const menu = ed.doc.pages.find((p) => p.systemKey === 'menu');
  assert.throws(() => ed.removePage(menu.id), /system page cannot be deleted/);
  const id = ed.addPage({ title: 'About', slug: 'about' });
  ed.setPageStatus(id, 'published');
  ed.set('settings.homepageId', id);
  assert.throws(() => ed.removePage(id), /homepage cannot be deleted/);
  ed.set('settings.homepageId', ed.doc.pages[0].id);
  ed.addItem('navigation.header', { id: 'nvabout1', label: 'About', link: { kind: 'page', pageId: id } });
  const snapshot = clone(ed.doc);
  assert.throws(() => ed.removePage(id), /^Error: The navigation links to this page/);
  assert.deepEqual(ed.doc, snapshot, 'a refused delete changes nothing');
  ed.removeItem('navigation.header', ed.doc.navigation.header.length - 1);
  ed.removePage(id);
  assert.equal(ed.page(id), undefined);
});
