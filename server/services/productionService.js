'use strict';
const { buildPlan, flagStock, buildOutlook } = require('./productionPlanner');
const { dayRangeUtc, toLocalDateKey } = require('../core/dates');
const { validation } = require('../core/errors');
const { round3 } = require('../core/money');
const { p } = require('../infra/params');

const MAX_LOOKAHEAD_DAYS = 14;
const dateKeyOf = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : (d ? String(d).slice(0, 10) : null));
const addDays = (key, n) => { const d = new Date(`${key}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };

class ProductionService {
  constructor({ db, recipes, lots = null }) { this.db = db; this.recipes = recipes; this.lots = lots; }

  /**
   * Stock the kitchen can actually cook with: usable lots (expired lots excluded), plus how much
   * is expired. Falls back to the raw ledger only where no lot repository is wired (tests, preview).
   */
  async stock() {
    if (!this.lots) return { usable: await this.recipes.onHand(null), expired: new Map() };
    const balances = await this.lots.balances(null);
    return {
      usable: new Map([...balances].map(([k, v]) => [k, v.usable])),
      expired: new Map([...balances].map(([k, v]) => [k, v.expired])),
    };
  }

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
    const { usable, expired } = await this.stock();
    const full = buildPlan(items, recipeMap, ingredients, usable);
    // Stock for orders already Preparing/Packed was deducted at that moment, so shortages are judged on Confirmed orders only.
    const confirmed = buildPlan(items.filter((i) => i.CurrentStatus === 'Confirmed'), recipeMap, ingredients, usable);
    const confirmedNeed = new Map(confirmed.requirements.map((r) => [r.IngredientId, r.required]));
    const apply = (list) => list.map((r) => {
      const need = confirmedNeed.get(r.IngredientId) || 0;
      const have = usable.get(r.IngredientId) || 0;
      return { ...r, onHand: round3(have), expired: round3(expired.get(r.IngredientId) || 0), shortage: round3(Math.max(0, need - have)) };
    });
    for (const k of ['prepList', 'riceRequirements', 'sauceAndSideRequirements', 'packagingRequirements', 'requirements']) full[k] = apply(full[k]);
    return { date, ...flagStock(full, recipeMap), ordersAwaitingConfirmation: pending };
  }

  /**
   * Look-ahead: every delivery day from today for `days` days, with order counts by status and
   * running-stock shortages. Answers "what is coming?" before the day arrives. No prices or costs.
   */
  async upcoming(daysRaw) {
    const days = Math.min(MAX_LOOKAHEAD_DAYS, Math.max(1, parseInt(daysRaw, 10) || 7));
    const from = toLocalDateKey(new Date());
    const keys = Array.from({ length: days }, (_, i) => addDays(from, i));
    const { start } = dayRangeUtc(keys[0]);
    const { end } = dayRangeUtc(keys[keys.length - 1]);
    const items = await this.db.query(
      `SELECT o.OrderId, o.OrderNo, o.DeliveryAt, o.SpecialInstructions, o.CurrentStatus, c.Name AS CustomerName,
              oi.Quantity, oi.Pax, oi.Customization, oi.VariantLabel, oi.ProductName, v.ProductId, cat.Kind AS CategoryKind
         FROM dbo.Orders o JOIN dbo.Customers c ON c.CustomerId = o.CustomerId
         JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
         JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId JOIN dbo.Products pr ON pr.ProductId = v.ProductId JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
        -- Pending is included on purpose: the look-ahead exists to show orders before anyone accepts them.
        WHERE o.DeliveryAt >= @s AND o.DeliveryAt < @e AND o.CurrentStatus IN ('Pending','Confirmed','Preparing','Packed')
        ORDER BY o.DeliveryAt, o.OrderId`, { s: p.dt(start), e: p.dt(end) });
    const recipeMap = await this.recipes.loadForProducts(null, [...new Set(items.map((i) => i.ProductId))]);
    const ingredients = await this.recipes.ingredientsById(null);
    const lotsByIngredient = new Map();
    if (this.lots) {
      for (const l of await this.lots.openLots(null)) {
        if (!lotsByIngredient.has(l.IngredientId)) lotsByIngredient.set(l.IngredientId, []);
        lotsByIngredient.get(l.IngredientId).push({ qty: Number(l.QtyRemainingBase), expiresOn: dateKeyOf(l.ExpiresOn), receivedOn: dateKeyOf(l.ReceivedOn) });
      }
    } else {
      // No lots (tests, preview): treat the ledger balance as one lot that never expires.
      for (const [id, q] of await this.recipes.onHand(null)) lotsByIngredient.set(id, [{ qty: Number(q), expiresOn: null, receivedOn: null }]);
    }
    const byDay = new Map(keys.map((k) => [k, []]));
    for (const it of items) { const k = toLocalDateKey(it.DeliveryAt); if (byDay.has(k)) byDay.get(k).push(it); }
    return { from, days, outlook: buildOutlook(keys.map((k) => ({ date: k, items: byDay.get(k) })), recipeMap, ingredients, lotsByIngredient) };
  }
}
module.exports = { ProductionService };
