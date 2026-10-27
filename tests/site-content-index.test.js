'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/console/site/contentIndex.js');
const loadC = () => import('../public/js/site/content/index.js');

test('contentEntries lists section text with page, section, field and an editor link', async () => {
  const { contentEntries, searchContent } = await load();
  const { defaultSite } = await loadC();
  const doc = defaultSite();
  const hits = searchContent(contentEntries(doc), 'find us');
  const heading = hits.find((e) => e.fieldLabel === 'Heading');
  assert.ok(heading, 'the contact heading is found');
  assert.equal(heading.pageTitle, 'Home');
  assert.equal(heading.sectionLabel, 'Contact');
  assert.equal(heading.value, 'Find us');
  assert.equal(heading.path, 'pages.0.sections.5.settings.heading');
  assert.equal(heading.href, '#/website?page=pghome01&select=seccont1%7Cheading');
  const item = contentEntries(doc).find((e) => e.path === 'pages.0.sections.5.settings.items.0.title');
  assert.equal(item.fieldLabel, 'Items 1 › Title');
  const alt = contentEntries(doc).find((e) => e.path === 'pages.0.sections.0.settings.images.0.alt');
  assert.equal(alt.href, '#/website?page=pghome01&select=sechero1%7Cimages.0.alt', 'media alt text points at the alt input');
});

test('contentEntries covers rich text, page settings, site texts, navigation, checkout and wording', async () => {
  const { contentEntries, searchContent } = await load();
  const { defaultSite, COPY_KEYS } = await loadC();
  const doc = defaultSite();
  doc.pages.push({ id: 'pgabout1', slug: 'about', title: 'About', kind: 'content', status: 'published', seo: { title: 'About us', description: 'Our family kitchen', image: null, noindex: false },
    sections: [{ id: 'secrich1', type: 'richText', hidden: false, settings: { heading: 'Story', body: [{ type: 'p', children: [{ text: 'Cooked with ' }, { text: 'love', bold: true }] }, { type: 'ul', children: [[{ text: 'Trays' }], [{ text: 'Bento' }]] }] }, style: {} }] });
  const all = contentEntries(doc);
  const body = all.find((e) => e.sectionId === 'secrich1' && e.fieldLabel === 'Body');
  assert.equal(body.value, 'Cooked with love\nTrays\nBento', 'rich text is searched as plain text');
  const desc = searchContent(all, 'family kitchen')[0];
  assert.equal(desc.href, '#/website?page=pgabout1&select=%7Cpages.5.seo.description', 'page settings use a full document path');
  assert.equal(searchContent(all, 'weekly meals').find((e) => e.path === 'navigation.header.1.label').href, '#/website?select=%7Cnavigation.header.1.label');
  assert.ok(all.some((e) => e.path === 'checkout.note'), 'the checkout note');
  const key = Object.keys(COPY_KEYS)[0];
  assert.equal(all.find((e) => e.path === `copy.${key}`).value, COPY_KEYS[key].default, 'wording shows the default when not changed');
  doc.copy[key] = 'Changed words';
  assert.equal(contentEntries(doc).find((e) => e.path === `copy.${key}`).value, 'Changed words');
  assert.deepEqual(searchContent(all, '   '), [], 'an empty search finds nothing');
  assert.deepEqual(contentEntries(null), []);
});

test('snippet cuts long text around the match', async () => {
  const { snippet } = await load();
  assert.equal(snippet('short text', 'text'), 'short text');
  const long = `${'a'.repeat(100)} needle ${'b'.repeat(100)}`;
  const s = snippet(long, 'needle', 40);
  assert.ok(s.includes('needle') && s.startsWith('…') && s.endsWith('…'), s);
});

test('seoWarnings flags a missing or long search title and description', async () => {
  const { seoWarnings, TITLE_SHOWN, DESC_SHOWN } = await import('../public/js/console/site/seoChecks.js');
  const page = (title, description) => ({ seo: { title, description } });
  assert.deepEqual(seoWarnings(page('Menu', 'Trays and bento for groups.')), [], 'fine');
  assert.deepEqual(seoWarnings(page('', 'Trays.')), ['No search title: the page title is used.']);
  assert.deepEqual(seoWarnings(page('Menu', '  ')), ['No description: search engines pick their own text from the page.']);
  assert.match(seoWarnings(page('x'.repeat(TITLE_SHOWN + 1), 'ok'))[0], /search title is long/);
  assert.deepEqual(seoWarnings(page('x'.repeat(TITLE_SHOWN), 'ok')), [], 'exactly the shown length is fine');
  assert.match(seoWarnings(page('Menu', 'd'.repeat(DESC_SHOWN + 1)))[0], /description is long/);
  assert.equal(seoWarnings({}).length, 2, 'a page without seo gets both warnings');
});
