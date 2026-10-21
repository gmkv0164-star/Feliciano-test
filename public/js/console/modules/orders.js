import { h, mount, money, fmtDateTime, num } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { openDialog, confirmDialog, statusBadge, dataTable, badge, toast, toastError, buildForm, empty, stepper } from '../../core/ui.js';
import { listView, selectEl, formDialog, remoteLookup, picker, row2, section } from '../common.js';

const NEXT = ['Pending', 'Confirmed', 'Preparing', 'Packed', 'Out for Delivery', 'Delivered', 'Paid'];
const localInput = (d) => { const p = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`; };

export default {
  id: 'orders', title: 'Orders', requires: ['orders', 'view'],
  async render(ctx) {
    const { can, enums } = ctx;
    const money_ = can('payments', 'create') || can('orders', 'update'); // staff rows carry no money fields
    const status = selectEl('status', 'Status', [...enums.orderStatuses, ...(enums.orderEndStatuses || [])]);
    const from = { name: 'from', label: 'Delivery from', el: h('input', { type: 'date', 'aria-label': 'Delivery from' }) };
    const to = { name: 'to', label: 'to', el: h('input', { type: 'date', 'aria-label': 'Delivery to' }) };
    const columns = [
      { key: 'OrderNo', label: 'Order' }, { key: 'CustomerName', label: 'Customer', render: (r) => [r.CustomerName, r.CustomerCompany ? h('div', { class: 'muted small' }, r.CustomerCompany) : null] },
      { key: 'OrderType', label: 'Type' }, { label: 'Delivery', render: (r) => fmtDateTime(r.DeliveryAt) }, { label: 'Units', num: true, render: (r) => r.TotalUnits }, { label: 'Status', render: (r) => statusBadge(r.CurrentStatus) },
      ...(r0(ctx) ? [{ label: 'Total', num: true, render: (r) => money(r.Total) }, { label: 'Balance', num: true, render: (r) => money(r.Balance) }, { label: 'Payment', render: (r) => statusBadge(r.PaymentStatus) }] : []),
    ];
    const list = listView({ load: (q) => get('/api/m/orders', q), columns, filters: [status, from, to], searchPlaceholder: can('customers', 'view') ? 'Search order no., customer, phone' : 'Search order no. or customer', onRow: (r) => openOrder(ctx, r.OrderId, () => list.reload()),
      extras: can('orders', 'create') ? [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => newOrder(ctx, () => list.reload()) }, 'New order')] : [], caption: 'Orders' });
    return list.el;
  },
};
const r0 = (ctx) => ctx.role !== 'staff';

async function openOrder(ctx, id, reload) {
  const { can, enums } = ctx;
  const host = h('div', { class: 'order-detail' });
  const dlg = openDialog({ title: 'Order', body: host, wide: true });
  async function load() {
    const o = await get(`/api/m/orders/${id}`);
    dlg.el.querySelector('#dlg-title').textContent = `Order ${o.OrderNo}`;
    // A cancelled or refunded order is not on the linear flow, so it has no "next" step.
    // Without the guard, indexOf returns -1 and NEXT[0] would offer to mark it Pending again.
    const idx = NEXT.indexOf(o.CurrentStatus); const next = idx >= 0 ? NEXT[idx + 1] : undefined;
    const ends = enums.orderEndTransitions || {};
    const canEnd = (s) => can('orderEvents', 'create') && (ends[s] || []).includes(o.CurrentStatus);
    const showMoney = 'Total' in o;
    mount(host,
      h('div', { class: 'two-col' },
        section('Details', row2([['Status', statusBadge(o.CurrentStatus)], ['Customer', o.CustomerName], showMoney ? ['Phone', o.CustomerPhone] : null, ['Type', o.OrderType], ['Delivery', fmtDateTime(o.DeliveryAt)], ['Address', o.DeliveryAddress], ['Instructions', o.SpecialInstructions], showMoney ? ['Payment method', o.PaymentMethod] : null, showMoney ? ['Source', o.Source] : null])),
        section('Progress', h('ol', { class: 'timeline' }, o.events.map((e) => h('li', null, statusBadge(e.Status), h('span', { class: 'muted' }, ` ${fmtDateTime(e.CreatedAt)}`), e.Note ? h('div', { class: 'small' }, e.Note) : null))))),
      section('Items', dataTable({ columns: [{ key: 'ProductName', label: 'Product', render: (i) => [i.ProductName, i.Customization ? h('div', { class: 'cart-note' }, `Note: ${i.Customization}`) : null] }, { key: 'VariantLabel', label: 'Option' }, { label: 'Qty', num: true, render: (i) => i.Quantity }, ...(showMoney ? [{ label: 'Unit price', num: true, render: (i) => money(i.UnitPrice) }, { label: 'Line total', num: true, render: (i) => money(i.LineTotal) }] : [])], rows: o.items }),
        showMoney ? h('div', { class: 'totals' }, h('div', null, 'Total ', h('strong', null, money(o.Total))), h('div', null, 'Paid ', money(o.AmountPaid)), h('div', null, 'Balance ', h('strong', null, money(o.Balance)))) : null),
      showMoney ? section('Payments', o.payments.length ? dataTable({ columns: [{ label: 'Date', render: (p) => fmtDateTime(p.CreatedAt) }, { label: 'Type', render: (p) => (Number(p.Amount) < 0 ? badge('Refund', 'amber') : badge('Payment', 'green')) }, { key: 'Method', label: 'Method' }, { key: 'Reference', label: 'Reference' }, { label: 'Amount', num: true, render: (p) => money(p.Amount) }], rows: o.payments }) : empty('No payments recorded.')) : null,
      // Labour on this order. Until a headcount is recorded the order is costed at the per-pax
      // estimate, which assumes one person; once it is, what those helpers cost replaces the
      // estimate in Sales & profit rather than adding to it.
      section('Labour', o.LaborerCount === null || o.LaborerCount === undefined
        ? h('p', { class: 'muted' }, 'Not recorded yet. Until it is, this order is costed at the per-pax estimate.')
        : row2([
          ['Helpers', `${o.LaborerCount}`],
          showMoney ? ['Rate when placed', `${money(o.LaborRatePerPax)} per pax`] : null,
          showMoney ? ['Labour cost', h('strong', null, money(o.LaborCost))] : null,
          ['Recorded', o.LaborRecordedAt ? fmtDateTime(o.LaborRecordedAt) : null],
          ['Note', o.LaborNote],
        ])),
      h('div', { class: 'action-row' },
        next && can('orderEvents', 'create') ? h('button', { class: 'btn btn-primary', type: 'button', onClick: () => advance(o, next) }, `Mark as ${next}`) : null,
        can('payments', 'create') && showMoney && o.CurrentStatus !== 'Pending' && o.Balance > 0 ? h('button', { class: 'btn btn-accent', type: 'button', onClick: () => pay(o) }, 'Record payment') : null,
        canEnd('Cancelled') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => cancel(o) }, 'Cancel order') : null,
        can('payments', 'create') && showMoney && Number(o.AmountPaid) > 0 ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => refund(o) }, 'Record refund') : null,
        canEnd('Refunded') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => markRefunded(o) }, 'Mark as Refunded') : null,
        can('orderLabor', 'create') && o.CurrentStatus !== 'Cancelled'
          ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => recordLabor(o) },
            o.LaborerCount === null || o.LaborerCount === undefined ? 'Record labour' : 'Correct labour') : null,
        can('orders', 'update') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => edit(o) }, 'Edit delivery details') : null,
        can('orders', 'delete') ? h('button', { class: 'btn btn-danger', type: 'button', onClick: () => remove(o) }, 'Delete order') : null));
  }
  /**
   * How many people actually worked this order. The cost is the rate stamped on the order when
   * it was placed, times its servings, times the headcount - so three helpers on a 10-pax tray
   * at P14 is P420, not P140. Zero is a real answer meaning nobody extra was needed.
   */
  function recordLabor(o) {
    const servings = (o.items || []).reduce((a, i) => a + Number(i.Pax) * Number(i.Quantity), 0);
    const rate = Number(o.LaborRatePerPax || 0);
    const count = h('input', { type: 'number', min: '0', max: '200', step: '1', inputmode: 'numeric', id: 'lab-n', value: o.LaborerCount ?? '' });
    const note = h('input', { type: 'text', maxlength: '300', id: 'lab-note', value: o.LaborNote || '' });
    const sum = h('div', { class: 'hint' });
    const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
    const recalc = () => {
      const n = Number(count.value);
      sum.textContent = Number.isFinite(n) && n >= 0 && 'Total' in o
        ? `${money(rate)} per pax \u00D7 ${servings} servings \u00D7 ${n} = ${money(rate * servings * n)}`
        : `${servings} servings on this order.`;
    };
    count.addEventListener('input', recalc);
    recalc();
    openDialog({
      title: `Labour on ${o.OrderNo}`,
      body: [err,
        h('p', { class: 'muted small' }, 'Recorded after the job. This replaces the per-pax estimate for this order in Sales & profit, it does not add to it.'),
        h('div', { class: 'field' }, h('label', { for: 'lab-n' }, 'How many helpers worked this order'), count,
          h('div', { class: 'hint' }, 'Zero is a real answer: nobody extra was needed.')),
        sum,
        h('div', { class: 'field' }, h('label', { for: 'lab-note' }, 'Note'), note)],
      actions: [
        { label: 'Cancel' },
        { label: 'Save', kind: 'btn-primary', onClick: async () => {
          err.hidden = true;
          const n = Number(count.value);
          if (!Number.isInteger(n) || n < 0) { err.textContent = 'Enter a whole number of helpers, zero or more.'; err.hidden = false; return false; }
          try { await post(`/api/m/orders/${o.OrderId}/labor`, { laborerCount: n, note: note.value || undefined }); toast('Labour recorded'); await load(); reload(); return true; }
          catch (e) { err.textContent = e.message; err.hidden = false; return false; }
        } },
      ],
    });
  }
  async function advance(o, next) {
    const note = h('input', { type: 'text', maxlength: 500, 'aria-label': 'Note (optional)', placeholder: 'Note (optional)' });
    const ok = await confirmDialog({ title: `Mark ${o.OrderNo} as ${next}?`, message: next === 'Preparing' ? 'Ingredients for this order will be deducted from stock automatically. This cannot be undone by an admin.' : 'This adds a new step to the order history.', extra: note, confirmLabel: `Mark ${next}` });
    if (!ok) return;
    try { await post(`/api/m/orders/${o.OrderId}/events`, { status: next, note: note.value || undefined }); toast(`Order is now ${next}`); await load(); reload(); } catch (e) { toastError(e); }
  }
  /**
   * Cancelling keeps the order and its whole history; it is a recorded event, not a deletion.
   * When stock was already deducted the person cancelling decides what happens to it, because
   * only they know whether the food was actually cooked.
   */
  async function cancel(o) {
    const deducted = ['Preparing', 'Packed', 'Out for Delivery'].includes(o.CurrentStatus);
    const note = h('input', { type: 'text', maxlength: 500, 'aria-label': 'Reason', placeholder: 'Reason (kept in the order history)' });
    const ret = h('input', { type: 'checkbox', id: 'cancel-return' });
    const extra = h('div', { class: 'stack-sm' }, note,
      deducted ? h('div', { class: 'field field-check' }, h('label', { for: 'cancel-return' }, 'Return the ingredients to stock'), ret) : null,
      deducted ? h('p', { class: 'muted small' }, 'Leave this unticked if the food was already cooked. Returning stock that was genuinely used would overstate both your inventory and your profit on every order after it.') : null);
    const ok = await confirmDialog({ title: `Cancel ${o.OrderNo}?`, danger: true, confirmLabel: 'Cancel order', extra,
      message: deducted
        ? 'The order keeps its items, history and payments, and stays in the audit trail. Ingredients were already deducted for it \u2014 choose below what happens to them.'
        : 'The order keeps its items, history and payments, and stays in the audit trail. No stock has been deducted for it yet.' });
    if (!ok) return;
    try {
      await post(`/api/m/orders/${o.OrderId}/events`, { status: 'Cancelled', note: note.value || undefined, returnStock: deducted && ret.checked });
      toast('Order cancelled'); await load(); reload();
    } catch (e) { toastError(e); }
  }

  /** A refund is entered as a positive amount and stored as a negative entry; nothing is edited. */
  function refund(o) {
    formDialog({ title: `Record refund \u00B7 ${o.OrderNo}`, fields: [{ name: 'amount', type: 'decimal', required: true, min: 0.01 }, { name: 'method', type: 'enum', required: true, values: enums.paymentMethods }, { name: 'reference', type: 'string', max: 100, nullable: true }],
      values: { amount: o.AmountPaid, method: o.PaymentMethod }, labels: { amount: `Amount to refund (paid so far ${money(o.AmountPaid)})`, reference: 'Reference no.' },
      hints: { amount: 'Recorded as a negative entry against this order, so the original payment is never altered or removed.' }, submitLabel: 'Record refund',
      onSubmit: async (v) => { await post(`/api/m/orders/${o.OrderId}/payments`, { ...v, kind: 'refund' }); toast('Refund recorded'); await load(); reload(); } });
  }

  async function markRefunded(o) {
    const note = h('input', { type: 'text', maxlength: 500, 'aria-label': 'Note (optional)', placeholder: 'Note (optional)' });
    const ok = await confirmDialog({ title: `Mark ${o.OrderNo} as Refunded?`, confirmLabel: 'Mark Refunded', extra: note,
      message: Number(o.AmountPaid) > 0 ? `This order still shows ${money(o.AmountPaid)} paid. Record the refund first if the money has gone back to the customer.` : 'Refunded is a final status: the order cannot change again afterwards.' });
    if (!ok) return;
    try { await post(`/api/m/orders/${o.OrderId}/events`, { status: 'Refunded', note: note.value || undefined }); toast('Order marked Refunded'); await load(); reload(); } catch (e) { toastError(e); }
  }

  function pay(o) {
    formDialog({ title: `Record payment \u00B7 ${o.OrderNo}`, fields: [{ name: 'amount', type: 'decimal', required: true, min: 0.01 }, { name: 'method', type: 'enum', required: true, values: enums.paymentMethods }, { name: 'reference', type: 'string', max: 100, nullable: true }],
      values: { amount: o.Balance, method: o.PaymentMethod }, labels: { amount: `Amount (balance ${money(o.Balance)})`, reference: 'Reference no. (e.g. GCash ref)' }, submitLabel: 'Record payment',
      onSubmit: async (v) => { await post(`/api/m/orders/${o.OrderId}/payments`, v); toast('Payment recorded'); await load(); reload(); } });
  }
  function edit(o) {
    formDialog({ title: `Edit ${o.OrderNo}`, partial: true, fields: [{ name: 'deliveryAt', type: 'datetime' }, { name: 'deliveryAddress', type: 'string', max: 500 }, { name: 'specialInstructions', type: 'text', max: 1000, nullable: true }, { name: 'paymentMethod', type: 'enum', values: enums.paymentMethods }],
      values: { deliveryAt: localInput(new Date(o.DeliveryAt)), deliveryAddress: o.DeliveryAddress, specialInstructions: o.SpecialInstructions, paymentMethod: o.PaymentMethod }, hints: { deliveryAt: 'Items and prices cannot be changed after an order is placed.' },
      onSubmit: async (v) => { await patch(`/api/m/orders/${o.OrderId}`, v); toast('Order updated'); await load(); reload(); } });
  }
  async function remove(o) {
    if (!(await confirmDialog({ title: `Delete ${o.OrderNo}?`, message: 'This permanently deletes the order, its items, history and payments. Stock already deducted is not restored. This is recorded in the audit log.', confirmLabel: 'Delete order', danger: true }))) return;
    try { await del(`/api/m/orders/${o.OrderId}`); toast('Order deleted'); dlg.close(); reload(); } catch (e) { toastError(e); }
  }
  try { await load(); } catch (e) { toastError(e); dlg.close(); }
}

async function newOrder(ctx, reload) {
  // Customers and products are searched on the server as the person types. A shop with
  // hundreds of either would previously have lost everyone past the first hundred rows.
  const customers = remoteLookup({ endpoint: '/api/m/customers', label: (c) => `${c.Name}${c.Company ? ` (${c.Company})` : ''} \u00B7 ${c.Phone}`, value: (c) => c.CustomerId });
  const lines = []; const linesHost = h('div', { class: 'lines' });
  const addLine = () => { const l = { variantId: null, quantity: 1, note: '' }; lines.push(l); drawLines(); };
  const variantPicker = (l) => picker({ endpoint: '/api/m/variants', label: (v) => `${v.ProductName} \u2014 ${v.Label} (${money(v.Price)})`, value: (v) => v.VariantId,
    query: { isActive: 'true' }, ariaLabel: 'Product', placeholder: 'Search the menu\u2026', initialValue: l.variantId, onChange: (v) => { l.variantId = v; } }).el;
  const drawLines = () => mount(linesHost, lines.map((l, i) => h('div', { class: 'line-row' },
    variantPicker(l),
    stepper({ value: l.quantity, min: 1, label: 'Quantity', onChange: (n) => { l.quantity = n; } }),
    h('input', { type: 'text', placeholder: 'Choices / note', maxlength: 500, 'aria-label': 'Note', value: l.note, onInput: (e) => { l.note = e.target.value; } }),
    h('button', { class: 'link-btn', type: 'button', onClick: () => { lines.splice(i, 1); drawLines(); } }, 'Remove'))));
  addLine();
  const f = formDialog({ title: 'New order', wide: true, lookups: { customerId: customers },
    fields: [{ name: 'customerId', type: 'int', required: true }, { name: 'deliveryAt', type: 'datetime', required: true }, { name: 'deliveryAddress', type: 'string', required: true, max: 500 }, { name: 'specialInstructions', type: 'text', max: 1000, nullable: true }, { name: 'paymentMethod', type: 'enum', required: true, values: ctx.enums.paymentMethods }],
    labels: { customerId: 'Customer', deliveryAt: 'Delivery date and time' }, hints: { customerId: 'Need a new customer? Add them in Customers first.' }, submitLabel: 'Create order',
    after: () => h('div', { class: 'panel-inline' }, h('h3', null, 'Items'), linesHost, h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: addLine }, 'Add item'), h('p', { class: 'muted small' }, 'Prices and totals are calculated by the server; the order starts as Confirmed.')),
    onSubmit: async (v) => { const o = await post('/api/m/orders', { ...v, items: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity, customization: l.note || null })) }); toast(`Order ${o.OrderNo} created \u2014 total ${money(o.Total)}`); reload(); } });
}
