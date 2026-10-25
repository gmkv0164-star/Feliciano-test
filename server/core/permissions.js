'use strict';
/**
 * Single source of truth for the role -> resource -> action matrix.
 * Anything not listed is denied. The login identifier is never consulted here.
 *
 * Append-only business events (order status events, payments, stock movements,
 * purchase receipts) are modelled as separate resources so Admin can ADD them
 * without being able to EDIT or DELETE existing records.
 */
const VIEW = 'view', CREATE = 'create', UPDATE = 'update', DELETE = 'delete';

const ALL_RESOURCES = Object.freeze([
  'products', 'categories', 'variants', 'ingredients', 'ingredientUnits', 'recipes', 'inventory',
  'stockMovements', 'ingredientLots',
  'orders', 'orderEvents', 'payments', 'orderLabor', 'production', 'purchaseOrders', 'purchaseReceipts',
  'weeklyMenu', 'teamOrders',
  'suppliers', 'supplierIngredients', 'customers', 'expenses', 'reports',
  'accounts', 'settings', 'audit',
  // Website management. Only the superadmin holds these: nothing grants them to another role.
  'site', 'siteRevisions', 'media',
]);

const staff = {
  orders: [VIEW], production: [VIEW], inventory: [VIEW],
  products: [VIEW], categories: [VIEW], variants: [VIEW],
  // What is on the menu this week is public information - it is printed on the order form. The
  // kitchen needs it to prepare. Changing it is not here, and not for admin either.
  weeklyMenu: [VIEW],
};

const admin = {
  products: [VIEW, CREATE], categories: [VIEW, CREATE], variants: [VIEW, CREATE],
  ingredients: [VIEW, CREATE], recipes: [VIEW, CREATE],
  // Admin may add a pack size, because suppliers introduce them constantly. Changing a conversion
  // factor is UPDATE and stays with superadmin: it silently rewrites the cost of every recipe the
  // ingredient appears in.
  ingredientUnits: [VIEW, CREATE],
  inventory: [VIEW], stockMovements: [VIEW, CREATE],
  // Lots carry what each delivery cost, so viewing them is admin and above, never staff. There is
  // no CREATE here because a lot is never made directly: it is the by-product of receiving stock,
  // which is stockMovements.CREATE above. Correcting what a lot cost is UPDATE, superadmin only.
  ingredientLots: [VIEW],
  orders: [VIEW, CREATE], orderEvents: [CREATE], payments: [CREATE],
  // Recording who worked an order is an append like a status event, and it is the office's
  // daily job, so admin may enter and correct it. Once the order is Paid the service requires
  // UPDATE to change the figure, which only superadmin holds.
  orderLabor: [VIEW, CREATE],
  production: [VIEW],
  purchaseOrders: [VIEW, CREATE], purchaseReceipts: [CREATE],
  // The weekly menu is Chef Bryan's, and he is the superadmin. Admin can read it but not set it:
  // a dish put on Wednesday commits the kitchen, the purchasing plan and the price five teams pay,
  // which is a decision for the person who owns the food, not for whoever is on the office desk.
  weeklyMenu: [VIEW],
  // A submitted week is reviewed the way a payment is recorded: the office does it daily, and the
  // actions only ever append - confirm and decline both write a decision and advance or cancel the
  // orders through the ordinary status flow. Editing the days of a week somebody already submitted,
  // or deleting the week, is UPDATE and DELETE, and stays with superadmin.
  teamOrders: [VIEW, CREATE],
  suppliers: [VIEW, CREATE], supplierIngredients: [VIEW, CREATE],
  customers: [VIEW, CREATE], expenses: [VIEW, CREATE], reports: [VIEW],
};

const superadmin = Object.fromEntries(ALL_RESOURCES.map((r) => [r, [VIEW, CREATE, UPDATE, DELETE]]));

const MATRIX = Object.freeze({
  customer: Object.freeze({}), // customers use explicit /api/me/* workflows only
  staff: Object.freeze(staff),
  admin: Object.freeze(admin),
  superadmin: Object.freeze(superadmin),
});

module.exports = { MATRIX, ALL_RESOURCES, ACTIONS: { VIEW, CREATE, UPDATE, DELETE } };
