'use strict';
/**
 * Food cost variance: recipe (expected) usage against what actually left the shelf.
 * The reasoning behind each figure is in buildVariance (scheduleMath.js).
 */
const { validation } = require('../core/errors');
const { toLocalDateKey, dayRangeUtc } = require('../core/dates');
const { p } = require('../infra/params');
const { round2 } = require('../core/money');
const { isDateKey, addDays, daySpan, buildVariance } = require('./scheduleMath');

const MAX_DAYS = 92; // one quarter: long enough for a monthly review, short enough to stay fast

class FoodVarianceService {
  constructor({ db }) { this.db = db; }

  /** Reads ?from=YYYY-MM-DD&to=YYYY-MM-DD (business days, inclusive). Defaults to the last 7 days. */
  range(query = {}) {
    const today = toLocalDateKey(new Date());
    const to = query.to === undefined || query.to === '' ? today : query.to;
    const from = query.from === undefined || query.from === '' ? addDays(to, -6) : query.from;
    const errors = {};
    if (!isDateKey(from)) errors.from = 'Use a date like 2026-11-01.';
    if (!isDateKey(to)) errors.to = 'Use a date like 2026-11-07.';
    if (!Object.keys(errors).length) {
      if (from > to) errors.from = 'The start date must be on or before the end date.';
      else if (daySpan(from, to) > MAX_DAYS) errors.to = `Choose a range of ${MAX_DAYS} days or fewer.`;
    }
    if (Object.keys(errors).length) throw validation(errors);
    return { from, to, start: dayRangeUtc(from).start, end: dayRangeUtc(to).end };
  }

  async report(query) {
    const { from, to, start, end } = this.range(query);
    // One pass over the ledger for the period. Every movement is priced at the cost of the lot
    // it came from; a movement with no lot (older data) falls back to the ingredient's cost.
    // Durable items (chafing dishes, urns) are excluded: they are reused, never eaten.
    const rows = await this.db.query(
      `SELECT i.IngredientId, i.Name, i.Category, i.BaseUnit,
              SUM(CASE WHEN m.MovementType = 'used' THEN -m.Quantity ELSE 0 END) AS UsedQty,
              SUM(CASE WHEN m.MovementType = 'used' THEN -m.Quantity * x.Cost ELSE 0 END) AS UsedValue,
              SUM(CASE WHEN m.MovementType = 'adjustment' AND m.OrderId IS NOT NULL THEN m.Quantity ELSE 0 END) AS ReturnedQty,
              SUM(CASE WHEN m.MovementType = 'adjustment' AND m.OrderId IS NOT NULL THEN m.Quantity * x.Cost ELSE 0 END) AS ReturnedValue,
              SUM(CASE WHEN m.MovementType = 'waste' THEN -m.Quantity ELSE 0 END) AS WasteQty,
              SUM(CASE WHEN m.MovementType = 'waste' THEN -m.Quantity * x.Cost ELSE 0 END) AS WasteValue,
              SUM(CASE WHEN m.MovementType = 'spoilage' THEN -m.Quantity ELSE 0 END) AS SpoilageQty,
              SUM(CASE WHEN m.MovementType = 'spoilage' THEN -m.Quantity * x.Cost ELSE 0 END) AS SpoilageValue,
              SUM(CASE WHEN m.MovementType = 'adjustment' AND m.OrderId IS NULL THEN m.Quantity ELSE 0 END) AS CountAdjQty,
              SUM(CASE WHEN m.MovementType = 'adjustment' AND m.OrderId IS NULL THEN m.Quantity * x.Cost ELSE 0 END) AS CountAdjValue
         FROM dbo.StockMovements m
         JOIN dbo.Ingredients i ON i.IngredientId = m.IngredientId
         LEFT JOIN dbo.IngredientLots l ON l.LotId = m.LotId
         CROSS APPLY (SELECT COALESCE(l.UnitCostBase, i.UnitCost) AS Cost) x
        WHERE m.CreatedAt >= @s AND m.CreatedAt < @e
          AND m.MovementType IN ('used', 'adjustment', 'waste', 'spoilage')
          AND i.IsDurable = 0
        GROUP BY i.IngredientId, i.Name, i.Category, i.BaseUnit`,
      { s: p.dt(start), e: p.dt(end) });
    // Sales in the same window put the gap in proportion. Same rule as Sales & profit:
    // Pending, Cancelled and Refunded orders are not sales.
    const sales = await this.db.one(
      `SELECT ISNULL(SUM(Total), 0) AS Sales FROM dbo.Orders
        WHERE DeliveryAt >= @s AND DeliveryAt < @e AND CurrentStatus NOT IN ('Pending', 'Cancelled', 'Refunded')`,
      { s: p.dt(start), e: p.dt(end) });
    return { from, to, sales: round2(Number(sales?.Sales || 0)), ...buildVariance(rows) };
  }
}

module.exports = { FoodVarianceService, MAX_DAYS };
