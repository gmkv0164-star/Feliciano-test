'use strict';
const { toLocalDateKey, weekStartKey, monthKey } = require('../core/dates');
const { round2 } = require('../core/money');

/** rows: [{ at, revenue, food, packaging, labor, overhead }] */
function groupSales(rows, grain) {
  const keyOf = (r) => { const d = toLocalDateKey(r.at); return grain === 'week' ? weekStartKey(d) : grain === 'month' ? monthKey(d) : d; };
  const m = new Map();
  for (const r of rows) {
    const k = keyOf(r);
    const g = m.get(k) || { period: k, revenue: 0, food: 0, packaging: 0, labor: 0, overhead: 0, orders: 0 };
    g.revenue += r.revenue; g.food += r.food; g.packaging += r.packaging; g.labor += r.labor; g.overhead += r.overhead; g.orders += 1;
    m.set(k, g);
  }
  return [...m.values()].sort((a, b) => a.period.localeCompare(b.period)).map((g) => ({ ...g, revenue: round2(g.revenue), food: round2(g.food), packaging: round2(g.packaging), labor: round2(g.labor), overhead: round2(g.overhead) }));
}

/** operating = extra expenses from the Expenses table: { labor, other } */
function summarize(rows, operating = { labor: 0, other: 0 }) {
  const t = rows.reduce((a, r) => ({ revenue: a.revenue + r.revenue, food: a.food + r.food, packaging: a.packaging + r.packaging, labor: a.labor + r.labor, overhead: a.overhead + r.overhead }), { revenue: 0, food: 0, packaging: 0, labor: 0, overhead: 0 });
  const labor = t.labor + operating.labor;
  const overhead = t.overhead + operating.other;
  const grossProfit = t.revenue - t.food - t.packaging - labor;
  const netProfitEstimate = grossProfit - overhead;
  return { revenue: round2(t.revenue), foodCost: round2(t.food), packagingCost: round2(t.packaging), laborCost: round2(labor), overhead: round2(overhead), grossProfit: round2(grossProfit), netProfitEstimate: round2(netProfitEstimate) };
}

/**
 * Where the labor and overhead in summarize() came from, and whether a cost was counted twice.
 *
 * The system has two legitimate homes for the same peso. A recipe can allocate labor and
 * overhead per serving, which summarize() totals from the items sold; the Expenses screen can
 * also record labor, gas and electricity for the period. Recording one cost in both places
 * inflates cost and understates profit, and no amount of arithmetic can tell the difference
 * between that mistake and a genuine second cost (salaried staff who are not in any recipe).
 *
 * So this reports the two sources separately and flags the overlap rather than guessing. Rent
 * and other expenses are never allocated per serving, so they cannot overlap and are not flagged.
 *
 * Kept out of summarize() deliberately: that function's exact shape is asserted by the test
 * suite, and a reporting figure should not change shape because a diagnostic was added.
 */
function costSources(rows, operating = { labor: 0, other: 0, productionOverhead: 0 }) {
  const t = rows.reduce((a, r) => ({ labor: a.labor + r.labor, overhead: a.overhead + r.overhead }), { labor: 0, overhead: 0 });
  const laborFromExpenses = operating.labor || 0;
  const productionOverheadFromExpenses = operating.productionOverhead || 0;
  // Each order's labour is either the estimate (rate x servings, one person assumed) or what was
  // actually recorded (rate x servings x helpers). Never both: the actual replaces the estimate
  // the moment someone enters a headcount, because they are two measurements of the same labour.
  // Reporting the split is what makes the gap visible - if actual keeps landing above estimate,
  // the rate or the assumed headcount is wrong, and that is worth knowing before quoting again.
  const measured = rows.filter((r) => r.laborMeasured);
  const estimated = rows.filter((r) => !r.laborMeasured);
  return {
    laborFromRecipes: round2(t.labor),
    laborFromExpenses: round2(laborFromExpenses),
    laborActual: round2(measured.reduce((a, r) => a + r.labor, 0)),
    laborEstimated: round2(estimated.reduce((a, r) => a + r.labor, 0)),
    laborWouldHaveBeenEstimated: round2(measured.reduce((a, r) => a + (r.laborEstimate || 0), 0)),
    ordersWithLaborRecorded: measured.length,
    ordersAwaitingLabor: estimated.length,
    overheadFromRecipes: round2(t.overhead),
    overheadFromExpenses: round2(operating.other || 0),
    productionOverheadFromExpenses: round2(productionOverheadFromExpenses),
    doubleCounted: {
      labor: t.labor > 0 && laborFromExpenses > 0,
      overhead: t.overhead > 0 && productionOverheadFromExpenses > 0,
    },
  };
}
module.exports = { groupSales, summarize, costSources };
