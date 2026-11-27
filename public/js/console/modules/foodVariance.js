// Food cost variance: what the recipes say the kitchen used, against what actually left the shelf
// (waste, spoilage and stock that went missing between counts). Admin and superadmin only: it
// is cost data, and the server refuses staff whatever this screen does.
import { h, mount, money, num, todayKey } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { dataTable, badge, empty, spinner, errorBox } from '../../core/ui.js';
import { kpi, section } from '../common.js';

const FLAG = { check: ['Check', 'red'], watch: ['Watch', 'amber'], ok: ['OK', 'green'] };
const addDaysKey = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
// Quantities are stored in base units (g, ml, pc). Show kilos and litres when they read better.
function qty(v, unit) {
  const n = Number(v) || 0;
  if ((unit === 'g' || unit === 'ml') && Math.abs(n) >= 1000) return `${num(n / 1000, 2)} ${unit === 'g' ? 'kg' : 'L'}`;
  return `${num(n, 1)} ${unit}`;
}
const signed = (v, unit) => `${Number(v) > 0 ? '+' : ''}${qty(v, unit)}`;
const pct = (v) => (v === null || v === undefined ? '—' : `${num(v, 1)}%`);

export default {
  id: 'food-variance', title: 'Food cost variance', requires: ['reports', 'view'],
  async render() {
    const today = todayKey();
    const from = h('input', { type: 'date', value: addDaysKey(today, -6), 'aria-label': 'From' });
    const to = h('input', { type: 'date', value: today, 'aria-label': 'To' });
    const host = h('div', { class: 'stack' });
    const preset = (days, label) => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => { to.value = today; from.value = addDaysKey(today, -(days - 1)); load(); } }, label);

    async function load() {
      mount(host, spinner());
      try {
        const r = await get('/api/m/reports/food-variance', { from: from.value, to: to.value });
        const t = r.totals;
        const worst = r.rows.find((x) => x.gapValue > 0);
        mount(host,
          h('div', { class: 'kpis' },
            kpi('Expected food cost', money(t.expectedValue), r.sales ? `${num((t.expectedValue / r.sales) * 100, 1)}% of ${money(r.sales)} sales` : 'From recipes'),
            kpi('Actual food cost', money(t.actualValue), r.sales ? `${num((t.actualValue / r.sales) * 100, 1)}% of sales` : 'Recipes + losses'),
            kpi('Gap', money(t.gapValue), t.gapPct === null ? 'No recipe usage in this range' : `${pct(t.gapPct)} over the recipes`),
            kpi('Ingredients to check', t.toCheck, `More than ${r.thresholds.checkPct}% over`)),
          worst ? h('div', { class: 'alert alert-warn' }, h('strong', null, 'Biggest gap: '), `${worst.name}, ${qty(worst.gapQty, worst.unit)} more than the recipes call for (${money(worst.gapValue)}). Check portioning, the waste log and the last stock count.`) : null,
          r.rows.length ? dataTable({
            caption: 'Expected against actual ingredient use',
            columns: [
              { label: 'Ingredient', render: (x) => h('div', null, x.name, h('div', { class: 'small muted' }, x.category)) },
              { label: 'Expected', num: true, render: (x) => qty(x.expectedQty, x.unit) },
              { label: 'Waste', num: true, render: (x) => (x.wasteQty ? qty(x.wasteQty, x.unit) : '—') },
              { label: 'Spoilage', num: true, render: (x) => (x.spoilageQty ? qty(x.spoilageQty, x.unit) : '—') },
              { label: 'Count gap', num: true, render: (x) => (x.countGapQty ? signed(x.countGapQty, x.unit) : '—') },
              { label: 'Actual', num: true, render: (x) => qty(x.actualQty, x.unit) },
              { label: 'Cost of gap', num: true, render: (x) => money(x.gapValue) },
              { label: '%', num: true, render: (x) => pct(x.gapPct) },
              { label: '', render: (x) => badge(...FLAG[x.flag]) },
            ],
            rows: r.rows,
          }) : empty('No stock was used, wasted or adjusted in this range.'),
          section('How to read this',
            h('ul', { class: 'small' },
              h('li', null, h('strong', null, 'Expected'), ' is what the recipes deducted when orders started Preparing, less anything returned from cancelled orders.'),
              h('li', null, h('strong', null, 'Waste'), ' and ', h('strong', null, 'Spoilage'), ' are the write-offs recorded in Inventory.'),
              h('li', null, h('strong', null, 'Count gap'), ' comes from stock adjustments not tied to an order. When a count finds less than the system expected, the difference usually left the kitchen as larger portions. A minus means the count found extra.'),
              h('li', null, 'Every figure is priced at the cost of the lot it came from. Only as accurate as the stock counts: count often, and this report gets sharper.'))));
      } catch (e) { mount(host, errorBox(e)); }
    }
    from.addEventListener('change', load); to.addEventListener('change', load);
    load();
    return h('div', { class: 'stack' },
      h('div', { class: 'toolbar' }, h('label', { class: 'tb-label' }, 'From', from), h('label', { class: 'tb-label' }, 'To', to), preset(7, 'Last 7 days'), preset(30, 'Last 30 days')),
      host);
  },
};
