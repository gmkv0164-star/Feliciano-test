// The editor's right-hand settings panel: one section, one page, or the whole site. Pure presentation
// over the Task 13 document model: every change goes through `editor` (set, list operations, page
// operations), nothing is fetched. Errors the model throws are shown next to the field that caused them.
// The panel reads indices when it is built, so the host rebuilds it after a structural change.

import { h, clear, append as appendAll } from '../../core/dom.js';

const append = (el, ...kids) => appendAll(el, kids);
import {
  SECTION_TYPES, STYLE_FIELDS, SYSTEM_PAGES, PAYMENT_METHODS, SLUG_RE, RESERVED_SLUGS, LIMITS, ID_RE, COPY_KEYS, newId, settingsSpec,
} from '../../site/content/index.js';
import { fieldControl, focusField, pickAssetMedia, pickMedia as libraryPicker } from './fields.js';
import { guardedEditor, STALE_SECTION, STALE_PAGE } from './fieldkit.js';

export { focusField, pickAssetMedia };

let seq = 0;
const uid = () => `sep${++seq}`;
const FIXED_TYPES = new Set(Object.values(SYSTEM_PAGES).map((p) => p.fixed).filter(Boolean));

const str = (label, max, more = {}) => ({ type: 'string', label, max, ...more });
const text = (label, max, more = {}) => ({ type: 'text', label, max, ...more });
const choice = (label, values, more = {}) => ({ type: 'enum', label, values, required: true, ...more });
const media = (label) => ({ type: 'media', label });
const bool = (label, more = {}) => ({ type: 'bool', label, ...more });
const color = (label) => ({ type: 'color', label, required: true });

function panelRoot(title, kind) {
  const id = uid();
  return { id, el: h('div', { class: `site-editor se-panel se-panel-${kind}`, role: 'region', 'aria-labelledby': id }, h('h2', { id, class: 'se-title' }, title)) };
}

const group = (legend, ...kids) => h('fieldset', { class: 'se-group' }, h('legend', null, legend), ...kids);
const note = (t) => h('p', { class: 'se-note' }, t);

/** Focus `path` once the panel is in the document (the host mounts it after this returns). */
function focusWhenMounted(el, path, tries = 10) {
  if (!path || typeof requestAnimationFrame !== 'function') return;
  requestAnimationFrame(() => {
    if (el.isConnected) focusField(el, path);
    else if (tries > 0) focusWhenMounted(el, path, tries - 1);
  });
}

function sectionLabel(s) {
  const def = SECTION_TYPES[s.type];
  const head = s.settings?.heading || s.settings?.headingLine1 || s.settings?.text || '';
  return head ? `${def?.label || s.type} — ${head}` : def?.label || s.type;
}

/** Link choices: every page, and the sections of `page` (or of every page when `page` is null). */
function linkTargets(doc, page) {
  const pages = doc.pages.map((p) => ({ id: p.id, title: p.slug ? `${p.title} (/${p.slug})` : `${p.title} (home)` }));
  const sections = page
    ? page.sections.map((s) => ({ id: s.id, label: sectionLabel(s) }))
    : doc.pages.flatMap((p) => p.sections.map((s) => ({ id: s.id, label: `${p.title} › ${sectionLabel(s)}` })));
  return { pages, sections };
}

/** A fresh id not used anywhere in the document. */
function freshId(doc) {
  const used = new Set();
  const walk = (n) => {
    if (Array.isArray(n)) n.forEach(walk);
    else if (n && typeof n === 'object') { if (typeof n.id === 'string') used.add(n.id); Object.values(n).forEach(walk); }
  };
  walk(doc);
  let id = newId();
  while (used.has(id) || !ID_RE.test(id)) id = newId();
  return id;
}

// ---------- section ----------

export function sectionPanel(editor, pageId, sectionId, { focusPath, pickMedia = libraryPicker } = {}) {
  const doc = editor.doc;
  const pi = doc.pages.findIndex((p) => p.id === pageId);
  const page = doc.pages[pi];
  const si = page ? page.sections.findIndex((s) => s.id === sectionId) : -1;
  const section = si >= 0 ? page.sections[si] : null;
  const def = section ? SECTION_TYPES[section.type] : null;
  if (!def) {
    const { el } = panelRoot('Section', 'section');
    return append(el, note('This section no longer exists.'));
  }
  const base = `pages.${pi}.sections.${si}`;
  const fixed = FIXED_TYPES.has(section.type);
  // Writes go by index: refuse them once the section has moved, so a stale panel never edits another one.
  const ed = guardedEditor(editor, [[`pages.${pi}.id`, pageId], [`${base}.id`, sectionId]], STALE_SECTION);
  const common = { pickMedia, ops: ed, linkTargets: linkTargets(doc, page), tokens: true };
  const control = (spec, path, value) => fieldControl(spec, value, { ...common, label: spec.label, path, onChange: (v) => ed.set(path, v) });

  const { el } = panelRoot(def.label, 'section');
  if (fixed) append(el, note(`This section shows the ${page.title} page itself. Its content is managed by the system page; only its spacing can be changed here.`));
  else if (def.system === 'data') append(el, note('The products shown here come from the live menu.'));

  const spec = settingsSpec(section.type);
  const fields = Object.entries(spec.fields).map(([k, f]) => control(f, `${base}.settings.${k}`, section.settings?.[k]));
  if (fields.length) append(el, group('Content', fields));

  const styleKeys = (def.styleOptions || []).filter((k) => STYLE_FIELDS.fields[k]);
  if (styleKeys.length) {
    append(el, group('Style', styleKeys.map((k) => control(STYLE_FIELDS.fields[k], `${base}.style.${k}`, section.style?.[k]))));
  }

  const hiddenPath = `${base}.hidden`;
  append(el, group('Visibility', fieldControl(bool('Hide this section'), !!section.hidden, {
    path: hiddenPath,
    disabled: fixed,
    help: fixed ? 'A system section cannot be hidden.' : 'Hidden sections stay in the draft but are not shown on the site.',
    onChange: (v) => { if (!!ed.get(hiddenPath) !== v) ed.toggleHidden(pageId, sectionId); },
  })));

  focusWhenMounted(el, focusPath);
  return el;
}

// ---------- page ----------

function checkSlug(doc, page, slug) {
  if (!SLUG_RE.test(slug) || slug.length > 60) throw new Error('The page address may use lowercase letters, numbers and single hyphens only (60 characters at most).');
  if (RESERVED_SLUGS.includes(slug)) throw new Error('That page address is reserved. Choose another.');
  if (doc.pages.some((p) => p !== page && p.slug === slug)) throw new Error('Another page already uses this address.');
}

export function pagePanel(editor, pageId, { pickMedia = libraryPicker, focusPath } = {}) {
  const doc = editor.doc;
  const pi = doc.pages.findIndex((p) => p.id === pageId);
  const page = doc.pages[pi];
  if (!page) { const { el } = panelRoot('Page settings', 'page'); return append(el, note('This page no longer exists.')); }
  const base = `pages.${pi}`;
  const system = page.kind === 'system';
  const ed = guardedEditor(editor, [[`${base}.id`, pageId]], STALE_PAGE);
  const set = (path) => (v) => ed.set(path, v);
  const ctl = (spec, path, more = {}) => fieldControl(spec, editor.get(path), { pickMedia, ops: ed, label: spec.label, path, onChange: set(path), ...more });

  const { el } = panelRoot('Page settings', 'page');
  if (system) append(el, note('This is a system page: its address is fixed and it is always published.'));

  const homeArea = h('div', { class: 'se-home' });
  const renderHome = () => {
    clear(homeArea);
    const p = editor.page(pageId);
    if (!p) return;
    if (editor.doc.settings.homepageId === pageId) { append(homeArea, note('This page is the homepage.')); return; }
    if (p.kind !== 'content' || p.status !== 'published') return;
    const err = h('div', { class: 'field-error', role: 'alert' });
    append(homeArea, h('button', {
      type: 'button', class: 'btn btn-ghost btn-sm', 'data-path': 'settings.homepageId',
      onClick: () => { try { ed.set('settings.homepageId', pageId); renderHome(); } catch (e) { err.textContent = e.message; } },
    }, 'Set as homepage'), err);
  };

  append(el, group('Page',
    ctl(str('Title', 80, { required: true }), `${base}.title`),
    ctl(str('Address (slug)', 60, { required: !system }), `${base}.slug`, {
      disabled: system,
      help: system ? 'The address of a system page cannot change.' : `Shown as #/p/${page.slug}. Lowercase letters, numbers and single hyphens.`,
      onChange: (v) => { const s = v.trim(); checkSlug(editor.doc, editor.page(pageId), s); ed.set(`${base}.slug`, s); },
    }),
    ctl(choice('Status', system ? ['published'] : ['published', 'hidden', 'archived']), `${base}.status`, {
      disabled: system,
      help: system ? 'System pages are always published.' : 'Hidden and archived pages are not shown on the site.',
      onChange: (v) => { ed.setPageStatus(pageId, v); renderHome(); },
    }),
    homeArea));

  append(el, group('Search listing',
    ctl(str('Search title', 70), `${base}.seo.title`, { counter: true, help: 'Shown as the browser tab and search result title.' }),
    ctl(text('Description', 160), `${base}.seo.description`, { counter: true, help: 'One or two sentences for search results and shared links.' }),
    ctl(media('Share image'), `${base}.seo.image`),
    ctl(bool('Hide this page from search engines'), `${base}.seo.noindex`)));

  renderHome();
  focusWhenMounted(el, focusPath);
  return el;
}

// ---------- site ----------

const NAV_LINK = { type: 'link', label: 'Links to', required: true };
const navChild = (doc) => ({
  type: 'list', label: 'Sub-menu', maxItems: LIMITS.listItems,
  of: { type: 'object', label: 'Sub-menu item', fields: { label: str('Label', 40, { required: true }), link: NAV_LINK } },
  make: () => ({ id: freshId(doc()), label: 'New link', link: { kind: 'system', key: 'home' } }),
});
const navSpec = (doc) => ({
  type: 'list', label: 'Header menu', maxItems: LIMITS.navTop, help: `Up to ${LIMITS.navTop} items, each with one level of sub-menu.`,
  of: { type: 'object', label: 'Menu item', fields: { label: str('Label', 40, { required: true }), link: NAV_LINK, children: navChild(doc) } },
  make: () => ({ id: freshId(doc()), label: 'New link', link: { kind: 'system', key: 'home' } }),
});
const columnsSpec = (doc) => ({
  type: 'list', label: 'Footer columns', maxItems: 6,
  of: {
    type: 'object', label: 'Column',
    fields: {
      heading: str('Heading', 40, { required: true }),
      links: { ...navChild(doc), label: 'Links', of: { type: 'object', label: 'Link', fields: { label: str('Label', 40, { required: true }), link: NAV_LINK } } },
    },
  },
  make: () => ({ id: freshId(doc()), heading: 'New column', links: [] }),
});

const FONT_LABELS = { display: 'Display serif (Libre Baskerville)', ui: 'Interface sans (Poppins)', serif: 'Classic serif', sans: 'System sans' };
const FONTS = ['display', 'ui', 'serif', 'sans'];
const COLOR_LABELS = { primary: 'Primary', primaryDark: 'Primary, dark', accent: 'Accent', background: 'Page background', surface: 'Card surface', text: 'Text', muted: 'Muted text' };

const COPY_PAGES = { menu: 'Menu page', cart: 'Cart', account: 'Account page', login: 'Sign-in page', register: 'Create-account page', checkout: 'Checkout page', orders: 'Your orders', order: 'One order', weekly: 'Weekly meals' };

/** The system-page wording, grouped by page. An empty box, or the default text, means the default is used. */
function wordingGroups(editor) {
  const byPage = new Map();
  for (const [key, def] of Object.entries(COPY_KEYS)) {
    if (!byPage.has(def.page)) byPage.set(def.page, []);
    byPage.get(def.page).push([key, def]);
  }
  return [note('The words on the built-in pages. Leave a box as it is to keep the original wording.'),
    ...[...byPage].map(([pg, rows]) => group(COPY_PAGES[pg] || pg, rows.map(([key, def]) => {
      const path = `copy.${key}`;
      const own = editor.get(path);
      return fieldControl(text(def.label, 1000), typeof own === 'string' && own !== '' ? own : def.default, {
        label: def.label, path, tokens: true,
        onChange: (v) => editor.set(path, v === '' || v === def.default ? undefined : v),
      });
    })))];
}

/**
 * Site settings. `only` limits it to some tabs (the Appearance and Pages & navigation screens show
 * one or two of them full width); with a single tab there is no tab bar. `title` replaces the heading.
 */
export function sitePanel(editor, { pickMedia = libraryPicker, tab = 'site', focusPath, only, title = 'Site settings' } = {}) {
  const docNow = () => editor.doc;
  const ctl = (spec, path, more = {}) => fieldControl(spec, editor.get(path), {
    pickMedia, ops: editor, linkTargets: linkTargets(editor.doc, null), label: spec.label, path, onChange: (v) => editor.set(path, v), ...more,
  });

  const tabs = {
    site: ['Site', () => {
      const published = editor.doc.pages.filter((p) => p.status === 'published');
      return [
        ctl(str('Site name', 80, { required: true }), 'settings.siteName'),
        ctl(str('Tagline', 160), 'settings.tagline'),
        ctl(media('Logo'), 'settings.logo'),
        ctl(media('Browser tab icon'), 'settings.favicon'),
        ctl(choice('Homepage', published.map((p) => p.id)), 'settings.homepageId', {
          optionLabels: Object.fromEntries(published.map((p) => [p.id, p.title])),
          help: 'Only published pages can be the homepage.',
        }),
      ];
    }],
    announcement: ['Announcement', () => [
      ctl(bool('Show the announcement'), 'settings.announcement.enabled', { help: 'A strip above every page.' }),
      ctl(str('Announcement', 200), 'settings.announcement.text', { tokens: true }),
      ctl({ type: 'link', label: 'Link' }, 'settings.announcement.link'),
      ctl(choice('Tone', ['info', 'promo', 'warning']), 'settings.announcement.tone'),
    ]],
    navigation: ['Navigation', () => [
      ctl(navSpec(docNow), 'navigation.header'),
      group('Footer',
        ctl(columnsSpec(docNow), 'navigation.footer.columns'),
        ctl(str('Footer text', 300), 'navigation.footer.text'),
        ctl(bool('Show phone and address'), 'navigation.footer.showContact')),
    ]],
    checkout: ['Checkout', () => {
      const methods = editor.doc.checkout?.methods || [];
      return [
        ...methods.map((m, i) => group(m.method,
          ctl(bool(`Offer ${m.method}`), `checkout.methods.${i}.enabled`, {
            onChange: (v) => {
              const others = editor.doc.checkout.methods.some((x, j) => j !== i && x.enabled === true);
              if (!v && !others) throw new Error('At least one payment method must stay enabled.');
              editor.set(`checkout.methods.${i}.enabled`, v);
            },
          }),
          ctl(text('Instructions', 500), `checkout.methods.${i}.instructions`, { help: 'Shown when the customer picks this method.' }))),
        methods.length !== PAYMENT_METHODS.length ? note(`Every payment method must be listed once: ${PAYMENT_METHODS.join(', ')}.`) : null,
        ctl(text('Checkout note', 500), 'checkout.note'),
      ];
    }],
    theme: ['Theme', () => [
      group('Colours', Object.entries(COLOR_LABELS).map(([k, l]) => ctl(color(l), `theme.colors.${k}`))),
      group('Fonts',
        ctl(choice('Headings', FONTS), 'theme.fonts.display', { optionLabels: FONT_LABELS }),
        ctl(choice('Body text', FONTS), 'theme.fonts.ui', { optionLabels: FONT_LABELS })),
      group('Shape and spacing',
        ctl(choice('Corner radius', ['none', 'small', 'medium', 'large']), 'theme.radius'),
        ctl(choice('Shadow', ['none', 'soft', 'strong']), 'theme.shadow'),
        ctl(choice('Button shape', ['pill', 'rounded', 'square']), 'theme.buttonShape'),
        ctl(choice('Density', ['compact', 'normal', 'airy']), 'theme.density')),
    ]],
    wording: ['Wording', () => wordingGroups(editor)],
  };
  const keys = Object.keys(tabs).filter((k) => !Array.isArray(only) || only.includes(k));
  const pathTab = (p) => {
    if (!p) return null;
    if (p.startsWith('settings.announcement')) return 'announcement';
    if (p.startsWith('settings.')) return 'site';
    if (p.startsWith('navigation.')) return 'navigation';
    if (p.startsWith('checkout')) return 'checkout';
    if (p.startsWith('theme')) return 'theme';
    if (p.startsWith('copy.')) return 'wording';
    return null;
  };

  const { el } = panelRoot(title, 'site');
  const bar = h('div', { class: 'tabs tabs-inline se-tabs', role: 'tablist', 'aria-label': 'Site settings' });
  const tabbed = keys.length > 1;
  const panel = h('div', { class: 'tab-panel se-tab-panel', role: tabbed ? 'tabpanel' : null, tabindex: '-1' });
  const btns = {};
  const show = (key, focusTab = false) => {
    for (const k of keys) {
      btns[k].setAttribute('aria-selected', String(k === key));
      btns[k].tabIndex = k === key ? 0 : -1;
    }
    if (tabbed) panel.setAttribute('aria-labelledby', btns[key].id);
    clear(panel);
    append(panel, tabs[key][1]());
    if (focusTab) btns[key].focus();
  };
  for (const k of keys) {
    const id = uid();
    btns[k] = h('button', { type: 'button', role: 'tab', class: 'tab', id, 'aria-selected': 'false', onClick: () => show(k) }, tabs[k][0]);
    btns[k].addEventListener('keydown', (e) => {
      const i = keys.indexOf(k);
      const to = e.key === 'ArrowRight' ? keys[(i + 1) % keys.length] : e.key === 'ArrowLeft' ? keys[(i - 1 + keys.length) % keys.length]
        : e.key === 'Home' ? keys[0] : e.key === 'End' ? keys[keys.length - 1] : null;
      if (to) { e.preventDefault(); show(to, true); }
    });
    bar.append(btns[k]);
  }
  panel.id = uid();
  for (const k of keys) btns[k].setAttribute('aria-controls', panel.id);
  append(el, tabbed ? bar : null, panel);
  const want = pathTab(focusPath);
  show(keys.includes(want) ? want : keys.includes(tab) ? tab : keys[0]);
  focusWhenMounted(el, focusPath);
  return el;
}
