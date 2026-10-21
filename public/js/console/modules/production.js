import { h, mount, num, todayKey, fmtDateTime } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { dataTable, badge, statusBadge, empty, spinner, errorBox } from '../../core/ui.js';
import { kpi, section, tabs, row2 } from '../common.js';

const reqCols = [
  { key: 'Name', label: 'Ingredient' }, { key: 'Category', label: 'Group' },
  { label: 'Needed', num: true, render: (r) => `${num(r.required)} ${r.Unit}` }, { label: 'On hand', num: true, render: (r) => `${num(r.onHand)} ${r.Unit}` },
  { label: 'Status', render: (r) => (r.shortage > 0 ? badge(`Short ${num(r.shortage)} ${r.Unit}`, 'red') : badge('OK', 'green')) },
];
const reqTable = (rows, emptyText) => (rows.length ? dataTable({ columns: reqCols, rows }) : empty(emptyText));

const itemCols = [
  { label: 'Qty', num: true, render: (i) => i.Quantity },
  { key: 'ProductName', label: 'Dish' },
  { key: 'VariantLabel', label: 'Option' },
  { label: 'Servings', num: true, render: (i) => num(i.Pax * i.Quantity) },
  { label: 'Customization', render: (i) => (i.Customization ? h('span', { class: 'cart-note' }, i.Customization) : h('span', { class: 'muted' }, '—')) },
];

/** Fulfillment trail: statuses up to and including the current one are filled in, the rest are pending. */
const statusTrail = (current, statuses) => {
  const at = statuses.indexOf(current);
  return h('p', { class: 'small' }, statuses.map((s, j) => [
    j ? h('span', { class: 'muted' }, ' → ') : null,
    j <= at ? statusBadge(s) : h('span', { class: 'muted' }, s),
  ]));
};

/** One kitchen sheet for a single order: its own status, items, customizations and instructions. */
const orderPanel = (o, statuses) => h('div', { class: 'stack' },
  h('div', { class: 'kpis' },
    kpi('Status', statusBadge(o.CurrentStatus), 'This order only'),
    kpi('Servings', num(o.servings)),
    kpi('Lines', o.items.length)),
  statuses.length ? statusTrail(o.CurrentStatus, statuses) : null,
  row2([['Order number', h('span', { class: 'mono' }, o.OrderNo)], ['Customer', o.CustomerName], ['Deliver by', fmtDateTime(o.DeliveryAt)]]),
  dataTable({ columns: itemCols, rows: o.items, caption: `Items for order ${o.OrderNo}` }),
  o.items.some((i) => i.Customization)
    ? h('div', { class: 'alert alert-warn' }, 'This order has customizations — check the Customization column before packing.')
    : null,
  o.SpecialInstructions
    ? h('div', { class: 'alert alert-info' }, h('strong', null, 'Special instructions: '), o.SpecialInstructions)
    : h('p', { class: 'muted small' }, 'No special instructions for this order.'));

export default {
  id: 'production', title: 'Production', requires: ['production', 'view'],
  async render(ctx) {
    const statuses = ctx?.enums?.orderStatuses || [];
    const date = h('input', { type: 'date', value: todayKey(), 'aria-label': 'Delivery date' });
    const host = h('div');
    async function load() {
      mount(host, spinner());
      try {
        const p = await get('/api/m/production', { date: date.value });
        mount(host,
          h('div', { class: 'kpis' }, kpi('Orders', p.summary.orders), kpi('Party trays', p.summary.trays), kpi('Meal packs', p.summary.mealPacks), kpi('Servings', p.summary.totalServings), kpi('Awaiting confirmation', p.ordersAwaitingConfirmation, 'Not included below')),
          p.productsWithoutRecipe.length ? h('div', { class: 'alert alert-warn' }, `No recipe yet for: ${p.productsWithoutRecipe.join(', ')}. Ingredient quantities for these are not included.`) : null,
          tabs([
            { label: 'Cooking list', render: () => p.cookingList.length ? dataTable({ columns: [{ key: 'ProductName', label: 'Dish' }, { label: 'Servings', num: true, render: (c) => c.totalServings }, { label: 'Breakdown', render: (c) => c.lines.map((l) => h('div', null, `${l.Quantity} \u00D7 ${l.VariantLabel}`, h('span', { class: 'muted' }, ` \u00B7 ${l.OrderNo}`), l.Customization ? h('span', { class: 'cart-note' }, ` \u2014 ${l.Customization}`) : null)) }], rows: p.cookingList }) : empty('Nothing to cook for this date.') },
            { label: `Per order (${p.packingList.length})`, render: () => (p.packingList.length
              ? tabs(p.packingList.map((o) => ({ label: o.OrderNo, render: () => orderPanel(o, statuses) })))
              : empty('No confirmed, preparing or packed orders for this date.')) },
            { label: 'Prep list', render: () => reqTable(p.prepList, 'No meat, poultry, seafood or vegetables required.') },
            { label: 'Rice', render: () => reqTable(p.riceRequirements, 'No rice requirements from recipes.') },
            { label: 'Sauces & sides', render: () => reqTable(p.sauceAndSideRequirements, 'No sauces or sides required.') },
            { label: 'Packaging', render: () => reqTable(p.packagingRequirements, 'No packaging requirements.') },
            { label: 'All ingredients', render: () => reqTable(p.requirements, 'No ingredient requirements.') },
            { label: 'Packing list', render: () => p.packingList.length ? h('div', { class: 'stack' }, p.packingList.map((o) => section(`${o.OrderNo} \u00B7 ${o.CustomerName}`, h('p', { class: 'muted' }, `Deliver ${fmtDateTime(o.DeliveryAt)}`), h('ul', null, o.items.map((i) => h('li', null, `${i.Quantity} \u00D7 ${i.ProductName} (${i.VariantLabel})`, i.Customization ? h('span', { class: 'cart-note' }, ` \u2014 ${i.Customization}`) : null))), o.SpecialInstructions ? h('p', null, h('strong', null, 'Instructions: '), o.SpecialInstructions) : null))) : empty('No orders to pack.') },
            { label: 'Order notes', render: () => p.orderNotes.length ? h('ul', { class: 'notes' }, p.orderNotes.map((n) => h('li', null, h('strong', null, `${n.OrderNo} \u00B7 ${n.CustomerName}`), n.SpecialInstructions ? h('div', null, n.SpecialInstructions) : null, n.customizations.map((c) => h('div', { class: 'cart-note' }, c))))) : empty('No special instructions.') },
          ]));
      } catch (e) { mount(host, errorBox(e)); }
    }
    date.addEventListener('change', load); load();
    return h('div', { class: 'stack' }, h('div', { class: 'toolbar' }, h('label', { class: 'tb-label' }, 'Delivery date', date), h('span', { class: 'spacer' }), h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => window.print() }, 'Print')),
      h('p', { class: 'muted small' }, 'Combines every confirmed, preparing and packed order for the day into one sheet. Shortages are checked against Confirmed orders only, because stock for orders already being prepared has been deducted.'), host);
  },
};
