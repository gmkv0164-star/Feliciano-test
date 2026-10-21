import { h, mount, peso0 as money, fmtDateTime, num } from '../core/dom.js';
import { get, post, patch, describeError } from '../core/api.js';
import { buildForm, toast, toastError, spinner, empty, errorBox, statusBadge, openDialog, pager, h as _h } from '../core/ui.js';
import { state, setMe, mergeServerCart, clearCart, cartTotal, cartProblems } from './state.js';
import { productCard, fromPrice } from './components.js';

const tel = (s) => `tel:${String(s).replace(/[^+\d]/g, '')}`;

// ---------- Home ----------
export function homeView() {
  const trayCat = state.menu.find((c) => c.kind === 'tray');
  const cats = state.menu.filter((c) => c.kind !== 'addon');
  const featured = trayCat ? trayCat.products.slice(0, 3) : [];
  const dish = (src, alt, cls) => h('img', { class: `dish ${cls}`, src, alt, width: 460, height: 330, loading: cls === 'dish-a' ? 'eager' : 'lazy' });
  return h('div', null,
    h('section', { class: 'hero' },
      h('div', { class: 'wrap hero-grid' },
        h('div', { class: 'hero-copy' },
          h('p', { class: 'eyebrow' }, 'Catering \u00B7 Food Packs \u00B7 Food Trays \u00B7 Grazing Table \u00B7 Coffee Bar'),
          h('h1', null, h('span', { class: 'h1-a' }, 'Good Foods!'), h('span', { class: 'h1-b' }, 'Great Moments!')),
          h('p', { class: 'lead' }, 'Freshly cooked with quality ingredients. Party trays for 10 to 50, premium bento, and corporate meals \u2014 ordered in minutes.'),
          h('div', { class: 'hero-cta' }, h('a', { class: 'btn btn-accent btn-lg', href: '#/menu' }, 'Order now'), h('a', { class: 'btn btn-outline-light btn-lg', href: '#how' }, 'How it works'))),
        h('div', { class: 'hero-art', 'aria-hidden': 'false' },
          dish('/assets/dish-inasal.jpg', 'Chicken Inasal in a foil tray with calamansi', 'dish-a'),
          dish('/assets/dish-spicypork.jpg', 'Sweet and spicy pork with bell peppers', 'dish-b'),
          dish('/assets/dish-lengua.jpg', "Silab's Lengua Consetta in a foil tray", 'dish-c'),
          dish('/assets/dish-teriyaki.jpg', 'Chicken teriyaki bento with rice and slaw', 'dish-d')))),
    h('section', { class: 'band' }, h('div', { class: 'wrap band-row' },
      h('div', null, h('strong', null, 'Plates and utensils'), ' are free with every tray.'),
      h('div', null, h('strong', null, 'Order ahead:'), ` at least ${state.site.minLeadHours} hours before delivery.`),
      h('div', null, h('a', { href: tel(state.site.phone) }, state.site.phone)))),
    h('section', { class: 'wrap section' },
      h('h2', { class: 'section-title' }, 'What are you feeding?'),
      h('div', { class: 'grid grid-3' }, cats.map((c) => {
        const min = Math.min(...c.products.map((p) => p.minQuantity));
        const copy = { tray: 'Group trays sized for 10, 20, 30 or 50 people.', meal: min > 1 ? `Individually packed meals. Minimum of ${min} packs.` : 'Individually packed meals.' }[c.kind];
        return h('a', { class: 'card cat-card', href: `#/menu/${c.id}` }, h('h3', null, c.name), h('p', null, copy), h('span', { class: 'cat-from' }, `From ${money(Math.min(...c.products.map(fromPrice)))}`));
      }))),
    featured.length ? h('section', { class: 'wrap section' },
      h('div', { class: 'section-head' }, h('h2', { class: 'section-title' }, 'Crowd-pleasing trays'), h('a', { href: `#/menu/${trayCat.id}` }, 'See all trays')),
      h('div', { class: 'grid grid-3' }, featured.map((p) => productCard(p, trayCat)))) : null,
    h('section', { class: 'how', id: 'how' }, h('div', { class: 'wrap' },
      h('h2', { class: 'section-title' }, 'How ordering works'),
      h('ol', { class: 'steps' },
        h('li', null, h('strong', null, 'Choose your menu'), h('span', null, 'Pick trays, bento or meal packs and add them to your cart.')),
        h('li', null, h('strong', null, 'Set the date and address'), h('span', null, 'Tell us when and where, plus any special instructions.')),
        h('li', null, h('strong', null, 'We confirm and cook'), h('span', null, 'We confirm your order and price with you, cook fresh, pack and deliver.'))))),
    contactBlock());
}
export function contactBlock() {
  return h('section', { class: 'wrap section contact', id: 'contact' },
    h('h2', { class: 'section-title' }, 'Find us'),
    h('div', { class: 'grid grid-3' },
      h('div', { class: 'card' }, h('h3', null, 'Call or text'), h('p', null, h('a', { href: tel(state.site.phone) }, state.site.phone))),
      h('div', { class: 'card' }, h('h3', null, 'Kitchen'), h('p', null, state.site.address)),
      h('div', { class: 'card' }, h('h3', null, 'Facebook'), h('p', null, "Search for Feliciano's Trays & Coffee Bar"))));
}

// ---------- Menu ----------
export function menuView(catId) {
  const cats = state.menu;
  const active = catId ? cats.find((c) => String(c.id) === String(catId)) : null;
  const shown = active ? [active] : cats;
  return h('div', { class: 'wrap section' },
    h('h1', { class: 'page-title', tabindex: -1 }, 'Menu'),
    h('nav', { class: 'tabs', 'aria-label': 'Menu categories' },
      h('a', { class: 'tab', href: '#/menu', 'aria-current': !active ? 'page' : null }, 'All'),
      cats.map((c) => h('a', { class: 'tab', href: `#/menu/${c.id}`, 'aria-current': active && active.id === c.id ? 'page' : null }, c.name))),
    shown.map((c) => h('section', { class: 'menu-cat', 'aria-labelledby': `c${c.id}` },
      h('h2', { id: `c${c.id}` }, c.name),
      c.kind === 'tray' ? h('p', { class: 'muted' }, 'Free plates and utensils. Add dessert for \u20B115 per pax from the Add-ons.') : null,
      h('div', { class: 'grid grid-3' }, c.products.map((p) => productCard(p, c))))));
}

// ---------- Auth ----------
function returnTo() { const r = sessionStorage.getItem('fts_return'); sessionStorage.removeItem('fts_return'); return r || '#/orders'; }

export function loginView(navigate, afterAuth) {
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const id = h('input', { id: 'li', type: 'text', autocomplete: 'username', required: true, inputmode: 'email', autocapitalize: 'none', spellcheck: 'false' });
  const pw = h('input', { id: 'lp', type: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Sign in');
  const form = h('form', { class: 'auth-form', onSubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true;
    try { const me = await post('/api/auth/login', { loginId: id.value, password: pw.value }); setMe(me); await afterAuth(); navigate(me.role === 'customer' ? returnTo() : `#/staff-redirect`); }
    catch (ex) { err.textContent = describeError(ex); err.hidden = false; } finally { btn.disabled = false; }
  } },
    h('h1', { tabindex: -1 }, 'Sign in'), err,
    h('div', { class: 'field' }, h('label', { for: 'li' }, 'Login ID'), id, h('div', { class: 'hint' }, 'The ID we generated for you when you signed up, e.g. customer.ana1234@gmail.com.')),
    h('div', { class: 'field' }, h('label', { for: 'lp' }, 'Password'), pw), btn,
    h('p', { class: 'muted' }, 'New here? ', h('a', { href: '#/register' }, 'Create an account')),
    h('p', { class: 'muted small' }, 'Forgot your password? Call us and we will issue a temporary one.'));
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' }, form));
}

export function registerView(navigate, afterAuth) {
  const fields = [
    { name: 'name', type: 'string', required: true, max: 80 }, { name: 'phone', type: 'string', required: true, max: 20 },
    { name: 'address', type: 'string', max: 300 }, { name: 'contactEmail', type: 'email' }, { name: 'password', type: 'string', required: true, max: 128 },
  ];
  const f = buildForm(fields, { labels: { name: 'Full name', phone: 'Mobile number', address: 'Delivery address', contactEmail: 'Email (optional)', password: 'Password' }, hints: { password: 'At least 12 characters.', contactEmail: 'Optional. We do not use it to sign you in.' } });
  f.inputs.password.el.type = 'password'; f.inputs.password.el.autocomplete = 'new-password';
  f.inputs.phone.el.type = 'tel'; f.inputs.name.el.autocomplete = 'name';
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create account');
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' }, h('form', { class: 'auth-form', onSubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true; f.showErrors({});
    try {
      const body = f.read();
      const me = await post('/api/auth/register', body); setMe(me); await afterAuth();
      const copy = h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: async () => { try { await navigator.clipboard.writeText(me.loginId); toast('Copied'); } catch { toast('Select the ID and copy it manually.', 'error'); } } }, 'Copy');
      openDialog({ title: 'Welcome! Save your login ID', body: [h('p', null, 'You will use this ID with your password to sign in:'), h('p', { class: 'login-id' }, me.loginId, ' ', copy), h('p', { class: 'muted small' }, 'This is a system-generated login ID. It is not a verified email mailbox.')], actions: [{ label: 'I saved it', kind: 'btn-primary', onClick: () => navigate(returnTo()) }], onClose: () => navigate(returnTo()) });
    } catch (ex) { if (ex.details && typeof ex.details === 'object') f.showErrors(ex.details); err.textContent = describeError(ex); err.hidden = false; } finally { btn.disabled = false; }
  } }, h('h1', { tabindex: -1 }, 'Create your account'), err, f.el, btn, h('p', { class: 'muted' }, 'Already registered? ', h('a', { href: '#/login' }, 'Sign in')))));
}

// ---------- Checkout ----------
export function needCustomer(navigate, why) {
  sessionStorage.setItem('fts_return', location.hash);
  const me = state.me;
  return h('div', { class: 'wrap narrow section' }, h('div', { class: 'card auth-card' },
    h('h1', { tabindex: -1 }, why),
    me ? h('p', null, `You are signed in as ${me.displayName} (${me.role}). Customer orders need a customer account \u2014 staff can record orders from the Admin console.`) : h('p', null, 'Sign in or create a free account so we can keep your orders together.'),
    !me ? h('div', { class: 'cart-actions' }, h('a', { class: 'btn btn-primary', href: '#/login' }, 'Sign in'), h('a', { class: 'btn btn-ghost', href: '#/register' }, 'Create account')) : null));
}
const localInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

export async function checkoutView(navigate) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to check out');
  if (!state.cart.length) return h('div', { class: 'wrap narrow section' }, empty('Your cart is empty.'), h('p', null, h('a', { class: 'btn btn-primary', href: '#/menu' }, 'Browse the menu')));
  const profile = await get('/api/me/profile');
  const minDate = new Date(Date.now() + (state.site.minLeadHours + 1) * 3600000);
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const fields = [
    { name: 'deliveryAt', type: 'datetime', required: true }, { name: 'deliveryAddress', type: 'string', required: true, max: 500 },
    { name: 'specialInstructions', type: 'text', max: 1000 }, { name: 'paymentMethod', type: 'enum', required: true, values: ['Cash on Delivery', 'GCash', 'Bank Transfer', 'Cash'] },
  ];
  const f = buildForm(fields, { values: { deliveryAddress: profile.DeliveryAddress || '', paymentMethod: 'Cash on Delivery' }, labels: { deliveryAt: 'Delivery date and time', deliveryAddress: 'Delivery address', specialInstructions: 'Special instructions', paymentMethod: 'Preferred payment method' },
    hints: { deliveryAt: `We need at least ${state.site.minLeadHours} hours' notice.`, paymentMethod: 'Payment is arranged with you when we confirm. Nothing is charged online.' } });
  f.inputs.deliveryAt.el.min = localInput(minDate);
  f.inputs.deliveryAddress.el.parentElement.classList.add('field-wide');
  const btn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Place order');
  const problems = cartProblems();
  return h('div', { class: 'wrap section checkout' },
    h('h1', { class: 'page-title', tabindex: -1 }, 'Checkout'),
    h('div', { class: 'checkout-grid' },
      h('form', { class: 'card', onSubmit: async (e) => {
        e.preventDefault(); err.hidden = true; f.showErrors({}); btn.disabled = true;
        try {
          const body = { ...f.read(), items: state.cart.map((l) => ({ variantId: l.variantId, quantity: l.qty, customization: l.note || null })) };
          const order = await post('/api/me/orders', body);
          clearCart(); navigate(`#/orders/${order.OrderId}?placed=1`);
        } catch (ex) { if (ex.details && typeof ex.details === 'object') f.showErrors(ex.details); err.textContent = describeError(ex); err.hidden = false; toastError(ex); } finally { btn.disabled = false; }
      } }, h('h2', null, 'Delivery details'), err, f.el, problems.length ? h('div', { class: 'alert alert-warn' }, problems.join(' ')) : null, btn),
      h('aside', { class: 'card summary', 'aria-label': 'Order summary' }, h('h2', null, 'Order summary'),
        h('ul', { class: 'sum-list' }, state.cart.map((l) => h('li', null, h('span', null, `${l.qty} \u00D7 ${l.name}`, h('small', null, ` ${l.label}`)), h('span', null, money(l.price * l.qty))))),
        h('div', { class: 'cart-total' }, h('span', null, 'Estimated total'), h('strong', null, money(cartTotal()))),
        h('p', { class: 'muted small' }, 'We recalculate every price on our server. You will see the confirmed total on your order.'))));
}

// ---------- Orders ----------
export async function ordersView(navigate, page = 1) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to see your orders');
  const data = await get('/api/me/orders', { page, pageSize: 10 });
  return h('div', { class: 'wrap section' }, h('h1', { class: 'page-title', tabindex: -1 }, 'Your orders'),
    data.rows.length ? h('div', { class: 'order-list' }, data.rows.map((o) => h('a', { class: 'card order-row', href: `#/orders/${o.OrderId}` },
      h('div', null, h('strong', null, o.OrderNo), h('div', { class: 'muted' }, `Delivery ${fmtDateTime(o.DeliveryAt)}`)),
      h('div', null, statusBadge(o.CurrentStatus), ' ', statusBadge(o.PaymentStatus)), h('div', { class: 'order-total' }, money(o.Total))))) : empty('You have not placed an order yet.'),
    data.total > data.pageSize ? pager({ ...data, onPage: (p) => navigate(`#/orders?page=${p}`) }) : null);
}
export async function orderView(navigate, id, placed) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to see your order');
  const o = await get(`/api/me/orders/${id}`);
  return h('div', { class: 'wrap section narrow-lg' },
    placed ? h('div', { class: 'alert alert-ok', role: 'status' }, h('strong', null, `Thank you! Order ${o.OrderNo} is received.`), ' We will contact you to confirm the menu, date and price. Your order is not confirmed until we do.') : null,
    h('a', { href: '#/orders' }, '\u2190 All orders'),
    h('h1', { class: 'page-title', tabindex: -1 }, `Order ${o.OrderNo}`),
    h('div', { class: 'card' }, h('dl', { class: 'dl' },
      h('dt', null, 'Status'), h('dd', null, statusBadge(o.CurrentStatus)), h('dt', null, 'Delivery'), h('dd', null, fmtDateTime(o.DeliveryAt)), h('dt', null, 'Address'), h('dd', null, o.DeliveryAddress),
      h('dt', null, 'Payment'), h('dd', null, `${o.PaymentMethod} \u00B7 `, statusBadge(o.PaymentStatus)), o.SpecialInstructions ? [h('dt', null, 'Instructions'), h('dd', null, o.SpecialInstructions)] : null)),
    h('div', { class: 'card' }, h('h2', null, 'Items'), h('ul', { class: 'sum-list' }, o.items.map((i) => h('li', null, h('span', null, `${i.Quantity} \u00D7 ${i.ProductName}`, h('small', null, ` ${i.VariantLabel}`), i.Customization ? h('div', { class: 'cart-note' }, `Note: ${i.Customization}`) : null), h('span', null, money(i.LineTotal))))),
      h('div', { class: 'cart-total' }, h('span', null, 'Total'), h('strong', null, money(o.Total))), h('div', { class: 'cart-total' }, h('span', null, 'Paid'), h('span', null, money(o.AmountPaid))), h('div', { class: 'cart-total' }, h('span', null, 'Balance'), h('strong', null, money(o.Balance)))),
    h('div', { class: 'card' }, h('h2', null, 'Progress'), h('ol', { class: 'timeline' }, o.events.map((e) => h('li', null, statusBadge(e.Status), h('span', { class: 'muted' }, ` ${fmtDateTime(e.CreatedAt)}`), e.Note ? h('div', { class: 'small' }, e.Note) : null)))));
}

// ---------- Account ----------
export async function accountView(navigate) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to manage your account');
  const p = await get('/api/me/profile');
  const fields = [{ name: 'Name', type: 'string', max: 80 }, { name: 'Phone', type: 'string', max: 20 }, { name: 'Company', type: 'string', max: 120, nullable: true }, { name: 'DeliveryAddress', type: 'string', max: 500, nullable: true }];
  const f = buildForm(fields, { values: p, partial: true, labels: { DeliveryAddress: 'Default delivery address', Name: 'Full name', Phone: 'Mobile number' } });
  const pwFields = [{ name: 'currentPassword', type: 'string', required: true, max: 128 }, { name: 'newPassword', type: 'string', required: true, max: 128 }];
  const pf = buildForm(pwFields, { labels: { currentPassword: 'Current password', newPassword: 'New password' }, hints: { newPassword: 'At least 12 characters.' } });
  pf.inputs.currentPassword.el.type = 'password'; pf.inputs.newPassword.el.type = 'password'; pf.inputs.newPassword.el.autocomplete = 'new-password';
  return h('div', { class: 'wrap section narrow-lg' }, h('h1', { class: 'page-title', tabindex: -1 }, 'Your account'),
    h('div', { class: 'card' }, h('h2', null, 'Login ID'), h('p', { class: 'login-id' }, p.loginId), h('p', { class: 'muted small' }, 'System-generated and fixed. It is not a verified email mailbox and cannot be changed here.')),
    h('form', { class: 'card', onSubmit: async (e) => { e.preventDefault(); f.showErrors({}); try { const body = f.read(); if (!Object.keys(body).length) { toast('Nothing to save.'); return; } await patch('/api/me/profile', body); toast('Profile saved'); } catch (ex) { if (ex.details) f.showErrors(ex.details); toastError(ex); } } },
      h('h2', null, 'Profile'), f.el, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Save profile')),
    h('form', { class: 'card', onSubmit: async (e) => { e.preventDefault(); pf.showErrors({}); try { const me = await post('/api/auth/change-password', pf.read()); setMe(me); toast('Password changed. Other devices were signed out.'); e.target.reset(); } catch (ex) { if (ex.details) pf.showErrors(ex.details); toastError(ex); } } },
      h('h2', null, 'Change password'), pf.el, h('button', { class: 'btn btn-primary', type: 'submit' }, 'Change password')));
}
