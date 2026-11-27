'use strict';
/**
 * The complete API surface. Every route declares its authorization requirement here;
 * the central guard in app.js enforces it before any handler runs (deny by default).
 */
const { resources } = require('../core/resources');
const { ACTION_BY_METHOD, capabilitiesFor, can } = require('../core/policy');
const { notFound } = require('../core/errors');
const { validateId } = require('../core/validate');
const C = require('../core/constants');
const { familyOf, MEDIA_LIMITS } = require('../services/mediaFormat');
const { MEDIA_TYPES } = require('../services/mediaService');

const { created } = require('../http/reply');
const { addGoogleRoutes } = require('./google');
const R =(resource, action) => ({ resource, action });
/** The two raw-body routes (upload and replace): the declared type picks the cap; the service re-checks the sniffed type. */
const DRAFT_JSON = { maxJsonBytes: 4 * 1024 * 1024 };
const MEDIA_RAW = { rawBody: { types: [...MEDIA_TYPES], maxBytes: (type) => MEDIA_LIMITS[familyOf(type)] } };
const declaredType = (ctx) => String(ctx.req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();

function describeFields(def) {
  return Object.entries(def.fields).map(([name, f]) => ({ name, type: f.type, required: !!f.required, nullable: !!f.nullable, createOnly: !!f.createOnly, max: f.max, min: f.min, values: f.values, default: f.default }));
}

/** The `add` helper used below: every route object carries `opts` ({} unless given, e.g. { rawBody }). */
const routeAdder = (routes) => (method, path, auth, handler, opts = {}) => routes.push({ method, path, auth, handler, opts });

function buildRoutes(s) {
  const routes = [];
  const add = routeAdder(routes);
  const meta = (ctx) => ({ role: ctx.actor.Role, capabilities: capabilitiesFor(ctx.actor.Role) });
  const withAuthCookie = (ctx, result) => { ctx.setSessionCookie(result.session.token, result.session.maxAgeSec); return result.account; };

  // ---- Public ----
  add('GET', '/api/health', 'public', () => ({ status: 'ok' }));
  add('GET', '/api/public/menu', 'public', async () => ({ ...(await s.catalog.publicMenu()), site: await s.settings.publicInfo() }));
  // This week's meals. Public because the order form is public: a coordinator reads the week,
  // prices it and fills it in before signing in, exactly as they would have read the form.
  add('GET', '/api/public/weekly-menu', 'public', () => s.weeklyMenu.week({ activeOnly: true }));
  add('POST', '/api/auth/login', 'public', async (ctx) => withAuthCookie(ctx, await s.auth.login(ctx.body, ctx)));
  add('POST', '/api/auth/register', 'public', async (ctx) => created(withAuthCookie(ctx, await s.auth.registerCustomer(ctx.body, ctx))));

  add('GET', '/api/auth/session', 'public', (ctx) => (ctx.actor ? s.auth.me(ctx.actor, ctx.session.csrf) : { anonymous: true }));
  // Sign in with Google: only the "enabled?" probe unless GOOGLE_CLIENT_ID is configured.
  addGoogleRoutes(add, s);

  // ---- Any signed-in account ----
  add('GET', '/api/auth/me', 'session', (ctx) => s.auth.me(ctx.actor, ctx.session.csrf));
  add('POST', '/api/auth/logout', 'session', async (ctx) => { await s.auth.logout(ctx.sessionToken); ctx.clearSessionCookie(); return { ok: true }; });
  add('POST', '/api/auth/change-password', 'session', async (ctx) => withAuthCookie(ctx, await s.auth.changePassword(ctx.actor, ctx.body, { ip: ctx.ip })));

  // ---- Customer workflows (own data only) ----
  add('GET', '/api/me/profile', 'customer', (ctx) => s.portal.profile(ctx.actor));
  add('PATCH', '/api/me/profile', 'customer', (ctx) => s.portal.updateProfile(ctx.actor, ctx.body));
  add('GET', '/api/me/cart', 'customer', (ctx) => s.portal.getCart(ctx.actor));
  add('PUT', '/api/me/cart', 'customer', (ctx) => s.portal.saveCart(ctx.actor, ctx.body));
  add('GET', '/api/me/orders', 'customer', (ctx) => s.portal.orders(ctx.actor, ctx.query));
  add('GET', '/api/me/orders/:id', 'customer', (ctx) => s.portal.order(ctx.actor, ctx.params.id));
  add('POST', '/api/me/orders', 'customer', async (ctx) => created(await s.portal.placeOrder(ctx.actor, ctx.body, ctx.ip)));
  // A coordinator's own weeks. Registered before ':id' is irrelevant here - these are distinct
  // literal paths - but the order below still matters: 'repeat' must not be read as an id.
  add('GET', '/api/me/team-orders', 'customer', (ctx) => s.portal.teamOrders(ctx.actor, ctx.query));
  add('POST', '/api/me/team-orders', 'customer', async (ctx) => created(await s.portal.submitTeamOrder(ctx.actor, ctx.body, ctx.ip)));
  add('POST', '/api/me/team-orders/:id/repeat', 'customer', async (ctx) => created(await s.portal.repeatTeamOrder(ctx.actor, ctx.params.id, ctx.body, ctx.ip)));
  add('GET', '/api/me/team-orders/:id', 'customer', (ctx) => s.portal.teamOrder(ctx.actor, ctx.params.id));

  // ---- Management (role-gated) ----
  add('GET', '/api/m/meta', 'management', (ctx) => {
    const forms = {};
    for (const [key, def] of Object.entries(resources)) if (can(ctx.actor.Role, def.perm, 'view')) forms[key] = { perm: def.perm, fields: describeFields(def) };
    // The full role matrix is read-only policy, not a secret, but it is still disclosed on a need-to-know basis:
    // only to roles allowed to view accounts (superadmin), which are the only ones that can display it.
    const matrix = can(ctx.actor.Role, 'accounts', 'view')
      ? Object.fromEntries(C.ROLE_LIST.map((r) => [r, capabilitiesFor(r)]))
      : undefined;
    // orderStatuses stays the linear flow. The terminal states and the transitions into them are
    // sent separately so the console can offer exactly what the server will accept, from the same
    // source of truth, rather than keeping its own copy of the rules.
    return { ...meta(ctx), forms, matrix, enums: { orderStatuses: C.ORDER_STATUSES, orderEndStatuses: C.ORDER_END_STATUSES, orderEndTransitions: C.ORDER_END_TRANSITIONS, paymentMethods: C.PAYMENT_METHODS, paymentKinds: C.PAYMENT_KINDS, movementTypes: C.MOVEMENT_TYPES, ingredientCategories: C.INGREDIENT_CATEGORIES, units: C.UNITS, expenseCategories: C.EXPENSE_CATEGORIES, roles: C.ROLE_LIST } };
  });

  // Orders
  add('GET', '/api/m/orders', R('orders', 'view'), (ctx) => s.orders.search(ctx.actor, ctx.query));
  add('POST', '/api/m/orders', R('orders', 'create'), async (ctx) => created(await s.orders.placeManual(ctx.actor, ctx.body, ctx.ip)));
  // Registered before '/api/m/orders/:id': Router.match returns the first pattern that fits,
  // and ':id' would otherwise capture the literal word 'labor-pending' and fail validation.
  // Labour actually spent on an order. Recorded after the job, and it replaces the per-pax
  // estimate for that order in Sales & profit rather than adding to it.
  // Bookings per delivery day for the order calendar. Literal path, so it sits above ':id' too.
  // Anyone who may see orders may see the calendar; peso totals are added only for roles that
  // may see reports, decided inside the service.
  add('GET', '/api/m/orders/calendar', R('orders', 'view'), (ctx) => s.schedule.calendar(ctx.actor, ctx.query.month));
  add('GET', '/api/m/orders/labor-pending', R('orderLabor', 'view'), (ctx) => s.orders.laborPending(ctx.query));
  add('GET', '/api/m/orders/:id', R('orders', 'view'), (ctx) => s.orders.get(ctx.actor, ctx.params.id));
  add('PATCH', '/api/m/orders/:id', R('orders', 'update'), (ctx) => s.orders.edit(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('DELETE', '/api/m/orders/:id', R('orders', 'delete'), (ctx) => s.orders.remove(ctx.actor, ctx.params.id, ctx.ip));
  add('POST', '/api/m/orders/:id/events', R('orderEvents', 'create'), async (ctx) => created(await s.orders.addEvent(ctx.actor, ctx.params.id, ctx.body, ctx.ip)));
  add('POST', '/api/m/orders/:id/payments', R('payments', 'create'), async (ctx) => created(await s.orders.addPayment(ctx.actor, ctx.params.id, ctx.body, ctx.ip)));
  add('POST', '/api/m/orders/:id/labor', R('orderLabor', 'create'), async (ctx) => created(await s.orders.recordLabor(ctx.actor, ctx.params.id, ctx.body, ctx.ip, can(ctx.actor.Role, 'orderLabor', 'update'))));

  // The weekly menu. Reading is admin and staff; setting a day is superadmin, because the dish on
  // Wednesday commits the kitchen, the purchasing plan and the price five teams pay.
  add('GET', '/api/m/weekly-menu', R('weeklyMenu', 'view'), () => s.weeklyMenu.week({ activeOnly: false }));
  add('GET', '/api/m/weekly-menu/problems', R('weeklyMenu', 'view'), () => s.weeklyMenu.problems());
  // PUT, not PATCH: the whole day is replaced by the list Chef Bryan is looking at, so what he
  // sees on screen is what gets stored even if somebody else edited the day meanwhile.
  add('PUT', '/api/m/weekly-menu/:day', R('weeklyMenu', 'update'), (ctx) => s.weeklyMenu.setDay(ctx.actor, ctx.params.day, ctx.body, ctx.ip));

  // Weekly team orders. 'confirm', 'decline' and 'repeat' are registered before ':id' because
  // Router.match returns the first pattern that fits and ':id' would swallow the literal words.
  add('GET', '/api/m/team-orders', R('teamOrders', 'view'), (ctx) => s.team.list(ctx.query));
  add('POST', '/api/m/team-orders', R('teamOrders', 'create'), async (ctx) => created(await s.team.submitFor(ctx.actor, ctx.body, ctx.ip)));
  add('POST', '/api/m/team-orders/:id/confirm', R('teamOrders', 'create'), (ctx) => s.team.confirm(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('POST', '/api/m/team-orders/:id/decline', R('teamOrders', 'create'), (ctx) => s.team.decline(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('POST', '/api/m/team-orders/:id/repeat', R('teamOrders', 'create'), async (ctx) => created(await s.team.repeat(ctx.actor, ctx.params.id, ctx.body, ctx.ip)));
  add('GET', '/api/m/team-orders/:id', R('teamOrders', 'view'), (ctx) => s.team.get(ctx.params.id));

  // Inventory
  add('GET', '/api/m/inventory', R('inventory', 'view'), (ctx) => s.inventory.levels(ctx.query));
  add('GET', '/api/m/stock-movements', R('stockMovements', 'view'), (ctx) => s.inventory.listMovements(ctx.query));
  add('POST', '/api/m/stock-movements', R('stockMovements', 'create'), async (ctx) => created(await s.inventory.record(ctx.actor, ctx.body, ctx.ip)));
  add('DELETE', '/api/m/stock-movements/:id', R('stockMovements', 'delete'), (ctx) => s.inventory.removeMovement(ctx.actor, ctx.params.id, ctx.ip));

  // Lots. Every receipt keeps its own quantity, expiry and the price actually paid for it.
  // These carry costs, so they sit behind ingredientLots.view (admin and above), never inventory.
  add('GET', '/api/m/lots', R('ingredientLots', 'view'), (ctx) => s.inventory.listLots(ctx.query));
  add('GET', '/api/m/lots/watchlist', R('ingredientLots', 'view'), (ctx) => s.inventory.watchlist(ctx.query));
  // Writing off an expired lot is a spoilage movement that happens to name a lot, so it is gated
  // on the same permission as any other append to the ledger rather than inventing a new one.
  add('POST', '/api/m/lots/:id/write-off', R('stockMovements', 'create'), async (ctx) => created(await s.inventory.writeOffLot(ctx.actor, ctx.params.id, ctx.body, ctx.ip)));
  // Correcting what a delivery cost restates money, so it is UPDATE: superadmin only, and refused
  // once anything has been drawn from the lot.
  add('PATCH', '/api/m/lots/:id/cost', R('ingredientLots', 'update'), (ctx) => s.inventory.correctLotCost(ctx.actor, ctx.params.id, ctx.body, ctx.ip));

  // Purchase units and base-unit restatement
  add('GET', '/api/m/ingredients/:id/units', R('ingredientUnits', 'view'), (ctx) => s.ingredientUnits.forIngredient(ctx.params.id));
  add('POST', '/api/m/ingredient-units/:id/default', R('ingredientUnits', 'update'), (ctx) => s.ingredientUnits.setDefault(ctx.actor, ctx.params.id, ctx.ip));
  add('GET', '/api/m/ingredients/:id/base-unit', R('ingredients', 'update'), (ctx) => s.ingredientUnits.previewBaseUnit(ctx.params.id, ctx.query));
  add('POST', '/api/m/ingredients/:id/base-unit', R('ingredients', 'update'), (ctx) => s.ingredientUnits.changeBaseUnit(ctx.actor, ctx.params.id, ctx.body, ctx.ip));

  // Recipes & costing
  add('GET', '/api/m/recipes', R('recipes', 'view'), () => s.recipes.list());
  add('GET', '/api/m/recipes/costing', R('recipes', 'view'), async () => ({ rows: await s.recipes.costing() }));
  add('POST', '/api/m/recipes', R('recipes', 'create'), async (ctx) => created(await s.recipes.create(ctx.actor, ctx.body, ctx.ip)));
  add('GET', '/api/m/recipes/:id', R('recipes', 'view'), (ctx) => s.recipes.get(ctx.params.id));
  // What a proposed change would do, before it is saved. Read-only: it writes nothing, but it
  // is a preview of an update, so it sits behind the same permission as making one.
  add('POST', '/api/m/recipes/:id/impact', R('recipes', 'update'), (ctx) => s.recipes.impact(ctx.params.id, ctx.body));
  add('PUT', '/api/m/recipes/:id', R('recipes', 'update'), (ctx) => s.recipes.replace(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('DELETE', '/api/m/recipes/:id', R('recipes', 'delete'), (ctx) => s.recipes.remove(ctx.actor, ctx.params.id, ctx.ip));

  // Production (read-only for staff)
  add('GET', '/api/m/production', R('production', 'view'), (ctx) => s.production.plan(ctx.query.date));
  // Look-ahead across the coming days (includes Pending orders, shown apart). Same permission as the sheet.
  add('GET', '/api/m/production/upcoming', R('production', 'view'), (ctx) => s.production.upcoming(ctx.query.days));
  // Kitchen board: one day's orders grouped by status. Reading it is production:view (staff
  // included, redacted). Moving a ticket uses the existing /orders/:id/events route, which is
  // orderEvents:create - admin and superadmin - so the board adds no new way to change data.
  add('GET', '/api/m/production/board', R('production', 'view'), (ctx) => s.schedule.board(ctx.actor, ctx.query.date));

  // Purchasing
  add('GET', '/api/m/purchasing/suggestions', R('purchaseOrders', 'view'), (ctx) => s.purchasing.suggestions(ctx.query.days));
  add('GET', '/api/m/purchase-orders', R('purchaseOrders', 'view'), (ctx) => s.purchasing.list(ctx.query));
  add('POST', '/api/m/purchase-orders', R('purchaseOrders', 'create'), async (ctx) => created(await s.purchasing.create(ctx.actor, ctx.body, ctx.ip)));
  add('GET', '/api/m/purchase-orders/:id', R('purchaseOrders', 'view'), (ctx) => s.purchasing.get(ctx.params.id));
  add('PATCH', '/api/m/purchase-orders/:id', R('purchaseOrders', 'update'), (ctx) => s.purchasing.edit(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('DELETE', '/api/m/purchase-orders/:id', R('purchaseOrders', 'delete'), (ctx) => s.purchasing.remove(ctx.actor, ctx.params.id, ctx.ip));
  add('POST', '/api/m/purchase-orders/:id/receive', R('purchaseReceipts', 'create'), async (ctx) => created(await s.purchasing.receive(ctx.actor, ctx.params.id, ctx.ip)));

  // Customers (database view with order history) and products with price options
  add('GET', '/api/m/customers/:id/profile', R('customers', 'view'), async (ctx) => (await s.customers.profile(validateId(ctx.params.id))) || Promise.reject(notFound()));
  add('POST', '/api/m/products', R('products', 'create'), async (ctx) => created(await s.catalog.createProduct(ctx.actor, ctx.body, ctx.ip)));

  // Supplier requote: what a price change does to every margin, then applying it.
  // The preview is a read, so admin may look. Applying rewrites what ingredients cost, so it
  // sits with every other cost change: superadmin only.
  add('POST', '/api/m/supplier-items/impact', R('supplierIngredients', 'view'), (ctx) => s.supplierSync.requoteImpact(ctx.body));
  add('POST', '/api/m/supplier-items/apply', R('ingredients', 'update'), (ctx) => s.supplierSync.applyRequote(ctx.actor, ctx.body, ctx.ip));

  // Reports
  add('GET', '/api/m/reports/summary', R('reports', 'view'), (ctx) => s.reports.summary(ctx.query));
  // Recipe (expected) ingredient use against waste, spoilage and stock-count gaps. Cost data, so reports:view.
  add('GET', '/api/m/reports/food-variance', R('reports', 'view'), (ctx) => s.variance.report(ctx.query));

  // Accounts (superadmin only)
  add('GET', '/api/m/accounts', R('accounts', 'view'), (ctx) => s.accounts.list(ctx.actor, ctx.query));
  add('POST', '/api/m/accounts', R('accounts', 'create'), async (ctx) => created(await s.accounts.create(ctx.actor, ctx.body, ctx.ip)));
  add('GET', '/api/m/accounts/:id', R('accounts', 'view'), (ctx) => s.accounts.get(ctx.params.id));
  add('PATCH', '/api/m/accounts/:id', R('accounts', 'update'), (ctx) => s.accounts.update(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('POST', '/api/m/accounts/:id/role', R('accounts', 'update'), (ctx) => s.accounts.changeRole(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('POST', '/api/m/accounts/:id/active', R('accounts', 'update'), (ctx) => s.accounts.setActive(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('POST', '/api/m/accounts/:id/reset-password', R('accounts', 'update'), (ctx) => s.accounts.resetPassword(ctx.actor, ctx.params.id, ctx.ip));
  add('DELETE', '/api/m/accounts/:id', R('accounts', 'delete'), (ctx) => s.accounts.remove(ctx.actor, ctx.params.id, ctx.body, ctx.ip));

  // Settings and audit (superadmin only)
  add('GET', '/api/m/settings', R('settings', 'view'), () => s.settings.all());
  add('PUT', '/api/m/settings/:key', R('settings', 'update'), (ctx) => s.settings.set(ctx.actor, ctx.params.key, ctx.body, ctx.ip));
  add('GET', '/api/m/audit', R('audit', 'view'), (ctx) => s.audit.list({ q: (ctx.query.q || '').slice(0, 80) || undefined, action: (ctx.query.action || '').slice(0, 40) || undefined, page: Math.max(1, parseInt(ctx.query.page, 10) || 1), pageSize: Math.min(100, Math.max(1, parseInt(ctx.query.pageSize, 10) || 25)) }));

  // Website (superadmin only). Literal paths come before ':id', and all of it before the generic block below.
  // The published site is public: it is the one document visitors see, never the draft.
  add('GET', '/api/public/site', 'public', () => s.site.publicSite());
  add('GET', '/api/m/site/draft', R('site', 'view'), () => s.site.getDraft());
  // The draft is the one JSON body allowed past 256 KB: a document of up to 1,000,000 UTF-8 bytes plus its envelope.
  add('PUT', '/api/m/site/draft', R('site', 'update'), (ctx) => s.site.saveDraft(ctx.actor, ctx.body, ctx.ip), DRAFT_JSON);
  add('POST', '/api/m/site/draft/discard', R('site', 'update'), (ctx) => s.site.discardDraft(ctx.actor, ctx.body, ctx.ip));
  add('GET', '/api/m/site/validate', R('site', 'view'), () => s.site.validateDraft());
  add('GET', '/api/m/site/changes', R('site', 'view'), () => s.site.changes());
  add('POST', '/api/m/site/publish', R('site', 'update'), (ctx) => s.site.publish(ctx.actor, ctx.body, ctx.ip));
  add('GET', '/api/m/site/revisions', R('siteRevisions', 'view'), (ctx) => s.site.listRevisions({ page: parseInt(ctx.query.page, 10) || 1, pageSize: parseInt(ctx.query.pageSize, 10) || 25 }));
  add('GET', '/api/m/site/revisions/:id/compare', R('siteRevisions', 'view'), (ctx) => s.site.compare(ctx.params.id, typeof ctx.query.to === 'string' && ctx.query.to ? ctx.query.to : 'current'));
  add('POST', '/api/m/site/revisions/:id/restore', R('siteRevisions', 'update'), (ctx) => s.site.restore(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('GET', '/api/m/site/revisions/:id', R('siteRevisions', 'view'), (ctx) => s.site.getRevision(ctx.params.id));

  // Media library (superadmin only). The two raw-body routes take the file itself as the body.
  add('GET', '/api/m/media', R('media', 'view'), (ctx) => s.media.list(ctx.query));
  add('POST', '/api/m/media', R('media', 'create'), async (ctx) => created(await s.media.upload(ctx.actor, { buffer: ctx.rawBody, declaredType: declaredType(ctx), name: ctx.query.name, folder: ctx.query.folder, alt: ctx.query.alt }, ctx.ip)), MEDIA_RAW);
  add('PUT', '/api/m/media/:id/file', R('media', 'update'), (ctx) => s.media.replace(ctx.actor, ctx.params.id, { buffer: ctx.rawBody, declaredType: declaredType(ctx) }, ctx.ip), MEDIA_RAW);
  add('PATCH', '/api/m/media/:id', R('media', 'update'), (ctx) => s.media.update(ctx.actor, ctx.params.id, ctx.body, ctx.ip));
  add('DELETE', '/api/m/media/:id', R('media', 'delete'), (ctx) => s.media.remove(ctx.actor, ctx.params.id, ctx.body, ctx.ip));

  // Generic CRUD for the simple modules (registered last so specific routes win)
  const own = (name) => (Object.hasOwn(resources, name) ? resources[name] : undefined);
  const permOf = (params) => { const d = own(params.resource); return d ? d.perm : String(params.resource); };
  const guard = (params, method) => ({ resource: permOf(params), action: ACTION_BY_METHOD[method] });
  const def = (ctx) => own(ctx.params.resource) || (() => { throw notFound('Unknown module.'); })();
  add('GET', '/api/m/:resource', guard, (ctx) => s.resourcesSvc.list(def(ctx), ctx.query));
  add('GET', '/api/m/:resource/:id', guard, (ctx) => s.resourcesSvc.get(def(ctx), ctx.params.id));
  add('POST', '/api/m/:resource', guard, async (ctx) => { const d = def(ctx); if (d.customCreate) throw notFound('Unknown module.'); return created(await s.resourcesSvc.create(d, ctx.body, ctx.actor, ctx.ip)); });
  add('PATCH', '/api/m/:resource/:id', guard, (ctx) => s.resourcesSvc.update(def(ctx), ctx.params.id, ctx.body, ctx.actor, ctx.ip));
  add('DELETE', '/api/m/:resource/:id', guard, (ctx) => s.resourcesSvc.remove(def(ctx), ctx.params.id, ctx.actor, ctx.ip));
  return routes;
}
module.exports = { buildRoutes, routeAdder };
