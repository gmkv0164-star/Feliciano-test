'use strict';
const { buildPlan } = require('./productionPlanner');
const { dayRangeUtc, toLocalDateKey } = require('../core/dates');
const { validation } = require('../core/errors');
const { round3 } = require('../core/money');
const { p } = require('../infra/params');

class ProductionService {
  constructor({ db, recipes }) { this.db = db; this.recipes = recipes; }

  /** Consolidated kitchen plan for one delivery day. Contains no prices or costs (safe for staff). */
  async plan(dateStr) {
    const date = dateStr || toLocalDateKey(new Date());
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw validation({ date: 'Use the format YYYY-MM-DD.' });
    const { start, end } = dayRangeUtc(date);
    const items = await this.db.query(
      `SELECT o.OrderId, o.OrderNo, o.DeliveryAt, o.SpecialInstructions, o.CurrentStatus, c.Name AS CustomerName,
              oi.Quantity, oi.Pax, oi.Customization, oi.VariantLabel, oi.ProductName, v.ProductId, cat.Kind AS CategoryKind
         FROM dbo.Orders o JOIN dbo.Customers c ON c.CustomerId = o.CustomerId
         JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
         JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId JOIN dbo.Products pr ON pr.ProductId = v.ProductId JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
        WHERE o.DeliveryAt >= @s AND o.DeliveryAt < @e AND o.CurrentStatus IN ('Confirmed','Preparing','Packed')
        ORDER BY o.DeliveryAt, o.OrderId`, { s: p.dt(start), e: p.dt(end) });
    const pending = (await this.db.one(`SELECT COUNT(*) AS n FROM dbo.Orders WHERE DeliveryAt >= @s AND DeliveryAt < @e AND CurrentStatus = 'Pending'`, { s: p.dt(start), e: p.dt(end) })).n;
    const recipeMap = await this.recipes.loadForProducts(null, [...new Set(items.map((i) => i.ProductId))]);
    const ingredients = await this.recipes.ingredientsById(null);
    const onHand = await this.recipes.onHand(null);
    const full = buildPlan(items, recipeMap, ingredients, onHand);
    // Stock for orders already Preparing/Packed was deducted at that moment, so shortages are judged on Confirmed orders only.
    const confirmed = buildPlan(items.filter((i) => i.CurrentStatus === 'Confirmed'), recipeMap, ingredients, onHand);
    const confirmedNeed = new Map(confirmed.requirements.map((r) => [r.IngredientId, r.required]));
    const apply = (list) => list.map((r) => { const need = confirmedNeed.get(r.IngredientId) || 0; return { ...r, onHand: round3(onHand.get(r.IngredientId) || 0), shortage: round3(Math.max(0, need - (onHand.get(r.IngredientId) || 0))) }; });
    for (const k of ['prepList', 'riceRequirements', 'sauceAndSideRequirements', 'packagingRequirements', 'requirements']) full[k] = apply(full[k]);
    return { date, ...full, ordersAwaitingConfirmation: pending };
  }
}
module.exports = { ProductionService };
