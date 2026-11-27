import { h, mount, peso0 as money, fmtDateTime, num } from '../core/dom.js';
import { get, post, patch, describeError } from '../core/api.js';
import { buildForm, toast, toastError, spinner, empty, errorBox, statusBadge, openDialog, pager, h as _h } from '../core/ui.js';
import { state, setMe, mergeServerCart, clearCart, cartTotal, cartProblems } from './state.js';
import { productCard } from './components.js';
import { copyText } from './render/links.js';
import { PAYMENT_METHODS } from './content/registry.js';
import { googleSlot } from './googleSignIn.js';

/** The wording of a system-page key from the published document (the registry default when unset). */
const cx = (key) => copyText(state.doc, key);

// ---------- Menu ----------
export function menuView(catId) {
  const cats = state.menu;
  const active = catId ? cats.find((c) => String(c.id) === String(catId)) : null;
  const shown = active ? [active] : cats;
  return h('div', { class: 'wrap section' },
    h('h1', { class: 'page-title', tabindex: -1 }, cx('menu.title')),
    h('nav', { class: 'tabs', 'aria-label': 'Menu categories' },
      h('a', { class: 'tab', href: '#/menu', 'aria-current': !active ? 'page' : null }, cx('menu.tabAll')),
      cats.map((c) => h('a', { class: 'tab', href: `#/menu/${c.id}`, 'aria-current': active && active.id === c.id ? 'page' : null }, c.name))),
    shown.map((c) => h('section', { class: 'menu-cat', 'aria-labelledby': `c${c.id}` },
      h('h2', { id: `c${c.id}` }, c.name),
      c.kind === 'tray' ? h('p', { class: 'muted' }, cx('menu.trayNote')) : null,
      h('div', { class: 'grid grid-3' }, c.products.map((p) => productCard(p, c))))));
}

// ---------- Auth ----------
function returnTo() { const r = sessionStorage.getItem('fts_return'); sessionStorage.removeItem('fts_return'); return r || '#/orders'; }

export function loginView(navigate, afterAuth) {
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const id = h('input', { id: 'li', type: 'text', autocomplete: 'username', required: true, inputmode: 'email', autocapitalize: 'none', spellcheck: 'false' });
  const pw = h('input', { id: 'lp', type: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, cx('login.submit'));
  const form = h('form', { class: 'auth-form', onSubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true;
    try { const me = await post('/api/auth/login', { loginId: id.value, password: pw.value }); setMe(me); await afterAuth(); navigate(me.role === 'customer' ? returnTo() : `#/staff-redirect`); }
    catch (ex) { err.textContent = describeError(ex); err.hidden = false; } finally { btn.disabled = false; }
  } },
    h('h1', { tabindex: -1 }, cx('login.title')), err,
    h('div', { class: 'field' }, h('label', { for: 'li' }, cx('login.idLabel')), id, h('div', { class: 'hint' }, cx('login.idHint'))),
    h('div', { class: 'field' }, h('label', { for: 'lp' }, cx('login.passwordLabel')), pw), btn,
    googleSlot(), // draws nothing unless Sign in with Google is configured on the server
    h('p', { class: 'muted' }, `${cx('login.newHere')} `, h('a', { href: '#/register' }, cx('login.createLink'))),
    h('p', { class: 'muted small' }, cx('login.forgot')));
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' }, form));
}

export function registerView(navigate, afterAuth) {
  const fields = [
    { name: 'name', type: 'string', required: true, max: 80 }, { name: 'phone', type: 'string', required: true, max: 20 },
    { name: 'address', type: 'string', max: 300 }, { name: 'contactEmail', type: 'email' }, { name: 'password', type: 'string', required: true, max: 128 },
  ];
  const f = buildForm(fields, { labels: { name: cx('register.nameLabel'), phone: cx('register.phoneLabel'), address: cx('register.addressLabel'), contactEmail: cx('register.emailLabel'), password: cx('register.passwordLabel') }, hints: { password: cx('register.passwordHint'), contactEmail: cx('register.emailHint') } });
  f.inputs.password.el.type = 'password'; f.inputs.password.el.autocomplete = 'new-password';
  f.inputs.phone.el.type = 'tel'; f.inputs.name.el.autocomplete = 'name';
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, cx('register.submit'));
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' }, h('form', { class: 'auth-form', onSubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true; f.showErrors({});
    try {
      const body = f.read();
      const me = await post('/api/auth/register', body); setMe(me); await afterAuth();
      const copy = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: async () => { try { await navigator.clipboard.writeText(me.loginId); toast('Copied'); } catch { toast('Select the ID and copy it manually.', 'error'); } } }, 'Copy');
      openDialog({ title: cx('register.welcomeTitle'), body: [h('p', null, cx('register.welcomeLead')), h('p', { class: 'login-id' }, me.loginId, ' ', copy), h('p', { class: 'muted small' }, cx('register.welcomeNote'))], actions: [{ label: cx('register.welcomeDone'), kind: 'btn-primary', onClick: () => navigate(returnTo()) }], onClose: () => navigate(returnTo()) });
    } catch (ex) { if (ex.details && typeof ex.details === 'object') f.showErrors(ex.details); err.textContent = describeError(ex); err.hidden = false; } finally { btn.disabled = false; }
  } }, h('h1', { tabindex: -1 }, cx('register.title')), err, f.el, btn, h('p', { class: 'muted' }, `${cx('register.haveAccount')} `, h('a', { href: '#/login' }, cx('register.signInLink'))))));
}

// ---------- Checkout ----------
export function needCustomer(navigate, why) {
  sessionStorage.setItem('fts_return', location.hash);
  const me = state.me;
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' },
    h('h1', { tabindex: -1 }, why),
    me ? h('p', null, `You are signed in as ${me.displayName} (${me.role}). Customer orders need a customer account \u2014 staff can record orders from the Admin console.`) : h('p', null, cx('guard.signedOutNote')),
    !me ? h('div', { class: 'cart-actions' }, h('a', { class: 'btn btn-primary', href: '#/login' }, cx('guard.signIn')), h('a', { class: 'btn btn-ghost', href: '#/register' }, cx('guard.createAccount'))) : null));
}
/**
 * The payment methods the checkout offers: the document's enabled methods in their order, each with
 * its instructions. Unknown names are dropped (the server accepts only PAYMENT_METHODS); if the
 * document lists none, all of PAYMENT_METHODS are offered so an order can still be placed.
 */
function checkoutMethods() {
  const list = Array.isArray(state.doc?.checkout?.methods) ? state.doc.checkout.methods : [];
  const out = list.filter((m) => m && m.enabled === true && PAYMENT_METHODS.includes(m.method))
    .map((m) => ({ method: m.method, instructions: typeof m.instructions === 'string' ? m.instructions.trim() : '' }));
  return out.length ? out : PAYMENT_METHODS.map((method) => ({ method, instructions: '' }));
}
const localInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

export async function checkoutView(navigate) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, cx('checkout.guardTitle'));
  if (!state.cart.length) return h('div', { class: 'wrap narrow section' }, empty(cx('cart.empty')), h('p', null, h('a', { class: 'btn btn-primary', href: '#/menu' }, cx('cart.browse'))));
  const profile = await get('/api/me/profile');
  const methods = checkoutMethods();
  const minDate = new Date(Date.now() + (state.site.minLeadHours + 1) * 3600000);
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const fields = [
    { name: 'deliveryAt', type: 'datetime', required: true }, { name: 'deliveryAddress', type: 'string', required: true, max: 500 },
    { name: 'specialInstructions', type: 'text', max: 1000 }, { name: 'paymentMethod', type: 'enum', required: true, values: methods.map((m) => m.method) },
  ];
  const co = state.doc?.checkout;
  const note = typeof co?.note === 'string' && co.note.trim() ? co.note : cx('checkout.paymentHint');
  const preferred = methods.some((m) => m.method === 'Cash on Delivery') ? 'Cash on Delivery' : methods[0].method;
  const f = buildForm(fields, { values: { deliveryAddress: profile.DeliveryAddress || '', paymentMethod: preferred }, labels: { deliveryAt: cx('checkout.deliveryAtLabel'), deliveryAddress: cx('checkout.deliveryAddressLabel'), specialInstructions: cx('checkout.instructionsLabel'), paymentMethod: cx('checkout.paymentLabel') },
    hints: { deliveryAt: `We need at least ${state.site.minLeadHours} hours' notice.`, paymentMethod: note } });
  f.inputs.deliveryAt.el.min = localInput(minDate);
  // The selected method's own instructions (for example a GCash number) show under the note.
  const paySelect = f.inputs.paymentMethod.el;
  const methodHint = h('div', { class: 'hint method-hint', 'aria-live': 'polite' });
  const showMethodHint = () => { const m = methods.find((x) => x.method === paySelect.value); methodHint.textContent = m?.instructions || ''; methodHint.hidden = !methodHint.textContent; };
  paySelect.parentElement.insertBefore(methodHint, paySelect.parentElement.querySelector('.field-error'));
  paySelect.addEventListener('change', showMethodHint); showMethodHint();
  f.inputs.deliveryAddress.el.parentElement.classList.add('field-wide');
  const btn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, cx('checkout.placeOrder'));
  const problems = cartProblems();
  return h('div', { class: 'wrap section checkout' },
    h('h1', { class: 'page-title', tabindex: -1 }, cx('checkout.title')),
    h('div', { class: 'checkout-grid' },
      h('form', { class: 'card', onSubmit: async (e) => {
        e.preventDefault(); err.hidden = true; f.showErrors({}); btn.disabled = true;
        try {
          const body = { ...f.read(), items: state.cart.map((l) => ({ variantId: l.variantId, quantity: l.qty, customization: l.note || null })) };
          const order = await post('/api/me/orders', body);
          clearCart(); navigate(`#/orders/${order.OrderId}?placed=1`);
        } catch (ex) { if (ex.details && typeof ex.details === 'object') f.showErrors(ex.details); err.textContent = describeError(ex); err.hidden = false; toastError(ex); } finally { btn.disabled = false; }
      } }, h('h2', null, cx('checkout.detailsHeading')), err, f.el, problems.length ? h('div', { class: 'alert alert-warn' }, problems.join(' ')) : null, btn),
      h('aside', { class: 'card summary', 'aria-label': cx('checkout.summaryHeading') }, h('h2', null, cx('checkout.summaryHeading')),
        h('ul', { class: 'sum-list' }, state.cart.map((l) => h('li', null, h('span', null, `${l.qty} \u00D7 ${l.name}`, h('small', null, ` ${l.label}`)), h('span', null, money(l.price * l.qty))))),
        h('div', { class: 'cart-total' }, h('span', null, cx('cart.estimatedTotal')), h('strong', null, money(cartTotal()))),
        h('p', { class: 'muted small' }, cx('checkout.recalcNote')))));
}

// ---------- Orders ----------
export async function ordersView(navigate, page = 1) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, cx('orders.guardTitle'));
  const data = await get('/api/me/orders', { page, pageSize: 10 });
  return h('div', { class: 'wrap section' }, h('h1', { class: 'page-title', tabindex: -1 }, cx('orders.title')),
    data.rows.length ? h('div', { class: 'order-list' }, data.rows.map((o) => h('a', { class: 'card order-row', href: `#/orders/${o.OrderId}` },
      h('div', null, h('strong', null, o.OrderNo), h('div', { class: 'muted' }, `Delivery ${fmtDateTime(o.DeliveryAt)}`)),
      h('div', null, statusBadge(o.CurrentStatus), ' ', statusBadge(o.PaymentStatus)), h('div', { class: 'order-total' }, money(o.Total))))) : empty(cx('orders.empty')),
    data.total > data.pageSize ? pager({ ...data, onPage: (p) => navigate(`#/orders?page=${p}`) }) : null);
}
export async function orderView(navigate, id, placed) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, cx('order.guardTitle'));
  const o = await get(`/api/me/orders/${id}`);
  return h('div', { class: 'wrap section narrow-lg' },
    placed ? h('div', { class: 'alert alert-ok', role: 'status' }, h('strong', null, `Thank you! Order ${o.OrderNo} is received.`), ` ${cx('order.placedNote')}`) : null,
    h('a', { href: '#/orders' }, cx('order.back')),
    h('h1', { class: 'page-title', tabindex: -1 }, `Order ${o.OrderNo}`),
    h('div', { class: 'card' }, h('dl', { class: 'dl' },
      h('dt', null, cx('order.statusLabel')), h('dd', null, statusBadge(o.CurrentStatus)), h('dt', null, cx('order.deliveryLabel')), h('dd', null, fmtDateTime(o.DeliveryAt)), h('dt', null, cx('order.addressLabel')), h('dd', null, o.DeliveryAddress),
      h('dt', null, cx('order.paymentLabel')), h('dd', null, `${o.PaymentMethod} \u00B7 `, statusBadge(o.PaymentStatus)), o.SpecialInstructions ? [h('dt', null, cx('order.instructionsLabel')), h('dd', null, o.SpecialInstructions)] : null)),
    h('div', { class: 'card' }, h('h2', null, cx('order.itemsHeading')), h('ul', { class: 'sum-list' }, o.items.map((i) => h('li', null, h('span', null, `${i.Quantity} \u00D7 ${i.ProductName}`, h('small', null, ` ${i.VariantLabel}`), i.Customization ? h('div', { class: 'cart-note' }, `Note: ${i.Customization}`) : null), h('span', null, money(i.LineTotal))))),
      h('div', { class: 'cart-total' }, h('span', null, cx('order.totalLabel')), h('strong', null, money(o.Total))), h('div', { class: 'cart-total' }, h('span', null, cx('order.paidLabel')), h('span', null, money(o.AmountPaid))), h('div', { class: 'cart-total' }, h('span', null, cx('order.balanceLabel')), h('strong', null, money(o.Balance)))),
    h('div', { class: 'card' }, h('h2', null, cx('order.progressHeading')), h('ol', { class: 'timeline' }, o.events.map((e) => h('li', null, statusBadge(e.Status), h('span', { class: 'muted' }, ` ${fmtDateTime(e.CreatedAt)}`), e.Note ? h('div', { class: 'small' }, e.Note) : null)))));
}

// ---------- Account ----------
export async function accountView(navigate) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, cx('account.guardTitle'));
  const p = await get('/api/me/profile');
  const fields = [{ name: 'Name', type: 'string', max: 80 }, { name: 'Phone', type: 'string', max: 20 }, { name: 'Company', type: 'string', max: 120, nullable: true }, { name: 'DeliveryAddress', type: 'string', max: 500, nullable: true }];
  const f = buildForm(fields, { values: p, partial: true, labels: { DeliveryAddress: cx('account.deliveryAddressLabel'), Name: cx('account.nameLabel'), Phone: cx('account.phoneLabel') } });
  const pwFields = [{ name: 'currentPassword', type: 'string', required: true, max: 128 }, { name: 'newPassword', type: 'string', required: true, max: 128 }];
  const pf = buildForm(pwFields, { labels: { currentPassword: cx('account.currentPasswordLabel'), newPassword: cx('account.newPasswordLabel') }, hints: { newPassword: cx('account.newPasswordHint') } });
  pf.inputs.currentPassword.el.type = 'password'; pf.inputs.newPassword.el.type = 'password'; pf.inputs.newPassword.el.autocomplete = 'new-password';
  return h('div', { class: 'wrap section narrow-lg' }, h('h1', { class: 'page-title', tabindex: -1 }, cx('account.title')),
    h('div', { class: 'card' }, h('h2', null, cx('account.loginIdHeading')), h('p', { class: 'login-id' }, p.loginId), h('p', { class: 'muted small' }, cx('account.loginIdNote')), googleSlot({ link: true })),
    h('form', { class: 'card', onSubmit: async (e) => { e.preventDefault(); f.showErrors({}); try { const body = f.read(); if (!Object.keys(body).length) { toast(cx('account.nothingToSave')); return; } await patch('/api/me/profile', body); toast(cx('account.profileSaved')); } catch (ex) { if (ex.details) f.showErrors(ex.details); toastError(ex); } } },
      h('h2', null, cx('account.profileHeading')), f.el, h('button', { class: 'btn btn-primary', type: 'submit' }, cx('account.saveProfile'))),
    h('form', { class: 'card', onSubmit: async (e) => { e.preventDefault(); pf.showErrors({}); try { const me = await post('/api/auth/change-password', pf.read()); setMe(me); toast(cx('account.passwordChanged')); e.target.reset(); } catch (ex) { if (ex.details) pf.showErrors(ex.details); toastError(ex); } } },
      h('h2', null, cx('account.passwordHeading')), pf.el, h('button', { class: 'btn btn-primary', type: 'submit' }, cx('account.changePassword'))));
}
