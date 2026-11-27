'use strict';
/**
 * UI PREVIEW MODE (no SQL Server needed). Runs the real HTTP layer, route table, authorization guard,
 * CSP/CSRF and static files against small in-memory fake services seeded with the real menu.
 * Data is fake and resets on restart. Never deploy this; it exists for design review and UI testing.
 *   node scripts/preview-server.js            -> http://localhost:3100
 * Demo sign-ins: customer.demo@gmail.com / staff.demo@gmail.com / admin.demo@gmail.com / superadmin.demo@gmail.com  (password: demo-password-123)
 */
const http = require('node:http');
const crypto = require('node:crypto');
const { createApp } = require('../server/app');
const { buildRoutes } = require('../server/routes');
const { capabilitiesFor } = require('../server/core/policy');
const { AppError, notFound, conflict, validation } = require('../server/core/errors');
const { categories, products } = require('../db/menuData');
const { costVariant } = require('../server/services/costing');
const { buildPlan, flagStock, buildOutlook } = require('../server/services/productionPlanner');
const { suggestPurchases } = require('../server/services/purchasingPlanner');
const { groupSales, summarize } = require('../server/services/reportMath');
const { redactOrder } = require('../server/core/policy');
const { ORDER_STATUSES } = require('../server/core/constants');
const { resources } = require('../server/core/resources');
const { SiteService } = require('../server/services/siteService');
const { createMemorySiteRepo, createMemoryDb } = require('../server/repositories/memorySiteRepo');
const { MediaService } = require('../server/services/mediaService');
const { createMemoryMediaRepo } = require('../server/repositories/memoryMediaRepo');
const { createMemoryStore } = require('../server/infra/mediaStore');

const PASSWORD = 'demo-password-123';
const accounts = [
  { AccountId: 1, LoginId: 'superadmin.demo@gmail.com', DisplayName: 'Olivia Owner', Role: 'superadmin', IsActive: true, MustChangePassword: false, CreatedAt: new Date().toISOString() },
  { AccountId: 2, LoginId: 'admin.demo@gmail.com', DisplayName: 'Maria Admin', Role: 'admin', IsActive: true, MustChangePassword: false, CreatedAt: new Date().toISOString() },
  { AccountId: 3, LoginId: 'staff.demo@gmail.com', DisplayName: 'Juan Staff', Role: 'staff', IsActive: true, MustChangePassword: false, CreatedAt: new Date().toISOString() },
  { AccountId: 4, LoginId: 'customer.demo@gmail.com', DisplayName: 'Ana Reyes', Role: 'customer', IsActive: true, MustChangePassword: false, CreatedAt: new Date().toISOString() },
];
const sessions = new Map();
const pub = (a, csrf) => ({ id: a.AccountId, loginId: a.LoginId, displayName: a.DisplayName, role: a.Role, mustChangePassword: a.MustChangePassword, capabilities: capabilitiesFor(a.Role), csrfToken: csrf });
const newSession = (a) => { const token = crypto.randomBytes(24).toString('base64url'); const csrf = crypto.randomBytes(16).toString('base64url'); sessions.set(token, { account: { ...a, TokenVersion: 1 }, csrf }); return { token, csrf, maxAgeSec: 3600 }; };

// ---- menu + variants ----
let vid = 1, pid = 1; const cats = categories.map((c, i) => ({ id: i + 1, ...c }));
const prods = products.map((p) => ({ id: pid++, ...p, category: cats.find((c) => c.name === p.category), variants: p.variants.map((v) => ({ id: vid++, ...v })) }));
const variantIndex = new Map(); for (const p of prods) for (const v of p.variants) variantIndex.set(v.id, { p, v });
const menu = () => ({ categories: cats.filter((c) => c.kind).map((c) => ({ id: c.id, name: c.name, kind: c.kind, products: prods.filter((p) => p.category.id === c.id).map((p) => ({ id: p.id, name: p.name, description: p.description, minQuantity: p.minQuantity, imageUrl: p.imageUrl, variants: p.variants.map((v) => ({ id: v.id, label: v.label, pax: v.pax, price: v.price })) })) })) });

// ---- orders ----
const customer = { CustomerId: 1, Name: 'Ana Reyes', Phone: '09171234567', DeliveryAddress: '12 President St, Novaliches, Quezon City', Company: null };
const findV = (name, label) => prods.find((p) => p.name === name).variants.find((v) => v.label === label);
const mkItems = (list) => list.map(([n, l, q, note]) => { const v = findV(n, l); const p = prods.find((x) => x.name === n); return { OrderItemId: Math.random(), VariantId: v.id, ProductName: n, VariantLabel: l, Pax: v.pax, UnitPrice: v.price, Quantity: q, LineTotal: v.price * q, Customization: note || null }; });
const day = (d, h) => { const t = new Date(); t.setUTCDate(t.getUTCDate() + d); t.setUTCHours(h, 0, 0, 0); return t.toISOString(); };
let orderSeq = 5;
const orders = [
  { OrderId: 1, OrderNo: 'FTC-0001', CustomerId: 1, CustomerName: 'Ana Reyes', CustomerPhone: '09171234567', CustomerCompany: null, OrderDate: day(-1, 2), DeliveryAt: day(0, 4), DeliveryAddress: '12 President St, Novaliches', SpecialInstructions: 'Please include extra calamansi.', PaymentMethod: 'GCash', CurrentStatus: 'Confirmed', Source: 'online', items: mkItems([['Chicken Inasal', '20 Pax', 1], ['Teriyaki Chicken', '10 Pax', 1]]), payments: [] },
  { OrderId: 2, OrderNo: 'FTC-0002', CustomerId: 2, CustomerName: 'Northgate Realty', CustomerPhone: '09981112222', CustomerCompany: 'Northgate Realty Inc.', OrderDate: day(-2, 3), DeliveryAt: day(0, 1), DeliveryAddress: '5th Floor Northgate Tower, Alabang', SpecialInstructions: null, PaymentMethod: 'Bank Transfer', CurrentStatus: 'Preparing', Source: 'manual', items: mkItems([['Chicken Teriyaki', 'Per pack', 40, 'No sesame'], ['Lunch & Dinner Combo', 'Per pack', 30, 'Pork Sisig ala Feliciano']]), payments: [{ PaymentId: 1, Amount: 3000, Method: 'Bank Transfer', Reference: 'BT-8831', CreatedAt: day(-1, 5) }] },
  { OrderId: 3, OrderNo: 'FTC-0003', CustomerId: 1, CustomerName: 'Ana Reyes', CustomerPhone: '09171234567', CustomerCompany: null, OrderDate: day(0, 0), DeliveryAt: day(3, 4), DeliveryAddress: '12 President St, Novaliches', SpecialInstructions: null, PaymentMethod: 'Cash on Delivery', CurrentStatus: 'Pending', Source: 'online', items: mkItems([["Silab's Lengua Consetta", '30 Pax', 1]]), payments: [] },
  { OrderId: 4, OrderNo: 'FTC-0004', CustomerId: 3, CustomerName: 'Santos Family', CustomerPhone: '09175550000', CustomerCompany: null, OrderDate: day(-6, 2), DeliveryAt: day(-5, 4), DeliveryAddress: 'Fairview, Quezon City', SpecialInstructions: null, PaymentMethod: 'Cash', CurrentStatus: 'Paid', Source: 'manual', items: mkItems([['Pork Asado', '50 Pax', 1]]), payments: [{ PaymentId: 2, Amount: 6270, Method: 'Cash', Reference: null, CreatedAt: day(-5, 6) }] },
];
const withTotals = (o) => { const total = o.items.reduce((a, i) => a + i.LineTotal, 0); const paid = o.payments.reduce((a, p) => a + p.Amount, 0); const events = o.events || [{ EventId: 1, Status: 'Pending', Note: 'Order placed online', CreatedAt: o.OrderDate }, ...(o.CurrentStatus !== 'Pending' ? ORDER_STATUSES.slice(1, ORDER_STATUSES.indexOf(o.CurrentStatus) + 1).map((s, i) => ({ EventId: i + 2, Status: s, Note: null, CreatedAt: o.OrderDate })) : [])]; const trays = o.items.some((i) => i.Pax > 1);
  return { ...o, events, Subtotal: total, Total: total, AmountPaid: paid, Balance: total - paid, PaymentStatus: paid === 0 ? 'Unpaid' : paid >= total ? 'Paid in full' : 'Partially paid', OrderType: trays && o.items.some((i) => i.Pax === 1) ? 'Mixed' : trays ? 'Party Tray' : 'Meal Pack', TotalUnits: o.items.reduce((a, i) => a + i.Quantity, 0) }; };
const page = (rows, q) => { const ps = Math.min(100, Number(q.pageSize) || 20); const pg = Number(q.page) || 1; return { rows: rows.slice((pg - 1) * ps, pg * ps), total: rows.length, page: pg, pageSize: ps }; };

// ---- costing / production fixtures (real calculators, sample numbers) ----
const ing = new Map([[1, { IngredientId: 1, Name: 'Chicken breast fillet', Category: 'poultry', BaseUnit: 'g', UnitCost: 0.26, ParLevel: 5000 }], [2, { IngredientId: 2, Name: 'Teriyaki sauce', Category: 'sauce', BaseUnit: 'ml', UnitCost: 0.12, ParLevel: 2000 }], [3, { IngredientId: 3, Name: 'Jasmine rice (raw)', Category: 'rice', BaseUnit: 'g', UnitCost: 0.06, ParLevel: 10000 }], [4, { IngredientId: 4, Name: 'Aluminum tray with lid', Category: 'packaging', BaseUnit: 'pc', UnitCost: 28, ParLevel: 10 }], [5, { IngredientId: 5, Name: 'Bento box with lid', Category: 'packaging', BaseUnit: 'pc', UnitCost: 6.5, ParLevel: 50 }]]);
const onHand = new Map([[1, 6000], [2, 2500], [3, 4000], [4, 6], [5, 120]]);
const recTray = { recipe: { YieldServings: 10, LaborCostPerServing: 12, OverheadCostPerServing: 6, ProductId: 0 }, lines: [{ IngredientId: 1, Quantity: 2200, Basis: 'batch' }, { IngredientId: 2, Quantity: 600, Basis: 'batch' }, { IngredientId: 3, Quantity: 900, Basis: 'batch' }, { IngredientId: 4, Quantity: 1, Basis: 'unit' }] };
const recBento = { recipe: { YieldServings: 1, LaborCostPerServing: 12, OverheadCostPerServing: 6, ProductId: 0 }, lines: [{ IngredientId: 1, Quantity: 200, Basis: 'batch' }, { IngredientId: 2, Quantity: 60, Basis: 'batch' }, { IngredientId: 3, Quantity: 90, Basis: 'batch' }, { IngredientId: 5, Quantity: 1, Basis: 'unit' }] };
const prodByName = (n) => prods.find((p) => p.name === n);
const recipeMap = new Map([[prodByName('Teriyaki Chicken').id, recTray], [prodByName('Chicken Teriyaki').id, recBento]]);
const costRows = () => [['Teriyaki Chicken', recTray], ['Chicken Teriyaki', recBento]].flatMap(([n, r]) => prodByName(n).variants.map((v) => ({ ProductId: prodByName(n).id, ProductName: n, VariantId: v.id, Label: v.label, Pax: v.pax, ...costVariant(r.recipe, r.lines, ing, { Pax: v.pax, Price: v.price }) })));

const dishItems = () => orders.filter((o) => ['Confirmed', 'Preparing'].includes(o.CurrentStatus)).flatMap((o) => o.items.map((i) => { const p = prods.find((x) => x.variants.some((v) => v.id === i.VariantId)); return { OrderId: o.OrderId, OrderNo: o.OrderNo, CustomerName: o.CustomerName, DeliveryAt: o.DeliveryAt, SpecialInstructions: o.SpecialInstructions, CurrentStatus: o.CurrentStatus, Customization: i.Customization, ProductId: p.id, ProductName: i.ProductName, CategoryKind: p.category.kind, VariantLabel: i.VariantLabel, Pax: i.Pax, Quantity: i.Quantity }; }));

const stock = [...ing.values()].map((i) => ({ IngredientId: i.IngredientId, Name: i.Name, Category: i.Category, BaseUnit: i.BaseUnit, ParLevel: i.ParLevel, TracksExpiry: false, OnHand: onHand.get(i.IngredientId), IsLow: onHand.get(i.IngredientId) <= i.ParLevel ? 1 : 0, NextExpiry: null, ExpiredLots: 0 }));
const lists = {
  categories: cats.map((c) => ({ CategoryId: c.id, Name: c.name, Kind: c.kind, SortOrder: c.sort, IsActive: true })),
  ingredients: [...ing.values()].map((i) => ({ ...i, TracksExpiry: false, IsActive: true })),
  suppliers: [{ SupplierId: 1, Name: 'Novaliches Meat Traders', ContactPerson: 'Mang Boy', Phone: '09170001111', Email: null, Address: null, Notes: null, IsActive: true }],
  supplierIngredients: [{ SupplierIngredientId: 1, SupplierId: 1, SupplierName: 'Novaliches Meat Traders', IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', UnitPrice: 0.26, IsPreferred: true }],
  customers: [{ CustomerId: 1, AccountId: 4, Name: 'Ana Reyes', Phone: '09171234567', Company: null, DeliveryAddress: '12 President St, Novaliches', Notes: 'Repeat customer', IsCorporate: false, RecurringOrderDetails: null }, { CustomerId: 2, AccountId: null, Name: 'Northgate Realty', Phone: '09981112222', Company: 'Northgate Realty Inc.', DeliveryAddress: 'Alabang', Notes: null, IsCorporate: true, RecurringOrderDetails: '40 bento every Friday' }],
  expenses: [{ ExpenseId: 1, ExpenseDate: '2026-10-01', Category: 'rent', Amount: 18000, Note: 'October rent', CreatedAt: new Date().toISOString() }],
  variants: prods.flatMap((p) => p.variants.map((v) => ({ VariantId: v.id, ProductId: p.id, ProductName: p.name, Label: v.label, Pax: v.pax, Price: v.price, IsActive: true }))),
  products: prods.map((p) => ({ ProductId: p.id, CategoryId: p.category.id, CategoryName: p.category.name, CategoryKind: p.category.kind, Name: p.name, Description: p.description, MinQuantity: p.minQuantity, ImageUrl: p.imageUrl, IsActive: true })),
};
const filterRows = (rows, q, keys) => (q.q ? rows.filter((r) => keys.some((k) => String(r[k] ?? '').toLowerCase().includes(String(q.q).toLowerCase()))) : rows);

// Daily party-tray limit for the preview (a real install reads it from dbo.AppSettings; 0 = no limit).
let previewMaxTrays = 12;
const services = {
  catalog: { publicMenu: async () => ({ ...menu(), site: { phone: '+63-9498702435', address: 'President St. Novaliches Q.C.', minLeadHours: 24 } }), createProduct: async () => ({ ProductId: 99 }) },
  settings: { publicInfo: async () => ({ phone: '+63-9498702435', address: 'President St. Novaliches Q.C.', minLeadHours: 24 }), all: async () => ({ 'orders.min_lead_hours': '24', 'orders.max_trays_per_day': String(previewMaxTrays), 'reports.low_margin_percent': '30', 'business.contact_phone': '+63-9498702435', 'business.address': 'President St. Novaliches Q.C.' }),
    // The daily tray limit is kept so the Order calendar reacts when a superadmin changes it in the preview.
    set: async (actor, key, body) => { if (key === 'orders.max_trays_per_day') { const n = Number(body && body.value); if (!Number.isInteger(n) || n < 0 || n > 1000) throw validation({ value: 'Must be a whole number from 0 to 1000.' }); previewMaxTrays = n; } return {}; } },
  auth: {
    login: async ({ loginId, password }) => { const a = accounts.find((x) => x.LoginId === String(loginId).toLowerCase()); if (!a || password !== PASSWORD) throw new AppError(401, 'INVALID_CREDENTIALS', 'Login ID or password is incorrect, or the account is temporarily locked.'); const s = newSession(a); return { session: s, account: pub(a, s.csrf) }; },
    registerCustomer: async (b) => { if (!b.name || !b.password || b.password.length < 12) throw validation({ password: 'Use at least 12 characters.' }); const a = { AccountId: 50 + accounts.length, LoginId: `customer.${b.name.toLowerCase().replace(/[^a-z]/g, '')}1234@gmail.com`, DisplayName: b.name, Role: 'customer', IsActive: true, MustChangePassword: false }; accounts.push(a); const s = newSession(a); return { session: s, account: pub(a, s.csrf) }; },
    logout: async (t) => { sessions.delete(t); }, me: (a, csrf) => pub(a, csrf),
    changePassword: async (actor) => { const s = newSession(actor); return { session: s, account: pub(actor, s.csrf) }; },
  },
  portal: {
    profile: async (a) => ({ ...customer, loginId: a.LoginId }), updateProfile: async () => customer,
    getCart: async () => ({ items: [] }), saveCart: async () => ({ items: [] }),
    orders: async (a, q) => { const rows = orders.filter((o) => o.CustomerId === 1).map(withTotals); return page(rows, q); },
    order: async (a, id) => { const o = orders.find((x) => x.OrderId === Number(id) && x.CustomerId === 1); if (!o) throw notFound(); return withTotals(o); },
    placeOrder: async (a, body) => { await assertMethodOffered(body); const items = mkItems(body.items.map((i) => { const { p, v } = variantIndex.get(i.variantId); return [p.name, v.label, i.quantity, i.customization]; })); const o = { OrderId: ++orderSeq, OrderNo: `FTC-${String(orderSeq).padStart(4, '0')}`, CustomerId: 1, CustomerName: 'Ana Reyes', CustomerPhone: customer.Phone, OrderDate: new Date().toISOString(), DeliveryAt: body.deliveryAt, DeliveryAddress: body.deliveryAddress, SpecialInstructions: body.specialInstructions, PaymentMethod: body.paymentMethod, CurrentStatus: 'Pending', Source: 'online', items, payments: [] }; orders.unshift(o); return withTotals(o); },
  },
  orders: {
    search: async (actor, q) => { let rows = orders.map(withTotals); if (q.status) rows = rows.filter((o) => o.CurrentStatus === q.status); rows = filterRows(rows, q, ['OrderNo', 'CustomerName']); const r = page(rows, q); return { ...r, rows: r.rows.map((o) => redactOrder(o, actor.Role)) }; },
    get: async (actor, id) => { const o = orders.find((x) => x.OrderId === Number(id)); if (!o) throw notFound(); return redactOrder(withTotals(o), actor.Role); },
    addEvent: async (a, id, b) => { const o = orders.find((x) => x.OrderId === Number(id)); const cur = ORDER_STATUSES.indexOf(o.CurrentStatus); if (ORDER_STATUSES.indexOf(b.status) !== cur + 1) throw conflict(`The next status must be "${ORDER_STATUSES[cur + 1]}".`); o.CurrentStatus = b.status; return withTotals(o); },
    addPayment: async (a, id, b) => { const o = orders.find((x) => x.OrderId === Number(id)); o.payments.push({ PaymentId: Math.random(), Amount: b.amount, Method: b.method, Reference: b.reference, CreatedAt: new Date().toISOString() }); return withTotals(o); },
    placeManual: async () => withTotals(orders[0]), edit: async (a, id) => withTotals(orders[0]), remove: async () => ({ deleted: true }),
  },
  production: {
    plan: async (date) => { const items = dishItems(); const full = buildPlan(items, recipeMap, ing, onHand); return { date, ...flagStock(full, recipeMap), ordersAwaitingConfirmation: 1 }; },
    upcoming: async (daysRaw) => {
      const days = Math.min(14, Math.max(1, parseInt(daysRaw, 10) || 7));
      const key = (d) => new Date(new Date(d).getTime() + 8 * 3600000).toISOString().slice(0, 10);
      const from = key(new Date());
      const keys = Array.from({ length: days }, (_, i) => key(Date.now() + i * 86400000));
      const rows = orders.filter((o) => ['Pending', 'Confirmed', 'Preparing', 'Packed'].includes(o.CurrentStatus)).flatMap((o) => o.items.map((i) => { const p = prods.find((x) => x.variants.some((v) => v.id === i.VariantId)); return { OrderId: o.OrderId, CurrentStatus: o.CurrentStatus, DeliveryAt: o.DeliveryAt, ProductId: p.id, ProductName: i.ProductName, CategoryKind: p.category.kind, Pax: i.Pax, Quantity: i.Quantity }; }));
      const lots = new Map([...onHand].map(([id, q]) => [id, [{ qty: q, expiresOn: null }]]));
      return { from, days, outlook: buildOutlook(keys.map((k) => ({ date: k, items: rows.filter((r) => key(r.DeliveryAt) === k) })), recipeMap, ing, lots) };
    },
  },
  inventory: { levels: async (q) => { let rows = stock; if (q.low === 'true') rows = rows.filter((r) => r.IsLow); return page(filterRows(rows, q, ['Name']), q); }, listMovements: async (q) => page([{ MovementId: 1, IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', MovementType: 'received', Quantity: 20000, Note: 'Opening stock', CreatedAt: new Date().toISOString() }, { MovementId: 2, IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', MovementType: 'used', Quantity: -8000, Note: 'Auto-deducted: order started preparing', CreatedAt: new Date().toISOString() }], q), record: async () => ({ MovementId: 3 }), removeMovement: async () => ({ deleted: true }) },
  recipes: { costing: async () => costRows(), list: async () => [{ RecipeId: 1, ProductId: prodByName('Teriyaki Chicken').id, ProductName: 'Teriyaki Chicken', YieldServings: 10, LaborCostPerServing: 12, OverheadCostPerServing: 6, LineCount: 4 }], get: async () => ({ RecipeId: 1, ProductName: 'Teriyaki Chicken', YieldServings: 10, LaborCostPerServing: 12, OverheadCostPerServing: 6, Notes: 'SAMPLE', lines: [{ IngredientId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', Quantity: 2200, Basis: 'batch' }, { IngredientId: 4, IngredientName: 'Aluminum tray with lid', BaseUnit: 'pc', Quantity: 1, Basis: 'unit' }] }), create: async () => ({}), replace: async () => ({}), remove: async () => ({}) },
  purchasing: { suggestions: async (days) => { const plan = buildPlan(dishItems().filter((i) => i.CurrentStatus === 'Confirmed'), recipeMap, ing, onHand); const req = new Map(plan.requirements.map((r) => [r.IngredientId, r.required])); return { days: 7, ...suggestPurchases([...ing.values()], req, onHand, new Map([[1, { SupplierId: 1, SupplierName: 'Novaliches Meat Traders', UnitPrice: 0.26 }]])) }; }, list: async (q) => page([{ PurchaseOrderId: 1, PoNumber: 'PO-0001', SupplierId: 1, SupplierName: 'Novaliches Meat Traders', PurchaseDate: '2026-10-08', Status: 'Ordered', LineCount: 1, TotalCost: 2600 }], q), get: async () => ({ PurchaseOrderId: 1, PoNumber: 'PO-0001', SupplierName: 'Novaliches Meat Traders', SupplierPhone: '09170001111', PurchaseDate: '2026-10-08', Status: 'Ordered', lines: [{ LineId: 1, IngredientName: 'Chicken breast fillet', BaseUnit: 'g', Quantity: 10000, UnitPrice: 0.26, LineCost: 2600 }] }), create: async () => ({ PoNumber: 'PO-0002' }), receive: async () => ({}), edit: async () => ({}), remove: async () => ({}) },
  reports: { summary: async () => { const rows = []; for (let i = 29; i >= 0; i--) { const rev = 4000 + ((i * 7919) % 6500); rows.push({ at: new Date(Date.now() - i * 86400000).toISOString(), revenue: rev, food: rev * 0.32, packaging: rev * 0.05, labor: rev * 0.14, overhead: rev * 0.07 }); } const t = (r) => summarize(r); return { range: { from: '2026-09-11', to: '2026-10-10' }, today: t(rows.slice(-1)), thisWeek: t(rows.slice(-5)), thisMonth: t(rows.slice(-10)), period: summarize(rows, { labor: 0, other: 18000 }), series: { daily: groupSales(rows, 'day'), weekly: groupSales(rows, 'week'), monthly: groupSales(rows, 'month') }, bestSellers: [{ ProductName: 'Chicken Teriyaki', UnitsSold: 220, Revenue: 50600 }, { ProductName: 'Chicken Inasal', UnitsSold: 14, Revenue: 35280 }], lowMarginItems: [{ ProductName: 'Silab\'s Lengua Consetta', Label: '10 Pax', price: 1890, totalCost: 1400, marginPct: 25.9, foodCostPct: 61 }], lowMarginThresholdPercent: 30, costCoverage: { unitsSold: 300, unitsWithoutRecipe: 24 }, note: 'Costs are standard recipe costs of items sold plus expenses logged in the range.' }; } },
  accounts: { list: async (a, q) => page(filterRows(accounts.filter((x) => !q.role || x.Role === q.role), q, ['LoginId', 'DisplayName']), q), get: async (id) => accounts.find((x) => x.AccountId === Number(id)), create: async (a, b) => ({ account: { AccountId: 99, LoginId: 'staff.new1234@gmail.com', Role: b.role }, temporaryPassword: 'Ab3dE-fGh7k-Lm9nPq' }), update: async () => ({}), changeRole: async () => ({}), setActive: async () => ({}), resetPassword: async () => ({ temporaryPassword: 'Zy8xW-vUt6s-Rq5pOn' }), remove: async () => ({ deleted: true }) },
  audit: { list: async (q) => page([{ AuditId: 3, ActorAccountId: 1, ActorRole: 'superadmin', Action: 'account.role_change', EntityType: 'Account', EntityId: '3', Summary: '{"from":"customer","to":"staff"}', Ip: '::1', CreatedAt: new Date().toISOString() }, { AuditId: 2, ActorAccountId: 2, ActorRole: 'admin', Action: 'order.status', EntityType: 'orders', EntityId: '2', Summary: '{"from":"Confirmed","to":"Preparing"}', Ip: '::1', CreatedAt: new Date().toISOString() }], q) },
  customers: { profile: async (id) => ({ ...lists.customers.find((c) => c.CustomerId === Number(id)), stats: { Orders: 3, AverageOrderValue: 3500, LastOrderDate: new Date().toISOString(), LifetimeValue: 10500 }, favorites: [{ ProductName: 'Chicken Inasal', TotalQuantity: 3, Orders: 3 }], recentOrders: orders.slice(0, 2).map(withTotals) }) },
  resourcesSvc: {
    list: async (def, q) => page(filterRows(lists[def.key] || [], q, ['Name', 'ProductName', 'SupplierName', 'IngredientName', 'Note']), q),
    get: async (def, id) => { const r = (lists[def.key] || []).find((x) => Object.values(x)[0] === Number(id)); if (!r) throw notFound(); return def.children ? { ...r, variants: lists.variants.filter((v) => v.ProductId === r.ProductId) } : r; },
    create: async (def, b) => ({ ...b }), update: async (def, id, b) => ({ ...b }), remove: async () => ({ deleted: true }),
  },
};

// Order calendar, kitchen board and food cost variance run the REAL pure functions over the fake orders above.
{
  const { buildCalendar, buildVariance, isMonthKey, isDateKey } = require('../server/services/scheduleMath');
  const { can } = require('../server/core/policy');
  const localKey = (d) => new Date(new Date(d).getTime() + 8 * 3600000).toISOString().slice(0, 10);
  const trayCount = (o) => o.items.reduce((n, i) => n + (i.Pax > 1 ? i.Quantity : 0), 0);
  services.schedule = {
    calendar: async (actor, m) => {
      const todayKey = localKey(Date.now()); const month = isMonthKey(m) ? m : todayKey.slice(0, 7);
      const byDay = new Map();
      for (const o of orders.map(withTotals).filter((x) => !['Cancelled', 'Refunded'].includes(x.CurrentStatus))) {
        const k = localKey(o.DeliveryAt); if (k.slice(0, 7) !== month) continue;
        const r = byDay.get(k) || { Day: k, Orders: 0, Pending: 0, Trays: 0, MealPacks: 0, Sales: 0 };
        r.Orders += 1; r.Pending += o.CurrentStatus === 'Pending' ? 1 : 0; r.Trays += trayCount(o); r.MealPacks += o.items.reduce((n, i) => n + (i.Pax === 1 ? i.Quantity : 0), 0); r.Sales += o.Total;
        byDay.set(k, r);
      }
      return buildCalendar({ month, rows: [...byDay.values()], max: previewMaxTrays, todayKey, showMoney: can(actor.Role, 'reports', 'view') });
    },
    board: async (actor, d) => {
      const date = isDateKey(d) ? d : localKey(Date.now());
      const rows = orders.map(withTotals).filter((o) => localKey(o.DeliveryAt) === date && !['Cancelled', 'Refunded'].includes(o.CurrentStatus)).map((o) => redactOrder(o, actor.Role));
      return { date, today: localKey(Date.now()), statuses: ORDER_STATUSES, pending: rows.filter((o) => o.CurrentStatus === 'Pending').length, orders: rows };
    },
  };
  services.variance = {
    report: async (q) => {
      const today = localKey(Date.now());
      const r = buildVariance([
        { IngredientId: 1, Name: 'Chicken breast fillet', Category: 'poultry', BaseUnit: 'g', UsedQty: 61400, UsedValue: 15964, WasteQty: 1800, WasteValue: 468, CountAdjQty: -3700, CountAdjValue: -962 },
        { IngredientId: 2, Name: 'Teriyaki sauce', Category: 'sauce', BaseUnit: 'ml', UsedQty: 9400, UsedValue: 1128, CountAdjQty: 300, CountAdjValue: 36 },
        { IngredientId: 3, Name: 'Jasmine rice', Category: 'rice', BaseUnit: 'g', UsedQty: 72000, UsedValue: 3888, WasteQty: 1100, WasteValue: 59.4 },
        { IngredientId: 6, Name: 'Garlic', Category: 'vegetable', BaseUnit: 'g', UsedQty: 4800, UsedValue: 672, SpoilageQty: 600, SpoilageValue: 84, CountAdjQty: -200, CountAdjValue: -28 },
        { IngredientId: 5, Name: 'Aluminum tray, large', Category: 'packaging', BaseUnit: 'pc', UsedQty: 44, UsedValue: 1232, WasteQty: 3, WasteValue: 84 },
      ]);
      return { from: isDateKey(q.from) ? q.from : today, to: isDateKey(q.to) ? q.to : today, sales: 118400, ...r };
    },
  };
}

// The website content runs on the real service over the in-memory repository, so the editor and the public site behave as they do in production.
// The media library shares the same memory database: an uploaded item is what publish validation and usage see.
const mediaMemory = createMemoryMediaRepo();
const siteMemory = createMemorySiteRepo({ media: mediaMemory });
const siteAudit = { entries: [], async record(_, e) { this.entries.push(e); }, snapshot() { return structuredClone(this.entries); }, restore(saved) { this.entries = saved; } };
const siteDb = createMemoryDb(siteMemory, mediaMemory, siteAudit);
services.site = new SiteService({ db: siteDb, repo: siteMemory, audit: siteAudit });
services.media = new MediaService({ db: siteDb, repo: mediaMemory, store: createMemoryStore(), audit: siteAudit, site: siteMemory });

// Same rule as CustomerPortalService.placeOrder: a payment method switched off on the site cannot be used at checkout.
async function assertMethodOffered(body) {
  const method = body && typeof body === 'object' ? body.paymentMethod : undefined;
  if (typeof method !== 'string') return;
  const entry = (((await services.site.publicSite()).document.checkout || {}).methods || []).find((m) => m.method === method);
  if (!entry || entry.enabled === false) throw validation({ paymentMethod: 'This payment method is not offered right now.' });
}

const config = { publicOrigin: null, secureCookies: false, trustProxy: false, cookieName: 'fts_sid', apiRateLimit: 100000, publicDir: require('node:path').join(__dirname, '..', 'public') };
const app = createApp({ routes: buildRoutes(services), resolveSession: async (t) => sessions.get(t) || null, config, media: services.media });
const port = Number(process.env.PREVIEW_PORT || 3100);
services.site.ensureInitialized().then(() => http.createServer(app).listen(port, () => console.log(`UI preview (fake data) on http://localhost:${port}   password for demo logins: ${PASSWORD}`)));
