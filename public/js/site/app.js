import { h, mount } from '../core/dom.js';
import { post, onUnauthenticated } from '../core/api.js';
import { spinner, errorBox, toast } from '../core/ui.js';
import { state, loadMenu, loadMe, loadSite, setMe, cartCount, mergeServerCart } from './state.js';
import { openCart } from './components.js';
import { menuView, loginView, registerView, checkoutView, ordersView, orderView, accountView } from './views.js';
import { googleSignupView } from './googleSignIn.js';
import { weeklyFormView, weeklyOrdersView, weeklyOrderView } from './weekly.js';
import { renderPage, renderHeader, renderFooter, renderAnnouncement, applyTheme, copyText, mediaSrc } from './render/index.js';

const root = document.getElementById('app');
const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };
const cx = (key) => copyText(state.doc, key);

/** The cart button and the sign-in controls; the renderer places them in the header. */
function headerActions() {
  const count = h('span', { class: 'cart-count', 'aria-hidden': 'true' });
  const countLabel = h('span', { class: 'sr-only' });
  const cartBtn = h('button', { class: 'btn btn-cart', type: 'button', onClick: () => openCart(navigate) }, 'Cart ', count, countLabel);
  const update = () => { const n = cartCount(); count.textContent = n; countLabel.textContent = `${n} items in cart`; count.classList.toggle('has-items', n > 0); count.classList.remove('bump'); void count.offsetWidth; if (n) count.classList.add('bump'); };
  document.addEventListener('cart:changed', update); update();
  const me = state.me;
  const isStaff = me && me.role !== 'customer';
  const home = { staff: '/staff/', admin: '/admin/', superadmin: '/superadmin/' }[me?.role];
  return [cartBtn,
    me ? [isStaff ? h('a', { class: 'btn btn-ghost btn-sm', href: home }, 'Open console') : h('a', { class: 'btn btn-ghost btn-sm', href: '#/orders' }, 'My orders'), me.role === 'customer' ? h('a', { class: 'btn btn-ghost btn-sm', href: '#/account' }, me.displayName.split(' ')[0]) : null,
      h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: async () => { try { await post('/api/auth/logout'); } catch { /* ignore */ } setMe(null); navigate('#/'); renderChrome(); route(); } }, 'Sign out')]
      : h('a', { class: 'btn btn-primary btn-sm', href: '#/login' }, cx('login.title'))];
}

/** What the renderer needs from the app. `mountSystem` is replaced per route with the finished view. */
const baseEnv = () => ({ mode: 'public', menu: state.menu, site: state.site, navigate, headerActions });

const chromeHost = { head: h('div'), foot: h('div') };
function renderChrome() {
  mount(chromeHost.head, renderAnnouncement(state.doc, baseEnv()), renderHeader(state.doc, baseEnv()));
  mount(chromeHost.foot, renderFooter(state.doc, baseEnv()));
}

// ---------- pages of the document ----------
const pages = () => (Array.isArray(state.doc?.pages) ? state.doc.pages : []);
const homePage = () => pages().find((p) => p.id === state.doc?.settings?.homepageId) || pages().find((p) => p.systemKey === 'home') || null;
const systemPage = (key) => pages().find((p) => p.kind === 'system' && p.systemKey === key) || null;
const contentPage = (slug) => pages().find((p) => p.kind !== 'system' && p.slug === slug) || null;

/**
 * A system page: the existing view, already loaded, inside the page's content sections. The view
 * is awaited before renderPage runs, so the fixed section is mounted at once (never late). When the
 * document has no such page the view is shown on its own, as before.
 */
async function systemView(key, load) {
  const view = await load();
  const page = systemPage(key);
  if (!page) return { view, page: null };
  const out = renderPage(state.doc, page, { ...baseEnv(), mountSystem: () => view });
  // A page whose fixed section was removed still has to show the view.
  if (!out.contains(view)) out.append(view);
  return { view: out, page };
}
const docView = (page) => renderPage(state.doc, page, { ...baseEnv(), mountSystem: () => null });
const notFound = () => h('div', { class: 'wrap section' }, h('h1', null, 'Page not found'), h('a', { href: '#/' }, 'Back to home'));

// ---------- head: title, description, social tags, favicon ----------
const initialDescription = document.querySelector('meta[name="description"]')?.getAttribute('content') || '';
function metaEl(attr, key) {
  let el = document.head.querySelector(`meta[${attr}="${key}"]`);
  if (!el) { el = document.createElement('meta'); el.setAttribute(attr, key); document.head.append(el); }
  return el;
}
const siteName = () => (typeof state.doc?.settings?.siteName === 'string' && state.doc.settings.siteName.trim()) || "Feliciano's Trays & Coffee Bar";
const absolute = (src) => (src ? new URL(src, location.origin).href : null);

/** Sets the title and the meta tags for a route. `page` is the document page drawn, if any. */
function setHead(title, page, isHome) {
  const name = siteName();
  const seo = page?.seo || {};
  const own = typeof seo.title === 'string' && seo.title.trim() ? seo.title.trim() : (page?.title || title);
  // Today: the home page is titled with the full name, every other page "<title> · Feliciano's".
  const short = name.split(/\s+/)[0];
  const isDefaultHomeTitle = isHome && (!seo.title || seo.title === page?.title);
  document.title = isDefaultHomeTitle || !own || own === name ? name : `${own} · ${short}`;
  const description = typeof seo.description === 'string' && seo.description.trim() ? seo.description.trim() : initialDescription;
  metaEl('name', 'description').setAttribute('content', description);
  metaEl('property', 'og:title').setAttribute('content', document.title);
  metaEl('property', 'og:description').setAttribute('content', description);
  const image = absolute(mediaSrc(seo.image) || mediaSrc(state.doc?.settings?.logo));
  if (image) metaEl('property', 'og:image').setAttribute('content', image);
  else document.head.querySelector('meta[property="og:image"]')?.remove();
  if (seo.noindex === true) metaEl('name', 'robots').setAttribute('content', 'noindex');
  else document.head.querySelector('meta[name="robots"]')?.remove();
}

/** Once on load: theme colours and fonts, the browser theme colour and the favicon. */
function applySiteChrome() {
  applyTheme(state.doc?.theme);
  const primary = state.doc?.theme?.colors?.primary;
  if (typeof primary === 'string' && /^#[0-9a-f]{6}$/.test(primary)) metaEl('name', 'theme-color').setAttribute('content', primary);
  const icon = mediaSrc(state.doc?.settings?.favicon);
  if (icon) {
    let link = document.head.querySelector('link[rel="icon"]');
    if (!link) { link = document.createElement('link'); link.setAttribute('rel', 'icon'); document.head.append(link); }
    link.setAttribute('href', icon);
    link.removeAttribute('type'); // the uploaded file may not be a JPEG
  }
}

// ---------- router ----------
let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const [path, qs] = (location.hash.slice(1) || '/').split('?'); const q = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  const main = document.getElementById('main'); mount(main, spinner());
  try {
    let view; let title = siteName(); let page = null; let isHome = false; let after = null;
    const showHome = () => { page = homePage(); isHome = true; view = page ? docView(page) : notFound(); };
    const sys = async (key, load, fallbackTitle) => { const r = await systemView(key, load); view = r.view; page = r.page; title = fallbackTitle; };
    if (path === 'how' || path === 'contact') showHome();
    else if (!seg.length) showHome();
    else if (seg[0] === 'cart') { showHome(); after = () => openCart(navigate, { onClose: () => { if (location.hash === '#/cart') history.replaceState(null, '', '#/'); } }); }
    else if (seg[0] === 'p') { page = seg[1] ? contentPage(seg[1]) : null; view = page ? docView(page) : notFound(); if (!page) title = 'Page not found'; }
    else if (seg[0] === 'menu') await sys('menu', () => menuView(seg[1]), cx('menu.title'));
    else if (seg[0] === 'login') { if (state.me) { navigate(state.me.role === 'customer' ? '#/orders' : '#/'); return; } view = loginView(navigate, afterAuth); title = cx('login.title'); }
    // Sign in with Google, new person: the server sends them here to add a phone number.
    else if (seg[0] === 'google-signup') { view = googleSignupView(navigate, afterAuth); title = 'Finish signing up'; }
    else if (seg[0] === 'register') { view = registerView(navigate, afterAuth); title = cx('register.submit'); }
    // The weekly order form is public: the menu can be read and the week filled in before
    // signing in. The two views behind it are the coordinator's own weeks, so they are not.
    else if (seg[0] === 'weekly' && seg[1]) { view = await weeklyOrderView(navigate, seg[1]); title = 'Weekly order'; }
    else if (seg[0] === 'weekly') await sys('weekly', () => weeklyFormView(navigate), cx('weekly.title'));
    else if (seg[0] === 'weekly-orders') { view = await weeklyOrdersView(navigate, Number(q.get('page')) || 1); title = cx('weekly.ordersTitle'); }
    else if (seg[0] === 'checkout') await sys('checkout', () => checkoutView(navigate), cx('checkout.title'));
    else if (seg[0] === 'orders' && seg[1]) { view = await orderView(navigate, seg[1], q.get('placed') === '1'); title = 'Order'; }
    else if (seg[0] === 'orders') { view = await ordersView(navigate, Number(q.get('page')) || 1); title = cx('orders.title'); }
    else if (seg[0] === 'account') await sys('account', () => accountView(navigate), cx('account.title'));
    else if (seg[0] === 'staff-redirect') { const to = { staff: '/staff/', admin: '/admin/', superadmin: '/superadmin/' }[state.me?.role]; if (to) { location.href = to; return; } showHome(); }
    else { view = notFound(); title = 'Page not found'; }
    if (seq !== routeSeq) return;
    mount(main, view);
    setHead(title, page, isHome);
    window.scrollTo(0, 0);
    const heading = main.querySelector('h1[tabindex="-1"]'); if (heading) heading.focus({ preventScroll: true });
    if (after) after();
  } catch (e) { if (seq === routeSeq) mount(main, h('div', { class: 'wrap section' }, errorBox(e))); }
}
async function afterAuth() { await mergeServerCart(); renderChrome(); }

(async function start() {
  mount(root, spinner('Loading menu…'));
  try { await Promise.all([loadMenu(), loadMe(), loadSite()]); } catch (e) { mount(root, h('div', { class: 'wrap section' }, errorBox(e))); return; }
  await mergeServerCart();
  applySiteChrome();
  onUnauthenticated(() => { setMe(null); renderChrome(); toast('Your session ended. Please sign in again.', 'error'); });
  mount(root, h('a', { class: 'skip-link', href: '#main', onClick: (e) => { e.preventDefault(); document.getElementById('main').focus(); } }, 'Skip to content'), chromeHost.head, h('main', { id: 'main', tabindex: -1 }), chromeHost.foot);
  renderChrome();
  window.addEventListener('hashchange', route);
  route();
})();
