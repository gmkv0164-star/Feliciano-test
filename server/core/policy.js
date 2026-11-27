'use strict';
const { MATRIX } = require('./permissions');
const { unauthorized, forbidden } = require('./errors');

const ACTION_BY_METHOD = Object.freeze({ GET: 'view', POST: 'create', PATCH: 'update', PUT: 'update', DELETE: 'delete' });

function can(role, resource, action) {
  if (typeof role !== 'string' || !Object.prototype.hasOwnProperty.call(MATRIX, role)) return false;
  const actions = MATRIX[role][resource];
  return Array.isArray(actions) && actions.includes(action);
}

function assertCan(actor, resource, action) {
  if (!actor) throw unauthorized();
  if (!can(actor.role, resource, action)) throw forbidden();
}

/** Capabilities the UI may use to decide what to show. Never used for enforcement. */
function capabilitiesFor(role) {
  const out = {};
  for (const [resource, actions] of Object.entries(MATRIX[role] || {})) out[resource] = [...actions];
  return out;
}

// LaborCost and LaborRatePerPax are money, so they are redacted like every other figure.
// LaborerCount stays: how many people worked an order is kitchen information, not financial,
// and the production side of the house has a legitimate reason to see it.
const STAFF_HIDDEN_ORDER_FIELDS = ['Subtotal', 'Total', 'AmountPaid', 'Balance', 'PaymentMethod', 'PaymentStatus', 'CustomerPhone', 'CustomerEmail', 'Source', 'CreatedByAccountId', 'LaborCost', 'LaborRatePerPax'];
function redactOrder(row, role) {
  if (!row || role !== 'staff') return row;
  const out = { ...row };
  for (const f of STAFF_HIDDEN_ORDER_FIELDS) delete out[f];
  delete out.payments;
  if (Array.isArray(out.items)) out.items = out.items.map((i) => { const c = { ...i }; delete c.UnitPrice; delete c.LineTotal; return c; });
  return out;
}

// Allow-list: a customer sees only these. A new column added to the order query stays hidden
// until someone decides, here, that customers may see it.
const CUSTOMER_ORDER_FIELDS = Object.freeze([
  'OrderId', 'OrderNo', 'OrderDate', 'DeliveryAt', 'DeliveryAddress', 'SpecialInstructions', 'PaymentMethod',
  'CurrentStatus', 'Subtotal', 'Total', 'AmountPaid', 'Balance', 'PaymentStatus',
  'CustomerName', 'CustomerPhone', 'CustomerCompany', 'OrderType', 'TotalUnits', 'TeamOrderId',
]);
const CUSTOMER_ITEM_FIELDS = Object.freeze(['OrderItemId', 'VariantId', 'ProductName', 'VariantLabel', 'Pax', 'UnitPrice', 'Quantity', 'LineTotal', 'Customization']);
const CUSTOMER_EVENT_FIELDS = Object.freeze(['Status', 'Note', 'CreatedAt']);
const CUSTOMER_PAYMENT_FIELDS = Object.freeze(['Amount', 'Method', 'Reference', 'CreatedAt']);
const pick = (row, keys) => Object.fromEntries(keys.filter((k) => Object.hasOwn(row, k)).map((k) => [k, row[k]]));
function customerOrderView(row) {
  if (!row) return row;
  const out = pick(row, CUSTOMER_ORDER_FIELDS);
  if (Array.isArray(row.items)) out.items = row.items.map((i) => pick(i, CUSTOMER_ITEM_FIELDS));
  if (Array.isArray(row.events)) out.events = row.events.map((e) => pick(e, CUSTOMER_EVENT_FIELDS));
  if (Array.isArray(row.payments)) out.payments = row.payments.map((x) => pick(x, CUSTOMER_PAYMENT_FIELDS));
  return out;
}

module.exports = { can, assertCan, capabilitiesFor, redactOrder, customerOrderView, ACTION_BY_METHOD };
