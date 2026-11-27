import { h, mount, num, todayKey, fmtDateTime, fmtDate } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { dataTable, badge, statusBadge, empty, spinner, errorBox } from '../../core/ui.js';
import { kpi, section, tabs, row2 } from '../common.js';

const reqCols = [
  { key: 'Name', label: 'Ingredient' }, { key: 'Category', label: 'Group' },
  { label: 'Needed', num: true, render: (r) => `${num(r.required)} ${r.Unit}` }, { label: 'On hand', num: true, render: (r) => `${num(r.onHand)} ${r.Unit}` },
  { label: 'Status', render: (r) => (r.shortage > 0 ? badge(r.onHand <= 0 ? 'Out of stock' : `Short ${num(r.shortage)} ${r.Unit}`, 'red') : badge('OK', 'green')) },
  // Expired stock is still in the building but cannot be drawn, so it is shown apart, never counted as on hand.
  { label: 'Expired', num: true, render: (r) => (r.expired > 0 ? badge(`${num(r.expired)} ${r.Unit} expired`, 'amber') : h('span', { class: 'muted' }, '\u2014')) },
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
  o.atRisk && o.atRisk.length
    ? h('div', { class: 'alert alert-error', role: 'alert' }, h('strong', null, 'Not enough stock: '), `${o.atRisk.join(', ')} cannot be fully cooked with usable stock. Restock or talk to the customer before preparing.`)
    : null,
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

/** One line at the top of the sheet when any dish for the day cannot be cooked from usable stock. */
const stockBanner = (a) => {
  if (!a || (!a.outOfStock.length && !a.short.length)) return null;
  return h('div', { class: 'alert alert-error', role: 'alert' },
    a.outOfStock.length ? h('div', null, h('strong', null, 'Out of stock: '), a.outOfStock.join(', ')) : null,
    a.short.length ? h('div', null, h('strong', null, 'Running short: '), a.short.join(', ')) : null,
    a.dishesAtRisk.length ? h('div', null, h('strong', null, 'Dishes affected: '), a.dishesAtRisk.join(', ')) : null);
};

/**
 * "Coming up": every delivery day in the look-ahead, so the kitchen sees orders before the day
 * arrives. Stock runs forward from today, so a shortage shown on Thursday already accounts for
 * Monday to Wednesday drawing first. Picking a day opens its full sheet below.
 */
function outlookPanel(data, onPick) {
  const cell = (d) => {
    if (d.shortages.length) return badge(`Short: ${d.shortages.map((x) => x.Name).join(', ')}`, 'red');
    if (d.ifPendingConfirmed.length) return badge(`Short if pending confirmed: ${d.ifPendingConfirmed.map((x) => x.Name).join(', ')}`, 'amber');
    return d.orders || d.pendingOrders ? badge('OK', 'green') : h('span', { class: 'muted' }, '\u2014');
  };
  const busy = data.outlook.filter((d) => d.orders || d.pendingOrders);
  return section(`Coming up \u00B7 next ${data.days} days`,
    h('p', { class: 'muted small' }, 'Every order due from today, including ones still awaiting confirmation (counted apart). Stock is checked day by day in order, using only usable (unexpired) stock.'),
    busy.length ? dataTable({
      caption: 'Orders due in the coming days',
      columns: [
        { label: 'Day', render: (d) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => onPick(d.date) }, fmtDate(`${d.date}T04:00:00Z`)) },
        { label: 'Orders', num: true, render: (d) => d.orders },
        { label: 'Awaiting confirmation', num: true, render: (d) => (d.pendingOrders ? badge(String(d.pendingOrders), 'gray') : '0') },
        { label: 'Trays', num: true, render: (d) => d.trays },
        { label: 'Meal packs', num: true, render: (d) => d.mealPacks },
        { label: 'Servings', num: true, render: (d) => num(d.servings) },
        { label: 'Stock', render: cell },
      ],
      rows: busy,
    }) : empty(`No orders due in the next ${data.days} days.`));
}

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
          stockBanner(p.stockAlerts),
          p.productsWithoutRecipe.length ? h('div', { class: 'alert alert-warn' }, `No recipe yet for: ${p.productsWithoutRecipe.join(', ')}. Ingredient quantities for these are not included.`) : null,
          tabs([
            { label: 'Cooking list', render: () => p.cookingList.length ? dataTable({ columns: [{ key: 'ProductName', label: 'Dish' }, { label: 'Servings', num: true, render: (c) => c.totalServings }, { label: 'Stock', render: (c) => (c.blockedBy && c.blockedBy.length ? badge(`Short: ${c.blockedBy.join(', ')}`, 'red') : badge('OK', 'green')) }, { label: 'Breakdown', render: (c) => c.lines.map((l) => h('div', null, `${l.Quantity} \u00D7 ${l.VariantLabel}`, h('span', { class: 'muted' }, ` \u00B7 ${l.OrderNo}`), l.Customization ? h('span', { class: 'cart-note' }, ` \u2014 ${l.Customization}`) : null)) }], rows: p.cookingList }) : empty('Nothing to cook for this date.') },
            { label: `Per order (${p.packingList.length})`, render: () => (p.packingList.length
              ? tabs(p.packingList.map((o) => ({ label: o.atRisk && o.atRisk.length ? `\u26A0 ${o.OrderNo}` : o.OrderNo, render: () => orderPanel(o, statuses) })))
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
    const ahead = h('div');
    const pick = (key) => { date.value = key; load(); date.focus(); };
    async function loadAhead() {
      mount(ahead, spinner());
      try { mount(ahead, outlookPanel(await get('/api/m/production/upcoming', { days: 7 }), pick)); } catch (e) { mount(ahead, errorBox(e)); }
    }
    date.addEventListener('change', load); load(); loadAhead();
    return h('div', { class: 'stack' }, ahead, h('div', { class: 'toolbar' }, h('label', { class: 'tb-label' }, 'Delivery date', date), h('span', { class: 'spacer' }), h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => window.print() }, 'Print')),
      h('p', { class: 'muted small' }, 'Combines every confirmed, preparing and packed order for the day into one sheet. Shortages are checked against Confirmed orders only, because stock for orders already being prepared has been deducted.'), host);
  },
};
