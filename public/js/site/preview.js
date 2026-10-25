// Preview runtime: runs inside the editor's same-origin iframe (/site/preview.html).
//
// The draft document arrives only by postMessage from the parent window, never by a fetch, so
// there is no draft URL. It is drawn with the same renderer as the public site, in mode 'preview'
// (which adds the data-edit markers). Nothing here can be saved or sent: every non-GET API call is
// refused (setReadOnly), the cart never changes, forms never submit and links never leave the page.
//
// Protocol (every message checked: event.origin === location.origin && event.source === window.parent)
//   parent -> frame  { type: 'render', document, pageId, device, selected?: { sectionId, path } }
//                    { type: 'highlight', sectionId, path }
//   frame -> parent  { type: 'ready' }  { type: 'select', sectionId, path }  { type: 'navigate', pageId }
// The header, footer and announcement are site-wide: their sectionId is '' and their path is a full
// document path ("navigation.header.0.label").

import { setReadOnly } from '../core/api.js';
import { h, mount } from '../core/dom.js';
import { state, loadMenu } from './state.js';
import { menuView } from './views.js';
import { renderPage, renderHeader, renderFooter, renderAnnouncement, applyTheme, copyText } from './render/index.js';
import { pageHref } from './render/links.js';

setReadOnly(true);
document.body.classList.add('is-preview');

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isId = (v) => typeof v === 'string' && v !== '' && v.length <= 64;
const isTarget = (v) => v === '' || isId(v); // '' = site-wide (header, footer, announcement)
const isPath = (v) => typeof v === 'string' && v.length <= 200;
const DEVICES = new Set(['desktop', 'tablet', 'mobile']);

const toParent = (msg) => { if (window.parent !== window) window.parent.postMessage(msg, location.origin); };

let doc = null;
const pages = () => (Array.isArray(doc?.pages) ? doc.pages.filter(isPlain) : []);
const homePage = () => pages().find((p) => p.id === doc?.settings?.homepageId) || pages().find((p) => p.systemKey === 'home') || pages()[0] || null;

/** The id of the page a site route shows (`#/`, `#/p/<slug>`, `#/menu/2`), or null when it is no page of the document. */
function pageIdForHash(hash) {
  if (typeof hash !== 'string' || !hash.startsWith('#/')) return null;
  const seg = hash.slice(2).split('?')[0].split('/').filter(Boolean);
  if (!seg.length) return homePage()?.id ?? null;
  if (seg[0] === 'p') return pages().find((p) => p.kind !== 'system' && p.slug === seg[1])?.id ?? null;
  // System pages (menu, weekly, checkout, account) share their route with pageHref.
  return pages().find((p) => p.kind === 'system' && pageHref(p, doc) === `#/${seg[0]}`)?.id ?? null;
}
function navigate(hash) {
  const pageId = pageIdForHash(hash);
  if (pageId) toParent({ type: 'navigate', pageId });
}

// ---------- selection outline ----------
function editTarget(sectionId, path) {
  const key = `${sectionId}|${path}`;
  const all = Array.from(document.querySelectorAll('[data-edit]'));
  return all.find((el) => el.getAttribute('data-edit') === key)
    || (sectionId ? Array.from(document.querySelectorAll('[data-section]')).find((el) => el.getAttribute('data-section') === sectionId) : null)
    || null;
}
function select(el) {
  for (const old of document.querySelectorAll('.edit-selected')) old.classList.remove('edit-selected');
  if (el) el.classList.add('edit-selected');
}
function highlight(sectionId, path, scroll) {
  const el = editTarget(sectionId, path);
  select(el);
  if (el && scroll) el.scrollIntoView({ block: 'center' });
}

// ---------- drawing ----------
/** The header controls, drawn as on the live site but inert: an empty, disabled cart and the sign-in link. */
function headerActions() {
  return [
    h('button', { class: 'btn btn-cart', type: 'button', disabled: true, title: 'The cart is off in the preview' }, 'Cart ', h('span', { class: 'cart-count', 'aria-hidden': 'true' }, '0')),
    h('a', { class: 'btn btn-primary btn-sm', href: '#/login' }, copyText(doc, 'login.title')),
  ];
}
/** System sections: the real menu (cart buttons disabled); the other views become labelled placeholders. */
function mountSystem(type) {
  if (type === 'menuFull' && Array.isArray(state.menu)) return menuView();
  return null;
}

const root = document.getElementById('app');
const ribbon = h('div', { class: 'preview-ribbon', role: 'note' }, 'Preview — nothing here is saved or sent');
const head = h('div');
const main = h('main', { id: 'main', tabindex: -1 });
const foot = h('div');
mount(root, ribbon, head, main, foot);

function draw(msg) {
  doc = msg.document;
  state.doc = doc; // the wording of the menu and the product cards comes from the draft too
  const page = pages().find((p) => p.id === msg.pageId) || homePage();
  const env = { mode: 'preview', menu: state.menu || [], site: state.site || {}, navigate, mountSystem, headerActions };
  applyTheme(doc.theme);
  if (DEVICES.has(msg.device)) document.documentElement.setAttribute('data-device', msg.device);
  mount(head, renderAnnouncement(doc, env), renderHeader(doc, env));
  mount(main, page ? renderPage(doc, page, env) : null);
  mount(foot, renderFooter(doc, env));
  document.title = `Preview · ${typeof page?.title === 'string' ? page.title : ''}`;
  if (isPlain(msg.selected) && isTarget(msg.selected.sectionId) && isPath(msg.selected.path)) highlight(msg.selected.sectionId, msg.selected.path, true);
}

// ---------- messages ----------
// Public menu data is a GET, so it may be loaded; renders wait for it so menu cards are never late.
const menuReady = loadMenu().catch((e) => { console.warn('The menu could not be loaded for the preview.', e); });
let renderSeq = 0;

window.addEventListener('message', (event) => {
  if (event.origin !== location.origin || event.source !== window.parent || window.parent === window) return;
  const msg = event.data;
  if (!isPlain(msg)) return;
  if (msg.type === 'render') {
    if (!isPlain(msg.document) || !Array.isArray(msg.document.pages)) return;
    const seq = ++renderSeq;
    menuReady.then(() => {
      if (seq !== renderSeq) return;
      try { draw(msg); } catch (e) {
        mount(main); // never leave a half-drawn page on show
        console.warn('The draft could not be drawn.', e);
      }
    });
  } else if (msg.type === 'highlight') {
    if (isTarget(msg.sectionId) && isPath(msg.path)) highlight(msg.sectionId, msg.path, true);
  }
});

// ---------- clicks, forms ----------
// Capture phase, so this runs before any handler inside the page.
window.addEventListener('click', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (!target) return;
  const edit = target.closest('[data-edit]');
  if (edit) {
    e.preventDefault();
    e.stopPropagation();
    const value = edit.getAttribute('data-edit') || '';
    const cut = value.indexOf('|');
    select(edit);
    if (cut >= 0) toParent({ type: 'select', sectionId: value.slice(0, cut), path: value.slice(cut + 1) });
    return;
  }
  const link = target.closest('a[href]');
  if (link) {
    e.preventDefault(); // nothing leaves the preview; anchor links still scroll through their own handler
    const href = link.getAttribute('href') || '';
    if (href.startsWith('#/')) navigate(href);
  }
}, true);
// A middle click (or any non-primary button) on a link would open it in a new tab: refuse that too.
window.addEventListener('auxclick', (e) => {
  const target = e.target instanceof Element ? e.target : null;
  if (target && target.closest('a[href]')) { e.preventDefault(); e.stopPropagation(); }
}, true);
window.addEventListener('submit', (e) => { e.preventDefault(); e.stopPropagation(); }, true);

menuReady.then(() => toParent({ type: 'ready' }));
