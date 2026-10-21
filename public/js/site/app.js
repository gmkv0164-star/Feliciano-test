import { h, mount } from '../core/dom.js';
import { post, onUnauthenticated } from '../core/api.js';
import { spinner, errorBox, toast, toastError } from '../core/ui.js';
import { state, loadMenu, loadMe, setMe, cartCount, mergeServerCart } from './state.js';
import { openCart } from './components.js';
import { homeView, menuView, loginView, registerView, checkoutView, ordersView, orderView, accountView, contactBlock } from './views.js';
import { weeklyFormView, weeklyOrdersView, weeklyOrderView } from './weekly.js';

const root = document.getElementById('app');
const navigate = (hash) => { if (location.hash === hash) route(); else location.hash = hash; };

function header() {
  const count = h('span', { class: 'cart-count', 'aria-hidden': 'true' });
  const countLabel = h('span', { class: 'sr-only' });
  const cartBtn = h('button', { class: 'btn btn-cart', type: 'button', onClick: () => openCart(navigate) }, 'Cart ', count, countLabel);
  const update = () => { const n = cartCount(); count.textContent = n; countLabel.textContent = `${n} items in cart`; count.classList.toggle('has-items', n > 0); count.classList.remove('bump'); void count.offsetWidth; if (n) count.classList.add('bump'); };
  document.addEventListener('cart:changed', update); update();
  const me = state.me;
  const isStaff = me && me.role !== 'customer';
  const home = { staff: '/staff/', admin: '/admin/', superadmin: '/superadmin/' }[me?.role];
  return h('header', { class: 'site-header' }, h('div', { class: 'wrap header-row' },
    h('a', { class: 'brand', href: '#/', 'aria-label': "Feliciano's Trays & Coffee Bar, home" }, h('img', { src: '/assets/logo.jpg', alt: '', width: 48, height: 48 }), h('span', { class: 'brand-text' }, h('span', { class: 'brand-name' }, "Feliciano's"), h('span', { class: 'brand-sub' }, 'Trays & Coffee Bar'))),
    h('nav', { class: 'main-nav', 'aria-label': 'Main' }, h('a', { href: '#/menu' }, 'Menu'), h('a', { href: '#/weekly' }, 'Weekly meals'), h('a', { href: '#how' , onClick: (e) => { e.preventDefault(); navigate('#/'); setTimeout(() => document.getElementById('how')?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }), 50); } }, 'How it works'), h('a', { href: '#contact', onClick: (e) => { e.preventDefault(); document.getElementById('contact')?.scrollIntoView(); if (!document.getElementById('contact')) navigate('#/'); } }, 'Contact')),
    h('div', { class: 'header-actions' }, cartBtn,
      me ? [isStaff ? h('a', { class: 'btn btn-ghost btn-sm', href: home }, 'Open console') : h('a', { class: 'btn btn-ghost btn-sm', href: '#/orders' }, 'My orders'), me.role === 'customer' ? h('a', { class: 'btn btn-ghost btn-sm', href: '#/account' }, me.displayName.split(' ')[0]) : null,
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: async () => { try { await post('/api/auth/logout'); } catch { /* ignore */ } setMe(null); navigate('#/'); renderChrome(); route(); } }, 'Sign out')]
        : h('a', { class: 'btn btn-primary btn-sm', href: '#/login' }, 'Sign in'))));
}
function footer() {
  return h('footer', { class: 'site-footer' }, h('div', { class: 'wrap foot-row' },
    h('div', { class: 'brand brand-foot' }, h('img', { src: '/assets/logo.jpg', alt: '', width: 56, height: 56 }), h('div', null, h('strong', null, "Feliciano's Trays & Coffee Bar"), h('div', null, state.site.address))),
    h('div', null, h('a', { href: `tel:${state.site.phone.replace(/[^+\d]/g, '')}` }, state.site.phone), h('div', { class: 'small' }, 'Catering \u00B7 Food Packs \u00B7 Food Trays \u00B7 Grazing Table \u00B7 Coffee Bar'))));
}
const chromeHost = { head: h('div'), foot: h('div') };
function renderChrome() { mount(chromeHost.head, header()); mount(chromeHost.foot, footer()); }

let routeSeq = 0;
async function route() {
  const seq = ++routeSeq;
  const [path, qs] = (location.hash.slice(1) || '/').split('?'); const q = new URLSearchParams(qs || '');
  const seg = path.split('/').filter(Boolean);
  const main = document.getElementById('main'); mount(main, spinner());
  try {
    let view; let title = "Feliciano's Trays & Coffee Bar";
    if (path === 'how' || path === 'contact') view = homeView();
    else if (!seg.length) view = homeView();
    else if (seg[0] === 'menu') { view = menuView(seg[1]); title = 'Menu'; }
    else if (seg[0] === 'login') { if (state.me) { navigate(state.me.role === 'customer' ? '#/orders' : '#/'); return; } view = loginView(navigate, afterAuth); title = 'Sign in'; }
    else if (seg[0] === 'register') { view = registerView(navigate, afterAuth); title = 'Create account'; }
    // The weekly order form is public: the menu can be read and the week filled in before
    // signing in. The two views behind it are the coordinator's own weeks, so they are not.
    else if (seg[0] === 'weekly' && seg[1]) { view = await weeklyOrderView(navigate, seg[1]); title = 'Weekly order'; }
    else if (seg[0] === 'weekly') { view = await weeklyFormView(navigate); title = 'Weekly team meals'; }
    else if (seg[0] === 'weekly-orders') { view = await weeklyOrdersView(navigate, Number(q.get('page')) || 1); title = 'Your weekly orders'; }
    else if (seg[0] === 'checkout') { view = await checkoutView(navigate); title = 'Checkout'; }
    else if (seg[0] === 'orders' && seg[1]) { view = await orderView(navigate, seg[1], q.get('placed') === '1'); title = 'Order'; }
    else if (seg[0] === 'orders') { view = await ordersView(navigate, Number(q.get('page')) || 1); title = 'Your orders'; }
    else if (seg[0] === 'account') { view = await accountView(navigate); title = 'Your account'; }
    else if (seg[0] === 'staff-redirect') { const to = { staff: '/staff/', admin: '/admin/', superadmin: '/superadmin/' }[state.me?.role]; if (to) { location.href = to; return; } view = homeView(); }
    else view = h('div', { class: 'wrap section' }, h('h1', null, 'Page not found'), h('a', { href: '#/' }, 'Back to home'));
    if (seq !== routeSeq) return;
    mount(main, view);
    document.title = title === "Feliciano's Trays & Coffee Bar" ? title : `${title} \u00B7 Feliciano's`;
    window.scrollTo(0, 0);
    const heading = main.querySelector('h1[tabindex="-1"]'); if (heading) heading.focus({ preventScroll: true });
  } catch (e) { if (seq === routeSeq) mount(main, h('div', { class: 'wrap section' }, errorBox(e))); }
}
async function afterAuth() { await mergeServerCart(); renderChrome(); }

(async function start() {
  mount(root, spinner('Loading menu\u2026'));
  try { await Promise.all([loadMenu(), loadMe()]); } catch (e) { mount(root, h('div', { class: 'wrap section' }, errorBox(e))); return; }
  await mergeServerCart();
  onUnauthenticated(() => { setMe(null); renderChrome(); toast('Your session ended. Please sign in again.', 'error'); });
  mount(root, h('a', { class: 'skip-link', href: '#main', onClick: (e) => { e.preventDefault(); document.getElementById('main').focus(); } }, 'Skip to content'), chromeHost.head, h('main', { id: 'main', tabindex: -1 }), chromeHost.foot);
  renderChrome();
  window.addEventListener('hashchange', route);
  route();
})();
