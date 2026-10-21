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

module.exports = { can, assertCan, capabilitiesFor, redactOrder, ACTION_BY_METHOD };
