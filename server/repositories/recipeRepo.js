'use strict';
const { inList } = require('../infra/sqlutil');
const { p } = require('../infra/params');

class RecipeRepo {
  constructor(db) { this.db = db; }
  /** Map productId -> { recipe, lines } */
  async loadForProducts(exec, productIds = null) {
    const ex = exec || this.db;
    let filter = ''; let params = {};
    if (productIds) { if (!productIds.length) return new Map(); const l = inList('pr', productIds); filter = `WHERE r.ProductId IN (${l.sql})`; params = l.params; }
    const recipes = await ex.query(`SELECT r.RecipeId, r.ProductId, r.YieldServings, r.LaborCostPerServing, r.OverheadCostPerServing, r.Notes FROM dbo.Recipes r ${filter}`, params);
    const out = new Map();
    if (!recipes.length) return out;
    const ids = recipes.map((r) => r.RecipeId);
    const l2 = inList('rc', ids);
    const lines = await ex.query(`SELECT RecipeLineId, RecipeId, IngredientId, Quantity, Basis FROM dbo.RecipeLines WHERE RecipeId IN (${l2.sql})`, l2.params);
    for (const r of recipes) out.set(r.ProductId, { recipe: r, lines: lines.filter((x) => x.RecipeId === r.RecipeId) });
    return out;
  }
  async ingredientsById(exec, ids = null) {
    const ex = exec || this.db;
    let rows;
    if (ids) { if (!ids.length) return new Map(); const l = inList('ig', ids); rows = await ex.query(`SELECT IngredientId, Name, Category, BaseUnit, UnitCost, ParLevel FROM dbo.Ingredients WHERE IngredientId IN (${l.sql})`, l.params); }
    else rows = await ex.query('SELECT IngredientId, Name, Category, BaseUnit, UnitCost, ParLevel FROM dbo.Ingredients');
    return new Map(rows.map((r) => [r.IngredientId, r]));
  }
  async onHand(exec, ids = null) {
    const ex = exec || this.db;
    let rows;
    if (ids) { if (!ids.length) return new Map(); const l = inList('oh', ids); rows = await ex.query(`SELECT IngredientId, SUM(Quantity) AS Qty FROM dbo.StockMovements WHERE IngredientId IN (${l.sql}) GROUP BY IngredientId`, l.params); }
    else rows = await ex.query('SELECT IngredientId, SUM(Quantity) AS Qty FROM dbo.StockMovements GROUP BY IngredientId');
    return new Map(rows.map((r) => [r.IngredientId, Number(r.Qty)]));
  }
  async variantsForProducts(exec, productIds) {
    if (!productIds.length) return [];
    const l = inList('pv', productIds);
    return (exec || this.db).query(`SELECT v.VariantId, v.ProductId, p.Name AS ProductName, v.Label, v.Pax, v.Price FROM dbo.ProductVariants v JOIN dbo.Products p ON p.ProductId = v.ProductId WHERE v.ProductId IN (${l.sql})`, l.params);
  }
  async variantRecipeInfo(exec, variantId) { return (exec || this.db).one('SELECT VariantId, ProductId, Pax, Price FROM dbo.ProductVariants WHERE VariantId = @v', { v: p.int(variantId) }); }
}
module.exports = { RecipeRepo };
