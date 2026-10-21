'use strict';
/** Consolidates many orders into one kitchen plan. Pure: no costs are ever included. */
const { requirementsForItem } = require('./costing');
const { round3 } = require('../core/money');

const REQ_GROUPS = ['meat', 'poultry', 'seafood', 'vegetable', 'rice', 'sauce', 'dairy', 'dry goods', 'packaging'];

/**
 * @param {Array} items   rows: OrderId, OrderNo, CustomerName, DeliveryAt, CurrentStatus, SpecialInstructions,
 *                        Customization, ProductId, ProductName, CategoryKind, VariantLabel, Pax, Quantity
 * @param {Map}   recipes productId -> { recipe, lines }
 * @param {Map}   ingredients ingredientId -> { IngredientId, Name, Category, BaseUnit }
 * @param {Map}   onHand  ingredientId -> quantity
 */
function buildPlan(items, recipes, ingredients, onHand = new Map()) {
  const orders = new Map();
  const cooking = new Map();
  const needs = new Map();
  const missing = new Set();
  let trays = 0, packs = 0, servings = 0;

  for (const it of items) {
    if (!orders.has(it.OrderId)) {
      orders.set(it.OrderId, { OrderId: it.OrderId, OrderNo: it.OrderNo, CustomerName: it.CustomerName, DeliveryAt: it.DeliveryAt, CurrentStatus: it.CurrentStatus, SpecialInstructions: it.SpecialInstructions, servings: 0, items: [] });
    }
    const order = orders.get(it.OrderId);
    order.items.push({ ProductName: it.ProductName, VariantLabel: it.VariantLabel, Pax: it.Pax, Quantity: it.Quantity, Customization: it.Customization });
    order.servings += it.Pax * it.Quantity;

    if (it.CategoryKind === 'tray') trays += it.Quantity; else if (it.CategoryKind === 'meal') packs += it.Quantity;
    servings += it.Pax * it.Quantity;

    const c = cooking.get(it.ProductId) || { ProductId: it.ProductId, ProductName: it.ProductName, CategoryKind: it.CategoryKind, totalServings: 0, lines: [] };
    c.totalServings += it.Pax * it.Quantity;
    c.lines.push({ VariantLabel: it.VariantLabel, Quantity: it.Quantity, OrderNo: it.OrderNo, Customization: it.Customization || null });
    cooking.set(it.ProductId, c);

    const r = recipes.get(it.ProductId);
    if (!r) { missing.add(it.ProductName); continue; }
    for (const [ingId, q] of requirementsForItem(r.recipe, r.lines, it.Pax, it.Quantity)) needs.set(ingId, round3((needs.get(ingId) || 0) + q));
  }

  const requirements = [...needs].map(([id, required]) => {
    const ing = ingredients.get(id) || { Name: `Ingredient #${id}`, Category: 'dry goods', BaseUnit: '' };
    const have = round3(onHand.get(id) || 0);
    return { IngredientId: id, Name: ing.Name, Category: ing.Category, Unit: ing.BaseUnit, required, onHand: have, shortage: round3(Math.max(0, required - have)) };
  }).sort((a, b) => REQ_GROUPS.indexOf(a.Category) - REQ_GROUPS.indexOf(b.Category) || a.Name.localeCompare(b.Name));

  return {
    summary: { orders: orders.size, trays, mealPacks: packs, totalServings: servings },
    cookingList: [...cooking.values()].sort((a, b) => a.ProductName.localeCompare(b.ProductName)),
    prepList: requirements.filter((r) => ['meat', 'poultry', 'seafood', 'vegetable', 'dairy'].includes(r.Category)),
    riceRequirements: requirements.filter((r) => r.Category === 'rice'),
    sauceAndSideRequirements: requirements.filter((r) => r.Category === 'sauce'),
    packagingRequirements: requirements.filter((r) => r.Category === 'packaging'),
    requirements,
    packingList: [...orders.values()].sort((a, b) => new Date(a.DeliveryAt) - new Date(b.DeliveryAt)),
    orderNotes: [...orders.values()].filter((o) => o.SpecialInstructions || o.items.some((i) => i.Customization))
      .map((o) => ({ OrderNo: o.OrderNo, CustomerName: o.CustomerName, SpecialInstructions: o.SpecialInstructions, customizations: o.items.filter((i) => i.Customization).map((i) => `${i.ProductName}: ${i.Customization}`) })),
    productsWithoutRecipe: [...missing].sort(),
  };
}
module.exports = { buildPlan };
