import { h, peso0 as money, fmtDate, fmtDateTime, num } from '../core/dom.js';
import { get, post, describeError } from '../core/api.js';
import { toast, toastError, empty, errorBox, statusBadge } from '../core/ui.js';
import { state } from './state.js';
import { needCustomer } from './views.js';

/**
 * The weekly team order form, as a page of the site instead of a Google Form.
 *
 * Two things the form could not do are the reason this exists, and both are visible here:
 *
 *   The menu is live.  The dishes come from /api/public/weekly-menu, which Chef Bryan edits on
 *   the Weekly menu screen. Nobody is left holding a half-filled copy showing last month's prices.
 *
 *   The total adds up.  The form's payment page has to say the total "will be confirmed by
 *   Feliciano's after we receive your order", because a form cannot add up its own options. Here
 *   the prices are real numbers, so the week's total is on screen before anything is submitted.
 *
 * The page is readable without an account. Signing in is asked for at submission, and the filled
 * week is kept across the sign-in rather than thrown away.
 */
const DRAFT = 'fts_weekly_draft';
const TIME_SLOTS = ['6:00 am', '8:00 am', '11:00 am', '2:00 pm', '5:00 pm', '8:00 pm', '11:00 pm'];
const TEAM_BADGE = { Submitted: 'badge-amber', Confirmed: 'badge-green', Declined: 'badge-red', Cancelled: 'badge-gray' };
const teamBadge = (s) => h('span', { class: `badge ${TEAM_BADGE[s] || ''}` }, s);
/** The Monday of next week, in Manila terms: the earliest week worth defaulting to. */
const nextMonday = () => {
  const d = new Date();
  d.setDate(d.getDate() + ((8 - ((d.getDay() + 6) % 7 + 1)) % 7 || 7));
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export async function weeklyFormView(navigate) {
  let menu;
  try { menu = await get('/api/public/weekly-menu'); } catch (e) { return h('div', { class: 'wrap section' }, errorBox(e)); }
  if (!menu.days.length) {
    return h('div', { class: 'wrap narrow section' },
      h('h1', { class: 'page-title', tabindex: -1 }, 'Weekly team meals'),
      empty('This week’s meals have not been published yet. Please check back, or call us and we will take the order directly.'));
  }

  const saved = readDraft();
  const chosen = new Map(); // dayOfWeek -> { variantId, quantity, price, name }
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const totalLine = h('div', { class: 'cart-total' });
  const summary = h('ul', { class: 'sum-list' });

  const field = (label, el, hint) => h('div', { class: 'field' }, h('label', null, label), el, hint ? h('div', { class: 'hint' }, hint) : null);
  const department = h('input', { type: 'text', maxlength: '120', value: saved.department || '' });
  const address = h('input', { type: 'text', maxlength: '500', required: true, value: saved.deliveryAddress || state.me?.deliveryAddress || '' });
  const week = h('input', { type: 'date', required: true, min: new Date().toISOString().slice(0, 10), value: saved.weekStartsOn || nextMonday() });
  const time = h('select', null, TIME_SLOTS.map((s) => h('option', { value: s }, s)));
  time.value = saved.deliveryTime || '11:00 am';
  const notes = h('textarea', { maxlength: '600', rows: '3' }, saved.notes || '');

  function redraw() {
    const rows = [...chosen.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c);
    summary.replaceChildren(...(rows.length
      ? rows.map((c) => h('li', null,
        h('span', null, `${c.dayName}: ${c.quantity} × `, h('small', null, c.name)),
        h('span', null, money(c.price * c.quantity))))
      : [h('li', { class: 'muted' }, 'Choose a meal and a number of people for the days you want.')]));
    const meals = rows.reduce((a, c) => a + c.quantity, 0);
    const total = rows.reduce((a, c) => a + c.price * c.quantity, 0);
    totalLine.replaceChildren(
      h('span', null, `${rows.length} day${rows.length === 1 ? '' : 's'}, ${num(meals)} meal${meals === 1 ? '' : 's'}`),
      h('strong', null, money(total)));
  }

  const dayCards = menu.days.map((d) => {
    const pre = saved.days?.find((x) => x.dayOfWeek === d.dayOfWeek);
    const qty = h('input', { type: 'number', min: '1', max: '1000', step: '1', inputmode: 'numeric', value: pre ? String(pre.quantity) : '' });
    const name = `wk-day-${d.dayOfWeek}`;
    const radios = d.options.map((o) => {
      const input = h('input', { type: 'radio', name, value: String(o.VariantId), checked: pre && pre.variantId === o.VariantId ? true : undefined });
      input.addEventListener('change', sync);
      return h('label', { class: 'dish-choice' }, input,
        h('span', null, h('b', null, o.ProductName), h('small', null, ` ${money(o.Price)} per head`)));
    });
    const clear = h('button', { class: 'btn btn-ghost btn-sm', type: 'button' }, 'Not this day');
    clear.addEventListener('click', () => {
      for (const r of radios) r.querySelector('input').checked = false;
      qty.value = ''; sync();
    });
    function sync() {
      const picked = radios.map((r) => r.querySelector('input')).find((i) => i.checked);
      const q = Number(qty.value);
      // A quantity with no dish is the form's own gap: it made every quantity required and every
      // dish optional, so it would accept a week nobody can cook. A day needs both or neither.
      if (picked && q > 0) {
        const o = d.options.find((x) => String(x.VariantId) === picked.value);
        chosen.set(d.dayOfWeek, { dayOfWeek: d.dayOfWeek, dayName: d.dayName, variantId: o.VariantId, quantity: q, price: Number(o.Price), name: o.ProductName });
      } else chosen.delete(d.dayOfWeek);
      redraw();
    }
    qty.addEventListener('input', sync);
    if (pre) Promise.resolve().then(sync);
    return h('section', { class: 'card day-card' },
      h('h3', null, d.dayName),
      h('div', { class: 'dish-choices' }, radios),
      h('div', { class: 'day-qty' }, h('label', null, 'How many people', qty), clear));
  });

  const btn = h('button', { class: 'btn btn-primary btn-lg', type: 'submit' }, 'Submit this week');
  redraw();

  const form = h('form', {
    onSubmit: async (e) => {
      e.preventDefault(); err.hidden = true;
      const body = {
        department: department.value || undefined, deliveryAddress: address.value,
        deliveryTime: time.value, weekStartsOn: week.value, notes: notes.value || undefined,
        days: [...chosen.values()].map((c) => ({ dayOfWeek: c.dayOfWeek, variantId: c.variantId, quantity: c.quantity })),
      };
      if (!body.days.length) {
        err.textContent = 'Choose a meal and a number of people for at least one day. A week with no meals cannot be prepared.';
        err.hidden = false; return;
      }
      // Keep the filled week before sending them to sign in, so nobody fills it in twice.
      try { sessionStorage.setItem(DRAFT, JSON.stringify(body)); } catch { /* private mode: the form still works, it just is not remembered */ }
      if (state.me?.role !== 'customer') { navigate('#/login'); return; }
      btn.disabled = true;
      try {
        const t = await post('/api/me/team-orders', body);
        try { sessionStorage.removeItem(DRAFT); } catch { /* nothing to clean up */ }
        toast('Your week is in. We will confirm the total and payment with you.');
        navigate(`#/weekly/${t.TeamOrderId}`);
      } catch (ex) { err.textContent = describeError(ex); err.hidden = false; toastError(ex); } finally { btn.disabled = false; }
    },
  },
  h('div', { class: 'day-grid' }, dayCards),
  h('h2', null, 'Where and when'),
  field('Department or team', department, 'So we know who to hand it to on arrival.'),
  field('Deliver to', address),
  h('div', { class: 'two-up' }, field('Week starting', week, 'Meals are delivered on the days you chose, that week.'), field('Delivery time', time)),
  field('Anything we should know', notes, 'Allergies, a gate code, where to leave it.'),
  err, btn);

  return h('div', { class: 'wrap section' },
    h('h1', { class: 'page-title', tabindex: -1 }, 'Weekly team meals'),
    h('p', { class: 'lead' }, 'Fill in only the days you want. Prices are per head and the total is worked out as you go — nothing is charged here.'),
    state.me && state.me.role === 'customer'
      ? h('p', null, h('a', { href: '#/weekly-orders' }, 'See the weeks you have already sent →'))
      : h('p', { class: 'muted small' }, 'You can fill this in now; we will ask you to sign in when you submit, and your choices are kept.'),
    h('div', { class: 'checkout-grid' },
      form,
      h('aside', { class: 'card summary', 'aria-label': 'Week summary' },
        h('h2', null, 'Your week'),
        summary, totalLine,
        h('p', { class: 'muted small' }, 'Every price is recalculated on our server when you submit. Payment is arranged with you afterwards — by cash, GCash or bank transfer — exactly as before.'))));
}

/** The weeks this coordinator has sent, newest first. */
export async function weeklyOrdersView(navigate, page = 1) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to see your weekly orders');
  const data = await get('/api/me/team-orders', { page, pageSize: 10 });
  return h('div', { class: 'wrap section' },
    h('h1', { class: 'page-title', tabindex: -1 }, 'Your weekly orders'),
    h('p', null, h('a', { class: 'btn btn-primary', href: '#/weekly' }, 'Send another week')),
    data.rows.length ? h('ul', { class: 'order-list' }, data.rows.map((t) => h('li', null,
      h('a', { href: `#/weekly/${t.TeamOrderId}` },
        h('div', null, h('strong', null, `Week of ${fmtDate(t.WeekStartsOn)}`), ' ', teamBadge(t.Status)),
        h('div', { class: 'muted small' }, `${num(t.Days)} day(s) · delivered ${t.DeliveryTime} · ${money(t.WeekTotal)}`)))))
      : empty('You have not sent a weekly order yet.'));
}

export async function weeklyOrderView(navigate, id) {
  if (state.me?.role !== 'customer') return needCustomer(navigate, 'Sign in to see your weekly order');
  const t = await get(`/api/me/team-orders/${id}`);
  const repeat = h('button', { class: 'btn btn-ghost', type: 'button' }, 'Repeat on another week');
  const when = h('input', { type: 'date', 'aria-label': 'Week starting', min: new Date().toISOString().slice(0, 10) });
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  repeat.addEventListener('click', async () => {
    err.hidden = true;
    if (!when.value) { err.textContent = 'Choose the week it should start.'; err.hidden = false; return; }
    repeat.disabled = true;
    try {
      const n = await post(`/api/me/team-orders/${id}/repeat`, { weekStartsOn: when.value });
      toast('Sent again for that week.');
      navigate(`#/weekly/${n.TeamOrderId}`);
    } catch (e) { err.textContent = describeError(e); err.hidden = false; } finally { repeat.disabled = false; }
  });

  return h('div', { class: 'wrap narrow section' },
    h('h1', { class: 'page-title', tabindex: -1 }, `Week of ${fmtDate(t.WeekStartsOn)}`),
    h('p', null, teamBadge(t.Status), ' ',
      h('span', { class: 'muted small' }, `Sent ${fmtDateTime(t.SubmittedAt)}`)),
    t.Status === 'Submitted'
      ? h('div', { class: 'alert alert-info' }, 'We have your week. We will message you to confirm the total and arrange payment, and your meals move to confirmed once that is done.')
      : null,
    h('ul', { class: 'sum-list' }, t.days.map((d) => h('li', null,
      h('span', null, `${d.DayName}: ${d.Quantity} × `, h('small', null, d.ProductName),
        d.CurrentStatus ? h('span', null, ' ', statusBadge(d.CurrentStatus)) : null),
      h('span', null, money(d.Total ?? 0))))),
    h('div', { class: 'cart-total' }, h('span', null, `${num(t.Meals)} meals`), h('strong', null, money(t.WeekTotal))),
    h('dl', { class: 'dl' },
      h('dt', null, 'Deliver to'), h('dd', null, t.DeliveryAddress),
      h('dt', null, 'Delivery time'), h('dd', null, t.DeliveryTime),
      h('dt', null, 'Department'), h('dd', null, t.Department || '—'),
      h('dt', null, 'Payment'), h('dd', null, t.PaymentMethod || 'Arranged with you after we confirm')),
    h('section', { class: 'card' },
      h('h2', null, 'Need the same again?'),
      h('p', { class: 'muted small' }, 'We send one week at a time, so you can correct the headcount before each one — it always changes.'),
      err,
      h('div', { class: 'two-up' }, h('div', { class: 'field' }, h('label', null, 'Week starting'), when), h('div', { class: 'field' }, h('label', null, ' '), repeat))),
    h('p', null, h('a', { href: '#/weekly-orders' }, '← All your weekly orders')));
}

function readDraft() {
  try { return JSON.parse(sessionStorage.getItem(DRAFT) || '{}') || {}; } catch { return {}; }
}
