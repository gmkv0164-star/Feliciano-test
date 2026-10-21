import { h, mount, money, num, fmtDate, todayKey } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { openDialog, confirmDialog, dataTable, badge, statusBadge, toast, toastError, empty } from '../../core/ui.js';
import { listView, selectEl, formDialog, remoteLookup, picker, row2, section, tabs } from '../common.js';

export default {
  id: 'purchasing', title: 'Purchasing', requires: ['purchaseOrders', 'view'],
  async render(ctx) {
    const { can } = ctx;
    const suggestions = async () => {
      const days = h('select', { 'aria-label': 'Look-ahead days' }, [3, 7, 14, 30].map((d) => h('option', { value: d, selected: d === 7 }, `Orders due in the next ${d} days`)));
      const host = h('div');
      const load = async () => {
        mount(host, h('p', { class: 'muted' }, 'Loading\u2026'));
        const s = await get('/api/m/purchasing/suggestions', { days: days.value });
        mount(host, !s.shoppingList.length ? empty('Nothing needs buying: stock covers confirmed orders and par levels.') : h('div', { class: 'stack' }, s.shoppingList.map((g) => section(g.SupplierName,
          dataTable({ columns: [{ key: 'Name', label: 'Ingredient' }, { label: 'Needed', num: true, render: (l) => `${num(l.requiredForOrders)} ${l.Unit}` }, { label: 'On hand', num: true, render: (l) => `${num(l.onHand)} ${l.Unit}` }, { label: 'Par', num: true, render: (l) => `${num(l.parLevel)} ${l.Unit}` }, { label: 'Suggested buy', num: true, render: (l) => h('strong', null, `${num(l.suggestedQuantity)} ${l.Unit}`) }, { label: 'Why', render: (l) => badge(l.reason, l.reason === 'shortage' ? 'red' : 'amber') }, { label: 'Supplier price', num: true, render: (l) => (l.UnitPrice === null ? '' : `${money(l.UnitPrice)} / ${l.Unit}`) }], rows: g.lines }),
          can('purchaseOrders', 'create') && g.SupplierId ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => createPo(ctx, { supplierId: g.SupplierId, lines: g.lines.map((l) => ({ ingredientId: l.IngredientId, quantity: l.suggestedQuantity, unitPrice: l.UnitPrice ?? 0 })) }, () => { toast('Purchase order created'); }) }, 'Create purchase order') : (g.SupplierId ? null : h('p', { class: 'muted small' }, 'Mark a supplier as preferred for these ingredients (Supplier items) to build purchase orders automatically.'))))));
      };
      days.addEventListener('change', () => load().catch(toastError)); await load();
      return h('div', { class: 'stack' }, h('div', { class: 'toolbar' }, days, h('span', { class: 'spacer' }), h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => window.print() }, 'Print shopping list')), host);
    };
    const orders = () => {
      const st = selectEl('status', 'Status', ['Ordered', 'Received']);
      const l = listView({ load: (q) => get('/api/m/purchase-orders', q), filters: [st], searchPlaceholder: 'Search PO number or supplier', onRow: (r) => openPo(ctx, r.PurchaseOrderId, () => l.reload()), caption: 'Purchase orders',
        columns: [{ key: 'PoNumber', label: 'PO' }, { key: 'SupplierName', label: 'Supplier' }, { label: 'Purchase date', render: (r) => fmtDate(r.PurchaseDate) }, { label: 'Lines', num: true, render: (r) => r.LineCount }, { label: 'Total', num: true, render: (r) => money(r.TotalCost) }, { label: 'Status', render: (r) => statusBadge(r.Status) }],
        extras: can('purchaseOrders', 'create') ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => createPo(ctx, null, () => l.reload()) }, 'New purchase order')] : [] });
      return l.el;
    };
    return tabs([{ label: 'Suggested purchasing', render: suggestions }, { label: 'Purchase orders & history', render: orders }]);
  },
};

async function createPo(ctx, prefill, done) {
  // Suppliers and ingredients are searched on the server as the person types, so neither list
  // is cut off at a hundred rows.
  const sup = remoteLookup({ endpoint: '/api/m/suppliers', label: (s) => s.Name, value: (s) => s.SupplierId });
  const lines = prefill ? prefill.lines.map((l) => ({ ...l })) : [{ ingredientId: null, quantity: '', unitPrice: '' }];
  const host = h('div', { class: 'lines' });
  const ingredientPicker = (l) => picker({ endpoint: '/api/m/ingredients', label: (g) => `${g.Name} (${g.BaseUnit})`, value: (g) => g.IngredientId,
    ariaLabel: 'Ingredient', placeholder: 'Search ingredients…', initialValue: l.ingredientId, onChange: (v) => { l.ingredientId = v; } }).el;
  const draw = () => mount(host, lines.map((l, i) => h('div', { class: 'line-row line-row-3' },
    ingredientPicker(l),
    h('input', { type: 'number', min: 0, step: 'any', placeholder: 'Quantity', 'aria-label': 'Quantity', value: l.quantity, onInput: (e) => { l.quantity = e.target.value; } }),
    h('input', { type: 'number', min: 0, step: 'any', placeholder: 'Unit price', 'aria-label': 'Unit price', value: l.unitPrice, onInput: (e) => { l.unitPrice = e.target.value; } }),
    lines.length > 1 ? h('button', { class: 'link-btn', type: 'button', onClick: () => { lines.splice(i, 1); draw(); } }, 'Remove') : null)));
  draw();
  formDialog({ title: 'New purchase order', wide: true, lookups: { supplierId: sup }, values: { supplierId: prefill?.supplierId, purchaseDate: todayKey() },
    fields: [{ name: 'supplierId', type: 'int', required: true }, { name: 'purchaseDate', type: 'date', required: true }, { name: 'notes', type: 'text', max: 600, nullable: true }], labels: { supplierId: 'Supplier' },
    after: () => h('div', { class: 'panel-inline' }, h('h3', null, 'Items'), host, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { lines.push({ ingredientId: null, quantity: '', unitPrice: '' }); draw(); } }, 'Add item')),
    submitLabel: 'Create purchase order', onSubmit: async (v) => { const po = await post('/api/m/purchase-orders', { ...v, lines: lines.map((l) => ({ ingredientId: l.ingredientId, quantity: Number(l.quantity), unitPrice: Number(l.unitPrice || 0) })) }); toast(`${po.PoNumber} created`); done(po); } });
}

async function openPo(ctx, id, reload) {
  const { can } = ctx; const host = h('div'); const dlg = openDialog({ title: 'Purchase order', body: host, wide: true });
  async function load() {
    const po = await get(`/api/m/purchase-orders/${id}`);
    dlg.el.querySelector('#dlg-title').textContent = po.PoNumber;
    mount(host, row2([['Supplier', po.SupplierName], ['Phone', po.SupplierPhone], ['Purchase date', fmtDate(po.PurchaseDate)], ['Status', statusBadge(po.Status)], ['Received', po.ReceivedAt ? fmtDate(po.ReceivedAt) : null], ['Notes', po.Notes]]),
      section('Items', dataTable({ columns: [{ key: 'IngredientName', label: 'Ingredient' }, { label: 'Quantity', num: true, render: (l) => `${num(l.Quantity)} ${l.BaseUnit}` }, { label: 'Unit price', num: true, render: (l) => money(l.UnitPrice) }, { label: 'Cost', num: true, render: (l) => money(l.LineCost) }], rows: po.lines }), h('div', { class: 'totals' }, h('div', null, 'Total ', h('strong', null, money(po.lines.reduce((a, l) => a + Number(l.LineCost), 0)))))),
      h('div', { class: 'action-row' },
        po.Status === 'Ordered' && can('purchaseReceipts', 'create') ? h('button', { class: 'btn btn-primary', type: 'button', onClick: async () => { if (!(await confirmDialog({ title: `Receive ${po.PoNumber}?`, message: 'All items are added to stock. A purchase order can be received once.', confirmLabel: 'Receive stock' }))) return; try { await post(`/api/m/purchase-orders/${id}/receive`, {}); toast('Stock received'); await load(); reload(); } catch (e) { toastError(e); } } }, 'Receive stock') : null,
        can('purchaseOrders', 'update') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => formDialog({ title: 'Edit purchase order', partial: true, fields: [{ name: 'purchaseDate', type: 'date' }, { name: 'notes', type: 'text', max: 600, nullable: true }], values: { purchaseDate: String(po.PurchaseDate).slice(0, 10), notes: po.Notes }, onSubmit: async (v) => { await patch(`/api/m/purchase-orders/${id}`, v); toast('Saved'); await load(); reload(); } }) }, 'Edit') : null,
        can('purchaseOrders', 'delete') ? h('button', { class: 'btn btn-danger', type: 'button', onClick: async () => { if (!(await confirmDialog({ title: `Delete ${po.PoNumber}?`, message: 'Stock already received from it stays in the ledger. Recorded in the audit log.', confirmLabel: 'Delete', danger: true }))) return; try { await del(`/api/m/purchase-orders/${id}`); toast('Deleted'); dlg.close(); reload(); } catch (e) { toastError(e); } } }, 'Delete') : null));
  }
  try { await load(); } catch (e) { toastError(e); dlg.close(); }
}
