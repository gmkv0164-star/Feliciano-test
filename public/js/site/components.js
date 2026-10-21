import { h, peso0 as money, mount } from '../core/dom.js';
import { state, addToCart, setQty, removeLine, cartTotal, cartProblems } from './state.js';
import { openDialog, toast, stepper, badge } from '../core/ui.js';

const fromPrice = (p) => Math.min(...p.variants.map((v) => v.price));

/**
 * What the menu may say about a variant's stock.
 *
 * maxUnits is how many whole packs or trays current stock can still produce, or null when the
 * product has no recipe yet, in which case the menu stays silent rather than guessing. The
 * server works this out with the same maths the kitchen deduction uses, so a dish shown as
 * available is one the kitchen can actually start.
 */
function stockState(product, variant) {
  const units = variant.maxUnits;
  if (units === null || units === undefined) return { known: false, canOrder: true };
  const min = product.minQuantity || 1;
  if (units <= 0) return { known: true, canOrder: false, label: 'Sold out', tone: 'red' };
  if (units < min) return { known: true, canOrder: false, label: `Only ${units} left — minimum order is ${min}`, tone: 'red' };
  if (units < min * 2) return { known: true, canOrder: true, label: `Only ${units} left`, tone: 'amber' };
  return { known: true, canOrder: true };
}

export function productCard(product, category) {
  let idx = 0; let qty = product.minQuantity; let note = '';
  const multi = product.variants.length > 1;
  const priceEl = h('div', { class: 'price' });
  const paxEl = h('div', { class: 'price-sub' });
  const stockEl = h('div', { class: 'min-note', role: 'status' });
  const addBtn = h('button', { type: 'button', class: 'btn btn-primary' }, 'Add to cart');
  const pillEls = [];
  const refresh = () => {
    const v = product.variants[idx];
    mount(priceEl, money(v.price));
    mount(paxEl, category.kind === 'tray' ? `${v.label} \u00B7 about ${money(v.price / v.pax)} per pax` : v.label);
    pillEls.forEach((b, i) => b.setAttribute('aria-checked', String(i === idx)));
    const stock = stockState(product, v);
    mount(stockEl, stock.label ? badge(stock.label, stock.tone) : null);
    addBtn.disabled = !stock.canOrder;
    addBtn.textContent = stock.canOrder ? 'Add to cart' : 'Unavailable';
  };
  const pills = multi ? h('div', { class: 'pills', role: 'radiogroup', 'aria-label': `${product.name} size` }, product.variants.map((v, i) => {
    const out = v.maxUnits === 0;
    const b = h('button', { type: 'button', role: 'radio', class: 'pill', onClick: () => { idx = i; refresh(); } },
      h('span', { class: 'pill-pax' }, v.label), h('span', { class: 'pill-price' }, out ? 'Sold out' : money(v.price)));
    pillEls.push(b); return b;
  })) : null;
  const noteInput = category.kind === 'meal' ? h('div', { class: 'field field-compact' }, h('label', { for: `n${product.id}` }, 'Your choices (viand, pasta, dessert\u2026)'), h('input', { id: `n${product.id}`, type: 'text', maxlength: 500, placeholder: 'Optional', onInput: (e) => { note = e.target.value.trim(); } })) : null;
  const card = h('article', { class: `card product kind-${category.kind}`, 'aria-labelledby': `p${product.id}` },
    product.imageUrl ? h('img', { class: 'product-img', src: product.imageUrl, alt: product.name, loading: 'lazy', width: 520, height: 340 }) : h('div', { class: 'product-ph', 'aria-hidden': 'true' }, h('img', { src: '/assets/logo.jpg', alt: '', width: 56, height: 56 })),
    h('div', { class: 'product-body' },
      h('h3', { id: `p${product.id}` }, product.name),
      product.available === false ? h('p', null, badge('Sold out', 'red')) : null,
      product.description ? h('p', { class: 'product-desc' }, product.description) : null,
      product.minQuantity > 1 ? h('p', { class: 'min-note' }, `Minimum of ${product.minQuantity} ${category.kind === 'meal' ? 'packs' : 'orders'}`) : null,
      pills, noteInput,
      h('div', { class: 'product-buy' },
        h('div', null, priceEl, paxEl, stockEl),
        stepper({ value: qty, min: 1, label: `${product.name} quantity`, onChange: (n) => { qty = n; } }),
        addBtn)));
  addBtn.addEventListener('click', () => {
    const v = product.variants[idx];
    const stock = stockState(product, v);
    if (!stock.canOrder) { toast(`${product.name} (${v.label}) is not available right now.`, 'error'); return; }
    if (qty < product.minQuantity) { toast(`${product.name} needs a minimum of ${product.minQuantity}.`, 'error'); return; }
    if (stock.known && qty > v.maxUnits) { toast(`Only ${v.maxUnits} of ${product.name} (${v.label}) can be prepared right now.`, 'error'); return; }
    addToCart(product, v, qty, note); toast(`Added ${qty} \u00D7 ${product.name}${multi ? ` (${v.label})` : ''}`);
  });
  refresh();
  return card;
}

export { fromPrice };

/** Cart drawer (native <dialog> => focus trap and Esc support). */
export function openCart(navigate) {
  const body = h('div', { class: 'cart-body' });
  let drawer;
  const render = () => {
    if (!state.cart.length) { mount(body, h('div', { class: 'empty' }, 'Your cart is empty.', h('br'), h('a', { class: 'btn btn-primary', href: '#/menu', onClick: () => drawer.close() }, 'Browse the menu'))); return; }
    const problems = cartProblems();
    mount(body,
      h('ul', { class: 'cart-list' }, state.cart.map((l, i) => h('li', { class: 'cart-line' },
        h('div', { class: 'cart-line-main' }, h('strong', null, l.name), h('div', { class: 'muted' }, l.label), l.note ? h('div', { class: 'cart-note' }, `Note: ${l.note}`) : null),
        stepper({ value: l.qty, min: 1, label: `${l.name} quantity`, onChange: (n) => { setQty(i, n); render(); } }),
        h('div', { class: 'cart-line-price' }, money(l.price * l.qty)),
        h('button', { type: 'button', class: 'link-btn', onClick: () => { removeLine(i); render(); } }, 'Remove')))),
      problems.length ? h('div', { class: 'alert alert-warn', role: 'alert' }, problems.map((p) => h('div', null, p))) : null,
      h('div', { class: 'cart-total' }, h('span', null, 'Estimated total'), h('strong', null, money(cartTotal()))),
      h('p', { class: 'muted small' }, 'Final prices and totals are calculated by our system when you place the order. Free plates and utensils come with trays.'),
      h('div', { class: 'cart-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost', onClick: () => drawer.close() }, 'Keep browsing'),
        h('button', { type: 'button', class: 'btn btn-primary', disabled: problems.length > 0, onClick: () => { drawer.close(); navigate('#/checkout'); } }, 'Checkout')));
  };
  drawer = openDialog({ title: 'Your cart', body, wide: false });
  drawer.el.classList.add('drawer');
  render();
}
