'use strict';
const { groupSales, summarize, costSources } = require('./reportMath');
const { toLocalDateKey, dayRangeUtc, weekStartKey, monthKey } = require('../core/dates');
const { validation } = require('../core/errors');
const { round2 } = require('../core/money');
const { p } = require('../infra/params');

class ReportService {
  constructor({ db, recipeService, settings }) { Object.assign(this, { db, recipeService, settings }); }

  /** Sales, cost and profit. Costs are standard recipe costs of the items sold plus logged operating expenses. */
  async summary(query) {
    const today = toLocalDateKey(new Date());
    const dOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
    const to = dOk(query.to) ? query.to : today;
    const from = dOk(query.from) ? query.from : toLocalDateKey(new Date(Date.now() - 29 * 86400000));
    if (from > to) throw validation({ from: 'Start date must not be after the end date.' });
    if ((new Date(to) - new Date(from)) / 86400000 > 400) throw validation({ from: 'Choose a range of at most 400 days.' });

    const fetchFrom = [from, monthKey(today) + '-01', weekStartKey(today)].sort()[0];
    const { start } = dayRangeUtc(fetchFrom);
    const { end } = dayRangeUtc(to > today ? to : today);
    const unit = await this.recipeService.unitCostMap();
    const lines = await this.db.query(
      // Written out rather than interpolated from NON_SALES_STATUSES: the SQL-injection audit
      // pins every ${} that may appear in a query, and a literal needs no exception. Keep this
      // list and NON_SALES_STATUSES in core/constants.js in step.
      `SELECT o.OrderId, o.OrderDate, o.LaborerCount, o.LaborCost, oi.VariantId, oi.Quantity, oi.LineTotal
         FROM dbo.Orders o JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
        WHERE o.CurrentStatus NOT IN ('Pending', 'Cancelled', 'Refunded') AND o.OrderDate >= @s AND o.OrderDate < @e`, { s: p.dt(start), e: p.dt(end) });
    const perOrder = new Map(); let unitsNoCost = 0; let unitsTotal = 0;
    for (const l of lines) {
      const o = perOrder.get(l.OrderId) || { at: l.OrderDate, revenue: 0, food: 0, packaging: 0, labor: 0, overhead: 0, laborMeasured: l.LaborerCount !== null, laborActual: Number(l.LaborCost ?? 0) };
      const c = unit.get(l.VariantId);
      o.revenue += Number(l.LineTotal); unitsTotal += l.Quantity;
      if (c) { o.food += c.food * l.Quantity; o.packaging += c.packaging * l.Quantity; o.labor += c.labor * l.Quantity; o.overhead += c.overhead * l.Quantity; } else unitsNoCost += l.Quantity;
      perOrder.set(l.OrderId, o);
    }
    // Swap the estimate for what was actually paid, wherever a headcount has been recorded. The
    // estimate is kept alongside as laborEstimate so the report can show the gap between what a
    // tray was priced to cost in labour and what it really took.
    const rows = [...perOrder.values()].map((o) => (o.laborMeasured
      ? { ...o, laborEstimate: round2(o.labor), labor: o.laborActual }
      : { ...o, laborEstimate: round2(o.labor) }));
    const inRange = rows.filter((r) => { const k = toLocalDateKey(r.at); return k >= from && k <= to; });
    const key = (r) => toLocalDateKey(r.at);
    const kpi = (pred) => summarize(rows.filter((r) => pred(key(r))));
    const exp = await this.db.query(`SELECT Category, SUM(Amount) AS Amt FROM dbo.Expenses WHERE ExpenseDate >= @f AND ExpenseDate <= @t GROUP BY Category`, { f: p.date(from), t: p.date(to) });
    // productionOverhead is the slice of "other" that recipes may also allocate per serving
    // (gas and electricity). Rent and miscellaneous costs are never allocated, so they cannot
    // overlap and must not raise a double-counting warning.
    const operating = { labor: 0, other: 0, productionOverhead: 0 };
    for (const e of exp) {
      const amount = Number(e.Amt);
      if (e.Category === 'labor') operating.labor += amount;
      else {
        operating.other += amount;
        if (e.Category === 'gas' || e.Category === 'electricity') operating.productionOverhead += amount;
      }
    }

    // What actually left the bank for stock in this range.
    //
    // Reported BESIDE profit, never inside it. Food already reaches the figures above as the
    // cost of goods on what was sold, so subtracting purchases as well would charge the same
    // peso twice - the exact mistake the double-counting guard exists to catch. A month where
    // the shop stocked up looks expensive in cash and unchanged in profit, which is correct:
    // the stock is still on the shelf and becomes a cost when it is cooked and sold.
    const buys = await this.db.one(
      `SELECT ISNULL(SUM(pol.Quantity * pol.UnitPrice), 0) AS Spent,
              COUNT(DISTINCT po.PurchaseOrderId) AS Orders
         FROM dbo.PurchaseOrders po
         JOIN dbo.PurchaseOrderLines pol ON pol.PurchaseOrderId = po.PurchaseOrderId
        WHERE po.Status = 'Received' AND po.ReceivedAt >= @s AND po.ReceivedAt < @e`,
      { s: p.dt(dayRangeUtc(from).start), e: p.dt(dayRangeUtc(to).end) });
    const purchases = {
      spent: round2(Number(buys.Spent)),
      orders: Number(buys.Orders),
      note: 'Cash paid to suppliers for stock received in this range. Not deducted from profit: food is already charged as the cost of goods on what was sold, and stock not yet cooked is still on the shelf.',
    };

    const best = await this.db.query(
      `SELECT TOP 10 oi.ProductName, SUM(oi.Quantity) AS UnitsSold, SUM(oi.LineTotal) AS Revenue FROM dbo.Orders o JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
        WHERE o.CurrentStatus NOT IN ('Pending', 'Cancelled', 'Refunded') AND o.OrderDate >= @s AND o.OrderDate < @e GROUP BY oi.ProductName ORDER BY SUM(oi.LineTotal) DESC`, { s: p.dt(dayRangeUtc(from).start), e: p.dt(dayRangeUtc(to).end) });
    const threshold = await this.settings.getInt('reports.low_margin_percent');
    const lowMargin = [...unit.values()].filter((c) => c.marginPct !== null && c.marginPct < threshold).sort((a, b) => a.marginPct - b.marginPct)
      .map((c) => ({ ProductName: c.ProductName, Label: c.Label, price: c.price, totalCost: c.total, marginPct: c.marginPct, foodCostPct: c.foodCostPct }));
    const wk = weekStartKey(today); const mo = monthKey(today);
    return {
      range: { from, to },
      today: kpi((k) => k === today), thisWeek: kpi((k) => k >= wk && k <= today), thisMonth: kpi((k) => monthKey(k) === mo),
      period: summarize(inRange, operating),
      costSources: costSources(inRange, operating),
      purchases,
      series: { daily: groupSales(inRange, 'day'), weekly: groupSales(inRange, 'week'), monthly: groupSales(inRange, 'month') },
      bestSellers: best.map((b) => ({ ProductName: b.ProductName, UnitsSold: b.UnitsSold, Revenue: round2(b.Revenue) })),
      lowMarginItems: lowMargin, lowMarginThresholdPercent: threshold,
      costCoverage: { unitsSold: unitsTotal, unitsWithoutRecipe: unitsNoCost },
      note: 'Costs are standard recipe costs of items sold (food, packaging and overhead allocations) plus expenses logged in the range. Items without a recipe count as zero cost. Labour is the rate per pax stamped on each order when it was placed; once a headcount is recorded for an order, what those helpers cost replaces the estimate for that order rather than adding to it.',
    };
  }
}
module.exports = { ReportService };
