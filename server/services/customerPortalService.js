'use strict';
const { validateObject, PHONE } = require('../core/validate');
const { validation, notFound } = require('../core/errors');
const { p } = require('../infra/params');
const { inList } = require('../infra/sqlutil');

const PROFILE_SCHEMA = {
  Name: { type: 'string', min: 2, max: 80 },
  Phone: { type: 'string', pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
  Company: { type: 'string', max: 120, nullable: true },
  DeliveryAddress: { type: 'string', max: 500, nullable: true },
};
const CART_ITEM = { variantId: { type: 'int', required: true, min: 1 }, quantity: { type: 'int', required: true, min: 1, max: 1000 }, customization: { type: 'text', max: 500, nullable: true } };

/** Everything a signed-in customer may do with their own data. All lookups are scoped to the caller's account. */
class CustomerPortalService {
  constructor({ db, customers, orderService, team, site, logger = console }) { Object.assign(this, { db, customers, orderService, team, site, logger }); }

  async requireCustomer(actor) {
    const c = await this.customers.findByAccountId(null, actor.AccountId);
    if (!c) throw notFound('No customer profile is linked to this account.');
    return c;
  }
  async profile(actor) { const c = await this.requireCustomer(actor); return { ...c, loginId: actor.LoginId }; }
  async updateProfile(actor, input) {
    const v = validateObject(PROFILE_SCHEMA, input, { partial: true }); // role / loginId / accountId are unknown fields -> rejected
    await this.requireCustomer(actor);
    return this.customers.updateOwn(actor.AccountId, v);
  }
  async orders(actor, query) { return this.orderService.listForCustomer(await this.requireCustomer(actor), query); }
  async order(actor, id) { return this.orderService.getForCustomer(await this.requireCustomer(actor), id); }
  async placeOrder(actor, input, ip) {
    const customer = await this.requireCustomer(actor);
    await this.assertMethodOffered(input);
    return this.orderService.placeOnline(actor, customer, input, ip);
  }
  /**
   * A method the superadmin switched off (or removed) on the site cannot be used by a customer,
   * even by a client that never loaded the checkout page. Anything that is not a string is left
   * to the order validation, and without a site service (tests, fakes) there is nothing to check.
   * Admin manual orders and weekly team submissions do not come through here.
   */
  async assertMethodOffered(input) {
    const method = input && typeof input === 'object' ? input.paymentMethod : undefined;
    if (!this.site || typeof method !== 'string') return;
    let document;
    try {
      ({ document } = await this.site.publicSite());
    } catch (e) {
      // Without the published site the offered methods are unknown, so the order is refused (500);
      // this line tells that apart from an ordinary failure in the logs.
      this.logger.error('[checkout] site content unavailable:', e && e.message);
      throw e;
    }
    const entry = ((document.checkout && document.checkout.methods) || []).find((m) => m.method === method);
    if (!entry || entry.enabled === false) throw validation({ paymentMethod: 'This payment method is not offered right now.' });
  }

  /**
   * Weekly team orders, for the coordinator who submits them.
   *
   * Submission needs an account, which is the one place this departs from the Google Form. The
   * form is open to anyone with the link; an open endpoint here would create Customers and Orders
   * from unverified input, and a few minutes of a script would fill the kitchen queue with weeks
   * nobody ordered. An account also gives the coordinator something the form never could: the
   * week back on screen afterwards, with its real total, and a repeat button next to it.
   *
   * The menu itself stays public (GET /api/public/weekly-menu), so the form can be read, priced
   * and filled in before signing in - registration is one step at the end, not a gate at the door.
   */
  async teamOrders(actor, query) { return this.team.forCustomer((await this.requireCustomer(actor)).CustomerId, query); }
  async teamOrder(actor, id) { return this.team.get(id, (await this.requireCustomer(actor)).CustomerId); }
  async submitTeamOrder(actor, input, ip) {
    const c = await this.requireCustomer(actor);
    return this.team.submit(actor, c.CustomerId, input, ip);
  }
  async repeatTeamOrder(actor, id, input, ip) {
    // Scoped read first: it throws notFound for somebody else's week, so repeat() can never be
    // used to copy - and price - a week the caller was never shown.
    const c = await this.requireCustomer(actor);
    await this.team.get(id, c.CustomerId);
    return this.team.repeat(actor, id, input, ip);
  }

  async getCart(actor) {
    const items = await this.db.query(
      `SELECT ci.VariantId, ci.Quantity, ci.Customization, v.Label, v.Pax, v.Price, p.Name AS ProductName, p.MinQuantity, p.ProductId
         FROM dbo.Carts c JOIN dbo.CartItems ci ON ci.CartId = c.CartId JOIN dbo.ProductVariants v ON v.VariantId = ci.VariantId JOIN dbo.Products p ON p.ProductId = v.ProductId
        WHERE c.AccountId = @a AND v.IsActive = 1 AND p.IsActive = 1 ORDER BY ci.CartItemId`, { a: p.int(actor.AccountId) });
    return { items: items.map((i) => ({ ...i, Price: Number(i.Price), LineTotal: Math.round(Number(i.Price) * 100 * i.Quantity) / 100 })) };
  }
  async saveCart(actor, input) {
    if (!input || !Array.isArray(input.items) || input.items.length > 50) throw validation({ items: 'Send up to 50 items.' });
    const items = input.items.map((i) => validateObject(CART_ITEM, i));
    const merged = new Map();
    for (const i of items) { const e = merged.get(i.variantId); merged.set(i.variantId, e ? { ...e, quantity: Math.min(1000, e.quantity + i.quantity) } : i); }
    await this.db.tx(async (t) => {
      await t.query('IF NOT EXISTS (SELECT 1 FROM dbo.Carts WHERE AccountId = @a) INSERT INTO dbo.Carts (AccountId) VALUES (@a)', { a: p.int(actor.AccountId) });
      const cart = await t.one('SELECT CartId FROM dbo.Carts WITH (UPDLOCK) WHERE AccountId = @a', { a: p.int(actor.AccountId) });
      await t.query('DELETE FROM dbo.CartItems WHERE CartId = @c', { c: p.int(cart.CartId) });
      if (merged.size) {
        const l = inList('cv', [...merged.keys()]);
        const ok = new Set((await t.query(`SELECT v.VariantId FROM dbo.ProductVariants v JOIN dbo.Products pr ON pr.ProductId = v.ProductId WHERE v.VariantId IN (${l.sql}) AND v.IsActive = 1 AND pr.IsActive = 1`, l.params)).map((r) => r.VariantId));
        for (const it of merged.values()) {
          if (!ok.has(it.variantId)) throw validation({ items: `Item ${it.variantId} is not available.` });
          await t.query('INSERT INTO dbo.CartItems (CartId, VariantId, Quantity, Customization) VALUES (@c, @v, @q, @z)', { c: p.int(cart.CartId), v: p.int(it.variantId), q: p.int(it.quantity), z: p.str(it.customization ?? null) });
        }
      }
      await t.query('UPDATE dbo.Carts SET UpdatedAt = SYSUTCDATETIME() WHERE CartId = @c', { c: p.int(cart.CartId) });
    });
    return this.getCart(actor);
  }
}
module.exports = { CustomerPortalService };
