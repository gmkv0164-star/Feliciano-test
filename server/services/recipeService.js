'use strict';
const { validateObject, validateId } = require('../core/validate');
const { validation, notFound, conflict } = require('../core/errors');
const { costVariant, requirementsForItem } = require('./costing');
const { round2, round3 } = require('../core/money');
const { p } = require('../infra/params');

const RECIPE_FIELDS = {
  yieldServings: { type: 'decimal', required: true, min: 0.01, max: 100000, scale: 2 },
  laborCostPerServing: { type: 'decimal', min: 0, max: 100000, scale: 4, default: 0 },
  overheadCostPerServing: { type: 'decimal', min: 0, max: 100000, scale: 4, default: 0 },
  notes: { type: 'text', max: 600, nullable: true },
};
const CREATE_SCHEMA = { productId: { type: 'int', required: true, min: 1, createOnly: true }, ...RECIPE_FIELDS };
const LINE_SCHEMA = {
  ingredientId: { type: 'int', required: true, min: 1 },
  quantity: { type: 'decimal', required: true, min: 0.0001, max: 100000000, scale: 4 },
  basis: { type: 'enum', values: ['batch', 'unit'], required: true },
};

function parseLines(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 80) throw validation({ lines: 'Add between 1 and 80 ingredient lines.' });
  const lines = raw.map((l, i) => { try { return validateObject(LINE_SCHEMA, l); } catch (e) { e.details = { [`lines[${i}]`]: e.details }; throw e; } });
  if (new Set(lines.map((l) => `${l.ingredientId}:${l.basis}`)).size !== lines.length) throw validation({ lines: 'Each ingredient can appear once per basis.' });
  return lines;
}

class RecipeService {
  constructor({ db, recipes, lots, audit, settings }) { this.db = db; this.recipes = recipes; this.lots = lots; this.audit = audit; this.settings = settings; }

  /** The business-wide labour rate, or zero when no settings service is wired in (tests). */
  async laborRate() { return this.settings ? this.settings.getDecimal('labor.cost_per_pax') : 0; }

  /** Every active variant with its costing: cost per serving/pack, packaging, labor, overhead, profit, food-cost %, margin %. */
  async costing() {
    const recipeMap = await this.recipes.loadForProducts(null);
    const ingredients = await this.recipes.ingredientsById(null);
    const variants = await this.recipes.variantsForProducts(null, [...recipeMap.keys()]);
    const rate = await this.laborRate();
    const rows = variants.map((v) => ({ ProductId: v.ProductId, ProductName: v.ProductName, VariantId: v.VariantId, Label: v.Label, Pax: v.Pax, ...costVariant(recipeMap.get(v.ProductId).recipe, recipeMap.get(v.ProductId).lines, ingredients, v, rate) }));
    return rows.sort((a, b) => a.ProductName.localeCompare(b.ProductName) || a.Pax - b.Pax);
  }
  /** variantId -> {food, packaging, labor, overhead} per sellable unit (used by reports). */
  async unitCostMap() { return new Map((await this.costing()).map((r) => [r.VariantId, r])); }

  async list() {
    return this.db.query(`SELECT r.RecipeId, r.ProductId, p.Name AS ProductName, r.YieldServings, r.LaborCostPerServing, r.OverheadCostPerServing, r.Notes,
                                 (SELECT COUNT(*) FROM dbo.RecipeLines l WHERE l.RecipeId = r.RecipeId) AS LineCount
                            FROM dbo.Recipes r JOIN dbo.Products p ON p.ProductId = r.ProductId ORDER BY p.Name`);
  }
  async get(rawId) {
    const id = validateId(rawId);
    const r = await this.db.one(`SELECT r.RecipeId, r.ProductId, p.Name AS ProductName, r.YieldServings, r.LaborCostPerServing, r.OverheadCostPerServing, r.Notes FROM dbo.Recipes r JOIN dbo.Products p ON p.ProductId = r.ProductId WHERE r.RecipeId = @id`, { id: p.int(id) });
    if (!r) throw notFound();
    r.lines = await this.db.query(`SELECT l.RecipeLineId, l.IngredientId, i.Name AS IngredientName, i.BaseUnit, i.Category, l.Quantity, l.Basis FROM dbo.RecipeLines l JOIN dbo.Ingredients i ON i.IngredientId = l.IngredientId WHERE l.RecipeId = @id ORDER BY l.Basis, i.Name`, { id: p.int(id) });
    return r;
  }

  async create(actor, input, ip) {
    const { lines: rawLines, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(CREATE_SCHEMA, head);
    const lines = parseLines(rawLines);
    const id = await this.db.tx(async (t) => {
      if (!(await t.one('SELECT 1 AS x FROM dbo.Products WHERE ProductId = @id', { id: p.int(v.productId) }))) throw validation({ productId: 'Product does not exist.' });
      if (await t.one('SELECT 1 AS x FROM dbo.Recipes WHERE ProductId = @id', { id: p.int(v.productId) })) throw conflict('This product already has a recipe.');
      const r = await t.one(`INSERT INTO dbo.Recipes (ProductId, YieldServings, LaborCostPerServing, OverheadCostPerServing, Notes) OUTPUT INSERTED.RecipeId AS Id VALUES (@p, @y, @l, @o, @n)`,
        { p: p.int(v.productId), y: p.dec(v.yieldServings), l: p.dec(v.laborCostPerServing), o: p.dec(v.overheadCostPerServing), n: p.str(v.notes ?? null) });
      await this._insertLines(t, r.Id, lines);
      await this.audit.record(t, { actor, action: 'recipes.create', entityType: 'recipes', entityId: r.Id, summary: { ...v, lines }, ip });
      return r.Id;
    });
    return this.get(id);
  }

  /**
   * What a proposed recipe change would do, without changing anything.
   *
   * One number on one line moves four variant costs, four margins, how many trays the kitchen can
   * produce from the stock it has, and whether the product still shows as available to customers.
   * The last hop is the one nobody sees coming, so this works it out before the edit is saved
   * rather than after someone notices the menu went quiet.
   *
   * Availability is measured against USABLE stock - what the lots will actually release - not the
   * raw ledger total, because expired stock cannot be cooked and must not make a tray look
   * orderable.
   */
  async impact(rawId, input) {
    const id = validateId(rawId);
    const { lines: rawLines, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(RECIPE_FIELDS, head);
    const proposed = parseLines(rawLines);
    const current = await this.get(id);

    const beforeRecipe = { YieldServings: Number(current.YieldServings), OverheadCostPerServing: Number(current.OverheadCostPerServing) };
    const afterRecipe = { YieldServings: Number(v.yieldServings), OverheadCostPerServing: Number(v.overheadCostPerServing) };
    const beforeLines = current.lines.map((l) => ({ IngredientId: l.IngredientId, Quantity: Number(l.Quantity), Basis: l.Basis }));
    const afterLines = proposed.map((l) => ({ IngredientId: l.ingredientId, Quantity: Number(l.quantity), Basis: l.basis }));

    const ids = [...new Set([...beforeLines, ...afterLines].map((l) => l.IngredientId))];
    const [variants, ingredients, rate, threshold] = await Promise.all([
      this.recipes.variantsForProducts(null, [current.ProductId]),
      this.recipes.ingredientsById(null, ids),
      this.laborRate(),
      this.settings ? this.settings.getInt('reports.low_margin_percent') : 30,
    ]);
    const available = this.lots
      ? await this.lots.usable(null, ids)
      : await this.recipes.onHand(null, ids);

    const makeable = (recipe, lines, pax) => {
      if (!lines.length) return null;
      let max = Infinity;
      for (const [ingId, need] of requirementsForItem(recipe, lines, pax, 1)) {
        if (!(need > 0)) continue;
        max = Math.min(max, Math.floor((available.get(ingId) || 0) / need));
      }
      return Number.isFinite(max) ? Math.max(0, max) : null;
    };

    const rows = variants.sort((a, b) => a.Pax - b.Pax).map((variant) => {
      const before = costVariant(beforeRecipe, beforeLines, ingredients, variant, rate);
      const after = costVariant(afterRecipe, afterLines, ingredients, variant, rate);
      const mB = makeable(beforeRecipe, beforeLines, variant.Pax);
      const mA = makeable(afterRecipe, afterLines, variant.Pax);
      return {
        VariantId: variant.VariantId, Label: variant.Label, Pax: variant.Pax, Price: round2(Number(variant.Price)),
        costBefore: before.total, costAfter: after.total, costDelta: round2(after.total - before.total),
        marginBefore: before.marginPct, marginAfter: after.marginPct,
        makeableBefore: mB, makeableAfter: mA,
        onMenuBefore: mB === null || mB > 0, onMenuAfter: mA === null || mA > 0,
      };
    });

    // Per-ingredient diff, stated per batch so it reads the way the line was typed.
    const qtyOf = (lines, ingId) => lines.filter((l) => l.IngredientId === ingId).reduce((a, l) => a + l.Quantity, 0);
    const ingredientRows = ids.map((ingId) => {
      const ing = ingredients.get(ingId);
      const b = qtyOf(beforeLines, ingId); const a = qtyOf(afterLines, ingId);
      return {
        IngredientId: ingId, Name: ing ? ing.Name : `#${ingId}`, BaseUnit: ing ? ing.BaseUnit : '',
        before: round3(b), after: round3(a), delta: round3(a - b),
        change: b === 0 ? 'added' : a === 0 ? 'removed' : (Math.abs(a - b) < 1e-9 ? 'unchanged' : 'changed'),
        usable: round3(available.get(ingId) || 0),
      };
    }).sort((x, y) => x.Name.localeCompare(y.Name));

    const warnings = [];
    for (const r of rows) {
      if (r.onMenuBefore && !r.onMenuAfter) warnings.push({ kind: 'menu', message: `${r.Label} drops to zero makeable and would disappear from the customer menu.` });
      else if (r.makeableBefore !== null && r.makeableAfter !== null && r.makeableAfter < r.makeableBefore) warnings.push({ kind: 'stock', message: `${r.Label}: the kitchen could make ${r.makeableBefore} from stock, now ${r.makeableAfter}.` });
      if (r.marginAfter !== null && r.marginAfter < threshold) warnings.push({ kind: 'margin', message: `${r.Label} falls to ${r.marginAfter}% margin, below the ${threshold}% floor.` });
    }
    for (const r of ingredientRows) {
      // Any line whose requirement GREW past what the lots can release, not just a newly added
      // one. Increasing an existing line beyond stock is the same problem and the commoner way
      // to hit it.
      if (r.after > r.before && r.after > r.usable) {
        warnings.push({ kind: 'stock', message: `${r.Name}: the recipe would need ${r.after} ${r.BaseUnit} per batch and only ${r.usable} ${r.BaseUnit} is usable.` });
      }
    }

    return {
      RecipeId: id, ProductId: current.ProductId, ProductName: current.ProductName,
      yieldBefore: Number(current.YieldServings), yieldAfter: Number(v.yieldServings),
      laborRatePerPax: rate, lowMarginThresholdPercent: threshold,
      variants: rows, ingredients: ingredientRows, warnings,
      note: 'Nothing has been saved. Availability is measured against usable stock, so expired lots are excluded exactly as they are when an order is prepared.',
    };
  }

  /** Superadmin only: replaces the recipe header and all its lines. */
  async replace(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const { lines: rawLines, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(RECIPE_FIELDS, head);
    const lines = parseLines(rawLines);
    await this.db.tx(async (t) => {
      if (!(await t.one('SELECT 1 AS x FROM dbo.Recipes WITH (UPDLOCK) WHERE RecipeId = @id', { id: p.int(id) }))) throw notFound();
      await t.query(`UPDATE dbo.Recipes SET YieldServings = @y, LaborCostPerServing = @l, OverheadCostPerServing = @o, Notes = @n WHERE RecipeId = @id`,
        { id: p.int(id), y: p.dec(v.yieldServings), l: p.dec(v.laborCostPerServing), o: p.dec(v.overheadCostPerServing), n: p.str(v.notes ?? null) });
      await t.query('DELETE FROM dbo.RecipeLines WHERE RecipeId = @id', { id: p.int(id) });
      await this._insertLines(t, id, lines);
      await this.audit.record(t, { actor, action: 'recipes.update', entityType: 'recipes', entityId: id, summary: { ...v, lines }, ip });
    });
    return this.get(id);
  }
  async remove(actor, rawId, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const r = await t.one('SELECT RecipeId, ProductId FROM dbo.Recipes WHERE RecipeId = @id', { id: p.int(id) });
      if (!r) throw notFound();
      await t.query('DELETE FROM dbo.Recipes WHERE RecipeId = @id', { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'recipes.delete', entityType: 'recipes', entityId: id, summary: r, ip });
    });
    return { deleted: true };
  }
  async _insertLines(t, recipeId, lines) {
    for (const l of lines) {
      const ing = await t.one('SELECT Name, IsDurable FROM dbo.Ingredients WHERE IngredientId = @i', { i: p.int(l.ingredientId) });
      if (!ing) throw validation({ lines: `Ingredient ${l.ingredientId} does not exist.` });
      // The single choke point for both create and replace, so durable items can only be kept out
      // of recipes here. A chafing dish is washed and reused; a recipe that claimed one would have
      // it deducted as though it were eaten.
      if (ing.IsDurable) throw validation({ lines: `"${ing.Name}" is a durable item, so it cannot be part of a recipe. Durable items are counted in stock but are never used up by an order.` });
      await t.query('INSERT INTO dbo.RecipeLines (RecipeId, IngredientId, Quantity, Basis) VALUES (@r, @i, @q, @b)', { r: p.int(recipeId), i: p.int(l.ingredientId), q: p.dec(l.quantity), b: l.basis });
    }
  }
}
module.exports = { RecipeService };
