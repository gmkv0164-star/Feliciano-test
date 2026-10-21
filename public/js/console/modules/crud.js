import { h, mount, money, num } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { badge, confirmDialog, toast, toastError, openDialog, dataTable, empty } from '../../core/ui.js';
import { listView, formDialog, remoteLookup, row2, section } from '../common.js';

const yes = (v) => (v ? badge('Yes', 'green') : badge('No', 'gray'));
const active = { label: 'Active', render: (r) => yes(r.IsActive) };

/** Generic module for resources defined by the server (fields and permissions come from /api/m/meta). */
export function crudModule({ id, title, key, pk, columns, lookups = {}, labels = {}, hints = {}, search = 'Search', skipCreate = [], onRow, extraActions, sort, itemName }) {
  return {
    id, title, requires: [key, 'view'], resource: key,
    async render(ctx) {
      const def = ctx.forms[key]; const perm = def.perm; const { can } = ctx;
      // Lookups search the server as the person types rather than preloading rows, so these
      // forms keep working past the hundredth supplier or ingredient. `rowLabel` supplies the
      // label already on the row being edited, which saves a round trip and keeps the box filled.
      const loadLookups = (row) => Object.fromEntries(Object.entries(lookups).map(([f, spec]) => [f,
        remoteLookup({ endpoint: spec.endpoint, label: spec.label, value: spec.value, query: spec.q, initialLabel: row && spec.rowLabel ? spec.rowLabel(row) : undefined })]));
      const l = listView({
        load: (q) => get(`/api/m/${key}`, q), searchPlaceholder: search, pageSize: 20, initialSort: sort, caption: title, onRow: onRow ? (r) => onRow(r, ctx, () => l.reload()) : null,
        columns: [...columns(ctx), ...(can(perm, 'update') || can(perm, 'delete') ? [{ label: '', render: (r) => h('div', { class: 'row-actions' },
          can(perm, 'update') ? h('button', { class: 'link-btn', type: 'button', onClick: (e) => { e.stopPropagation(); edit(r); } }, 'Edit') : null,
          can(perm, 'delete') ? h('button', { class: 'link-btn danger', type: 'button', onClick: (e) => { e.stopPropagation(); remove(r); } }, 'Delete') : null) }] : [])],
        extras: can(perm, 'create') ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: add }, `Add ${itemName || title.toLowerCase().replace(/s$/, '')}`)] : [],
      });
      const pkOf = (r) => r[pk];
      async function add() {
        const lk = loadLookups(null);
        formDialog({ title: `Add ${itemName || title.toLowerCase().replace(/s$/, '')}`, fields: def.fields, lookups: lk, labels, hints, skip: skipCreate, onSubmit: async (v) => { await post(`/api/m/${key}`, v); toast('Saved'); l.reload(); } });
      }
      async function edit(r) {
        const lk = loadLookups(r);
        formDialog({ title: `Edit ${itemName || title.toLowerCase().replace(/s$/, '')}`, fields: def.fields.filter((f) => !f.createOnly), lookups: lk, labels, hints, partial: true, values: r, onSubmit: async (v) => { await patch(`/api/m/${key}/${pkOf(r)}`, v); toast('Saved'); l.reload(); } });
      }
      async function remove(r) {
        if (!(await confirmDialog({ title: 'Delete this record?', message: 'This permanently deletes it and is recorded in the audit log. Records that are in use cannot be deleted.', confirmLabel: 'Delete', danger: true }))) return;
        try { await del(`/api/m/${key}/${pkOf(r)}`); toast('Deleted'); l.reload(); } catch (e) { toastError(e); }
      }
      return l.el;
    },
  };
}
export { yes, active };

export const categories = crudModule({ id: 'categories', title: 'Categories', key: 'categories', pk: 'CategoryId', itemName: 'category', search: 'Search categories', hints: { Kind: 'tray = party trays, meal = packed meals, addon = extras. Drives reports and production lists.' },
  columns: () => [{ key: 'Name', label: 'Name', sortKey: 'Name' }, { key: 'Kind', label: 'Kind' }, { key: 'SortOrder', label: 'Order', num: true, sortKey: 'SortOrder' }, active] });
export const ingredients = crudModule({ id: 'ingredients', title: 'Ingredients', key: 'ingredients', pk: 'IngredientId', itemName: 'ingredient',
  labels: { IsDurable: 'Durable item (reused, never consumed)' },
  hints: { UnitCost: 'Cost per base unit (per gram, millilitre or piece).', ParLevel: 'Minimum stock before it is flagged and suggested for purchase.',
    IsDurable: 'Chafing dishes, urns, tongs. Durable items are stocked and purchased, but cannot be added to a recipe and are never deducted when an order starts preparing.' },
  columns: () => [{ key: 'Name', label: 'Name', sortKey: 'Name' }, { key: 'Category', label: 'Group', sortKey: 'Category' }, { label: 'Unit', render: (r) => r.BaseUnit }, { label: 'Unit cost', num: true, render: (r) => money(r.UnitCost) }, { label: 'Par level', num: true, render: (r) => r.ParLevel },
    { label: 'Type', render: (r) => (r.IsDurable ? badge('Durable', 'blue') : badge('Consumable', 'gray')) }, active] });
export const suppliers = crudModule({ id: 'suppliers', title: 'Suppliers', key: 'suppliers', pk: 'SupplierId', itemName: 'supplier', search: 'Search suppliers',
  columns: () => [{ key: 'Name', label: 'Supplier', sortKey: 'Name' }, { key: 'ContactPerson', label: 'Contact' }, { key: 'Phone', label: 'Phone' }, { key: 'Email', label: 'Email' }, active] });
export const supplierItems = crudModule({ id: 'supplier-items', title: 'Supplier items', key: 'supplierIngredients', pk: 'SupplierIngredientId', itemName: 'supplier item', search: 'Search supplier or ingredient',
  lookups: {
    SupplierId: { endpoint: '/api/m/suppliers', label: (r) => r.Name, value: (r) => r.SupplierId, rowLabel: (r) => r.SupplierName },
    IngredientId: { endpoint: '/api/m/ingredients', label: (r) => `${r.Name} (${r.BaseUnit})`, value: (r) => r.IngredientId, rowLabel: (r) => (r.IngredientName ? `${r.IngredientName} (${r.BaseUnit})` : undefined) },
  },
  labels: { SupplierId: 'Supplier', IngredientId: 'Ingredient', UnitPrice: 'Supplier price (per base unit)', IsPreferred: 'Preferred supplier for purchase suggestions' }, hints: { IsPreferred: 'If several are preferred for one ingredient, the most recently added one is used.' },
  columns: () => [{ key: 'SupplierName', label: 'Supplier', sortKey: 'Supplier' }, { key: 'IngredientName', label: 'Ingredient', sortKey: 'Ingredient' }, { label: 'Price', num: true, render: (r) => `${money(r.UnitPrice)} / ${r.BaseUnit}` }, { label: 'Preferred', render: (r) => yes(r.IsPreferred) }],
  // Clicking a row opens the requote: a new price, what it does to every margin that depends on
  // it, and only then the option to apply.
  onRow: (r, ctx, reload) => requote(r, ctx, reload) });

/**
 * Requoting one supplier item.
 *
 * Two steps on purpose. A price change ripples to the ingredient's cost, to every recipe that
 * uses it and to every variant's margin, so the margins are shown before anything is written.
 * Only the preferred supplier's price sets the ingredient's cost; any other is recorded and
 * changes no costing, which the preview says plainly.
 */
function requote(item, ctx, reload) {
  const price = h('input', { type: 'number', step: 'any', min: '0', inputmode: 'decimal', id: 'rq-price', value: Number(item.UnitPrice) });
  const out = h('div', { class: 'stack-sm' });
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const canApply = ctx.can('ingredients', 'update');
  let previewed = null;

  async function preview() {
    const v = Number(price.value);
    if (!Number.isFinite(v) || v < 0) { mount(out, h('p', { class: 'muted' }, 'Enter a price.')); return; }
    mount(out, h('p', { class: 'muted small' }, 'Working it out\u2026'));
    try {
      const d = await post('/api/m/supplier-items/impact', { changes: [{ supplierIngredientId: item.SupplierIngredientId, unitPrice: v }] });
      previewed = v;
      const row = d.items[0];
      mount(out,
        h('p', { class: 'hint' }, `${money(row.priceBefore)} \u2192 ${money(row.priceAfter)} per ${row.quotedIn}`
          + (row.baseQtyPerUnit !== 1 ? `  \u00B7  \u00F7 ${num(row.baseQtyPerUnit)} = ${money(row.perBaseAfter)} per ${row.BaseUnit}` : '')
          + (row.percentChange === null ? '' : `  \u00B7  ${row.percentChange > 0 ? '+' : ''}${row.percentChange}%`)),
        d.variants.length ? dataTable({
          caption: 'Every product that uses it',
          rows: d.variants,
          columns: [
            { label: 'Product', render: (x) => `${x.ProductName} \u00B7 ${x.Label}` },
            { label: 'Price', num: true, render: (x) => money(x.Price) },
            { label: 'Cost now', num: true, render: (x) => money(x.costBefore) },
            { label: 'Cost after', num: true, render: (x) => money(x.costAfter) },
            { label: 'Margin now', num: true, render: (x) => (x.marginBefore === null ? '' : `${x.marginBefore}%`) },
            { label: 'Margin after', num: true, render: (x) => (x.marginAfter === null ? '' : badge(`${x.marginAfter}%`, x.belowFloor ? 'red' : (x.marginAfter < x.marginBefore ? 'amber' : 'green'))) },
          ],
        }) : h('p', { class: 'muted' }, 'No product costing changes.'),
        d.warnings.length ? h('div', { class: 'alert alert-warn', role: 'alert' }, h('ul', null, d.warnings.map((w) => h('li', null, w.message)))) : null,
        h('p', { class: 'muted small' }, d.note));
    } catch (e) { previewed = null; mount(out, h('div', { class: 'alert alert-error', role: 'alert' }, e.message)); }
  }
  price.addEventListener('change', preview);
  preview();

  openDialog({
    title: `Requote \u00B7 ${item.IngredientName} from ${item.SupplierName}`, wide: true,
    body: [err,
      h('div', { class: 'field' }, h('label', { for: 'rq-price' }, `New price${item.BaseUnit ? '' : ''}`), price,
        h('div', { class: 'hint' }, item.IsPreferred ? 'This is the preferred supplier, so applying also updates what the ingredient costs.' : 'This is not the preferred supplier, so applying records the price without changing any costing.')),
      out],
    actions: [
      { label: 'Close' },
      ...(canApply ? [{ label: 'Apply', kind: 'btn-primary', onClick: async () => {
        err.hidden = true;
        const v = Number(price.value);
        if (!Number.isFinite(v) || v < 0) { err.textContent = 'Enter a price.'; err.hidden = false; return false; }
        if (previewed !== v) { err.textContent = 'The price changed since the preview. Check the margins above, then apply.'; err.hidden = false; await preview(); return false; }
        try {
          const r = await post('/api/m/supplier-items/apply', { changes: [{ supplierIngredientId: item.SupplierIngredientId, unitPrice: v }] });
          toast(r.standardCostsUpdated ? 'Price and ingredient cost updated' : 'Price recorded');
          reload();
          return true;
        } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
      } }] : []),
    ],
  });
}
export const expenses = crudModule({ id: 'expenses', title: 'Expenses', key: 'expenses', pk: 'ExpenseId', itemName: 'expense', search: 'Search notes', sort: { key: 'Date', dir: 'desc' }, hints: { Category: 'Used for the net profit estimate. If recipes already allocate labor or gas per serving, log only costs not allocated there (e.g. rent, salaried labor).' },
  columns: () => [{ label: 'Date', sortKey: 'Date', render: (r) => String(r.ExpenseDate).slice(0, 10) }, { key: 'Category', label: 'Category' }, { label: 'Amount', num: true, sortKey: 'Amount', render: (r) => money(r.Amount) }, { key: 'Note', label: 'Note' }] });

export const customers = crudModule({ id: 'customers', title: 'Customers', key: 'customers', pk: 'CustomerId', itemName: 'customer', search: 'Search name, company, phone',
  columns: () => [{ key: 'Name', label: 'Name', sortKey: 'Name' }, { key: 'Company', label: 'Company' }, { key: 'Phone', label: 'Phone' }, { label: 'Corporate', render: (r) => yes(r.IsCorporate) }, { label: 'Has account', render: (r) => yes(r.AccountId) }],
  onRow: async (r) => {
    try {
      const p = await get(`/api/m/customers/${r.CustomerId}/profile`);
      openDialog({ title: p.Name, wide: true, body: [
        row2([['Company', p.Company], ['Phone', p.Phone], ['Address', p.DeliveryAddress], ['Notes', p.Notes], ['Recurring orders', p.RecurringOrderDetails]]),
        section('Order history summary', row2([['Orders', p.stats.Orders], ['Average order value', money(p.stats.AverageOrderValue)], ['Lifetime value', money(p.stats.LifetimeValue)], ['Last order', p.stats.LastOrderDate ? new Date(p.stats.LastOrderDate).toLocaleDateString('en-PH') : null]])),
        section('Frequently ordered', p.favorites.length ? dataTable({ columns: [{ key: 'ProductName', label: 'Product' }, { label: 'Units', num: true, render: (f) => f.TotalQuantity }, { label: 'Orders', num: true, render: (f) => f.Orders }], rows: p.favorites }) : empty('No orders yet.')),
        section('Recent orders', p.recentOrders.length ? dataTable({ columns: [{ key: 'OrderNo', label: 'Order' }, { label: 'Delivery', render: (o) => new Date(o.DeliveryAt).toLocaleString('en-PH') }, { key: 'CurrentStatus', label: 'Status' }, { label: 'Total', num: true, render: (o) => money(o.Total) }], rows: p.recentOrders }) : empty('No orders yet.'))] });
    } catch (e) { toastError(e); }
  } });
