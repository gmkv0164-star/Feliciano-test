// The one renderer for the site document. The public website, the editor preview and the
// preview of an old version all draw through these functions, so they always look the same.
//
//   env = { mode: 'public'|'preview', menu, site, navigate, mountSystem(type) -> Node|Promise<Node>,
//           headerActions?() -> Node|Node[] }
//   - menu: the categories of /api/public/menu (for menuHighlight)
//   - site: the public settings { phone, address, minLeadHours } (contact details and text tokens)
//   - navigate(hash): the router; anchor links use it to reach a section on another page
//   - mountSystem(type): the existing view for a fixed system section ('menuFull', 'weeklyForm',
//     'checkoutForm', 'accountArea'); the renderer never imports the views itself
//   - headerActions(): the cart button and sign-in controls, which depend on app state
//
// Only h() builds DOM; text is always a text node. Theme values go through applyTheme (CSSOM).

import { h } from '../../core/dom.js';
import { SECTION_TYPES } from '../content/registry.js';
import { sectionAnchor, mediaSrc, telHref } from './links.js';
import { linkEl, has, tx, ed } from './parts.js';
import content, { announcementStrip } from './sections/content.js';
import media from './sections/media.js';
import social from './sections/social.js';
import commerce from './sections/commerce.js';
import system from './sections/system.js';

export { linkHref, copyText, editAttr, resolveTokens, mediaSrc, sectionAnchor, anchorTarget } from './links.js';
export { applyTheme, themeVars, themeClasses } from './theme.js';

const RENDERERS = Object.freeze({ ...content, ...media, ...social, ...commerce, ...system });

const withDefaults = (env) => ({ mode: 'public', ...(env || {}) });

/** One page of the document as DOM. Hidden sections are skipped; an unknown type draws nothing and warns once. */
export function renderPage(doc, page, env) {
  const e = withDefaults(env);
  const out = h('div', e.mode === 'preview' ? { 'data-page': page?.id } : null);
  for (const section of page?.sections || []) {
    if (!section || section.hidden === true) continue;
    const draw = SECTION_TYPES[section.type] ? RENDERERS[section.type] : null;
    if (!draw) { console.warn(`Section ${section.id} has an unknown type "${section.type}" and was not drawn.`); continue; }
    let node = null;
    try {
      node = draw({ doc, page, env: e, section, anchor: sectionAnchor(section, page, doc) });
    } catch (err) {
      // One malformed section must not take the whole page down.
      console.warn(`Section ${section.id} (${section.type}) could not be drawn.`, err);
    }
    if (node) out.append(node);
  }
  return out;
}

// The header, footer and announcement belong to the whole site, not to a section: in the editor
// preview their markers have an empty section id and a full document path, e.g.
// data-edit="|navigation.header.0.label".
const chromeCtx = (doc, env) => ({ doc, env: withDefaults(env), section: { id: '' } });

function navItem(ctx, item, i) {
  if (!item || !has(item.label)) return null;
  const base = `navigation.header.${i}`;
  const top = linkEl(ctx, item.link, ed(ctx, `${base}.label`), tx(ctx.env, item.label));
  const kids = (Array.isArray(item.children) ? item.children : []).map((c, j) => [c, j]).filter(([c]) => c && has(c.label));
  if (!kids.length) return top;
  return h('div', { class: 'nav-group' }, top, h('div', { class: 'nav-sub' }, kids.map(([c, j]) => linkEl(ctx, c.link, ed(ctx, `${base}.children.${j}.label`), tx(ctx.env, c.label)))));
}

/** The site header: logo and name, the header navigation, and the caller's actions (cart, sign in). */
export function renderHeader(doc, env) {
  const ctx = chromeCtx(doc, env);
  const s = doc?.settings || {};
  const name = has(s.siteName) ? tx(ctx.env, s.siteName).trim() : '';
  // Today's brand shows the first word large and the rest as the small line:
  // "Feliciano's" over "Trays & Coffee Bar".
  const [first, ...rest] = name.split(/\s+/);
  const logo = mediaSrc(s.logo);
  const actions = typeof ctx.env.headerActions === 'function' ? ctx.env.headerActions() : null;
  return h('header', { class: 'site-header' }, h('div', { class: 'wrap header-row' },
    h('a', { class: 'brand', href: '#/', 'aria-label': `${name}, home` },
      logo ? h('img', { src: logo, alt: '', width: 48, height: 48 }) : null,
      h('span', { class: 'brand-text' }, h('span', { class: 'brand-name' }, first || ''), rest.length ? h('span', { class: 'brand-sub' }, rest.join(' ')) : null)),
    h('nav', { class: 'main-nav', 'aria-label': 'Main' }, (doc?.navigation?.header || []).map((item, i) => navItem(ctx, item, i))),
    actions ? h('div', { class: 'header-actions' }, actions) : null));
}

/** The site footer: name, contact details when `showContact`, the footer text and any link columns. */
export function renderFooter(doc, env) {
  const ctx = chromeCtx(doc, env);
  const s = doc?.settings || {};
  const foot = doc?.navigation?.footer || {};
  const site = ctx.env.site || {};
  const contact = foot.showContact === true;
  const logo = mediaSrc(s.logo);
  const columns = (Array.isArray(foot.columns) ? foot.columns : []).map((col, i) => h('nav', { class: 'foot-col', 'aria-label': has(col.heading) ? tx(ctx.env, col.heading) : 'Links' },
    has(col.heading) ? h('h3', ed(ctx, `navigation.footer.columns.${i}.heading`), tx(ctx.env, col.heading)) : null,
    h('ul', null, (Array.isArray(col.links) ? col.links : []).map((l, j) => [l, j]).filter(([l]) => l && has(l.label))
      .map(([l, j]) => h('li', null, linkEl(ctx, l.link, ed(ctx, `navigation.footer.columns.${i}.links.${j}.label`), tx(ctx.env, l.label)))))));
  return h('footer', { class: 'site-footer' }, h('div', { class: 'wrap foot-row' },
    h('div', { class: 'brand brand-foot' },
      logo ? h('img', { src: logo, alt: '', width: 56, height: 56 }) : null,
      h('div', null, h('strong', null, tx(ctx.env, s.siteName)), contact && has(site.address) ? h('div', null, site.address) : null)),
    h('div', null,
      contact && has(site.phone) ? h('a', { href: telHref(site.phone) }, site.phone) : null,
      has(foot.text) ? h('div', { class: 'small', ...ed(ctx, 'navigation.footer.text') }, tx(ctx.env, foot.text)) : null),
    columns));
}

/** The site-wide announcement strip, or null when it is switched off or empty. */
export function renderAnnouncement(doc, env) {
  const a = doc?.settings?.announcement;
  if (!a || a.enabled !== true) return null;
  return announcementStrip(chromeCtx(doc, env), a, { class: 'site-announcement', role: 'region', 'aria-label': 'Announcement' }, 'settings.announcement.text');
}
