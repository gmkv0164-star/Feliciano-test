import { h, money, num, todayKey, fmtDateTime } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { dataTable, statusBadge, badge, empty } from '../../core/ui.js';
import { kpi, section } from '../common.js';

export default {
  id: 'dashboard', title: 'Dashboard',
  async render({ can, me }) {
    const [plan, sales, low, pending] = await Promise.allSettled([
      can('production', 'view') ? get('/api/m/production', { date: todayKey() }) : null,
      can('reports', 'view') ? get('/api/m/reports/summary') : null,
      can('inventory', 'view') ? get('/api/m/inventory', { low: 'true', pageSize: 8 }) : null,
      can('orders', 'view') ? get('/api/m/orders', { status: 'Pending', pageSize: 6 }) : null,
    ]);
    const ok = (r) => (r.status === 'fulfilled' ? r.value : null);
    const P = ok(plan); const S = ok(sales); const L = ok(low); const O = ok(pending);
    const short = P ? P.requirements.filter((r) => r.shortage > 0).length : 0;
    return h('div', { class: 'stack' },
      h('p', { class: 'lead-sm' }, `Welcome, ${me.displayName}.`),
      P ? section("Today's kitchen", h('div', { class: 'kpis' }, kpi('Orders to cook / pack', P.summary.orders), kpi('Party trays', P.summary.trays), kpi('Meal packs', P.summary.mealPacks), kpi('Servings', P.summary.totalServings), kpi('Ingredient shortages', short, short ? 'See Production' : 'None'), kpi('Awaiting confirmation', P.ordersAwaitingConfirmation)),
        h('p', null, h('a', { href: '#/production' }, 'Open today\u2019s production sheet \u2192'))) : null,
      S ? section('Sales', h('div', { class: 'kpis' }, kpi('Today', money(S.today.revenue), `Gross ${money(S.today.grossProfit)}`), kpi('This week', money(S.thisWeek.revenue), `Gross ${money(S.thisWeek.grossProfit)}`), kpi('This month', money(S.thisMonth.revenue), `Gross ${money(S.thisMonth.grossProfit)}`), kpi('Net profit estimate (30 days)', money(S.period.netProfitEstimate))),
        S.costCoverage.unitsWithoutRecipe ? h('div', { class: 'alert alert-warn' }, `${S.costCoverage.unitsWithoutRecipe} sold units have no recipe, so their costs count as zero. Add recipes for accurate profit.`) : null) : null,
      O ? section('Orders awaiting confirmation', O.rows.length ? dataTable({ columns: [{ key: 'OrderNo', label: 'Order' }, { key: 'CustomerName', label: 'Customer' }, { label: 'Delivery', render: (r) => fmtDateTime(r.DeliveryAt) }, { label: 'Status', render: (r) => statusBadge(r.CurrentStatus) }], rows: O.rows, onRow: () => { location.hash = '#/orders'; } }) : empty('No orders are waiting.')) : null,
      L ? section('Low stock', L.rows.length ? dataTable({ columns: [{ key: 'Name', label: 'Ingredient' }, { key: 'Category', label: 'Category' }, { label: 'On hand', num: true, render: (r) => `${num(r.OnHand)} ${r.BaseUnit}` }, { label: 'Par', num: true, render: (r) => `${num(r.ParLevel)} ${r.BaseUnit}` }], rows: L.rows }) : empty('Nothing is below its par level.')) : null);
  },
};
