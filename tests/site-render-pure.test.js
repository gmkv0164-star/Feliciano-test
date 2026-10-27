'use strict';
// DOM-free helpers of the site renderer (public/js/site/render/links.js and theme.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const links = () => import('../public/js/site/render/links.js');
const theme = () => import('../public/js/site/render/theme.js');
const content = () => import('../public/js/site/content/index.js');

const docWithPages = async () => {
  const C = await content();
  const doc = C.defaultSite();
  doc.pages.push({
    id: 'pgabout1', slug: 'about-us', title: 'About', kind: 'content', status: 'published',
    seo: { title: 'About', description: '', image: null, noindex: false },
    sections: [
      { id: 'secstep9', type: 'steps', hidden: false, settings: { heading: 'x', items: [] }, style: {} },
      { id: 'secrich1', type: 'richText', hidden: false, settings: { heading: '', body: [] }, style: {} },
    ],
  });
  return doc;
};

test('linkHref maps every link kind', async () => {
  const { linkHref } = await links();
  const doc = await docWithPages();
  // pages: content pages under #/p/<slug>, system pages at their own route, the homepage at #/
  assert.equal(linkHref({ kind: 'page', pageId: 'pgabout1' }, doc), '#/p/about-us');
  assert.equal(linkHref({ kind: 'page', pageId: 'pgmenu01' }, doc), '#/menu');
  assert.equal(linkHref({ kind: 'page', pageId: 'pgweek01' }, doc), '#/weekly');
  assert.equal(linkHref({ kind: 'page', pageId: 'pghome01' }, doc), '#/');
  assert.equal(linkHref({ kind: 'page', pageId: 'zzzzzzzz' }, doc), '#/');
  // system keys
  const sys = { home: '#/', menu: '#/menu', weekly: '#/weekly', login: '#/login', register: '#/register', orders: '#/orders', account: '#/account', cart: '#/cart' };
  for (const [key, href] of Object.entries(sys)) assert.equal(linkHref({ kind: 'system', key }, doc), href, key);
  assert.equal(linkHref({ kind: 'system', key: 'admin' }, doc), '#/');
  // anchors: today's #how and #contact on the home page are kept, everything else is #<sectionId>
  assert.equal(linkHref({ kind: 'anchor', sectionId: 'secstep1' }, doc), '#how');
  assert.equal(linkHref({ kind: 'anchor', sectionId: 'seccont1' }, doc), '#contact');
  assert.equal(linkHref({ kind: 'anchor', sectionId: 'secstep9' }, doc), '#secstep9');
  assert.equal(linkHref({ kind: 'anchor', sectionId: 'secrich1' }, doc), '#secrich1');
  assert.equal(linkHref({ kind: 'anchor', sectionId: 'nothere1' }, doc), '#nothere1');
  // urls pass through, but only the allowed schemes
  assert.equal(linkHref({ kind: 'url', href: 'https://example.com/a?b=1' }, doc), 'https://example.com/a?b=1');
  assert.equal(linkHref({ kind: 'url', href: 'tel:+639171234567' }, doc), 'tel:+639171234567');
  assert.equal(linkHref({ kind: 'url', href: 'mailto:hi@example.com' }, doc), 'mailto:hi@example.com');
  assert.equal(linkHref({ kind: 'url', href: 'javascript:alert(1)' }, doc), '#');
  assert.equal(linkHref({ kind: 'url', href: 'data:text/html,x' }, doc), '#');
  assert.equal(linkHref(null, doc), '#');
  assert.equal(linkHref({ kind: 'weird' }, doc), '#');
});

test('anchorTarget names the element id and the page it lives on', async () => {
  const { anchorTarget } = await links();
  const doc = await docWithPages();
  assert.deepEqual(anchorTarget({ kind: 'anchor', sectionId: 'secstep1' }, doc), { id: 'how', pageHref: '#/' });
  assert.deepEqual(anchorTarget({ kind: 'anchor', sectionId: 'secrich1' }, doc), { id: 'secrich1', pageHref: '#/p/about-us' });
  assert.deepEqual(anchorTarget({ kind: 'anchor', sectionId: 'nothere1' }, doc), { id: 'nothere1', pageHref: null });
});

test('sectionAnchor keeps the first steps and contact section ids of the homepage', async () => {
  const { sectionAnchor } = await links();
  const doc = await docWithPages();
  const home = doc.pages[0];
  assert.equal(sectionAnchor(home.sections.find((s) => s.type === 'steps'), home), 'how');
  assert.equal(sectionAnchor(home.sections.find((s) => s.type === 'contact'), home), 'contact');
  assert.equal(sectionAnchor(home.sections[0], home), 'sechero1');
  const second = { id: 'secstep2', type: 'steps' };
  assert.equal(sectionAnchor(second, { systemKey: 'home', sections: [...home.sections, second] }), 'secstep2');
  const about = doc.pages.find((p) => p.id === 'pgabout1');
  assert.equal(sectionAnchor(about.sections[0], about, doc), 'secstep9');
  // a content page chosen as homepage keeps today's ids too
  doc.settings.homepageId = 'pgabout1';
  assert.equal(sectionAnchor(about.sections[0], about, doc), 'how');
});

test('copyText falls back to the registry default for a missing key', async () => {
  const { copyText } = await links();
  const { COPY_KEYS } = await content();
  assert.equal(copyText({ copy: {} }, 'cart.title'), COPY_KEYS['cart.title'].default);
  assert.equal(copyText({}, 'cart.title'), 'Your cart');
  assert.equal(copyText(null, 'menu.tabAll'), 'All');
  assert.equal(copyText({ copy: { 'cart.title': '' } }, 'cart.title'), 'Your cart');
  assert.equal(copyText({ copy: { 'cart.title': 'Your basket' } }, 'cart.title'), 'Your basket');
  assert.equal(copyText({ copy: {} }, 'no.such.key'), '');
});

test('resolveTokens fills {minLeadHours}, {phone} and {address} from the public settings', async () => {
  const { resolveTokens } = await links();
  const site = { phone: '0917 123 4567', address: 'Novaliches, QC', minLeadHours: 24 };
  assert.equal(resolveTokens('at least {minLeadHours} hours before delivery.', site), 'at least 24 hours before delivery.');
  assert.equal(resolveTokens('{phone} / {phone} at {address}', site), '0917 123 4567 / 0917 123 4567 at Novaliches, QC');
  assert.equal(resolveTokens('{unknown} {PHONE}', site), '{unknown} {PHONE}');
  assert.equal(resolveTokens('call {phone}', {}), 'call ');
  assert.equal(resolveTokens('call {phone}', undefined), 'call ');
  assert.equal(resolveTokens(undefined, site), '');
  assert.equal(resolveTokens('lead {minLeadHours}', { minLeadHours: 0 }), 'lead 0');
});

test('media src mapping accepts resolved and raw media', async () => {
  const { mediaSrc, mediaAlt } = await links();
  assert.equal(mediaSrc({ src: '/media/12', alt: 'x' }), '/media/12');
  assert.equal(mediaSrc({ asset: '/assets/logo.jpg' }), '/assets/logo.jpg');
  assert.equal(mediaSrc({ mediaId: 7, alt: 'x' }), '/media/7');
  assert.equal(mediaSrc({ mediaId: 0 }), null);
  assert.equal(mediaSrc({ mediaId: '7' }), null);
  assert.equal(mediaSrc({ asset: 'https://evil.example/x.jpg' }), null);
  assert.equal(mediaSrc({ src: 'javascript:alert(1)' }), null);
  assert.equal(mediaSrc(null), null);
  assert.equal(mediaSrc({ src: '//evil.example/x.png' }), null);
  assert.equal(mediaSrc({ asset: '//evil.example/x.png' }), null);
  assert.equal(mediaAlt({ asset: '/assets/a.jpg', alt: 'A tray' }), 'A tray');
  assert.equal(mediaAlt({ asset: '/assets/a.jpg' }), '');
});

test('telHref strips everything but + and digits, as today', async () => {
  const { telHref } = await links();
  assert.equal(telHref('+63 917-123 4567'), 'tel:+639171234567');
  assert.equal(telHref('(02) 8123 4567'), 'tel:0281234567');
});

test('editAttr marks editable fields only in preview mode', async () => {
  const { editAttr } = await links();
  assert.deepEqual(editAttr({ mode: 'public' }, 'ab12cd34', 'items.2.title'), {});
  assert.deepEqual(editAttr({}, 'ab12cd34', 'heading'), {});
  assert.deepEqual(editAttr({ mode: 'preview' }, 'ab12cd34', 'items.2.title'), { 'data-edit': 'ab12cd34|items.2.title' });
});

test('theme tokens map to CSS custom property names', async () => {
  const { themeVars } = await theme();
  const { defaultSite } = await content();
  const vars = new Map(themeVars(defaultSite().theme));
  assert.equal(vars.get('--brand-primary'), '#3f5b40');
  assert.equal(vars.get('--brand-primary-dark'), '#2b4130');
  assert.equal(vars.get('--brand-accent'), '#f5a01a');
  assert.equal(vars.get('--brand-background'), '#fdf4e3');
  assert.equal(vars.get('--brand-surface'), '#fffcf6');
  assert.equal(vars.get('--brand-text'), '#1f2a21');
  assert.equal(vars.get('--brand-muted'), '#67716a');
  // The default theme gives today's hand-tuned shades exactly, so applying it changes nothing.
  assert.equal(vars.get('--brand-primary-800'), '#35503a');
  assert.equal(vars.get('--brand-primary-600'), '#4d6e4e');
  assert.equal(vars.get('--brand-primary-200'), '#c9d8c6');
  assert.equal(vars.get('--brand-primary-100'), '#e3ebe1');
  assert.equal(vars.get('--brand-primary-50'), '#f1f5ef');
  assert.equal(vars.get('--brand-accent-300'), '#f8c15d');
  assert.equal(vars.get('--brand-accent-100'), '#fdeccb');
  assert.equal(vars.get('--brand-accent-ink'), '#7a4a00');
  assert.match(vars.get('--brand-font-display'), /^"Libre Baskerville"/);
  assert.match(vars.get('--brand-font-ui'), /^Poppins/);
  for (const [name] of vars) assert.match(name, /^--brand-[a-z0-9-]+$/);
});

test('themeVars derives shades for a new colour and drops invalid values', async () => {
  const { themeVars } = await theme();
  const vars = new Map(themeVars({
    colors: { primary: '#000000', primaryDark: '#000000', accent: 'red', background: 'url(x)', surface: '#FFFFFF', text: '#111111', muted: '#222222' },
    fonts: { display: 'sans', ui: 'expression(1)' },
  }));
  assert.equal(vars.get('--brand-primary'), '#000000');
  assert.equal(vars.get('--brand-primary-800'), '#000000');
  assert.equal(vars.get('--brand-primary-600'), '#1a1a1a');
  assert.equal(vars.get('--brand-primary-50'), '#ebebeb');
  assert.equal(vars.has('--brand-accent'), false);
  assert.equal(vars.has('--brand-accent-300'), false);
  assert.equal(vars.has('--brand-background'), false);
  assert.equal(vars.has('--brand-surface'), false); // uppercase hex is not a valid document colour
  assert.match(vars.get('--brand-font-display'), /sans-serif$/);
  assert.equal(vars.has('--brand-font-ui'), false);
  assert.deepEqual(themeVars(null), []);
  assert.deepEqual(themeVars({}), []);
});

test('themeClasses maps enum choices to body classes', async () => {
  const { themeClasses, THEME_CLASS_PREFIXES } = await theme();
  assert.deepEqual(themeClasses({ radius: 'large', buttonShape: 'square', density: 'airy', shadow: 'none' }).sort(), ['btn-square', 'density-airy', 'radius-large', 'shadow-none']);
  assert.deepEqual(themeClasses({ radius: 'huge', buttonShape: 'x y' }), []);
  assert.deepEqual([...THEME_CLASS_PREFIXES].sort(), ['btn-', 'density-', 'radius-', 'shadow-']);
});

test('styleClasses emits only what differs from the type look of today', async () => {
  const { styleClasses, cssUrl } = await theme();
  const { defaultSite } = await content();
  for (const s of defaultSite().pages[0].sections) assert.deepEqual(styleClasses(s), [], s.type);
  assert.deepEqual(styleClasses({ type: 'cards', style: { background: 'accent', align: 'center', spacing: 'large', width: 'narrow', tone: 'dark' } }),
    ['sec-background-accent', 'sec-align-center', 'sec-spacing-large', 'sec-width-narrow', 'sec-tone-dark']);
  // keys the type does not offer are ignored
  assert.deepEqual(styleClasses({ type: 'menuFull', style: { background: 'accent', spacing: 'small' } }), ['sec-spacing-small']);
  assert.deepEqual(styleClasses({ type: 'steps', style: { background: 'none' } }), ['sec-background-none']);
  assert.deepEqual(styleClasses({ type: 'cards', style: { background: 'evil"' } }), []);
  assert.equal(cssUrl('//evil.example/x.png'), null);
  assert.equal(cssUrl('/media/12'), 'url("/media/12")');
  assert.equal(cssUrl('/assets/dish-a.jpg'), 'url("/assets/dish-a.jpg")');
  assert.equal(cssUrl('/assets/../x'), null);
  assert.equal(cssUrl('x") ; background: red'), null);
  assert.equal(cssUrl('https://evil.example/a.png'), null);
});

test('the default info band is the amber accent band and needs no modifier; primary is the green band', async () => {
  const { styleClasses } = await theme();
  const { defaultSite } = await content();
  const band = defaultSite().pages[0].sections.find((s) => s.type === 'infoBand');
  assert.equal(band.style.background, 'accent');
  assert.deepEqual(styleClasses(band), []);
  assert.deepEqual(styleClasses({ ...band, style: { ...band.style, background: 'primary' } }), ['sec-background-primary']);
});

test('safePath rejects protocol-relative and escaping paths', async () => {
  const { safePath } = await links();
  assert.equal(safePath('/media/3'), true);
  assert.equal(safePath('//evil.example/x.png'), false);
  assert.equal(safePath('/assets/../x'), false);
  assert.equal(safePath('/a b'), false);
  assert.equal(safePath(3), false);
});

test('a button whose link the live site removed is left out; rich text keeps its words without a link', async () => {
  const made = [];
  const el = (tag) => { const e = { tag, children: [], attrs: {}, listeners: {}, set className(v) { this.attrs.class = v; }, setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { this.listeners[k] = f; }, append(...k) { this.children.push(...k); } }; made.push(e); return e; };
  globalThis.document = { createElement: el, createTextNode: (t) => ({ text: t }) };
  globalThis.Node = Object;
  const parts = await import('../public/js/site/render/parts.js');
  const ctx = { doc: { pages: [] }, env: { mode: 'live' }, section: { id: 'x', type: 'cta', style: {} } };
  assert.equal(parts.buttonEl(ctx, { label: 'About us', link: null, style: 'primary' }, 'settings.buttons.0'), null);
  const kept = parts.buttonEl(ctx, { label: 'Menu', link: { kind: 'system', key: 'menu' }, style: 'primary' }, 'settings.buttons.1');
  assert.equal(kept.tag, 'a');
  const body = parts.richEl(ctx, [{ type: 'p', children: [{ text: 'Read ' }, { text: 'about us', link: null }] }], 'settings.body');
  assert.ok(!made.some((e) => e.tag === 'a' && e !== kept), 'no link drawn for the removed one');
  assert.ok(JSON.stringify(body, (k, v) => (k === 'listeners' ? undefined : v)).includes('about us'));
});
