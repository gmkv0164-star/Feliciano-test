// Kitchen board: one delivery day's orders as tickets, grouped by where they are in the flow.
// Staff see a read-only board without prices (the server redacts them). Admin and superadmin get
// a "Mark next step" button, which calls the same /orders/:id/events route as the Orders screen,
// so every move is an appended status event and the stock deduction at Preparing still applies.
import { h, mount, money, todayKey, fmtDateTime } from '../../core/dom.js';
import { get, post } from '../../core/api.js';
import { badge, empty, spinner, errorBox, toast, toastError, confirmDialog } from '../../core/ui.js';

const COLUMNS = [
  { key: 'Confirmed', label: 'Confirmed' },
  { key: 'Preparing', label: 'Preparing' },
  { key: 'Packed', label: 'Packed' },
  { key: 'Out for Delivery', label: 'Out for delivery' },
  { key: 'done', label: 'Delivered', statuses: ['Delivered', 'Paid'] },
];
// The board moves an order forward only as far as Delivered. Paid needs a payment recorded first,
// which belongs on the Orders screen where the balance is shown.
const NEXT = { Confirmed: 'Preparing', Preparing: 'Packed', Packed: 'Out for Delivery', 'Out for Delivery': 'Delivered' };
const timeOf = (iso) => fmtDateTime(iso).split(', ').pop();
const addDaysKey = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

function ticket(o, { canMove, showMoney, now, onMove }) {
  const next = NEXT[o.CurrentStatus];
  // Late only while the food is still in the kitchen: once it has left, the kitchen has done its part.
  const late = ['Confirmed', 'Preparing', 'Packed'].includes(o.CurrentStatus) && new Date(o.DeliveryAt).getTime() < now;
  return h('article', { class: `ticket${late ? ' ticket-late' : ''}`, 'aria-label': `Order ${o.OrderNo}` },
    h('div', { class: 'ticket-top' }, h('strong', { class: 'mono' }, o.OrderNo), h('span', null, timeOf(o.DeliveryAt))),
    h('div', { class: 'small' }, o.CustomerName, o.CustomerCompany ? h('span', { class: 'muted' }, ` · ${o.CustomerCompany}`) : null, late ? [' ', badge('Past due', 'red')] : null),
    h('ul', { class: 'ticket-items' }, o.items.map((i) => h('li', null, `${i.Quantity} × ${i.ProductName} (${i.VariantLabel}${i.Pax ? `, ${i.Pax} pax` : ''})`,
      i.Customization ? h('span', { class: 'cart-note ticket-note' }, i.Customization) : null))),
    o.SpecialInstructions ? h('p', { class: 'ticket-instr small' }, h('strong', null, 'Note: '), o.SpecialInstructions) : null,
    (showMoney && o.Total !== undefined) || (canMove && next)
      ? h('div', { class: 'ticket-foot' },
        showMoney && o.Total !== undefined ? h('span', { class: 'small muted' }, money(o.Total), Number(o.Balance) > 0 ? ` · ${money(o.Balance)} due` : ' · paid') : h('span'),
        canMove && next ? h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: () => onMove(o, next) }, `Mark ${next}`) : null)
      : null);
}

export default {
  id: 'kitchen-board', title: 'Kitchen board', requires: ['production', 'view'],
  async render(ctx) {
    const canMove = ctx.can('orderEvents', 'create');
    const showMoney = ctx.can('reports', 'view');
    const today = todayKey();
    const date = h('input', { type: 'date', value: today, 'aria-label': 'Delivery date' });
    const host = h('div');

    async function move(o, next) {
      const note = h('input', { type: 'text', maxlength: 500, 'aria-label': 'Note (optional)', placeholder: 'Note (optional)' });
      const ok = await confirmDialog({
        title: `Mark ${o.OrderNo} as ${next}?`,
        message: next === 'Preparing' ? 'Ingredients for this order will be deducted from stock automatically. This cannot be undone by an admin.' : 'This adds a new step to the order history.',
        extra: note, confirmLabel: `Mark ${next}`,
      });
      if (!ok) return;
      try { await post(`/api/m/orders/${o.OrderId}/events`, { status: next, note: note.value || undefined }); toast(`${o.OrderNo} is now ${next}`); load(); }
      catch (e) { toastError(e); }
    }

    async function load() {
      mount(host, spinner());
      try {
        const b = await get('/api/m/production/board', { date: date.value });
        const now = Date.now();
        const cols = COLUMNS.map((c) => {
          const list = b.orders.filter((o) => (c.statuses || [c.key]).includes(o.CurrentStatus));
          return h('section', { class: 'board-col', 'aria-label': `${c.label}: ${list.length}` },
            h('h2', { class: 'board-col-head' }, h('span', null, c.label), h('span', { class: 'nav-count board-count' }, String(list.length))),
            list.length ? list.map((o) => ticket(o, { canMove, showMoney, now, onMove: move })) : h('p', { class: 'small muted' }, 'Nothing here.'));
        });
        mount(host,
          b.pending ? h('div', { class: 'alert alert-warn' }, `${b.pending} order${b.pending === 1 ? ' is' : 's are'} still awaiting confirmation for this day and ${b.pending === 1 ? 'is' : 'are'} not on the board. Confirm ${b.pending === 1 ? 'it' : 'them'} on the Orders screen.`) : null,
          b.orders.some((o) => o.CurrentStatus !== 'Pending') ? h('div', { class: 'board' }, cols) : empty('No confirmed orders for this day.'));
      } catch (e) { mount(host, errorBox(e)); }
    }
    const jump = (n, label) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { date.value = addDaysKey(today, n); load(); } }, label);
    date.addEventListener('change', load);
    load();
    return h('div', { class: 'stack' },
      h('div', { class: 'toolbar' },
        jump(0, 'Today'), jump(1, 'Tomorrow'),
        h('label', { class: 'tb-label' }, 'Delivery date', date),
        h('span', { class: 'spacer' }),
        canMove ? null : badge('Read-only', 'gray'),
        h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: load }, 'Refresh')),
      canMove
        ? h('p', { class: 'muted small' }, 'Each move adds a status step to the order history. Moving an order to Preparing deducts its ingredients from stock.')
        : h('p', { class: 'muted small' }, 'You can see every ticket for the day. Moving an order to its next step is done by an admin.'),
      host);
  },
};
