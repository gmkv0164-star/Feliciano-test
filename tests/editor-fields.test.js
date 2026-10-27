'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/console/site/fieldkit.js');

test('joinPath joins dotted document paths', async () => {
  const { joinPath } = await load();
  assert.equal(joinPath('pages.0.sections.2.settings', 'headingLine1'), 'pages.0.sections.2.settings.headingLine1');
  assert.equal(joinPath('settings.items', 3), 'settings.items.3');
  assert.equal(joinPath('', 'settings'), 'settings');
});

test('nearestPath: exact, else nearest ancestor, else first descendant, else null', async () => {
  const { nearestPath } = await load();
  const paths = ['pages.0.title', 'pages.0.sections.1.settings.heading', 'pages.0.sections.1.settings.link.kind', 'pages.0.sections.1.settings.link.pageId', 'pages.0.sections.1.settings.items'];
  assert.equal(nearestPath(paths, 'pages.0.sections.1.settings.heading'), 'pages.0.sections.1.settings.heading');
  assert.equal(nearestPath(paths, 'pages.0.sections.1.settings.items.2.title'), 'pages.0.sections.1.settings.items');
  assert.equal(nearestPath(paths, 'pages.0.sections.1.settings.link'), 'pages.0.sections.1.settings.link.kind');
  // "items" must not count as an ancestor of "items2"
  assert.equal(nearestPath(['a.items'], 'a.items2'), null);
  assert.equal(nearestPath(paths, 'settings.siteName'), null);
  assert.equal(nearestPath(paths, ''), null);
});

test('blockToEditable flattens a paragraph and reads whole-run flags', async () => {
  const { blockToEditable } = await load();
  const link = { kind: 'system', key: 'menu' };
  assert.deepEqual(
    blockToEditable({ type: 'p', children: [{ text: 'Hello ', bold: true, link }, { text: 'world', bold: true }] }),
    { type: 'p', text: 'Hello world', bold: true, italic: false, link },
  );
  assert.deepEqual(
    blockToEditable({ type: 'h2', children: [{ text: 'A', italic: true }, { text: 'B' }] }),
    { type: 'h2', text: 'AB', bold: false, italic: false, link: null },
  );
  assert.deepEqual(blockToEditable({ type: 'quote', children: [] }), { type: 'quote', text: '', bold: false, italic: false, link: null });
});

test('blockToEditable puts one list item per line', async () => {
  const { blockToEditable } = await load();
  assert.deepEqual(
    blockToEditable({ type: 'ul', children: [[{ text: 'One', italic: true }], [{ text: 'Tw' , italic: true }, { text: 'o', italic: true }]] }),
    { type: 'ul', text: 'One\nTwo', bold: false, italic: true, link: null },
  );
});

test('editableToBlock builds the model shape, flags only when set', async () => {
  const { editableToBlock } = await load();
  assert.deepEqual(editableToBlock({ type: 'p', text: 'Hi', bold: false, italic: false, link: null }), { type: 'p', children: [{ text: 'Hi' }] });
  const link = { kind: 'url', href: 'https://example.com' };
  assert.deepEqual(editableToBlock({ type: 'h3', text: 'T', bold: true, italic: true, link }), { type: 'h3', children: [{ text: 'T', bold: true, italic: true, link }] });
  assert.deepEqual(
    editableToBlock({ type: 'ol', text: 'First\n\n Second \r\nThird', bold: true, italic: false, link: null }),
    { type: 'ol', children: [[{ text: 'First', bold: true }], [{ text: ' Second ', bold: true }], [{ text: 'Third', bold: true }]] },
  );
  assert.deepEqual(editableToBlock({ type: 'ul', text: '', bold: false, italic: false, link: null }), { type: 'ul', children: [] });
});

test('richtext round-trips through the editable form and stays valid', async () => {
  const { blockToEditable, editableToBlock } = await load();
  const { validateValue } = await import('../public/js/site/content/schema.js');
  const blocks = [
    { type: 'p', children: [{ text: 'Plain' }] },
    { type: 'ul', children: [[{ text: 'a', bold: true }], [{ text: 'b', bold: true }]] },
    { type: 'quote', children: [{ text: 'Q', italic: true, link: { kind: 'system', key: 'home' } }] },
  ];
  const back = blocks.map((b) => editableToBlock(blockToEditable(b)));
  assert.deepEqual(back, blocks);
  const errors = {};
  validateValue({ type: 'richtext' }, back, 'body', errors);
  assert.deepEqual(errors, {});
});

test('switching a block between list and paragraph keeps its text', async () => {
  const { blockToEditable, editableToBlock } = await load();
  const e = blockToEditable({ type: 'ul', children: [[{ text: 'a' }], [{ text: 'b' }]] });
  assert.deepEqual(editableToBlock({ ...e, type: 'p' }), { type: 'p', children: [{ text: 'a\nb' }] });
  const p = blockToEditable({ type: 'p', children: [{ text: 'x\ny' }] });
  assert.deepEqual(editableToBlock({ ...p, type: 'ol' }), { type: 'ol', children: [[{ text: 'x' }], [{ text: 'y' }]] });
});

test('normalizeHex accepts #rgb and #rrggbb in any case and returns lowercase, else null', async () => {
  const { normalizeHex } = await load();
  assert.equal(normalizeHex('#3F5B40'), '#3f5b40');
  assert.equal(normalizeHex(' #abc '), '#aabbcc');
  assert.equal(normalizeHex('3f5b40'), '#3f5b40');
  assert.equal(normalizeHex('#12345'), null);
  assert.equal(normalizeHex('red'), null);
  assert.equal(normalizeHex(''), null);
  assert.equal(normalizeHex(null), null);
});

test('parseIntField checks whole numbers and bounds with the validator wording', async () => {
  const { parseIntField } = await load();
  assert.deepEqual(parseIntField('3', { min: 2, max: 4 }), { value: 3 });
  assert.deepEqual(parseIntField(' 4 ', { min: 2, max: 4 }), { value: 4 });
  assert.deepEqual(parseIntField('1', { min: 2, max: 4 }), { error: 'Must be at least 2.' });
  assert.deepEqual(parseIntField('5', { min: 2, max: 4 }), { error: 'Must be at most 4.' });
  assert.deepEqual(parseIntField('2.5', {}), { error: 'Must be a whole number.' });
  assert.deepEqual(parseIntField('', {}), { error: 'Must be a whole number.' });
});

test('counterText shows used of max', async () => {
  const { counterText } = await load();
  assert.equal(counterText('Hello', 70), '5/70');
  assert.equal(counterText('', 160), '0/160');
  assert.equal(counterText(undefined, 70), '0/70');
});

test('linkDefault gives a valid starting link for each kind', async () => {
  const { linkDefault } = await load();
  const targets = { pages: [{ id: 'pghome01', title: 'Home' }], sections: [{ id: 'sechero1', label: 'Hero' }] };
  assert.deepEqual(linkDefault('page', targets), { kind: 'page', pageId: 'pghome01' });
  assert.deepEqual(linkDefault('system', targets), { kind: 'system', key: 'home' });
  assert.deepEqual(linkDefault('url', targets), { kind: 'url', href: '' });
  assert.deepEqual(linkDefault('anchor', targets), { kind: 'anchor', sectionId: 'sechero1' });
  assert.equal(linkDefault('anchor', { pages: [], sections: [] }), null);
  assert.equal(linkDefault('', targets), null);
});

test('starterValue builds a value that satisfies required fields and keeps defaults', async () => {
  const { starterValue } = await load();
  const { validateValue } = await import('../public/js/site/content/schema.js');
  const { SECTION_TYPES } = await import('../public/js/site/content/registry.js');
  const button = SECTION_TYPES.banner.fields.button;
  const v = starterValue(button);
  assert.deepEqual(v, { label: 'New item', link: { kind: 'system', key: 'home' }, style: 'primary' });
  const errors = {};
  validateValue(button, v, 'b', errors);
  assert.deepEqual(errors, {});
  assert.equal(starterValue({ type: 'string' }), '');
  assert.equal(starterValue({ type: 'int', min: 2, max: 4 }), 2);
  assert.equal(starterValue({ type: 'int', default: 3 }), 3);
  assert.equal(starterValue({ type: 'enum', values: ['a', 'b'] }), 'a');
  assert.equal(starterValue({ type: 'bool' }), false);
  assert.deepEqual(starterValue({ type: 'list' }), []);
  assert.deepEqual(starterValue({ type: 'richtext' }), [{ type: 'p', children: [{ text: '' }] }]);
  assert.equal(starterValue({ type: 'media' }), undefined);
  assert.equal(starterValue({ type: 'link' }), undefined);
  // video source: required enum gets its first value
  assert.deepEqual(starterValue(SECTION_TYPES.video.fields.source), { kind: 'media' });
});

test('guardedEditor: a stale panel writer throws after the section moves and changes nothing', async () => {
  const { guardedEditor, STALE_SECTION } = await load();
  const { createEditor } = await import('../public/js/console/site/model.js');
  const { defaultSite } = await import('../public/js/site/content/index.js');
  const ed = createEditor(defaultSite());
  const base = 'pages.0.sections.0';
  const g = guardedEditor(ed, [['pages.0.id', 'pghome01'], [`${base}.id`, 'sechero1']], STALE_SECTION);
  g.set(`${base}.settings.headingLine1`, 'Fresh');
  assert.equal(ed.get(`${base}.settings.headingLine1`), 'Fresh');
  ed.moveSection('pghome01', 'sechero1', 3);
  const snapshot = JSON.stringify(ed.doc);
  assert.throws(() => g.set(`${base}.settings.headingLine1`, 'Wrong'), { message: STALE_SECTION });
  assert.throws(() => g.addItem(`${base}.settings.items`), { message: STALE_SECTION });
  assert.throws(() => g.removeItem(`${base}.settings.items`, 0), { message: STALE_SECTION });
  assert.throws(() => g.moveItem(`${base}.settings.items`, 0, 1), { message: STALE_SECTION });
  assert.throws(() => g.toggleHidden('pghome01', 'sechero1'), { message: STALE_SECTION });
  assert.equal(JSON.stringify(ed.doc), snapshot);
  assert.equal(g.get(`${base}.id`), ed.get(`${base}.id`), 'reads pass through');
  ed.undo();
  g.set(`${base}.settings.headingLine1`, 'Back');
  assert.equal(ed.get(`${base}.settings.headingLine1`), 'Back');
});

test('guardedEditor guards page writes by page id', async () => {
  const { guardedEditor, STALE_PAGE } = await load();
  const { createEditor } = await import('../public/js/console/site/model.js');
  const { defaultSite } = await import('../public/js/site/content/index.js');
  const ed = createEditor(defaultSite());
  const g = guardedEditor(ed, [['pages.1.id', 'pgmenu01']], STALE_PAGE);
  ed.movePage('pgmenu01', 4);
  const snapshot = JSON.stringify(ed.doc);
  assert.throws(() => g.set('pages.1.title', 'X'), { message: STALE_PAGE });
  assert.throws(() => g.setPageStatus('pgmenu01', 'published'), { message: STALE_PAGE });
  assert.equal(JSON.stringify(ed.doc), snapshot);
});

test('fieldWarning reports the validator message for the field or one inside it', async () => {
  const { fieldWarning } = await load();
  assert.equal(fieldWarning({ type: 'string', required: true, max: 60 }, '  ', 'a.b'), 'This field is required.');
  assert.equal(fieldWarning({ type: 'string', max: 60 }, 'ok', 'a.b'), '');
  assert.match(fieldWarning({ type: 'link' }, { kind: 'url', href: '' }, 'a.link'), /Choose a link|https/);
  assert.match(fieldWarning({ type: 'link' }, { kind: 'url', href: 'ftp://x' }, 'a.link'), /https:\/\//);
  assert.equal(fieldWarning({ type: 'link' }, null, 'a.link'), '');
  assert.equal(fieldWarning({ type: 'color' }, '#abcdef', 'c'), '');
});

test('pickedMedia keeps the alt text only when the same file is picked again', async () => {
  const { pickedMedia, sameMedia } = await import('../public/js/console/site/fieldkit.js');
  const prev = { mediaId: 7, alt: 'Chicken tray' };
  assert.deepEqual(pickedMedia(prev, { mediaId: 7 }), { mediaId: 7, alt: 'Chicken tray' }, 'same item, no library alt');
  assert.deepEqual(pickedMedia(prev, { mediaId: 7, alt: 'Library alt' }), { mediaId: 7, alt: 'Chicken tray' }, 'same item keeps the alt written here');
  assert.deepEqual(pickedMedia(prev, { mediaId: 8 }), { mediaId: 8 }, 'a different item without alt clears it');
  assert.deepEqual(pickedMedia(prev, { mediaId: 8, alt: 'Pork tray' }), { mediaId: 8, alt: 'Pork tray' }, 'a different item brings its own alt');
  assert.deepEqual(pickedMedia(prev, { asset: '/assets/logo.jpg' }), { asset: '/assets/logo.jpg' }, 'library item to asset clears it');
  assert.deepEqual(pickedMedia({ asset: '/assets/a.jpg', alt: 'A' }, { asset: '/assets/a.jpg' }), { asset: '/assets/a.jpg', alt: 'A' }, 'same asset keeps it');
  assert.deepEqual(pickedMedia(null, { mediaId: 3, alt: 'X' }), { mediaId: 3, alt: 'X' }, 'nothing chosen before');
  assert.deepEqual(pickedMedia(undefined, { asset: '/assets/a.jpg' }), { asset: '/assets/a.jpg' });
  assert.equal(sameMedia({ mediaId: 1 }, { asset: '/assets/a.jpg' }), false);
});

test('replaceWarning says where a media item is used and that replacing it is immediate and final', async () => {
  const { replaceWarning } = await import('../public/js/console/site/mediaPicker.js');
  const all = replaceWarning({ draft: true, live: true, revisions: 3 });
  assert.match(all, /used on the live site, in your draft and in 2 earlier versions/);
  assert.match(all, /changes them immediately/);
  assert.match(all, /cannot be undone/);
  assert.match(replaceWarning({ draft: false, live: false, revisions: 1 }), /used in 1 earlier version —/);
  assert.match(replaceWarning({ draft: true, live: false, revisions: 0 }), /used in your draft —/);
  const unused = replaceWarning({ draft: false, live: false, revisions: 0 });
  assert.match(unused, /not used anywhere yet/);
  assert.match(unused, /cannot be undone/);
  assert.match(replaceWarning(undefined), /not used anywhere yet/);
});
