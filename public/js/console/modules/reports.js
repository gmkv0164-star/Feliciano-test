import { h, mount, money, num, todayKey } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { dataTable, badge, empty, spinner, errorBox } from '../../core/ui.js';
import { kpi, section, tabs } from '../common.js';

const NS = 'http://www.w3.org/2000/svg';
const svg = (tag, attrs, ...kids) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs || {})) e.setAttribute(k, v); for (const k of kids) e.append(k); return e; };

/** Accessible bar chart: revenue bars with gross-profit marker; a data table below carries the exact numbers. */
function chart(rows, label) {
  if (!rows.length) return empty('No sales in this range.');
  const W = 720, H = 220, P = { l: 56, r: 12, t: 12, b: 34 };
  const max = Math.max(...rows.map((r) => r.revenue), 1); const bw = (W - P.l - P.r) / rows.length;
  const g = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label, class: 'chart' });
  for (let i = 0; i <= 4; i++) {
    const y = P.t + (H - P.t - P.b) * (1 - i / 4);
    g.append(svg('line', { x1: P.l, x2: W - P.r, y1: y, y2: y, class: 'grid' }), (() => { const t = svg('text', { x: P.l - 6, y: y + 4, class: 'axis', 'text-anchor': 'end' }); t.textContent = num((max * i) / 4, 0); return t; })());
  }
  rows.forEach((r, i) => {
    const hRev = ((H - P.t - P.b) * r.revenue) / max; const gross = r.revenue - r.food - r.packaging - r.labor; const hG = Math.max(0, ((H - P.t - P.b) * gross) / max);
    const x = P.l + i * bw + bw * 0.15;
    g.append(svg('rect', { x, y: H - P.b - hRev, width: Math.max(2, bw * 0.7), height: hRev, rx: 2, class: 'bar' }), svg('rect', { x, y: H - P.b - hG, width: Math.max(2, bw * 0.7), height: hG, rx: 2, class: 'bar-gross' }));
    if (rows.length <= 16 || i % Math.ceil(rows.length / 12) === 0) { const t = svg('text', { x: x + bw * 0.35, y: H - 12, class: 'axis', 'text-anchor': 'middle' }); t.textContent = r.period.slice(rows.length > 0 && r.period.length === 10 ? 5 : 0); g.append(t); }
  });
  return h('figure', { class: 'chart-fig' }, g, h('figcaption', { class: 'muted small' }, 'Dark bar: revenue. Lighter bar: gross profit (revenue less food, packaging and labor).'));
}

export default {
  id: 'reports', title: 'Sales & profit', requires: ['reports', 'view'],
  async render() {
    const to = h('input', { type: 'date', value: todayKey(), 'aria-label': 'To date' });
    const from = h('input', { type: 'date', value: new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10), 'aria-label': 'From date' });
    const host = h('div');
    async function load() {
      mount(host, spinner());
      try {
        const r = await get('/api/m/reports/summary', { from: from.value, to: to.value });
        const seriesTable = (rows) => dataTable({ rows: [...rows].reverse(), columns: [{ key: 'period', label: 'Period' }, { label: 'Orders', num: true, render: (x) => x.orders }, { label: 'Revenue', num: true, render: (x) => money(x.revenue) }, { label: 'Food', num: true, render: (x) => money(x.food) }, { label: 'Packaging', num: true, render: (x) => money(x.packaging) }, { label: 'Labor', num: true, render: (x) => money(x.labor) }, { label: 'Gross profit', num: true, render: (x) => money(x.revenue - x.food - x.packaging - x.labor) }] });
        const grain = (rows, label) => h('div', { class: 'stack' }, chart(rows, label), seriesTable(rows));

        // Labor and overhead each have two possible homes: allocated per serving in a recipe, or
        // recorded in Expenses. Showing the split makes a cost booked in both places visible,
        // instead of it silently inflating cost and understating profit.
        const cs = r.costSources || {};
        const dc = cs.doubleCounted || {};
        const split = (fromRecipes, fromExpenses) => (fromRecipes || fromExpenses
          ? `${money(fromRecipes || 0)} recipes + ${money(fromExpenses || 0)} expenses` : null);
        const doubleCountAlert = (dc.labor || dc.overhead) ? h('div', { class: 'alert alert-warn' },
          h('strong', null, 'The same cost may be counted twice. '),
          dc.labor ? `Labor: ${money(cs.laborFromRecipes)} allocated per serving by recipes, plus ${money(cs.laborFromExpenses)} recorded in Expenses. ` : '',
          dc.overhead ? `Production overhead: ${money(cs.overheadFromRecipes)} allocated by recipes, plus ${money(cs.productionOverheadFromExpenses)} of gas and electricity in Expenses. ` : '',
          'Both are included in the figures above, so cost is overstated and profit understated. Give each cost one home: allocate it per serving in the recipe, or record it in Expenses — never both.') : null;

        mount(host,
          h('div', { class: 'kpis' }, kpi('Today', money(r.today.revenue)), kpi('This week', money(r.thisWeek.revenue)), kpi('This month', money(r.thisMonth.revenue))),
          section(`${r.range.from} to ${r.range.to}`, h('div', { class: 'kpis' }, kpi('Revenue', money(r.period.revenue)), kpi('Food cost', money(r.period.foodCost)), kpi('Packaging cost', money(r.period.packagingCost)), kpi('Labor cost', money(r.period.laborCost), split(cs.laborFromRecipes, cs.laborFromExpenses)), kpi('Overhead', money(r.period.overhead), split(cs.overheadFromRecipes, cs.overheadFromExpenses)), kpi('Gross profit', money(r.period.grossProfit)), kpi('Net profit estimate', money(r.period.netProfitEstimate), 'After overhead and expenses')),
            r.costCoverage.unitsWithoutRecipe ? h('div', { class: 'alert alert-warn' }, `${r.costCoverage.unitsWithoutRecipe} of ${r.costCoverage.unitsSold} sold units have no recipe, so their costs are counted as zero and profit is overstated.`) : null,
            doubleCountAlert,
            // Cash paid to suppliers, set apart from the profit figures on purpose. Food is
            // already charged above as the cost of goods on what was sold, so showing purchases
            // as another deduction would subtract the same peso twice. A month of stocking up
            // reads as high cash out and unchanged profit, which is the truth: the stock is
            // still on the shelf.
            r.purchases ? h('div', { class: 'stack-sm' },
              h('h3', null, 'Bought from suppliers'),
              h('div', { class: 'kpis' },
                kpi('Cash out', money(r.purchases.spent), `${r.purchases.orders} purchase order${r.purchases.orders === 1 ? '' : 's'} received`)),
              h('p', { class: 'muted small' }, r.purchases.note)) : null,
            h('p', { class: 'muted small' }, r.note)),
          tabs([{ label: 'Daily sales', render: () => grain(r.series.daily, 'Daily revenue and gross profit') }, { label: 'Weekly sales', render: () => grain(r.series.weekly, 'Weekly revenue and gross profit') }, { label: 'Monthly sales', render: () => grain(r.series.monthly, 'Monthly revenue and gross profit') },
            { label: 'Best-selling items', render: () => r.bestSellers.length ? dataTable({ rows: r.bestSellers, columns: [{ key: 'ProductName', label: 'Product' }, { label: 'Units', num: true, render: (b) => num(b.UnitsSold, 0) }, { label: 'Revenue', num: true, render: (b) => money(b.Revenue) }] }) : empty('No sales in this range.') },
            { label: 'Low-margin items', render: () => r.lowMarginItems.length ? h('div', { class: 'stack' }, h('p', { class: 'muted small' }, `Options with a margin below ${r.lowMarginThresholdPercent}% (change the threshold in Settings).`), dataTable({ rows: r.lowMarginItems, columns: [{ key: 'ProductName', label: 'Product' }, { key: 'Label', label: 'Option' }, { label: 'Price', num: true, render: (x) => money(x.price) }, { label: 'Total cost', num: true, render: (x) => money(x.totalCost) }, { label: 'Food cost %', num: true, render: (x) => `${num(x.foodCostPct, 1)}%` }, { label: 'Margin', num: true, render: (x) => badge(`${num(x.marginPct, 1)}%`, 'red') }] })) : empty('No items below the margin threshold (or no recipes yet).') }]));
      } catch (e) { mount(host, errorBox(e)); }
    }
    from.addEventListener('change', load); to.addEventListener('change', load); load();
    return h('div', { class: 'stack' }, h('div', { class: 'toolbar' }, h('label', { class: 'tb-label' }, 'From', from), h('label', { class: 'tb-label' }, 'To', to)), host);
  },
};
