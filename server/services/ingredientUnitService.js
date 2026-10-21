'use strict';
/**
 * Purchase units and base-unit restatement.
 *
 * dbo.IngredientUnits answers one question - how many base units are in one of these - and the
 * ordinary CRUD for it is handled by the generic ResourceService. Two operations are not ordinary
 * and live here instead:
 *
 *   setDefault      a filtered unique index allows one default per ingredient, so switching has to
 *                   clear the old one and set the new one in a single transaction. Done through
 *                   generic CRUD it would just fail with a raw constraint violation.
 *
 *   changeBaseUnit  rewrites every quantity ever recorded against an ingredient. Allowed, because
 *                   a base unit chosen wrongly at creation has to be fixable, but only as a
 *                   restatement: a factor is required, everything moves together, and the result
 *                   is checked before it commits.
 */
const { validateObject, validateId } = require('../core/validate');
const { validation, conflict, notFound } = require('../core/errors');
const { UNITS } = require('../core/constants');
const { p } = require('../infra/params');

// Half a percent. Multiplying a quantity by a factor and dividing a cost by the same factor is
// value-neutral in exact arithmetic, but the columns are fixed-point - quantities to three
// decimals, costs to six - so a little rounding is unavoidable and acceptable. Anything beyond
// this is not rounding; it is a wrong factor or a precision loss big enough to matter, and the
// transaction is rolled back rather than committed and discovered later.
const VALUE_DRIFT_TOLERANCE = 0.005;

const BASE_UNIT_SCHEMA = {
  baseUnit: { type: 'enum', values: UNITS, required: true },
  factor: { type: 'decimal', required: true, min: 0.00000001, max: 10000000, scale: 8 },
  reason: { type: 'text', max: 400, nullable: true },
};

class IngredientUnitService {
  constructor({ db, audit }) { this.db = db; this.audit = audit; }

  /** The units one ingredient may be counted in, for the quantity dropdowns. */
  async forIngredient(rawId) {
    const id = validateId(rawId);
    const ing = await this.db.one('SELECT IngredientId, Name, BaseUnit FROM dbo.Ingredients WHERE IngredientId = @i', { i: p.int(id) });
    if (!ing) throw notFound();
    const rows = await this.db.query(
      `SELECT IngredientUnitId, UnitLabel, BaseQtyPerUnit, IsDefault
         FROM dbo.IngredientUnits WHERE IngredientId = @i AND IsActive = 1
        ORDER BY IsDefault DESC, BaseQtyPerUnit`, { i: p.int(id) });
    return { ingredient: ing, baseUnit: ing.BaseUnit, units: rows };
  }

  async setDefault(actor, rawId, ip) {
    const id = validateId(rawId);
    return this.db.tx(async (t) => {
      const u = await t.one(
        `SELECT iu.IngredientUnitId, iu.IngredientId, iu.UnitLabel, i.Name AS IngredientName
           FROM dbo.IngredientUnits iu JOIN dbo.Ingredients i ON i.IngredientId = iu.IngredientId
          WHERE iu.IngredientUnitId = @id AND iu.IsActive = 1`, { id: p.int(id) });
      if (!u) throw notFound();
      // Clear first, then set. The unique index is filtered on IsDefault = 1 AND IsActive = 1, so
      // doing it the other way round would collide with the row being replaced.
      await t.query('UPDATE dbo.IngredientUnits SET IsDefault = 0 WHERE IngredientId = @i AND IsDefault = 1', { i: p.int(u.IngredientId) });
      await t.query('UPDATE dbo.IngredientUnits SET IsDefault = 1 WHERE IngredientUnitId = @id', { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'ingredientUnits.setDefault', entityType: 'ingredientUnits', entityId: id,
        summary: { ingredient: u.IngredientName, unit: u.UnitLabel }, ip });
      return { IngredientUnitId: id, IsDefault: true };
    });
  }

  /**
   * Shows what a base-unit change would touch, without changing anything.
   * The console calls this first so the person sees the row counts and the before/after figures
   * before committing to a rewrite of the ledger.
   */
  async previewBaseUnit(rawId, query = {}) {
    const id = validateId(rawId);
    const factor = Number(query.factor);
    const ing = await this.db.one('SELECT IngredientId, Name, BaseUnit, UnitCost, ParLevel FROM dbo.Ingredients WHERE IngredientId = @i', { i: p.int(id) });
    if (!ing) throw notFound();
    const counts = await this.db.one(
      `SELECT
         (SELECT COUNT(*) FROM dbo.IngredientLots WHERE IngredientId = @i)   AS Lots,
         (SELECT COUNT(*) FROM dbo.StockMovements WHERE IngredientId = @i)   AS Movements,
         (SELECT COUNT(*) FROM dbo.RecipeLines    WHERE IngredientId = @i)   AS RecipeLines,
         (SELECT COUNT(*) FROM dbo.IngredientUnits WHERE IngredientId = @i)  AS Units,
         (SELECT ISNULL(SUM(QtyRemainingBase * UnitCostBase), 0) FROM dbo.IngredientLots WHERE IngredientId = @i) AS StockValue`,
      { i: p.int(id) });
    const ok = Number.isFinite(factor) && factor > 0;
    return {
      ingredient: { IngredientId: ing.IngredientId, Name: ing.Name, BaseUnit: ing.BaseUnit, UnitCost: Number(ing.UnitCost), ParLevel: Number(ing.ParLevel) },
      counts,
      factor: ok ? factor : null,
      after: ok ? { UnitCost: Number(ing.UnitCost) / factor, ParLevel: Number(ing.ParLevel) * factor } : null,
      stockValue: Number(counts.StockValue),
      rowsAffected: Number(counts.Lots) + Number(counts.Movements) + Number(counts.RecipeLines) + Number(counts.Units) + 1,
    };
  }

  /**
   * Restates an ingredient into a different base unit.
   *
   * `factor` is how many of the NEW base unit fit in one of the OLD. Sauce measured in ml and
   * moved to g needs its density: 1 ml is 1.15 g, so factor = 1.15. Quantities multiply by it and
   * costs divide by it, which is why the value of the stock does not move - and that is exactly
   * what the check at the end tests. If the value moved, the factor was wrong.
   */
  async changeBaseUnit(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(BASE_UNIT_SCHEMA, input);
    return this.db.tx(async (t) => {
      const ing = await t.one(
        'SELECT IngredientId, Name, BaseUnit, UnitCost, ParLevel FROM dbo.Ingredients WITH (UPDLOCK, HOLDLOCK) WHERE IngredientId = @i',
        { i: p.int(id) });
      if (!ing) throw notFound();
      if (ing.BaseUnit === v.baseUnit) throw validation({ baseUnit: `${ing.Name} is already measured in ${ing.BaseUnit}.` });

      const before = await t.one(
        `SELECT
           (SELECT COUNT(*) FROM dbo.IngredientLots   WHERE IngredientId = @i) AS Lots,
           (SELECT COUNT(*) FROM dbo.StockMovements   WHERE IngredientId = @i) AS Movements,
           (SELECT COUNT(*) FROM dbo.RecipeLines      WHERE IngredientId = @i) AS RecipeLines,
           (SELECT COUNT(*) FROM dbo.IngredientUnits  WHERE IngredientId = @i) AS Units,
           (SELECT ISNULL(SUM(QtyRemainingBase * UnitCostBase), 0) FROM dbo.IngredientLots WHERE IngredientId = @i) AS StockValue`,
        { i: p.int(id) });

      const f = { f: p.dec(v.factor), i: p.int(id) };
      await t.query('UPDATE dbo.IngredientLots SET QtyReceivedBase = QtyReceivedBase * @f, QtyRemainingBase = QtyRemainingBase * @f, UnitCostBase = UnitCostBase / @f WHERE IngredientId = @i', f);
      await t.query('UPDATE dbo.StockMovements SET Quantity = Quantity * @f WHERE IngredientId = @i', f);
      await t.query('UPDATE dbo.RecipeLines SET Quantity = Quantity * @f WHERE IngredientId = @i', f);
      await t.query('UPDATE dbo.IngredientUnits SET BaseQtyPerUnit = BaseQtyPerUnit * @f WHERE IngredientId = @i', f);
      await t.query('UPDATE dbo.Ingredients SET BaseUnit = @u, UnitCost = UnitCost / @f, ParLevel = ParLevel * @f WHERE IngredientId = @i',
        { u: v.baseUnit, f: p.dec(v.factor), i: p.int(id) });

      // The test. Multiplying quantities and dividing costs by the same number cannot change what
      // the stock is worth, so if it has moved by more than rounding can explain, the factor was
      // wrong or the columns could not hold the result. Throwing here rolls back every statement
      // above, including the ones that already ran.
      const after = await t.one(
        'SELECT ISNULL(SUM(QtyRemainingBase * UnitCostBase), 0) AS StockValue FROM dbo.IngredientLots WHERE IngredientId = @i',
        { i: p.int(id) });
      const was = Number(before.StockValue); const now = Number(after.StockValue);
      if (was > 0) {
        const drift = Math.abs(now - was) / was;
        if (drift > VALUE_DRIFT_TOLERANCE) {
          throw conflict(
            `Refused: restating ${ing.Name} at a factor of ${v.factor} would change the value of the stock on hand from ${was.toFixed(2)} to ${now.toFixed(2)}. Multiplying the quantities and dividing the costs by the same number should leave it unchanged, so the factor is wrong. Nothing has been altered.`);
        }
      }

      await t.query(
        `INSERT INTO dbo.IngredientUnitChanges
           (IngredientId, OldBaseUnit, NewBaseUnit, Factor, LotsRestated, MovementsRestated,
            RecipeLinesRestated, UnitsRestated, Reason, ChangedByAccountId)
         VALUES (@i, @o, @n, @f, @l, @m, @r, @u, @why, @a)`,
        { i: p.int(id), o: ing.BaseUnit, n: v.baseUnit, f: p.dec(v.factor),
          l: p.int(before.Lots), m: p.int(before.Movements), r: p.int(before.RecipeLines), u: p.int(before.Units),
          why: p.str(v.reason ?? null), a: p.int(actor.AccountId) });

      await this.audit.record(t, { actor, action: 'ingredients.changeBaseUnit', entityType: 'ingredients', entityId: id,
        summary: { ingredient: ing.Name, from: ing.BaseUnit, to: v.baseUnit, factor: v.factor,
          rows: Number(before.Lots) + Number(before.Movements) + Number(before.RecipeLines) + Number(before.Units) + 1,
          stockValueBefore: was, stockValueAfter: now, reason: v.reason }, ip });

      return {
        IngredientId: id, from: ing.BaseUnit, to: v.baseUnit, factor: v.factor,
        restated: { lots: Number(before.Lots), movements: Number(before.Movements), recipeLines: Number(before.RecipeLines), units: Number(before.Units) },
        stockValueBefore: was, stockValueAfter: now,
      };
    });
  }
}

module.exports = { IngredientUnitService, VALUE_DRIFT_TOLERANCE };
