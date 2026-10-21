import { h, money, num, fmtDate, fmtDateTime } from '../../core/dom.js';
import { get, post } from '../../core/api.js';
import { badge, statusBadge, openDialog, spinner, errorBox, toast } from '../../core/ui.js';
import { listView, selectEl, row2, picker } from '../common.js';

/**
 * The weekly order queue.
 *
 * A submission is already five real orders sitting at Pending, so the kitchen and purchasing can
 * see what is coming. This screen is the decision on top of them: confirming is payment verified,
 * which advances each order one step through the ordinary status flow; declining cancels them and
 * keeps them, with the reason attached.
 *
 * Nothing here deletes anything. A declined week stays, because the one thing worse than a week
 * nobody can fulfil is a week nobody can explain.
 */
const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TEAM_STATUS_KIND = { Submitted: 'amber', Confirmed: 'green', Declined: 'red', Cancelled: 'gray' };

export default {
  id: 'team-orders', title: 'Weekly orders', requires: ['teamOrders', 'view'], resource: 'teamOrders',
  async render(ctx) {
    const { can, enums } = ctx;
    const methods = (enums && enums.paymentMethods) || ['Cash', 'GCash', 'Bank Transfer', 'Cash on Delivery'];

    const l = listView({
      load: (q) => get('/api/m/team-orders', q), pageSize: 20, searchPlaceholder: null,
      caption: 'Weekly team orders', emptyText: 'No weekly orders yet.',
      filters: [selectEl('status', 'Status', ['Submitted', 'Confirmed', 'Declined', 'Cancelled'])],
      columns: [
        { label: 'Submitted', render: (r) => fmtDateTime(r.SubmittedAt) },
        { label: 'Team', render: (r) => h('div', null,
          h('div', null, r.CustomerName),
          h('div', { class: 'muted small' }, [r.Company, r.Department].filter(Boolean).join(' · ') || '—')) },
        { label: 'Week of', render: (r) => fmtDate(r.WeekStartsOn) },
        { label: 'Delivery', render: (r) => r.DeliveryTime },
        { label: 'Days', num: true, render: (r) => num(r.Days) },
        { label: 'Week total', num: true, render: (r) => money(r.WeekTotal) },
        { label: 'Status', render: (r) => badge(r.Status, TEAM_STATUS_KIND[r.Status]) },
      ],
      onRow: (r) => detail(r.TeamOrderId),
    });

    async function detail(id) {
      const host = h('div', null, spinner());
      const dlg = openDialog({ title: 'Weekly order', wide: true, body: host });
      let t;
      try { t = await get(`/api/m/team-orders/${id}`); } catch (e) { host.replaceChildren(errorBox(e)); return; }

      const reviewable = t.Status === 'Submitted' && can('teamOrders', 'create');
      host.replaceChildren(
        row2([
          ['Team', t.CustomerName], ['Company', t.Company], ['Department', t.Department],
          ['Phone', t.CustomerPhone], ['Week of', fmtDate(t.WeekStartsOn)], ['Delivery time', t.DeliveryTime],
          ['Deliver to', t.DeliveryAddress], ['Status', badge(t.Status, TEAM_STATUS_KIND[t.Status])],
          ['Payment', t.PaymentMethod || 'Not yet agreed'],
          ['Submitted', fmtDateTime(t.SubmittedAt)],
          t.ReviewedAt ? ['Reviewed', fmtDateTime(t.ReviewedAt)] : null,
          t.RepeatedFromTeamOrderId ? ['Repeat of', `#${t.RepeatedFromTeamOrderId}`] : null,
        ]),
        t.Notes ? h('p', { class: 'muted' }, t.Notes) : null,
        h('table', { class: 'tbl' },
          h('thead', null, h('tr', null, ['Day', 'Dish', 'Meals', 'Per head', 'Order', 'Status', 'Line'].map((x) => h('th', null, x)))),
          h('tbody', null, t.days.map((d) => h('tr', null,
            h('td', { 'data-label': 'Day' }, d.DayName || DAY_NAMES[d.DayOfWeek]),
            h('td', { 'data-label': 'Dish' }, h('div', null, d.ProductName), h('div', { class: 'muted small' }, d.VariantLabel)),
            h('td', { 'data-label': 'Meals', class: 'num' }, num(d.Quantity)),
            h('td', { 'data-label': 'Per head', class: 'num' }, money(d.Price)),
            h('td', { 'data-label': 'Order' }, d.OrderNo || '—'),
            h('td', { 'data-label': 'Status' }, d.CurrentStatus ? statusBadge(d.CurrentStatus) : '—'),
            h('td', { 'data-label': 'Line', class: 'num' }, money(d.Total)))))),
        h('div', { class: 'totals' },
          h('div', null, h('span', { class: 'muted' }, 'Meals '), num(t.Meals)),
          h('div', null, h('span', { class: 'muted' }, 'Week total '), h('b', null, money(t.WeekTotal)))),
        // The form could not do this: it has no way to add up its own options, which is why its
        // payment page promises the total "will be confirmed by Feliciano's".
        h('p', { class: 'muted small' }, 'The total is each day’s meals at the price the order was placed with. Changing a menu price later does not move it.'),
        h('div', { class: 'action-row' },
          reviewable ? h('button', { class: 'btn btn-primary', type: 'button', onClick: () => confirmWeek(t, dlg) }, 'Payment verified — confirm') : null,
          reviewable ? h('button', { class: 'btn btn-danger', type: 'button', onClick: () => declineWeek(t, dlg) }, 'Decline') : null,
          t.Status === 'Confirmed' && can('teamOrders', 'create') ? h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => repeatWeek(t, dlg) }, 'Repeat on another week') : null),
      );
    }

    function confirmWeek(t, parent) {
      const method = h('select', { 'aria-label': 'Payment method' }, methods.map((m) => h('option', { value: m }, m)));
      const note = h('input', { type: 'text', maxlength: '300', 'aria-label': 'Note' });
      const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
      const pending = t.days.filter((d) => d.CurrentStatus === 'Pending').length;
      openDialog({
        title: `Confirm ${t.CustomerName}’s week`,
        body: [err,
          h('p', null, `${pending} of ${t.days.length} order(s) will move from Pending to Confirmed. `
            + 'Days already further along are left where they are.'),
          h('p', { class: 'muted small' }, 'The method chosen here is written onto those orders, replacing the placeholder they were created with.'),
          h('div', { class: 'field' }, h('label', null, 'Payment received by'), method),
          h('div', { class: 'field' }, h('label', null, 'Note (optional)'), note)],
        actions: [
          { label: 'Cancel' },
          { label: 'Confirm the week', kind: 'btn-primary', onClick: async () => {
            err.hidden = true;
            try {
              const r = await post(`/api/m/team-orders/${t.TeamOrderId}/confirm`, { paymentMethod: method.value, note: note.value || undefined });
              toast(`Confirmed — ${r.advanced.length} order(s) advanced`);
              parent.close(); l.reload();
              return true;
            } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
          } },
        ],
      });
    }

    function declineWeek(t, parent) {
      const reason = h('input', { type: 'text', maxlength: '300', 'aria-label': 'Reason' });
      const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
      openDialog({
        title: `Decline ${t.CustomerName}’s week`,
        body: [err,
          h('p', null, 'The week’s orders are cancelled, not deleted, so the team and the reason stay on record.'),
          h('p', { class: 'muted small' }, 'Nothing was issued to the kitchen for a Pending order, so no stock is returned.'),
          h('div', { class: 'field' }, h('label', null, 'Reason'), reason,
            h('div', { class: 'hint' }, 'The coordinator will ask. Saying it here means whoever answers has the answer.'))],
        actions: [
          { label: 'Cancel' },
          { label: 'Decline the week', kind: 'btn-danger', onClick: async () => {
            err.hidden = true;
            try {
              const r = await post(`/api/m/team-orders/${t.TeamOrderId}/decline`, { reason: reason.value || undefined });
              toast(`Declined — ${r.cancelled.length} order(s) cancelled`);
              parent.close(); l.reload();
              return true;
            } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
          } },
        ],
      });
    }

    /**
     * Repeating a week is what stands in for a subscription. It is a fresh submission: the menu is
     * re-read, so a dish taken off since is refused rather than quietly booked, and the headcount
     * can be corrected before it goes in - which in practice it always needs to be.
     */
    function repeatWeek(t, parent) {
      const when = h('input', { type: 'date', 'aria-label': 'Week starting' });
      const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
      openDialog({
        title: 'Repeat this week',
        body: [err,
          h('p', null, 'The same dishes and quantities are submitted again for a later week, as a new weekly order at Pending.'),
          h('p', { class: 'muted small' }, 'The menu is checked again, so a dish no longer offered on its day is refused rather than booked.'),
          h('div', { class: 'field' }, h('label', null, 'Week starting'), when)],
        actions: [
          { label: 'Cancel' },
          { label: 'Submit the repeat', kind: 'btn-primary', onClick: async () => {
            err.hidden = true;
            if (!when.value) { err.textContent = 'Choose the week it should start.'; err.hidden = false; return false; }
            try {
              const r = await post(`/api/m/team-orders/${t.TeamOrderId}/repeat`, { weekStartsOn: when.value });
              toast(`Repeated — week of ${fmtDate(r.WeekStartsOn)}`);
              parent.close(); l.reload();
              return true;
            } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
          } },
        ],
      });
    }

    /** A week phoned or messaged in, entered by the office on the team's behalf. */
    function enterForCustomer() {
      let customerId = null;
      const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
      const address = h('input', { type: 'text', maxlength: '500', 'aria-label': 'Delivery address' });
      const department = h('input', { type: 'text', maxlength: '120', 'aria-label': 'Department' });
      const week = h('input', { type: 'date', 'aria-label': 'Week starting' });
      const notes = h('input', { type: 'text', maxlength: '600', 'aria-label': 'Notes' });
      const time = h('select', { 'aria-label': 'Delivery time' });
      const dayHost = h('div', { class: 'lines' }, spinner());
      const chosen = new Map(); // dayOfWeek -> { variantId, quantity }

      const cust = picker({
        endpoint: '/api/m/customers', label: (c) => `${c.Name}${c.Company ? ` · ${c.Company}` : ''}`,
        value: (c) => c.CustomerId, ariaLabel: 'Team', placeholder: 'Search customers…',
        onChange: (id) => { customerId = id; },
      });

      (async () => {
        try {
          const menu = await get('/api/public/weekly-menu');
          for (const s of ['6:00 am', '8:00 am', '11:00 am', '2:00 pm', '5:00 pm', '8:00 pm', '11:00 pm']) {
            time.append(h('option', { value: s }, s));
          }
          time.value = '11:00 am';
          dayHost.replaceChildren(...(menu.days.length ? menu.days.map((d) => {
            const qty = h('input', { type: 'number', min: '1', max: '1000', step: '1', inputmode: 'numeric', 'aria-label': `${d.dayName} meals` });
            const dish = h('select', { 'aria-label': `${d.dayName} dish` },
              h('option', { value: '' }, 'Not this day'),
              d.options.map((o) => h('option', { value: String(o.VariantId) }, `${o.ProductName} — ${money(o.Price)}`)));
            const sync = () => {
              const v = Number(dish.value); const q = Number(qty.value);
              // A quantity with no dish is the form's own gap, and the one it filled in wrongly.
              if (v && q > 0) chosen.set(d.dayOfWeek, { dayOfWeek: d.dayOfWeek, variantId: v, quantity: q });
              else chosen.delete(d.dayOfWeek);
            };
            dish.addEventListener('change', sync); qty.addEventListener('input', sync);
            return h('div', { class: 'line-row-3' }, h('span', null, d.dayName), dish, qty, h('span'));
          }) : [h('div', { class: 'empty' }, 'No menu is set yet. Set the week on the Weekly menu screen first.')]));
        } catch (e) { dayHost.replaceChildren(errorBox(e)); }
      })();

      openDialog({
        title: 'Enter a weekly order', wide: true,
        body: [err,
          h('p', { class: 'muted small' }, 'For a week phoned or messaged in. It books the same Pending orders a coordinator’s own submission would.'),
          h('div', { class: 'two-col' },
            h('div', { class: 'field' }, h('label', null, 'Team'), cust.el),
            h('div', { class: 'field' }, h('label', null, 'Department'), department)),
          h('div', { class: 'field' }, h('label', null, 'Deliver to'), address),
          h('div', { class: 'two-col' },
            h('div', { class: 'field' }, h('label', null, 'Week starting'), week),
            h('div', { class: 'field' }, h('label', null, 'Delivery time'), time)),
          h('h3', null, 'Days'),
          h('p', { class: 'muted small' }, 'Fill in only the days they want. A day needs both a dish and a number of meals, or it is left out.'),
          dayHost,
          h('div', { class: 'field' }, h('label', null, 'Notes'), notes)],
        actions: [
          { label: 'Cancel' },
          { label: 'Submit the week', kind: 'btn-primary', onClick: async () => {
            err.hidden = true;
            if (!customerId) { err.textContent = 'Choose the team this is for.'; err.hidden = false; return false; }
            try {
              const r = await post('/api/m/team-orders', {
                customerId, department: department.value || undefined, deliveryAddress: address.value,
                deliveryTime: time.value, weekStartsOn: week.value, notes: notes.value || undefined,
                days: [...chosen.values()],
              });
              toast(`Submitted — ${r.days.length} day(s), ${money(r.WeekTotal)}`);
              l.reload();
              return true;
            } catch (e) { err.textContent = e.message; err.hidden = false; return false; }
          } },
        ],
      });
    }

    return h('div', null,
      can('teamOrders', 'create')
        ? h('div', { class: 'toolbar' }, h('span', { class: 'spacer' }), h('button', { class: 'btn btn-primary', type: 'button', onClick: enterForCustomer }, 'Enter a weekly order'))
        : null,
      l.el,
      h('p', { class: 'muted small' },
        'A submitted week is already real orders, at Pending, so the kitchen and purchasing can see it coming. ',
        'Pending is not counted in Sales & profit, so a week that is never paid for never reaches revenue.'));
  },
};
