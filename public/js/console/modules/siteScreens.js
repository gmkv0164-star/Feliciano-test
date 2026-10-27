// The site screens besides the visual editor: Pages & navigation, Content, Appearance and SEO.
// Each is a view onto the same server draft as the Website editor: site/screen.js loads it into the
// document model and saves it through site/persist.js (same autosave, conflict handling and publish),
// and the fields are the editor's own panels (site/panel.js) or field controls (site/fields.js).
// DOM is built with h() only; theme colours reach the preview through CSSOM setProperty.

import { h, mount, clear, debounce, slug as slugify } from '../../core/dom.js';
import { confirmDialog, badge, empty } from '../../core/ui.js';
import { pagePanel, sitePanel } from '../site/panel.js';
import { fieldControl } from '../site/fields.js';
import { guardedEditor, STALE_PAGE } from '../site/fieldkit.js';
import { pickMedia } from '../site/mediaPicker.js';
import { contentEntries, searchContent, snippet } from '../site/contentIndex.js';
import { siteScreen } from '../site/screen.js';
import { themeVars } from '../../site/render/theme.js';

const REQUIRES = ['site', 'view'];
const STATUS_BADGE = { published: ['Published', 'green'], hidden: ['Hidden', 'gray'], archived: ['Archived', 'amber'] };
const STATUS_VERB = { published: 'Publish', hidden: 'Hide', archived: 'Archive' };
const homeOf = (doc) => doc.settings?.homepageId;
const addressOf = (p) => (p.kind === 'system' ? (p.slug ? `/${p.slug}` : '/') : `/p/${p.slug}`);

/** Keeps the focus on the same control (by data-key) when a list under `host` is drawn again. */
function redrawKeepingFocus(host, draw) {
  const active = document.activeElement;
  const key = active instanceof Element && host.contains(active) ? active.getAttribute('data-key') : null;
  draw();
  if (key) {
    const again = host.querySelector(`[data-key="${key}"]`);
    if (again && !again.disabled) again.focus();
  }
}

// ---------- Pages & navigation ----------

export const pages = {
  id: 'pages', title: 'Pages & navigation', requires: REQUIRES,
  render: ({ can }) => siteScreen({ moduleId: 'pages', title: 'Pages & navigation', className: 'sp-screen', can, build: buildPages }),
};

function buildPages({ editor, canEdit, body, run }) {
  let selectedId = null;
  const list = h('ol', { class: 'sp-pages', 'aria-label': 'Pages' });
  const panelHost = h('div', { class: 'sp-panel' });
  const navHost = h('div', { class: 'sp-nav' });

  // Add a page: the address follows the title until it is typed in.
  let slugTouched = false;
  const title = h('input', { id: 'sp-new-title', type: 'text', maxlength: 80, autocomplete: 'off', disabled: !canEdit });
  const slugIn = h('input', { id: 'sp-new-slug', type: 'text', maxlength: 60, autocomplete: 'off', spellcheck: 'false', disabled: !canEdit, 'aria-describedby': 'sp-new-help' });
  const addErr = h('div', { class: 'field-error', role: 'alert' });
  title.addEventListener('input', () => { if (!slugTouched) slugIn.value = slugify(title.value).slice(0, 60); });
  slugIn.addEventListener('input', () => { slugTouched = slugIn.value !== ''; });
  const addForm = h('form', { class: 'sp-add', onSubmit: (e) => {
    e.preventDefault();
    addErr.textContent = '';
    let id;
    try { id = editor.addPage({ title: title.value, slug: slugIn.value.trim() }); } catch (x) { addErr.textContent = x.message; return; }
    title.value = ''; slugIn.value = ''; slugTouched = false;
    selectedId = id;
    structural();
  } },
  h('h2', { class: 'se-title' }, 'Add a page'),
  h('div', { class: 'sp-add-fields' },
    h('div', { class: 'field se-field' }, h('label', { for: 'sp-new-title' }, 'Title'), title),
    h('div', { class: 'field se-field' }, h('label', { for: 'sp-new-slug' }, 'Address (slug)'), slugIn),
    h('button', { type: 'submit', class: 'btn btn-primary btn-sm', disabled: !canEdit }, 'Add page')),
  h('div', { class: 'hint', id: 'sp-new-help' }, 'New pages start hidden, so nobody sees them until you publish them. Lowercase letters, numbers and single hyphens.'),
  addErr);

  const structural = () => { renderList(); renderPanel(); renderNav(); };

  function renderList() {
    redrawKeepingFocus(list, () => {
      clear(list);
      const ps = editor.doc.pages;
      ps.forEach((p, i) => list.append(pageRow(p, i, ps.length)));
    });
  }

  function pageRow(p, i, n) {
    const system = p.kind === 'system';
    const isHome = homeOf(editor.doc) === p.id;
    const tool = (text, aria, key, onClick, { disabled = false, kind = 'btn-ghost' } = {}) => h('button', {
      type: 'button', class: `btn ${kind} btn-xs`, 'aria-label': aria, title: aria, 'data-key': `${key}-${p.id}`, disabled: disabled || !canEdit, onClick,
    }, text);
    const op = (fn) => { run(fn); structural(); };
    const [statusText, statusKind] = STATUS_BADGE[p.status] || [p.status, 'gray'];
    const statusTools = system || isHome ? [] : Object.keys(STATUS_VERB).filter((s) => s !== p.status)
      .map((s) => tool(STATUS_VERB[s], `${STATUS_VERB[s]} ${p.title}`, `status-${s}`, () => op(() => editor.setPageStatus(p.id, s))));
    return h('li', {
      class: `sp-page${selectedId === p.id ? ' sp-page-selected' : ''}`, 'data-page-id': p.id, 'data-slug': p.slug,
    },
    h('div', { class: 'sp-page-head' },
      h('button', { type: 'button', class: 'sp-page-title', 'data-key': `open-${p.id}`, 'aria-label': `${p.title}, page settings`, onClick: () => { selectedId = p.id; renderList(); renderPanel(true); } }, p.title),
      h('span', { class: 'sp-address' }, addressOf(p))),
    h('div', { class: 'sp-badges' },
      system ? h('span', { class: 'badge badge-blue sp-lock', title: 'Its address is fixed; it cannot be hidden, archived or deleted.' }, 'System page') : badge('Content page'),
      badge(statusText, statusKind),
      isHome ? badge('Homepage', 'green') : null),
    h('div', { class: 'sp-tools' },
      tool('↑', `Move ${p.title} up`, 'up', () => op(() => editor.movePage(p.id, i - 1)), { disabled: i === 0 }),
      tool('↓', `Move ${p.title} down`, 'down', () => op(() => editor.movePage(p.id, i + 1)), { disabled: i === n - 1 }),
      h('a', { class: 'btn btn-ghost btn-xs', href: `#/website?page=${encodeURIComponent(p.id)}`, 'aria-label': `Edit the content of ${p.title}` }, 'Edit content'),
      system ? null : tool('Duplicate', `Duplicate ${p.title}`, 'dup', () => { const id = run(() => editor.duplicatePage(p.id)); if (id) selectedId = id; structural(); }),
      ...statusTools,
      !system && !isHome && p.status === 'published' ? tool('Set as homepage', `Set ${p.title} as homepage`, 'home', () => op(() => editor.set('settings.homepageId', p.id))) : null,
      system || isHome ? null : tool('Delete', `Delete ${p.title}`, 'del', () => removePage(p), { kind: 'btn-ghost se-danger' })));
  }

  async function removePage(p) {
    const ok = await confirmDialog({ title: 'Delete this page?', message: `"${p.title}" and its sections will be removed from the draft. You can undo this until you leave this screen.`, confirmLabel: 'Delete', danger: true });
    if (!ok) return;
    run(() => editor.removePage(p.id));
    if (!editor.page(selectedId)) selectedId = null;
    structural();
  }

  function renderPanel(focus = false) {
    if (selectedId && editor.page(selectedId)) {
      const pi = editor.doc.pages.findIndex((p) => p.id === selectedId);
      mount(panelHost, pagePanel(editor, selectedId, { pickMedia, focusPath: focus ? `pages.${pi}.title` : undefined }));
    } else {
      mount(panelHost, h('div', { class: 'se-panel' }, h('h2', { class: 'se-title' }, 'Page settings'),
        h('p', { class: 'se-note' }, 'Choose a page to change its title, address, status and search listing.')));
    }
  }

  function renderNav() {
    mount(navHost, sitePanel(editor, { pickMedia, only: ['navigation'], title: 'Navigation' }));
  }

  mount(body,
    h('div', { class: 'sp-layout' },
      h('section', { class: 'sp-list', 'aria-label': 'Pages' }, h('h2', { class: 'se-title' }, 'Pages'), list, addForm),
      panelHost),
    navHost);
  return { rebuild: structural, changed: renderList };
}

// ---------- Content ----------

export const content = {
  id: 'content', title: 'Content', requires: REQUIRES,
  render: ({ can }) => siteScreen({ moduleId: 'content', title: 'Content', className: 'ct-screen', can, build: buildContent }),
};

const MAX_ROWS = 300;

function buildContent({ editor, body }) {
  const search = h('input', { id: 'ct-search', type: 'search', class: 'search', placeholder: 'Search every text on the site', autocomplete: 'off' });
  const where = h('select', { id: 'ct-page', 'aria-label': 'Which page' });
  const count = h('p', { class: 'muted ct-count', role: 'status', 'aria-live': 'polite' });
  const results = h('div', { class: 'ct-results' });

  function fillPages() {
    const keep = where.value;
    mount(where,
      h('option', { value: '' }, 'All pages and site texts'),
      editor.doc.pages.map((p) => h('option', { value: p.id }, p.title)),
      h('option', { value: '-' }, 'Whole site (settings, navigation, wording)'));
    where.value = [...where.options].some((o) => o.value === keep) ? keep : '';
  }

  function draw() {
    const q = search.value.trim();
    let rows = contentEntries(editor.doc);
    if (where.value === '-') rows = rows.filter((e) => !e.pageId);
    else if (where.value) rows = rows.filter((e) => e.pageId === where.value);
    if (q) rows = searchContent(rows, q);
    count.textContent = rows.length > MAX_ROWS ? `${rows.length} texts; the first ${MAX_ROWS} are shown. Search to narrow them down.` : `${rows.length} ${rows.length === 1 ? 'text' : 'texts'}`;
    if (!rows.length) { mount(results, empty(q ? 'No text on the site matches that search.' : 'Nothing here.')); return; }
    mount(results, h('div', { class: 'table-wrap' }, h('table', { class: 'tbl ct-table' },
      h('caption', { class: 'sr-only' }, 'Texts of the site'),
      h('thead', null, h('tr', null, ['Page', 'Section', 'Field', 'Text', ''].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, rows.slice(0, MAX_ROWS).map((e) => h('tr', { class: 'ct-row', 'data-path': e.path },
        h('td', { 'data-label': 'Page' }, h('span', null, e.pageTitle)),
        h('td', { 'data-label': 'Section' }, h('span', null, e.sectionLabel)),
        h('td', { 'data-label': 'Field' }, h('span', null, e.fieldLabel)),
        h('td', { 'data-label': 'Text', class: 'ct-text' }, snippet(e.value, q)),
        h('td', { class: 'ct-edit' }, h('a', { class: 'btn btn-ghost btn-sm', href: e.href, 'aria-label': `Edit ${e.fieldLabel} — ${e.pageTitle}, ${e.sectionLabel}` }, 'Edit'))))))));
  }

  search.addEventListener('input', debounce(draw, 150));
  where.addEventListener('change', draw);
  mount(body,
    h('p', { class: 'lead-sm' }, 'Every text of the draft website in one place. Edit opens it in the visual editor.'),
    h('div', { class: 'toolbar ct-toolbar' }, h('label', { for: 'ct-search', class: 'sr-only' }, 'Search the site texts'), search, where),
    count, results);
  return { rebuild: () => { fillPages(); draw(); }, changed: () => {} };
}

// ---------- Appearance ----------

export const appearance = {
  id: 'appearance', title: 'Appearance', requires: REQUIRES,
  render: ({ can }) => siteScreen({ moduleId: 'appearance', title: 'Appearance', className: 'ap-screen', can, build: buildAppearance }),
};

const SWATCHES = [['primary', 'Primary'], ['primaryDark', 'Primary, dark'], ['accent', 'Accent'], ['background', 'Background'], ['surface', 'Surface'], ['text', 'Text'], ['muted', 'Muted']];

function buildAppearance({ editor, body }) {
  const panelHost = h('div', { class: 'ap-panel' });
  const name = h('strong', { class: 'ap-name' });
  const preview = h('div', { class: 'ap-preview', 'aria-hidden': 'true' },
    h('div', { class: 'ap-bar' }, name, h('span', { class: 'ap-nav' }, 'Menu · Weekly meals · Contact')),
    h('div', { class: 'ap-page' },
      h('div', { class: 'ap-card' },
        h('div', { class: 'ap-heading' }, 'Good Foods!'),
        h('p', { class: 'ap-text' }, 'Party trays for 10 to 50, ordered in minutes.'),
        h('p', { class: 'ap-muted' }, 'Order at least a day ahead.'),
        h('div', { class: 'ap-buttons' }, h('span', { class: 'ap-btn ap-btn-primary' }, 'Order now'), h('span', { class: 'ap-btn ap-btn-accent' }, 'See the menu')))),
    h('ul', { class: 'ap-swatches' }, SWATCHES.map(([k, l]) => h('li', { class: `ap-swatch ap-swatch-${k}` }, h('span', { class: 'ap-chip' }), h('span', null, l)))));

  /** The theme's custom properties on the preview only (CSSOM; no style attribute is written). */
  function paint() {
    for (const [prop, value] of themeVars(editor.doc.theme)) preview.style.setProperty(prop, value);
    name.textContent = editor.doc.settings?.siteName || '';
  }

  mount(body, h('div', { class: 'ap-layout' },
    panelHost,
    h('aside', { class: 'ap-side', 'aria-label': 'Preview of the colours' },
      h('h2', { class: 'se-title' }, 'Preview'),
      h('p', { class: 'muted small' }, 'A sample of the theme. Open the visual editor to see the real pages.'),
      preview)));
  return {
    rebuild: () => { mount(panelHost, sitePanel(editor, { pickMedia, only: ['theme', 'site'], tab: 'theme', title: 'Theme and branding' })); paint(); },
    changed: paint,
  };
}

// ---------- SEO ----------

export const seo = {
  id: 'seo', title: 'SEO', requires: REQUIRES,
  render: ({ can }) => siteScreen({ moduleId: 'seo', title: 'SEO', className: 'seo-screen', can, build: buildSeo }),
};

const TITLE_MAX = 70;
const DESC_MAX = 160;
/** Search results show roughly this much; longer text is cut off there. */
const TITLE_SHOWN = 60;
const DESC_SHOWN = 155;

export function seoWarnings(p) {
  const t = p.seo?.title || '';
  const d = p.seo?.description || '';
  const out = [];
  if (!t.trim()) out.push('No search title: the page title is used.');
  else if (t.length > TITLE_SHOWN) out.push(`The search title is long: search results show about ${TITLE_SHOWN} characters.`);
  if (!d.trim()) out.push('No description: search engines pick their own text from the page.');
  else if (d.length > DESC_SHOWN) out.push(`The description is long: search results show about ${DESC_SHOWN} characters.`);
  return out;
}

function buildSeo({ editor, canEdit, body }) {
  const tableHost = h('div', { class: 'seo-table' });
  const warnEls = new Map();

  function warnings(p) {
    const list = seoWarnings(p);
    const notes = [];
    if (p.status !== 'published') notes.push('Not published, so search engines cannot see it.');
    if (p.seo?.noindex) notes.push('Hidden from search engines.');
    return [
      ...list.map((w) => h('li', { class: 'seo-warn' }, w)),
      ...notes.map((w) => h('li', { class: 'seo-info' }, w)),
      !list.length && !notes.length ? h('li', { class: 'seo-ok' }, 'Looks good') : null,
    ];
  }

  function rebuild() {
    warnEls.clear();
    const rows = editor.doc.pages.map((p, i) => {
      const base = `pages.${i}`;
      const ed = guardedEditor(editor, [[`${base}.id`, p.id]], STALE_PAGE);
      const ctl = (spec, path) => fieldControl(spec, editor.get(path), { label: spec.label, path, counter: spec.type !== 'bool', disabled: !canEdit, onChange: (v) => ed.set(path, v) });
      const warn = h('ul', { class: 'seo-warnings' }, warnings(p));
      warnEls.set(p.id, warn);
      return h('tr', { class: 'seo-row', 'data-page-id': p.id },
        h('td', { 'data-label': 'Page' }, h('div', { class: 'seo-page' }, p.title), h('div', { class: 'muted small' }, addressOf(p))),
        h('td', { 'data-label': 'Search title' }, ctl({ type: 'string', label: 'Search title', max: TITLE_MAX }, `${base}.seo.title`)),
        h('td', { 'data-label': 'Description' }, ctl({ type: 'text', label: 'Description', max: DESC_MAX }, `${base}.seo.description`)),
        h('td', { 'data-label': 'Search engines' }, ctl({ type: 'bool', label: 'Hide from search engines' }, `${base}.seo.noindex`)),
        h('td', { 'data-label': 'Checks' }, warn));
    });
    mount(tableHost, h('div', { class: 'table-wrap' }, h('table', { class: 'tbl seo-tbl' },
      h('caption', { class: 'sr-only' }, 'Search listing of every page'),
      h('thead', null, h('tr', null, ['Page', `Search title (up to ${TITLE_MAX})`, `Description (up to ${DESC_MAX})`, 'Search engines', 'Checks'].map((t) => h('th', { scope: 'col' }, t)))),
      h('tbody', null, rows))));
  }

  function changed() {
    for (const p of editor.doc.pages) { const el = warnEls.get(p.id); if (el) mount(el, warnings(p)); }
  }

  mount(body, h('p', { class: 'lead-sm' }, 'How each page appears in search results and when shared. The share image is set in Pages & navigation.'), tableHost);
  return { rebuild, changed };
}
