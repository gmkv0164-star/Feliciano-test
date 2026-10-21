'use strict';
const { round3 } = require('../core/money');

/**
 * Suggested purchasing = what upcoming confirmed orders need + par level - what is on hand.
 * The supplier for each line comes from the PREFERRED flag only.
 * @param {Array} ingredients  [{IngredientId, Name, BaseUnit, Category, ParLevel}]
 * @param {Map} required  ingredientId -> quantity needed by upcoming orders
 * @param {Map} onHand    ingredientId -> current stock
 * @param {Map} preferred ingredientId -> {SupplierId, SupplierName, UnitPrice}
 */
function suggestPurchases(ingredients, required, onHand, preferred) {
  const rows = [];
  for (const ing of ingredients) {
    const need = required.get(ing.IngredientId) || 0;
    const have = onHand.get(ing.IngredientId) || 0;
    const par = Number(ing.ParLevel) || 0;
    const suggested = round3(Math.max(0, need + par - have));
    if (suggested <= 0) continue;
    const sup = preferred.get(ing.IngredientId) || null;
    rows.push({
      IngredientId: ing.IngredientId, Name: ing.Name, Unit: ing.BaseUnit, Category: ing.Category,
      onHand: round3(have), requiredForOrders: round3(need), parLevel: par, suggestedQuantity: suggested,
      reason: have < need ? 'shortage' : 'below par',
      SupplierId: sup ? sup.SupplierId : null, SupplierName: sup ? sup.SupplierName : null, UnitPrice: sup ? Number(sup.UnitPrice) : null,
    });
  }
  const bySupplier = new Map();
  for (const r of rows) {
    const k = r.SupplierId ?? 0;
    if (!bySupplier.has(k)) bySupplier.set(k, { SupplierId: r.SupplierId, SupplierName: r.SupplierName || 'No preferred supplier', lines: [] });
    bySupplier.get(k).lines.push(r);
  }
  return { lines: rows, shoppingList: [...bySupplier.values()] };
}
module.exports = { suggestPurchases };
