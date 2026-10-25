import { get, put, setCsrf, isReadOnly } from '../core/api.js';
import { debounce } from '../core/dom.js';
import { defaultSite } from './content/defaultSite.js';

export const state = { me: null, menu: null, site: null, doc: null, revisionId: null, cart: [], variantIndex: new Map() };
const KEY = 'fts_cart_v1'; // stores only variant ids, quantities and notes; prices always come from the server

export async function loadMenu() {
  const data = await get('/api/public/menu');
  state.menu = data.categories; state.site = data.site; state.variantIndex.clear();
  for (const c of data.categories) for (const p of c.products) for (const v of p.variants) state.variantIndex.set(v.id, { category: c, product: p, variant: v });
  hydrateCart();
}
/**
 * The published site document (header, footer, pages, wording, theme, checkout methods).
 * If it cannot be fetched the site still opens with the built-in default document, so a content
 * problem never stops people from ordering.
 */
export async function loadSite() {
  try {
    const data = await get('/api/public/site');
    state.doc = data.document; state.revisionId = data.revisionId;
  } catch (e) {
    console.warn('The published site could not be loaded; showing the default site.', e);
    state.doc = defaultSite(); state.revisionId = null;
  }
  return state.doc;
}
export async function loadMe() {
  try { const me = await get('/api/auth/session'); if (me.anonymous) { state.me = null; setCsrf(null); } else { setCsrf(me.csrfToken); state.me = me; } } catch { state.me = null; setCsrf(null); }
  return state.me;
}
export function setMe(me) { state.me = me; setCsrf(me ? me.csrfToken : null); }

// ---- Cart ----
function hydrateCart() {
  let saved = [];
  try { saved = JSON.parse(localStorage.getItem(KEY) || '[]'); } catch { saved = []; }
  state.cart = saved.map((s) => buildLine(s.variantId, s.qty, s.note)).filter(Boolean);
}
function buildLine(variantId, qty, note) {
  const hit = state.variantIndex.get(Number(variantId));
  if (!hit) return null;
  const { product, variant, category } = hit;
  return { variantId: variant.id, productId: product.id, name: product.name, label: variant.label, pax: variant.pax, price: variant.price, qty: Math.max(1, Math.min(1000, Number(qty) || 1)), min: product.minQuantity, note: note || '', kind: category.kind, imageUrl: product.imageUrl };
}
const persist = () => { if (isReadOnly()) return; try { localStorage.setItem(KEY, JSON.stringify(state.cart.map((l) => ({ variantId: l.variantId, qty: l.qty, note: l.note })))); } catch { /* storage unavailable */ } };
const syncServer = debounce(async () => {
  if (state.me?.role !== 'customer') return;
  try { await put('/api/me/cart', { items: state.cart.map((l) => ({ variantId: l.variantId, quantity: l.qty, customization: l.note || null })) }); } catch { /* local cart remains the source of truth */ }
}, 800);
const changed = () => { persist(); syncServer(); document.dispatchEvent(new CustomEvent('cart:changed')); };

/** The editor preview is read-only (api.setReadOnly): no cart line is ever added there. */
export function addToCart(product, variant, qty, note) {
  if (isReadOnly()) return;
  const existing = state.cart.find((l) => l.variantId === variant.id && l.note === (note || ''));
  if (existing) existing.qty = Math.min(1000, existing.qty + qty); else state.cart.push(buildLine(variant.id, qty, note));
  changed();
}
export function setQty(i, qty) { state.cart[i].qty = Math.max(1, Math.min(1000, qty)); changed(); }
export function removeLine(i) { state.cart.splice(i, 1); changed(); }
export function clearCart() { state.cart = []; changed(); }
export const cartCount = () => state.cart.reduce((a, l) => a + l.qty, 0);
export const cartTotal = () => Math.round(state.cart.reduce((a, l) => a + Math.round(l.price * 100) * l.qty, 0)) / 100;
export function cartProblems() {
  const per = new Map();
  for (const l of state.cart) { const e = per.get(l.productId) || { name: l.name, min: l.min, qty: 0 }; e.qty += l.qty; per.set(l.productId, e); }
  return [...per.values()].filter((e) => e.qty < e.min).map((e) => `${e.name} needs at least ${e.min} (you have ${e.qty}).`);
}
/** After sign-in as a customer: merge the saved server cart with this device's cart. */
export async function mergeServerCart() {
  if (state.me?.role !== 'customer') return;
  try {
    const { items } = await get('/api/me/cart');
    for (const it of items) if (!state.cart.some((l) => l.variantId === it.VariantId)) { const line = buildLine(it.VariantId, it.Quantity, it.Customization); if (line) state.cart.push(line); }
    changed();
  } catch { /* ignore */ }
}
