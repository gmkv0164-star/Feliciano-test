'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');

const loadR = () => import('../public/js/site/content/registry.js');
const loadD = () => import('../public/js/site/content/document.js');
const clone = (o) => JSON.parse(JSON.stringify(o));

async function baseDoc() {
  const R = await loadR();
  const sys = (key, id, slug, title) => ({
    id, slug, title, kind: 'system', systemKey: key, status: 'published',
    seo: { title, description: '', image: null, noindex: false },
    sections: R.SYSTEM_PAGES[key].fixed ? [{ id: `${id.slice(0, 6)}fx`, type: R.SYSTEM_PAGES[key].fixed, hidden: false, settings: R.SECTION_TYPES[R.SYSTEM_PAGES[key].fixed].defaults(), style: {} }] : [],
  });
  return {
    schemaVersion: 1,
    settings: { siteName: 'Feliciano', tagline: 'Good Foods', homepageId: 'aaaaaaaa', announcement: { enabled: false, text: '', link: null, tone: 'info' } },
    theme: { colors: { primary: '#3f5b40', primaryDark: '#2c4230', accent: '#e0a030', background: '#fbf7ef', surface: '#ffffff', text: '#222222', muted: '#6b6b6b' }, fonts: { display: 'display', ui: 'ui' }, radius: 'medium', shadow: 'soft', buttonShape: 'pill', density: 'normal' },
    navigation: { header: [], footer: { columns: [], text: '', showContact: true } },
    pages: [sys('home', 'aaaaaaaa', '', 'Home'), sys('menu', 'bbbbbbbb', 'menu', 'Menu'), sys('weekly', 'cccccccc', 'weekly', 'Weekly'), sys('checkout', 'dddddddd', 'checkout', 'Checkout'), sys('account', 'eeeeeeee', 'account', 'Account')],
    copy: {},
    checkout: { methods: R.PAYMENT_METHODS.map((method) => ({ method, enabled: true, instructions: '' })), note: '' },
  };
}
const contentPage = (id, slug, sections = []) => ({ id, slug, title: slug, kind: 'content', status: 'published', seo: { title: '', description: '', image: null, noindex: false }, sections });

test('PAYMENT_METHODS mirrors the server constant', async () => {
  const R = await loadR();
  assert.deepEqual(R.PAYMENT_METHODS, [...require('../server/core/constants').PAYMENT_METHODS]);
});

test('the base document is valid', async () => {
  const { validateDocument } = await loadD();
  const r = validateDocument(await baseDoc());
  assert.deepEqual(r.errors, {});
  assert.equal(r.ok, true);
});

test('registry lists every section type with labelled fields', async () => {
  const R = await loadR();
  assert.deepEqual(Object.keys(R.SECTION_TYPES).sort(), ['accountArea', 'announcement', 'banner', 'cards', 'checkoutForm', 'contact', 'cta', 'faq', 'gallery', 'hero', 'infoBand', 'logos', 'menuFull', 'menuHighlight', 'pricing', 'richText', 'stats', 'steps', 'team', 'testimonials', 'textImage', 'video', 'weeklyForm']);
  const walk = (fields, where) => {
    for (const [k, f] of Object.entries(fields)) {
      assert.ok(f.label, `${where}.${k} needs a label`);
      if (f.fields) walk(f.fields, `${where}.${k}`);
      if (f.of && f.of.fields) walk(f.of.fields, `${where}.${k}[]`);
    }
  };
  for (const [t, def] of Object.entries(R.SECTION_TYPES)) { walk(def.fields, t); if (def.items) walk(def.items.fields, `${t}.items`); }
  const hero = R.SECTION_TYPES.hero.fields;
  assert.equal(hero.headingLine1.label, 'Heading line 1');
  assert.equal(hero.headingLine2.label, 'Heading line 2');
  for (const [k, c] of Object.entries(R.COPY_KEYS)) {
    assert.match(k, /^[a-z]+(\.[a-zA-Z]+)+$/);
    assert.ok(c.label && c.page && typeof c.default === 'string' && c.default.length, k);
  }
  assert.equal(R.COPY_KEYS['menu.title'].default, 'Menu');
  assert.equal(R.COPY_KEYS['cart.empty'].default, 'Your cart is empty.');
});

test("every section type's defaults() validates", async () => {
  const R = await loadR();
  const { validateDocument } = await loadD();
  for (const [type, def] of Object.entries(R.SECTION_TYPES)) {
    const doc = await baseDoc();
    const section = { id: 'zzzzzzzz', type, hidden: false, settings: def.defaults(), style: {} };
    if (def.system === 'fixed') {
      const key = Object.keys(R.SYSTEM_PAGES).find((k) => R.SYSTEM_PAGES[k].fixed === type);
      doc.pages.find((p) => p.systemKey === key).sections = [section];
    } else doc.pages[0].sections = [section];
    const r = validateDocument(doc);
    assert.deepEqual(r.errors, {}, type);
    assert.equal(r.ok, true, type);
  }
});

test('unknown section type is a validation error, not a throw', async () => {
  const { validateDocument } = await loadD();
  const doc = await baseDoc();
  doc.pages[0].sections = [{ id: 'zzzzzzzz', type: 'nope', hidden: false, settings: {}, style: {} }];
  const r = validateDocument(doc);
  assert.equal(r.ok, false);
  assert.ok(r.errors['pages.0.sections.0.type']);
});

test('garbage input never throws', async () => {
  const { validateDocument } = await loadD();
  for (const v of [null, undefined, 5, 'x', [], { pages: 'x' }, { schemaVersion: 1, pages: [null, 3] }]) {
    assert.equal(validateDocument(v).ok, false);
  }
});

test('system pages cannot be removed, archived or lose their fixed section', async () => {
  const { validateDocument } = await loadD();
  const removed = await baseDoc();
  removed.pages = removed.pages.filter((p) => p.systemKey !== 'menu');
  assert.equal(validateDocument(removed).ok, false);
  assert.ok(Object.keys(validateDocument(removed).errors).length);

  const archived = await baseDoc();
  archived.pages[1].status = 'archived';
  assert.ok(validateDocument(archived).errors['pages.1.status']);

  const lost = await baseDoc();
  lost.pages[1].sections = [];
  assert.ok(validateDocument(lost).errors['pages.1.sections']);

  const twice = await baseDoc();
  twice.pages[1].sections.push({ ...clone(twice.pages[1].sections[0]), id: 'yyyyyyyy' });
  assert.ok(validateDocument(twice).errors['pages.1.sections']);
});

test('reserved and duplicate slugs are refused', async () => {
  const { validateDocument } = await loadD();
  const reserved = await baseDoc();
  reserved.pages.push(contentPage('ffffffff', 'login'));
  assert.ok(validateDocument(reserved).errors['pages.5.slug']);

  const dup = await baseDoc();
  dup.pages.push(contentPage('ffffffff', 'about'), contentPage('gggggggg', 'about'));
  assert.ok(validateDocument(dup).errors['pages.6.slug']);

  const dupId = await baseDoc();
  dupId.pages.push(contentPage('aaaaaaaa', 'about'));
  assert.ok(validateDocument(dupId).errors['pages.5.id']);

  const ok = await baseDoc();
  ok.pages.push(contentPage('ffffffff', 'about'));
  assert.equal(validateDocument(ok).ok, true);
});

test('duplicate section ids are refused', async () => {
  const { validateDocument } = await loadD();
  const R = await loadR();
  const doc = await baseDoc();
  const s = (id) => ({ id, type: 'steps', hidden: false, settings: R.SECTION_TYPES.steps.defaults(), style: {} });
  doc.pages.push(contentPage('ffffffff', 'about', [s('sssssss1'), s('sssssss1')]));
  assert.ok(validateDocument(doc).errors['pages.5.sections.1.id']);
});

test('homepageId must point to a published page', async () => {
  const { validateDocument } = await loadD();
  const missing = await baseDoc();
  missing.settings.homepageId = 'zzzzzzzz';
  assert.ok(validateDocument(missing).errors['settings.homepageId']);
  const hidden = await baseDoc();
  hidden.pages.push(contentPage('ffffffff', 'about'));
  hidden.pages[5].status = 'hidden';
  hidden.settings.homepageId = 'ffffffff';
  assert.ok(validateDocument(hidden).errors['settings.homepageId']);
});

test('at least one payment method must stay enabled', async () => {
  const { validateDocument } = await loadD();
  const doc = await baseDoc();
  doc.checkout.methods.forEach((m) => { m.enabled = false; });
  assert.ok(validateDocument(doc).errors['checkout.methods']);
  const wrong = await baseDoc();
  wrong.checkout.methods.pop();
  assert.ok(validateDocument(wrong).errors['checkout.methods']);
  const custom = await baseDoc();
  assert.equal(validateDocument(custom, { paymentMethods: ['Cash', 'GCash', 'Bank Transfer', 'Cash on Delivery'] }).ok, true);
  assert.ok(validateDocument(custom, { paymentMethods: ['Cash'] }).errors['checkout.methods']);
});

test('links must target existing pages and same-page sections', async () => {
  const { validateDocument } = await loadD();
  const doc = await baseDoc();
  const cta = (id, link) => ({ id, type: 'cta', hidden: false, settings: { heading: 'Hi', buttons: [{ label: 'Go', link, style: 'primary' }] }, style: {} });
  doc.pages.push(contentPage('ffffffff', 'about', [cta('sssssss1', { kind: 'page', pageId: 'nonexist' }), cta('sssssss2', { kind: 'anchor', sectionId: 'sssssss1' }), cta('sssssss3', { kind: 'anchor', sectionId: 'nowhere1' })]));
  const r = validateDocument(doc);
  assert.ok(r.errors['pages.5.sections.0.settings.buttons.0.link.pageId']);
  assert.equal(r.errors['pages.5.sections.1.settings.buttons.0.link.sectionId'], undefined);
  assert.ok(r.errors['pages.5.sections.2.settings.buttons.0.link.sectionId']);
  doc.navigation.header = [{ id: 'nnnnnnn1', label: 'X', link: { kind: 'page', pageId: 'nonexist' } }];
  assert.ok(validateDocument(doc).errors['navigation.header.0.link.pageId']);
});

test('document over 1 MB is refused', async () => {
  const { validateDocument } = await loadD();
  const R = await loadR();
  const doc = await baseDoc();
  const big = [{ type: 'p', children: [{ text: 'x'.repeat(1_100_000) }] }];
  doc.pages.push(contentPage('ffffffff', 'about', [{ id: 'sssssss1', type: 'richText', hidden: false, settings: { ...R.SECTION_TYPES.richText.defaults(), body: big }, style: {} }]));
  const r = validateDocument(doc);
  assert.equal(r.ok, false);
  assert.ok(r.errors._);
});

test('the 1 MB document limit is 1,000,000 bytes of UTF-8, not characters', async () => {
  const { validateDocument, documentBytes } = await loadD();
  const { LIMITS } = await import('../public/js/site/content/schema.js');
  assert.equal(LIMITS.docBytes, 1000000);
  const R = await loadR();
  const doc = await baseDoc();
  assert.equal(documentBytes(doc), Buffer.byteLength(JSON.stringify(doc), 'utf8'));
  // 400,000 three-byte characters: well under a million characters, over a million bytes.
  const big = [{ type: 'p', children: [{ text: '€'.repeat(400000) }] }];
  doc.pages.push(contentPage('ffffffff', 'about', [{ id: 'sssssss1', type: 'richText', hidden: false, settings: { ...R.SECTION_TYPES.richText.defaults(), body: big }, style: {} }]));
  assert.ok(JSON.stringify(doc).length < 1000000);
  const r = validateDocument(doc);
  assert.equal(r.ok, false);
  assert.match(r.errors._ || '', /larger than 1 MB/);
});

test('rich text is capped per section, summed across all richtext values', async () => {
  const { validateDocument } = await loadD();
  const para = (n) => [{ type: 'p', children: [{ text: 'x'.repeat(n) }] }];
  const doc = await baseDoc();
  const items = [0, 1].map(() => ({ question: 'Q', answer: para(12000) }));
  doc.pages.push(contentPage('ffffffff', 'about', [{ id: 'sssssss1', type: 'faq', hidden: false, settings: { heading: 'FAQ', items }, style: {} }]));
  const r = validateDocument(doc);
  assert.ok(r.errors['pages.5.sections.0'], JSON.stringify(r.errors));
  items[1].answer = para(7000);
  assert.equal(validateDocument(doc).ok, true);
});

test('copy may be partial but unknown keys are refused', async () => {
  const { validateDocument } = await loadD();
  const doc = await baseDoc();
  doc.copy = { 'menu.title': 'Our menu' };
  assert.equal(validateDocument(doc).ok, true);
  doc.copy = { 'menu.title': 'Our menu', 'bogus.key': 'x' };
  assert.ok(validateDocument(doc).errors['copy.bogus.key']);
  doc.copy = { 'menu.title': 5 };
  assert.ok(validateDocument(doc).errors['copy.menu.title']);
});

test('unknown top-level keys and limits are enforced', async () => {
  const { validateDocument } = await loadD();
  const doc = await baseDoc();
  doc.extra = 1;
  assert.ok(validateDocument(doc).errors.extra);
  const many = await baseDoc();
  for (let i = 0; i < 50; i++) many.pages.push(contentPage(`p${String(i).padStart(7, '0')}`, `page-${i}`));
  assert.ok(validateDocument(many).errors.pages);
});

test('video source is pattern validated', async () => {
  const { validateDocument } = await loadD();
  const mk = (source) => ({ id: 'sssssss1', type: 'video', hidden: false, settings: { heading: 'V', source }, style: {} });
  const doc = await baseDoc();
  doc.pages.push(contentPage('ffffffff', 'about', [mk({ kind: 'youtube', id: 'dQw4w9WgXcQ' })]));
  assert.equal(validateDocument(doc).ok, true);
  doc.pages[5].sections = [mk({ kind: 'youtube', id: 'bad' })];
  assert.ok(validateDocument(doc).errors['pages.5.sections.0.settings.source.id']);
  doc.pages[5].sections = [mk({ kind: 'vimeo', id: '123456789' })];
  assert.equal(validateDocument(doc).ok, true);
  doc.pages[5].sections = [mk({ kind: 'media', media: { mediaId: 3 } })];
  assert.equal(validateDocument(doc).ok, true);
});
