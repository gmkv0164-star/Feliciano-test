'use strict';
/**
 * Supplier prices flowing through to what things cost.
 *
 * A supplier raising a price is the start of a chain: the quoted price changes, the ingredient's
 * standard cost follows it, every recipe that uses the ingredient costs more, and every variant's
 * margin moves. None of that should happen silently, and none of it should happen without someone
 * seeing the margins first - so this is two steps. `impact` works out the whole chain and changes
 * nothing; `apply` writes it.
 *
 * Which supplier sets the cost: the one marked preferred. A price from any other supplier is
 * recorded, because knowing what the alternatives quote is useful, but it does not move the
 * costing. That keeps one obvious answer to "where did this ingredient's cost come from".
 *
 * Deliberately NOT here: posting purchases into dbo.Expenses. Food already reaches Sales & profit
 * as the cost of goods on what was sold, so an expense row for the same purchase would subtract
 * the same peso twice. What money left the bank is reported separately - see ReportService.
 */
const { validateObject } = require('../core/validate');
const { validation, notFound } = require('../core/errors');
const { costVariant } = require('./costing');
const { round2 } = require('../core/money');
const { p } = require('../infra/params');
const { inList } = require('../infra/sqlutil');

const CHANGE_SCHEMA = {
  supplierIngredientId: { type: 'int', required: true, min: 1 },
  unitPrice: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 4 },
};

function parseChanges(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 200) {
    throw validation({ changes: 'Send between 1 and 200 price changes.' });
  }
  const out = raw.map((c, i) => {
    try { return validateObject(CHANGE_SCHEMA, c); } catch (e) { e.details = { [`changes[${i}]`]: e.details }; throw e; }
  });
  if (new Set(out.map((c) => c.supplierIngredientId)).size !== out.length) {
    throw validation({ changes: 'Each supplier item can appear only once.' });
  }
  return out;
}

class SupplierSyncService {
  constructor({ db, recipes, settings, audit }) { Object.assign(this, { db, recipes, settings, audit }); }

  /** The supplier rows being requoted, with the purchase unit their price is quoted in. */
  async _loadItems(exec, ids) {
    const l = inList('sq', ids);
    const rows = await (exec || this.db).query(
      `SELECT si.SupplierIngredientId, si.SupplierId, s.Name AS SupplierName,
              si.IngredientId, i.Name AS IngredientName, i.BaseUnit, i.UnitCost AS CurrentBaseCost,
              si.UnitPrice AS CurrentPrice, si.IsPreferred,
              si.IngredientUnitId, iu.UnitLabel, iu.BaseQtyPerUnit
         FROM dbo.SupplierIngredients si
         JOIN dbo.Suppliers s ON s.SupplierId = si.SupplierId
         JOIN dbo.Ingredients i ON i.IngredientId = si.IngredientId
         LEFT JOIN dbo.IngredientUnits iu ON iu.IngredientUnitId = si.IngredientUnitId
        WHERE si.SupplierIngredientId IN (${l.sql})`, l.params);
    if (rows.length !== ids.length) throw notFound('One of those supplier items no longer exists.');
    return rows;
  }

  /**
   * What the requote would do. Writes nothing.
   *
   * A price quoted per sack is divided by what the sack holds before it can be compared with a
   * cost per gram. That conversion is the whole reason IngredientUnits exists, and getting it
   * wrong by a factor of a thousand is the mistake this guards against.
   */
  async requoteImpact(input) {
    const changes = parseChanges(input && input.changes);
    const items = await this._loadItems(null, changes.map((c) => c.supplierIngredientId));
    const byId = new Map(items.map((r) => [r.SupplierIngredientId, r]));

    const threshold = this.settings ? await this.settings.getInt('reports.low_margin_percent') : 30;
    const rate = this.settings ? await this.settings.getDecimal('labor.cost_per_pax') : 0;

    // New standard cost per ingredient, but only where the changed row is the preferred one.
    const newCostByIngredient = new Map();
    const rows = changes.map((c) => {
      const r = byId.get(c.supplierIngredientId);
      const factor = r.BaseQtyPerUnit ? Number(r.BaseQtyPerUnit) : 1;
      const oldPerBase = Number(r.CurrentPrice) / factor;
      const newPerBase = Number(c.unitPrice) / factor;
      const setsCost = !!r.IsPreferred;
      if (setsCost) newCostByIngredient.set(r.IngredientId, newPerBase);
      return {
        SupplierIngredientId: r.SupplierIngredientId, SupplierName: r.SupplierName,
        IngredientId: r.IngredientId, IngredientName: r.IngredientName, BaseUnit: r.BaseUnit,
        quotedIn: r.UnitLabel || r.BaseUnit, baseQtyPerUnit: factor,
        priceBefore: round2(Number(r.CurrentPrice)), priceAfter: round2(Number(c.unitPrice)),
        perBaseBefore: oldPerBase, perBaseAfter: newPerBase,
        standardCostNow: Number(r.CurrentBaseCost),
        isPreferred: setsCost,
        // A price from a supplier you do not buy from is worth recording and changes no costing.
        setsStandardCost: setsCost,
        percentChange: Number(r.CurrentPrice) > 0
          ? round2(((Number(c.unitPrice) - Number(r.CurrentPrice)) / Number(r.CurrentPrice)) * 100) : null,
      };
    });

    const affected = [...newCostByIngredient.keys()];
    const variants = await this._marginImpact(affected, newCostByIngredient, rate, threshold);

    const warnings = [];
    for (const r of rows) {
      if (!r.setsStandardCost) warnings.push({ kind: 'info', message: `${r.SupplierName} is not the preferred supplier for ${r.IngredientName}, so this price is recorded but does not change what it costs.` });
    }
    const preferredCounts = new Map();
    for (const r of rows.filter((x) => x.isPreferred)) preferredCounts.set(r.IngredientId, (preferredCounts.get(r.IngredientId) || 0) + 1);
    for (const [ingId, n] of preferredCounts) {
      if (n > 1) warnings.push({ kind: 'conflict', message: `${rows.find((r) => r.IngredientId === ingId).IngredientName} has more than one preferred supplier in this batch, so its cost would depend on which was applied last. Mark one as preferred.` });
    }
    for (const v of variants.filter((x) => x.marginAfter !== null && x.marginAfter < threshold)) {
      warnings.push({ kind: 'margin', message: `${v.ProductName} ${v.Label} falls to ${v.marginAfter}% margin, below the ${threshold}% floor.` });
    }

    return {
      items: rows, variants, warnings, lowMarginThresholdPercent: threshold,
      ingredientsAffected: affected.length,
      productsAffected: new Set(variants.map((v) => v.ProductId)).size,
      note: 'Nothing has been saved. Applying changes what the next purchase costs and what every product is costed at; it does not restate stock already received, which keeps the price it was bought at.',
    };
  }

  /** Every variant whose recipe uses one of the ingredients being requoted. */
  async _marginImpact(ingredientIds, newCostByIngredient, rate, threshold) {
    if (!ingredientIds.length) return [];
    const recipeMap = await this.recipes.loadForProducts(null);
    const productIds = [...recipeMap.entries()]
      .filter(([, e]) => e.lines.some((l) => newCostByIngredient.has(l.IngredientId)))
      .map(([pid]) => pid);
    if (!productIds.length) return [];
    const variants = await this.recipes.variantsForProducts(null, productIds);
    const allIngredientIds = [...new Set([...recipeMap.values()].flatMap((e) => e.lines.map((l) => l.IngredientId)))];
    const before = await this.recipes.ingredientsById(null, allIngredientIds);
    // A second map with the new costs applied, so costVariant can be run twice over the same
    // recipe without either run disturbing the other.
    const after = new Map([...before].map(([id, ing]) => [id,
      newCostByIngredient.has(id) ? { ...ing, UnitCost: newCostByIngredient.get(id) } : ing]));

    return variants.sort((a, b) => a.ProductName.localeCompare(b.ProductName) || a.Pax - b.Pax).map((v) => {
      const entry = recipeMap.get(v.ProductId);
      const b = costVariant(entry.recipe, entry.lines, before, v, rate);
      const a = costVariant(entry.recipe, entry.lines, after, v, rate);
      return {
        ProductId: v.ProductId, ProductName: v.ProductName, VariantId: v.VariantId, Label: v.Label,
        Pax: v.Pax, Price: round2(Number(v.Price)),
        costBefore: b.total, costAfter: a.total, costDelta: round2(a.total - b.total),
        marginBefore: b.marginPct, marginAfter: a.marginPct,
        belowFloor: a.marginPct !== null && a.marginPct < threshold,
      };
    });
  }

  /**
   * Writes the requote: the supplier's price always, and the ingredient's standard cost where
   * that supplier is the preferred one. One transaction, so a batch either lands whole or not
   * at all and no product is left costed against a price its ingredient never had.
   */
  async applyRequote(actor, input, ip) {
    const changes = parseChanges(input && input.changes);
    return this.db.tx(async (t) => {
      const items = await this._loadItems(t, changes.map((c) => c.supplierIngredientId));
      const byId = new Map(items.map((r) => [r.SupplierIngredientId, r]));
      const applied = [];
      for (const c of changes) {
        const r = byId.get(c.supplierIngredientId);
        const factor = r.BaseQtyPerUnit ? Number(r.BaseQtyPerUnit) : 1;
        await t.query('UPDATE dbo.SupplierIngredients SET UnitPrice = @price WHERE SupplierIngredientId = @id',
          { price: p.dec(c.unitPrice), id: p.int(c.supplierIngredientId) });
        let newBaseCost = null;
        if (r.IsPreferred) {
          // Full precision: the stored rate is what everything is multiplied by, so it is not
          // rounded here. Only the figures a person reads are rounded, and that happens on screen.
          newBaseCost = Number(c.unitPrice) / factor;
          await t.query('UPDATE dbo.Ingredients SET UnitCost = @cost WHERE IngredientId = @id',
            { cost: p.dec(newBaseCost), id: p.int(r.IngredientId) });
        }
        applied.push({
          SupplierIngredientId: c.supplierIngredientId, SupplierName: r.SupplierName,
          IngredientName: r.IngredientName, from: Number(r.CurrentPrice), to: c.unitPrice,
          standardCostUpdated: !!r.IsPreferred, newBaseCost,
        });
      }
      await this.audit.record(t, { actor, action: 'supplierItems.requote', entityType: 'supplierIngredients',
        entityId: changes.length === 1 ? changes[0].supplierIngredientId : null,
        summary: { count: applied.length, changes: applied }, ip });
      return {
        applied: applied.length,
        standardCostsUpdated: applied.filter((a) => a.standardCostUpdated).length,
        items: applied,
        note: 'Stock already received keeps the price it was bought at. These prices apply to the next purchase and to how products are costed from now on.',
      };
    });
  }
}

module.exports = { SupplierSyncService };
