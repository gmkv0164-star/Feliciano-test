'use strict';
const ROLES = Object.freeze({ CUSTOMER: 'customer', STAFF: 'staff', ADMIN: 'admin', SUPERADMIN: 'superadmin' });
const ROLE_LIST = Object.freeze(Object.values(ROLES));
// "Pending" is added for online orders that await confirmation (Confirmed is the first status in the requirements).
// This is the linear flow: an order moves one step along it at a time.
const ORDER_STATUSES = Object.freeze(['Pending', 'Confirmed', 'Preparing', 'Packed', 'Out for Delivery', 'Delivered', 'Paid']);
// Terminal states that sit outside the flow. They exist so that clearing an order no longer means
// deleting it, which used to destroy the financial and audit trail.
const ORDER_END_STATUSES = Object.freeze(['Cancelled', 'Refunded']);
// Which states each terminal state may be entered from. An order that was never confirmed can be
// cancelled; one that was delivered or paid is refunded instead, because the food is gone. A
// cancelled order can still be refunded afterwards, which is the usual order of events when money
// has already changed hands.
const ORDER_END_TRANSITIONS = Object.freeze({
  Cancelled: Object.freeze(['Pending', 'Confirmed', 'Preparing', 'Packed', 'Out for Delivery']),
  Refunded: Object.freeze(['Delivered', 'Paid', 'Cancelled']),
});
const ALL_ORDER_STATUSES = Object.freeze([...ORDER_STATUSES, ...ORDER_END_STATUSES]);
// Statuses that must never count as sales: not yet confirmed, or undone.
const NON_SALES_STATUSES = Object.freeze(['Pending', 'Cancelled', 'Refunded']);
const PAYMENT_KINDS = Object.freeze(['payment', 'refund']);
const PAYMENT_METHODS = Object.freeze(['Cash', 'GCash', 'Bank Transfer', 'Cash on Delivery']);
const MOVEMENT_TYPES = Object.freeze(['received', 'used', 'adjustment', 'waste', 'spoilage']);
const INGREDIENT_CATEGORIES = Object.freeze(['meat', 'poultry', 'seafood', 'vegetable', 'rice', 'sauce', 'dry goods', 'dairy', 'packaging']);
const UNITS = Object.freeze(['g', 'ml', 'pc']);
const EXPENSE_CATEGORIES = Object.freeze(['labor', 'gas', 'electricity', 'rent', 'other']);
const SETTING_KEYS = Object.freeze({
  'orders.min_lead_hours': { type: 'int', min: 0, max: 720, default: '24' },
  // How many party trays the kitchen can take for one delivery day. 0 means no limit, which is
  // how the shop worked before this setting existed, so adding it changes nothing until a
  // superadmin chooses a number. Only online checkouts are refused when a day is full: an order
  // the office records by hand is a decision someone made knowingly, and the calendar shows it.
  'orders.max_trays_per_day': { type: 'int', min: 0, max: 1000, default: '0' },
  // One business-wide labour rate, replacing the per-recipe LaborCostPerServing column.
  // Superadmin-only like every setting, because changing it moves the margin on every product.
  // The rate is stamped onto each order when it is created, so raising it never restates an
  // order that has already been placed.
  'labor.cost_per_pax': { type: 'decimal', min: 0, max: 100000, scale: 2, default: '14' },
  'reports.low_margin_percent': { type: 'int', min: 0, max: 100, default: '30' },
  'business.contact_phone': { type: 'string', max: 40, default: '+63-9498702435' },
  'business.address': { type: 'string', max: 200, default: 'President St. Novaliches Q.C.' },
});
module.exports = { ROLES, ROLE_LIST, ORDER_STATUSES, ORDER_END_STATUSES, ORDER_END_TRANSITIONS, ALL_ORDER_STATUSES, NON_SALES_STATUSES, PAYMENT_METHODS, PAYMENT_KINDS, MOVEMENT_TYPES, INGREDIENT_CATEGORIES, UNITS, EXPENSE_CATEGORIES, SETTING_KEYS };
