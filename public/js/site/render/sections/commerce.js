// Commerce sections: pricing (display only, never feeds order pricing) and menuHighlight, which
// draws live menu data (`env.menu`, the categories of /api/public/menu) exactly as the hand-written home page did.

import { h, peso0 as money } from '../../../core/dom.js';
import { productCard, fromPrice } from '../../components.js';
import { tx, has, items, ed, buttonEl, boxed, titleEl } from '../parts.js';

function pricing(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'pricing', [
    titleEl(ctx, s.heading),
    h('div', { class: 'grid grid-3' }, items(ctx.section).map((it, i) => h('div', { class: 'card price-card' },
      h('h3', ed(ctx, `items.${i}.name`), tx(ctx.env, it.name)),
      h('p', { class: 'price-text', ...ed(ctx, `items.${i}.price`) }, tx(ctx.env, it.price)),
      Array.isArray(it.features) && it.features.length
        ? h('ul', { class: 'price-features' }, it.features.map((f, j) => (has(f) ? h('li', ed(ctx, `items.${i}.features.${j}`), tx(ctx.env, f)) : null)))
        : null,
      buttonEl(ctx, it.button, `items.${i}.button`)))),
  ]);
}

const count = (s, fallback) => (Number.isInteger(s.count) && s.count > 0 ? s.count : fallback);
const SEE_ALL = { tray: 'See all trays', meal: 'See all meal packs', addon: 'See all add-ons' };

/** Today's "What are you feeding?" cards: one per category that is not an add-on. */
function categoryCards(ctx, s) {
  const menu = Array.isArray(ctx.env.menu) ? ctx.env.menu : [];
  // Every category that is not an add-on, as today: `count` applies only to display 'products'.
  // Categories with no products are left out on purpose, so no card can read "From ₱Infinity".
  const cats = menu.filter((c) => c.kind !== 'addon' && Array.isArray(c.products) && c.products.length);
  return boxed(ctx, null, [
    titleEl(ctx, s.heading),
    h('div', { class: 'grid grid-3' }, cats.map((c) => {
      const min = Math.min(...c.products.map((p) => p.minQuantity));
      const copy = { tray: 'Group trays sized for 10, 20, 30 or 50 people.', meal: min > 1 ? `Individually packed meals. Minimum of ${min} packs.` : 'Individually packed meals.' }[c.kind];
      return h('a', { class: 'card cat-card', href: `#/menu/${c.id}` }, h('h3', null, c.name), h('p', null, copy), h('span', { class: 'cat-from' }, `From ${money(Math.min(...c.products.map(fromPrice)))}`));
    })),
  ]);
}

/** Today's "Crowd-pleasing trays": the first products of one kind of category, with a link to all of them. */
function productCards(ctx, s) {
  const menu = Array.isArray(ctx.env.menu) ? ctx.env.menu : [];
  const kind = s.categoryKind || 'tray';
  const cat = menu.find((c) => c.kind === kind);
  const featured = cat && Array.isArray(cat.products) ? cat.products.slice(0, count(s, 3)) : [];
  if (!featured.length) return null;
  return boxed(ctx, null, [
    h('div', { class: 'section-head' }, titleEl(ctx, s.heading), h('a', { href: `#/menu/${cat.id}` }, SEE_ALL[kind] || 'See all')),
    h('div', { class: 'grid grid-3' }, featured.map((p) => productCard(p, cat))),
  ]);
}

function menuHighlight(ctx) {
  const s = ctx.section.settings || {};
  return s.display === 'products' ? productCards(ctx, s) : categoryCards(ctx, s);
}

export default { pricing, menuHighlight };
