'use strict';
/**
 * Recipe costing (pure functions).
 * Recipe lines have a basis:
 *   'batch' -> quantity is for the recipe's YieldServings (scaled by servings/yield)
 *   'unit'  -> quantity is per sellable unit (one pack or tray), e.g. container, lid
 * A variant sells `pax` servings per unit (bento = 1, tray 20 pax = 20).
 */
const { round2, round3 } = require('../core/money');

function requirementsForItem(recipe, lines, pax, qty) {
  const out = new Map();
  const servings = pax * qty;
  for (const l of lines) {
    const need = l.Basis === 'unit' ? Number(l.Quantity) * qty : (Number(l.Quantity) / Number(recipe.YieldServings)) * servings;
    out.set(l.IngredientId, round3((out.get(l.IngredientId) || 0) + need));
  }
  return out;
}

/**
 * `laborRatePerPax` is the business-wide rate from AppSettings ('labor.cost_per_pax'), not the
 * recipe's own LaborCostPerServing. One rate applies to everything, so that raising it is a
 * single edit rather than a pass over every recipe.
 *
 * This is the ESTIMATE: what labour is assumed to cost when pricing a tray. It assumes one
 * person doing the work. An order that actually took three helpers costs three times this, which
 * is recorded against the order itself and replaces this figure in Sales & profit once known.
 */
function costVariant(recipe, lines, ingredientsById, variant, laborRatePerPax = 0) {
  let food = 0, packaging = 0;
  for (const l of lines) {
    const ing = ingredientsById.get(l.IngredientId);
    if (!ing) continue;
    const cost = Number(l.Quantity) * Number(ing.UnitCost);
    if (l.Basis === 'unit') packaging += cost;
    else food += (cost / Number(recipe.YieldServings)) * variant.Pax;
  }
  const labor = Number(laborRatePerPax) * variant.Pax;
  const overhead = Number(recipe.OverheadCostPerServing) * variant.Pax;
  const total = food + packaging + labor + overhead;
  const price = Number(variant.Price);
  const profit = price - total;
  return {
    food: round2(food), packaging: round2(packaging), labor: round2(labor), overhead: round2(overhead),
    total: round2(total), price: round2(price), grossProfit: round2(profit),
    foodCostPct: price > 0 ? round2((food / price) * 100) : null,
    marginPct: price > 0 ? round2((profit / price) * 100) : null,
    costPerServing: round2(total / variant.Pax),
  };
}
module.exports = { requirementsForItem, costVariant };
