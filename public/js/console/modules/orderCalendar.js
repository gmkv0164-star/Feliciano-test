// Order calendar: how many orders and party trays are booked for each delivery day, against the
// daily limit. The server decides what each role receives (staff get no peso totals) and enforces
// the limit at checkout; this screen only shows it. Hiding a control is never the security.
import { h, mount, money, num, todayKey, fmtDateTime } from '../../core/dom.js';
import { get, put } from '../../core/api.js';
import { dataTable, badge, statusBadge, empty, spinner, errorBox, toast, toastError } from '../../core/ui.js';
import { kpi, section } from '../common.js';

const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const monthLabel = (m) => new Intl.DateTimeFormat('en-PH', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${m}-01T00:00:00Z`));
const dayLabel = (d) => new Intl.DateTimeFormat('en-PH', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T00:00:00Z`));
/** Monday-first column (1..7) of the 1st of the month, for CSS grid placement. */
const firstColumn = (m) => ((new Date(`${m}-01T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

function dayCell(d, max, selected, onPick) {
  const label = `${dayLabel(d.date)}: ${d.orders} orders, ${d.trays} party trays${max ? ` of ${max}` : ''}${d.pending ? `, ${d.pending} awaiting confirmation` : ''}`;
  return h('button', {
    type: 'button', class: `cal-day cal-${d.load}${d.past ? ' cal-past' : ''}${d.date === todayKey() ? ' cal-today' : ''}`,
    'aria-pressed': String(selected), 'aria-label': label, onClick: () => onPick(d.date),
  },
  h('span', { class: 'cal-num' }, String(Number(d.date.slice(8)))),
  d.orders
    ? [
      // <meter> draws the fill without an inline style, which the CSP blocks.
      max ? h('meter', { class: 'cal-meter', min: 0, max, low: Math.ceil(max * 0.75) - 0.5, high: max - 0.5, optimum: 0, value: Math.min(d.trays, max), 'aria-hidden': 'true' }) : null,
      h('span', { class: 'cal-sub' }, max ? `${d.trays}/${max} trays` : `${d.trays} trays`),
      h('span', { class: 'cal-sub muted' }, `${d.orders} order${d.orders === 1 ? '' : 's'}`),
    ]
    : h('span', { class: 'cal-sub muted' }, d.past ? '' : 'Open'),
  d.load === 'full' && !d.past ? badge('Full', 'red') : null,
  d.pending ? badge(`${d.pending} pending`, 'gray') : null);
}

/** The orders for one day, from the existing Orders endpoint so redaction stays in one place. */
async function dayPanel(date, max, trays, showMoney) {
  const data = await get('/api/m/orders', { from: date, to: date, pageSize: 100 });
  const rows = data.rows.filter((o) => !['Cancelled', 'Refunded'].includes(o.CurrentStatus)).sort((a, b) => String(a.DeliveryAt).localeCompare(String(b.DeliveryAt)));
  return section(dayLabel(date),
    h('p', { class: 'muted small' }, max ? `${trays} of ${max} party trays booked. ${Math.max(0, max - trays)} left for online orders.` : `${trays} party trays booked. No daily limit is set.`),
    rows.length ? dataTable({
      caption: `Orders for ${date}`,
      columns: [
        { label: 'Time', render: (o) => fmtDateTime(o.DeliveryAt).split(', ').pop() },
        { label: 'Order', render: (o) => h('div', null, h('span', { class: 'mono' }, o.OrderNo), h('div', { class: 'small muted' }, o.CustomerName)) },
        { label: 'Type', render: (o) => `${o.OrderType || ''}${o.TotalUnits ? ` · ${num(o.TotalUnits)}` : ''}` },
        { label: 'Status', render: (o) => statusBadge(o.CurrentStatus) },
        showMoney ? { label: 'Total', num: true, render: (o) => money(o.Total) } : null,
      ].filter(Boolean),
      rows,
    }) : empty('No orders for this day.'));
}

function limitPanel(max, canEdit, reload) {
  if (!canEdit) {
    return section('Daily party-tray limit', h('p', { class: 'small' }, max ? `${max} party trays per delivery day. Online checkouts are refused once a day is full.` : 'No limit is set, so online checkouts are never refused for capacity.'), h('p', { class: 'muted small' }, 'Only a superadmin can change this.'));
  }
  const input = h('input', { id: 'cal-max', type: 'number', min: 0, max: 1000, step: 1, value: String(max), inputmode: 'numeric' });
  const err = h('p', { class: 'field-error', role: 'alert' });
  return section('Daily party-tray limit',
    h('form', { onSubmit: async (e) => {
      e.preventDefault(); err.textContent = '';
      const n = Number(input.value);
      if (!Number.isInteger(n) || n < 0 || n > 1000) { err.textContent = 'Enter a whole number from 0 to 1000.'; return; }
      const btn = e.submitter; if (btn) btn.disabled = true;
      try { await put('/api/m/settings/orders.max_trays_per_day', { value: n }); toast(n ? `Limit set to ${n} trays a day` : 'Limit removed'); reload(); }
      catch (x) { toastError(x); } finally { if (btn) btn.disabled = false; }
    } },
    h('div', { class: 'field field-compact' }, h('label', { for: 'cal-max' }, 'Party trays per delivery day'), input, h('span', { class: 'hint' }, '0 means no limit. Only online checkouts are refused; orders you record by hand are allowed but still counted here.')),
    err,
    h('button', { class: 'btn btn-primary btn-sm', type: 'submit' }, 'Save limit')));
}

export default {
  id: 'order-calendar', title: 'Order calendar', requires: ['orders', 'view'],
  async render(ctx) {
    const showMoney = ctx.can('reports', 'view');
    const canEdit = ctx.can('settings', 'update');
    const state = { month: todayKey().slice(0, 7), picked: todayKey() };
    const host = h('div', { class: 'stack' });
    async function load() {
      mount(host, spinner());
      try {
        const c = await get('/api/m/orders/calendar', { month: state.month });
        const max = c.maxTraysPerDay;
        if (state.picked.slice(0, 7) !== c.month) state.picked = c.month === c.today.slice(0, 7) ? c.today : `${c.month}-01`;
        const pickedDay = c.days.find((d) => d.date === state.picked) || c.days[0];
        const grid = h('div', { class: 'cal-grid', role: 'group', 'aria-label': `Bookings for ${monthLabel(c.month)}` },
          DOW.map((d) => h('div', { class: 'cal-dow', 'aria-hidden': 'true' }, d)),
          c.days.map((d, i) => {
            const cell = dayCell(d, max, d.date === state.picked, (k) => { state.picked = k; load(); });
            if (i === 0) cell.classList.add(`cal-start-${firstColumn(c.month)}`);
            return cell;
          }));
        const side = h('div', { class: 'stack' }, spinner());
        mount(host,
          h('div', { class: 'kpis' },
            kpi('Upcoming orders', c.summary.upcomingOrders, 'Today to month end'),
            kpi('Upcoming party trays', c.summary.upcomingTrays),
            kpi('Full days', max ? c.summary.fullDays : '—', max ? `At ${max} trays` : 'No limit set'),
            showMoney ? kpi('Booked sales', money(c.summary.upcomingSales), 'Includes orders awaiting confirmation') : null),
          h('div', { class: 'cal-layout' },
            section(null,
              h('div', { class: 'cal-head' },
                h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { state.month = c.prev; load(); } }, '‹ Prev'),
                h('h2', { class: 'cal-title' }, monthLabel(c.month)),
                h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { state.month = c.next; load(); } }, 'Next ›'),
                c.month !== c.today.slice(0, 7) ? h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { state.month = c.today.slice(0, 7); state.picked = c.today; load(); } }, 'This month') : null),
              h('div', { class: 'cal-wrap' }, grid),
              h('p', { class: 'cal-legend small muted' }, h('span', { class: 'cal-key cal-key-open' }), 'Has room ', h('span', { class: 'cal-key cal-key-busy' }), '75% or more ', h('span', { class: 'cal-key cal-key-full' }), 'Full. Counts include orders awaiting confirmation, which hold their slot.')),
            side));
        mount(side, await dayPanel(pickedDay.date, max, pickedDay.trays, showMoney).catch(errorBox), limitPanel(max, canEdit, load));
      } catch (e) { mount(host, errorBox(e)); }
    }
    load();
    return host;
  },
};
