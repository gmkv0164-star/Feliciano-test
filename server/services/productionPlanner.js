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
    order.items.push({ ProductId: it.ProductId, ProductName: it.ProductName, VariantLabel: it.VariantLabel, Pax: it.Pax, Quantity: it.Quantity, Customization: it.Customization });
    order.servings += it.Pax * it.Quantity;

    if (it.CategoryKind === 'tray') trays += it.Quantity; else if (it.CategoryKind === 'meal') packs += it.Quantity;
    servings += it.Pax * it.Quantity;

    const c = cooking.get(it.ProductId) || { ProductId: it.ProductId, ProductName: it.ProductName, CategoryKind: it.CategoryKind, totalServings: 0, lines: [] };
    c.totalServings += it.Pax * it.Quantity;
    c.lines.push({ VariantLabel: it.VariantLabel, Quantity: it.Quantity, OrderNo: it.OrderNo, CurrentStatus: it.CurrentStatus, Customization: it.Customization || null });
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
/**
 * Marks every dish (and every order) that today's stock cannot cover.
 *
 * Only Confirmed work can be at risk. A Preparing or Packed order already drew its ingredients
 * when it started, so warning about it would send the kitchen chasing stock it already has.
 *
 * Kept separate from buildPlan because the service decides what "short" means: for the daily
 * sheet, shortages are judged on Confirmed orders only (Preparing and Packed already drew their
 * stock). This function only answers "which dishes use an ingredient that is short?".
 *
 * @param {object} plan        the result of buildPlan, with shortages already applied
 * @param {Map}    recipes     productId -> { recipe, lines }
 * @returns the same plan, with cookingList[].blockedBy, packingList[].atRisk and stockAlerts
 */
function flagStock(plan, recipes) {
  const short = new Map(plan.requirements.filter((r) => r.shortage > 0).map((r) => [r.IngredientId, r.Name]));
  const blockedBy = (productId) => {
    const r = recipes.get(productId);
    if (!r) return [];
    return [...new Set(r.lines.filter((l) => short.has(l.IngredientId)).map((l) => short.get(l.IngredientId)))].sort();
  };
  const stillToDraw = (status) => status === undefined || status === 'Confirmed';
  const cookingList = plan.cookingList.map((c) => ({ ...c, blockedBy: c.lines.some((l) => stillToDraw(l.CurrentStatus)) ? blockedBy(c.ProductId) : [] }));
  const packingList = plan.packingList.map((o) => {
    if (!stillToDraw(o.CurrentStatus)) return { ...o, atRisk: [] };
    const atRisk = o.items.filter((i) => blockedBy(i.ProductId).length).map((i) => i.ProductName);
    return { ...o, atRisk: [...new Set(atRisk)] };
  });
  return {
    ...plan,
    cookingList,
    packingList,
    stockAlerts: {
      outOfStock: plan.requirements.filter((r) => r.shortage > 0 && r.onHand <= 0).map((r) => r.Name),
      short: plan.requirements.filter((r) => r.shortage > 0 && r.onHand > 0).map((r) => r.Name),
      dishesAtRisk: cookingList.filter((c) => c.blockedBy.length).map((c) => c.ProductName),
    },
  };
}

/**
 * Usable stock on a given day, drawn the way the real deduction draws it.
 *
 * Mirrors LotRepo.pickList: oldest RECEIVED lot first, and a lot whose expiry date is before the
 * day is skipped (it can only leave by a write-off). Simulating per lot matters for a look-ahead:
 * 5 kg of chicken that expires on Wednesday is usable for Tuesday's orders but not Thursday's,
 * and a single "on hand" number cannot say that.
 *
 * @param {Map} lotsByIngredient ingredientId -> [{ qty, expiresOn: 'YYYY-MM-DD'|null, receivedOn }]
 *                               (each array already in pick order; it is mutated as stock is drawn)
 */
function usableOn(lotsByIngredient, ingredientId, dateKey) {
  return round3((lotsByIngredient.get(ingredientId) || [])
    .filter((l) => l.qty > 0 && (!l.expiresOn || l.expiresOn >= dateKey))
    .reduce((a, l) => a + l.qty, 0));
}
function drawOn(lotsByIngredient, ingredientId, dateKey, amount) {
  let left = amount;
  for (const l of lotsByIngredient.get(ingredientId) || []) {
    if (left <= 0) break;
    if (l.qty <= 0 || (l.expiresOn && l.expiresOn < dateKey)) continue;
    const take = Math.min(l.qty, left);
    l.qty = round3(l.qty - take); left = round3(left - take);
  }
}

/**
 * Look-ahead across several delivery days ("what is coming, and can we cook it?").
 *
 * Stock runs forward: Monday's confirmed orders use stock before Tuesday's are checked, so two
 * days that each look fine alone but together need more than you have show up as a shortage on
 * the second day. Only Confirmed orders draw stock in the simulation, the same rule as the daily
 * sheet. Pending orders are reported beside it ("if you confirm these, you will be short of ...")
 * without drawing, because an order nobody has accepted must not hide stock from one that has.
 * Preparing and Packed orders are counted but draw nothing: their stock already left.
 *
 * Pure: no database, no prices, no costs (safe for staff).
 *
 * @param {Array} days  [{ date: 'YYYY-MM-DD', items: [...rows as for buildPlan] }] in date order
 * @param {Map}   recipes productId -> { recipe, lines }
 * @param {Map}   ingredients ingredientId -> { Name, Category, BaseUnit }
 * @param {Map}   lotsByIngredient see usableOn (copied here, never mutated for the caller)
 */
function buildOutlook(days, recipes, ingredients, lotsByIngredient = new Map()) {
  const lots = new Map([...lotsByIngredient].map(([k, arr]) => [k, arr.map((l) => ({ ...l }))]));
  const needFor = (items) => {
    const need = new Map(); const missing = new Set();
    for (const it of items) {
      const r = recipes.get(it.ProductId);
      if (!r) { missing.add(it.ProductName); continue; }
      for (const [ingId, q] of requirementsForItem(r.recipe, r.lines, it.Pax, it.Quantity)) need.set(ingId, round3((need.get(ingId) || 0) + q));
    }
    return { need, missing };
  };
  const describe = (id) => ingredients.get(id) || { Name: `Ingredient #${id}`, BaseUnit: '' };

  return days.map(({ date, items }) => {
    const byStatus = (s) => items.filter((i) => i.CurrentStatus === s);
    const orderIds = (rows) => new Set(rows.map((i) => i.OrderId)).size;
    const confirmed = needFor(byStatus('Confirmed'));
    const pending = needFor(byStatus('Pending'));

    const shortages = [];
    for (const [id, required] of confirmed.need) {
      const available = usableOn(lots, id, date);
      if (required > available) shortages.push({ IngredientId: id, Name: describe(id).Name, Unit: describe(id).BaseUnit, required, available, shortage: round3(required - available) });
      drawOn(lots, id, date, required);
    }
    const ifPendingConfirmed = [];
    for (const [id, required] of pending.need) {
      const available = usableOn(lots, id, date);
      if (required > available) ifPendingConfirmed.push({ IngredientId: id, Name: describe(id).Name, Unit: describe(id).BaseUnit, required, available, shortage: round3(required - available) });
    }
    const active = items.filter((i) => i.CurrentStatus !== 'Pending');
    const sortByName = (a, b) => a.Name.localeCompare(b.Name);
    return {
      date,
      orders: orderIds(active),
      pendingOrders: orderIds(byStatus('Pending')),
      byStatus: Object.fromEntries(['Pending', 'Confirmed', 'Preparing', 'Packed'].map((s) => [s, orderIds(byStatus(s))])),
      trays: active.filter((i) => i.CategoryKind === 'tray').reduce((a, i) => a + i.Quantity, 0),
      mealPacks: active.filter((i) => i.CategoryKind === 'meal').reduce((a, i) => a + i.Quantity, 0),
      servings: active.reduce((a, i) => a + i.Pax * i.Quantity, 0),
      shortages: shortages.sort(sortByName),
      ifPendingConfirmed: ifPendingConfirmed.sort(sortByName),
      productsWithoutRecipe: [...new Set([...confirmed.missing, ...pending.missing])].sort(),
    };
  });
}

module.exports = { buildPlan, flagStock, buildOutlook, usableOn };
