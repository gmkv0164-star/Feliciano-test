'use strict';
const { validateObject, validateId } = require('../core/validate');
const { validation, conflict, notFound } = require('../core/errors');
const { ORDER_STATUSES, ORDER_END_STATUSES, ORDER_END_TRANSITIONS, ALL_ORDER_STATUSES, PAYMENT_METHODS, PAYMENT_KINDS } = require('../core/constants');
const { lineTotal, sumMoney, round2 } = require('../core/money');
const { redactOrder, customerOrderView } = require('../core/policy');
const { dayRangeUtc } = require('../core/dates');
const { inList, paging } = require('../infra/sqlutil');
const { p } = require('../infra/params');

const MAX_BOOKING_AHEAD_MS = 180 * 24 * 3600000;

const ITEM_SCHEMA = {
  variantId: { type: 'int', required: true, min: 1 },
  quantity: { type: 'int', required: true, min: 1, max: 1000 },
  customization: { type: 'text', max: 500, nullable: true },
};
const BASE = {
  deliveryAt: { type: 'datetime', required: true },
  deliveryAddress: { type: 'string', required: true, min: 5, max: 500 },
  specialInstructions: { type: 'text', max: 1000, nullable: true },
  paymentMethod: { type: 'enum', values: PAYMENT_METHODS, required: true },
};
// How many people actually worked an order. Zero is allowed and means "no extra hands needed",
// which is a real answer and different from the NULL that means nobody has been asked yet.
const LABOR_SCHEMA = {
  laborerCount: { type: 'int', required: true, min: 0, max: 200 },
  note: { type: 'text', max: 300, nullable: true },
};
const ONLINE_SCHEMA = { ...BASE };
const MANUAL_SCHEMA = { customerId: { type: 'int', required: true, min: 1 }, ...BASE };
// A team order's day: the same head as a manual order minus paymentMethod, which is not known
// until the coordinator and the shop have agreed it.
const { paymentMethod: _unusedMethod, ...TEAM_BASE } = BASE;
const TEAM_SCHEMA = { customerId: { type: 'int', required: true, min: 1 }, ...TEAM_BASE };
const EVENT_SCHEMA = {
  status: { type: 'enum', values: ALL_ORDER_STATUSES, required: true },
  note: { type: 'text', max: 500, nullable: true },
  // Cancellation only: whether ingredients already issued to the kitchen go back into stock.
  returnStock: { type: 'bool', default: false },
};
const PAYMENT_SCHEMA = {
  amount: { type: 'decimal', required: true, min: 0.01, max: 10000000, scale: 2 },
  method: { type: 'enum', values: PAYMENT_METHODS, required: true },
  reference: { type: 'string', max: 100, nullable: true },
  // A refund is entered as a positive amount and stored as a negative row, so every balance
  // stays a plain SUM and the ledger is never edited or deleted.
  kind: { type: 'enum', values: PAYMENT_KINDS, default: 'payment' },
};
const EDIT_SCHEMA = {
  deliveryAt: { type: 'datetime' }, deliveryAddress: { type: 'string', min: 5, max: 500 },
  specialInstructions: { type: 'text', max: 1000, nullable: true }, paymentMethod: { type: 'enum', values: PAYMENT_METHODS },
};

function parseItems(raw) {
  if (!Array.isArray(raw) || raw.length < 1 || raw.length > 50) throw validation({ items: 'Add between 1 and 50 items.' });
  return raw.map((it, i) => { try { return validateObject(ITEM_SCHEMA, it); } catch (e) { e.details = { [`items[${i}]`]: e.details }; throw e; } });
}

class OrderService {
  constructor({ db, orders, inventory, settings, audit, schedule }) { Object.assign(this, { db, orders, inventory, settings, audit, schedule }); }

  /**
   * Prices, totals and minimums are ALWAYS computed here from database rows.
   * Any price or total sent by the client is rejected as an unknown field.
   */
  async _priceLines(t, items) {
    const l = inList('v', items.map((i) => i.variantId));
    const rows = await t.query(
      `SELECT v.VariantId, v.Label, v.Pax, v.Price, p.ProductId, p.Name AS ProductName, p.MinQuantity, c.Kind AS CategoryKind
         FROM dbo.ProductVariants v JOIN dbo.Products p ON p.ProductId = v.ProductId JOIN dbo.Categories c ON c.CategoryId = p.CategoryId
        WHERE v.VariantId IN (${l.sql}) AND v.IsActive = 1 AND p.IsActive = 1 AND c.IsActive = 1`, l.params);
    const byId = new Map(rows.map((r) => [r.VariantId, r]));
    const perProduct = new Map();
    const lines = items.map((it) => {
      const v = byId.get(it.variantId);
      if (!v) throw validation({ items: `Item ${it.variantId} is not available.` });
      perProduct.set(v.ProductId, { name: v.ProductName, min: v.MinQuantity, qty: (perProduct.get(v.ProductId)?.qty || 0) + it.quantity });
      return { variantId: v.VariantId, productName: v.ProductName, variantLabel: v.Label, pax: v.Pax, unitPrice: Number(v.Price), quantity: it.quantity, lineTotal: lineTotal(Number(v.Price), it.quantity), customization: it.customization ?? null, kind: v.CategoryKind };
    });
    for (const x of perProduct.values()) if (x.qty < x.min) throw validation({ items: `${x.name} needs a minimum of ${x.min}.` });
    return { lines, total: sumMoney(lines.map((x) => x.lineTotal)) };
  }

  async placeOnline(actor, customer, input, ip) {
    const { items: rawItems, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(ONLINE_SCHEMA, head);
    const items = parseItems(rawItems);
    const lead = await this.settings.getInt('orders.min_lead_hours');
    if (new Date(v.deliveryAt).getTime() < Date.now() + lead * 3600000) throw validation({ deliveryAt: `Orders need at least ${lead} hours notice.` });
    // A typo like 2062 instead of 2026 would otherwise sit in Pending for decades and skew planning.
    if (new Date(v.deliveryAt).getTime() > Date.now() + MAX_BOOKING_AHEAD_MS) throw validation({ deliveryAt: 'Orders can be booked up to 6 months ahead.' });
    return this._place(actor, { customerId: customer.CustomerId, source: 'online', status: 'Pending', ...v }, items, ip, true);
  }
  async placeManual(actor, input, ip) {
    const { items: rawItems, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(MANUAL_SCHEMA, head);
    const items = parseItems(rawItems);
    if (new Date(v.deliveryAt).getTime() < Date.now() - 3600000) throw validation({ deliveryAt: 'Delivery time cannot be in the past.' });
    return this._place(actor, { source: 'manual', status: 'Confirmed', ...v }, items, ip, false);
  }
  /**
   * One day of a weekly team order.
   *
   * It goes through _place like every other order, so the line is priced from dbo.ProductVariants,
   * the minimum quantity is enforced, the labour rate is stamped and an audit row is written. Two
   * things differ, and only two:
   *
   *   Status is Pending.  The form's own step three: received, not yet confirmed. Pending is in
   *   NON_SALES_STATUSES, so a week that was submitted but never paid for never reaches Sales &
   *   profit. Confirming the week advances each of these one legal step.
   *
   *   PaymentMethod is a placeholder.  dbo.Orders.PaymentMethod is NOT NULL, but the method is
   *   genuinely unknown at submission - the form says it is arranged afterwards on Viber or
   *   Messenger. 'Cash on Delivery' is the honest stand-in because it is the one method that
   *   asserts nothing has been collected; confirming the week overwrites it with what was agreed.
   *
   * There is no lead-time check here. submit() already refuses a week that has started, and a
   * coordinator booking Monday on Sunday evening is the normal case, not an abuse of it.
   */
  async placeForTeamOrder(actor, o, ip) {
    const v = validateObject(TEAM_SCHEMA, {
      customerId: o.customerId, deliveryAt: o.deliveryAt, deliveryAddress: o.deliveryAddress,
      specialInstructions: o.specialInstructions ?? null,
    });
    const items = parseItems(o.items);
    const teamOrderId = validateId(o.teamOrderId);
    return this._place(actor, {
      ...v, teamOrderId, source: 'online', status: 'Pending', paymentMethod: 'Cash on Delivery',
    }, items, ip, false);
  }

  async _place(actor, o, items, ip, clearCart) {
    // Read the labour rate before the transaction opens, and stamp it on the order. From this
    // moment the order carries the rate as it stood today, so raising the rate next month
    // reprices new orders without restating this one. The same reason a lot keeps the price it
    // was bought at: a report that has been read must not change underneath you.
    const laborRatePerPax = this.settings ? await this.settings.getDecimal('labor.cost_per_pax') : 0;
    // The daily party-tray limit applies to a customer's own online checkout only. A team week
    // is reviewed by the office before it is confirmed, and a manual order is the office's own
    // decision; both still show on the order calendar, so an overbooked day is visible.
    const maxTrays = o.source === 'online' && !o.teamOrderId && this.schedule ? await this.schedule.maxTraysPerDay() : 0;
    const id = await this.db.tx(async (t) => {
      if (!(await t.one('SELECT 1 AS x FROM dbo.Customers WHERE CustomerId = @c', { c: p.int(o.customerId) }))) throw validation({ customerId: 'Customer does not exist.' });
      const { lines, total } = await this._priceLines(t, items);
      if (maxTrays) {
        const trays = lines.reduce((n, l) => n + (l.kind === 'tray' ? l.quantity : 0), 0);
        await this.schedule.assertRoom(t, o.deliveryAt, trays, maxTrays);
      }
      const r = await this.orders.insert(t, { ...o, lines, total, laborRatePerPax, createdBy: actor.AccountId });
      if (clearCart) await t.query('DELETE ci FROM dbo.CartItems ci JOIN dbo.Carts c ON c.CartId = ci.CartId WHERE c.AccountId = @a', { a: p.int(actor.AccountId) });
      await this.audit.record(t, { actor, action: o.source === 'online' ? 'order.place' : 'order.create', entityType: 'orders', entityId: r.OrderId, summary: { orderNo: r.OrderNo, total, lines: lines.length }, ip });
      return r.OrderId;
    });
    return this.orders.detail(null, id);
  }

  async search(actor, query) {
    const { page, pageSize } = paging(query);
    const status = ALL_ORDER_STATUSES.includes(query.status) ? query.status : undefined;
    const dateOk = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
    const r = await this.orders.search({
      q: (query.q || '').slice(0, 80) || undefined, status, page, pageSize, allowPhoneSearch: actor.Role !== 'staff',
      from: dateOk(query.from) ? dayRangeUtc(query.from).start : undefined, to: dateOk(query.to) ? dayRangeUtc(query.to).end : undefined,
      customerId: query.customerId ? validateId(query.customerId) : undefined,
    });
    return { ...r, rows: r.rows.map((x) => redactOrder(x, actor.Role)) };
  }
  async get(actor, rawId) {
    const o = await this.orders.detail(null, validateId(rawId));
    if (!o) throw notFound();
    return redactOrder(o, actor.Role);
  }
  async listForCustomer(customer, query) {
    const r = await this.orders.ownedBy(customer.CustomerId, paging(query));
    return { ...r, rows: r.rows.map(customerOrderView) };
  }
  async getForCustomer(customer, rawId) {
    const o = await this.orders.detail(null, validateId(rawId), customer.CustomerId); // scoped in SQL
    if (!o) throw notFound();
    return customerOrderView(o);
  }

  /**
   * Append a status event.
   *
   * The normal flow advances one step at a time. Cancelled and Refunded are terminal states off
   * to the side: each may only be entered from the states listed in ORDER_END_TRANSITIONS, and an
   * order can never be moved back into the flow afterwards. The order is kept either way, so the
   * financial and audit trail survives something that used to require deleting the record.
   */
  async addEvent(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(EVENT_SCHEMA, input);
    await this.db.tx(async (t) => {
      const o = await this.orders.lockHeader(t, id);
      if (!o) throw notFound();

      const ending = ORDER_END_STATUSES.includes(v.status);
      if (o.CurrentStatus === 'Refunded') throw conflict('This order has been refunded; its status cannot change again.');
      if (!ending && ORDER_END_STATUSES.includes(o.CurrentStatus)) throw conflict(`A cancelled order cannot be moved back into the normal flow. Create a new order instead.`);
      if (ending) {
        if (!ORDER_END_TRANSITIONS[v.status].includes(o.CurrentStatus)) {
          throw conflict(`An order that is "${o.CurrentStatus}" cannot be marked ${v.status}.`);
        }
      } else {
        const cur = ORDER_STATUSES.indexOf(o.CurrentStatus); const next = ORDER_STATUSES.indexOf(v.status);
        if (next !== cur + 1) throw conflict(cur + 1 < ORDER_STATUSES.length ? `The next status must be "${ORDER_STATUSES[cur + 1]}".` : 'This order is already complete.');
      }
      if (v.status === 'Paid' && round2(Number(o.Total) - Number(o.Paid)) > 0) throw conflict('Record the remaining payment before marking the order Paid.');

      let stock = null;
      if (v.status === 'Preparing') stock = await this.inventory.consumeForOrder(t, id, actor);
      if (v.status === 'Cancelled') stock = await this.inventory.releaseForOrder(t, id, actor, v.returnStock === true);
      await t.query('INSERT INTO dbo.OrderStatusEvents (OrderId, Status, Note, CreatedByAccountId) VALUES (@o, @s, @n, @a)', { o: p.int(id), s: v.status, n: p.str(v.note ?? null), a: p.int(actor.AccountId) });
      await t.query('UPDATE dbo.Orders SET CurrentStatus = @s WHERE OrderId = @o', { o: p.int(id), s: v.status });
      await this.audit.record(t, { actor, action: 'order.status', entityType: 'orders', entityId: id, summary: { orderNo: o.OrderNo, from: o.CurrentStatus, to: v.status, stock }, ip });
    });
    return this.orders.detail(null, id);
  }

  async addPayment(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(PAYMENT_SCHEMA, input);
    await this.db.tx(async (t) => {
      const o = await this.orders.lockHeader(t, id);
      if (!o) throw notFound();
      const kind = v.kind || 'payment';
      const paid = round2(Number(o.Paid));
      if (kind === 'refund') {
        // You cannot give back more than was taken. Paid is already a net figure, so earlier
        // refunds are accounted for without any extra query.
        if (paid <= 0) throw conflict('Nothing has been paid on this order, so there is nothing to refund.');
        if (v.amount > paid + 1e-9) throw conflict(`Only ${paid.toFixed(2)} has been paid on this order.`);
      } else {
        if (o.CurrentStatus === 'Pending') throw conflict('Confirm the order before recording a payment.');
        const balance = round2(Number(o.Total) - paid);
        if (v.amount > balance + 1e-9) throw conflict(`The remaining balance is ${balance.toFixed(2)}.`);
      }
      const signed = kind === 'refund' ? -v.amount : v.amount;
      await t.query('INSERT INTO dbo.OrderPayments (OrderId, Amount, Method, Reference, Kind, CreatedByAccountId) VALUES (@o, @a, @m, @r, @k, @by)', { o: p.int(id), a: p.dec(signed), m: v.method, r: p.str(v.reference ?? null), k: kind, by: p.int(actor.AccountId) });
      await this.audit.record(t, { actor, action: kind === 'refund' ? 'order.refund' : 'order.payment', entityType: 'orders', entityId: id, summary: { orderNo: o.OrderNo, amount: signed, method: v.method, kind }, ip });
    });
    return this.orders.detail(null, id);
  }

  /** Superadmin: correct delivery details. Items and prices are never editable after the fact. */
  async edit(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(EDIT_SCHEMA, input, { partial: true });
    await this.db.tx(async (t) => {
      const o = await t.one('SELECT OrderId, OrderNo FROM dbo.Orders WITH (UPDLOCK) WHERE OrderId = @id', { id: p.int(id) });
      if (!o) throw notFound();
      await t.query(`UPDATE dbo.Orders SET DeliveryAt = COALESCE(@at, DeliveryAt), DeliveryAddress = COALESCE(@addr, DeliveryAddress),
                      SpecialInstructions = CASE WHEN @hasI = 1 THEN @instr ELSE SpecialInstructions END, PaymentMethod = COALESCE(@m, PaymentMethod) WHERE OrderId = @id`,
        { id: p.int(id), at: p.dt(v.deliveryAt ?? null), addr: p.str(v.deliveryAddress ?? null), hasI: p.bit('specialInstructions' in v), instr: p.str(v.specialInstructions ?? null), m: p.str(v.paymentMethod ?? null) });
      await this.audit.record(t, { actor, action: 'orders.update', entityType: 'orders', entityId: id, summary: { orderNo: o.OrderNo, ...v }, ip });
    });
    return this.orders.detail(null, id);
  }
  async remove(actor, rawId, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const o = await t.one('SELECT OrderId, OrderNo, CurrentStatus, Total FROM dbo.Orders WITH (UPDLOCK) WHERE OrderId = @id', { id: p.int(id) });
      if (!o) throw notFound();
      // Money already taken must stay on the books: cancel or refund instead, which keeps the trail.
      const paid = await t.one('SELECT COUNT(*) AS n FROM dbo.OrderPayments WHERE OrderId = @id', { id: p.int(id) });
      if (paid && paid.n > 0) throw conflict('This order has payments. Cancel or refund it instead.');
      await t.query('DELETE FROM dbo.Orders WHERE OrderId = @id', { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'orders.delete', entityType: 'orders', entityId: id, summary: o, ip });
    });
    return { deleted: true };
  }
  /**
   * Records how many helpers actually worked an order.
   *
   * Cost is the order's STAMPED rate x its total servings x the headcount, so three helpers on a
   * 10-pax tray at P14 is P420. The stamped rate is used, never today's - that is what makes the
   * figure stable once written.
   *
   * A count of zero is meaningful and different from "not recorded yet": it says nobody extra was
   * needed, and it costs nothing. Only NULL means nobody has answered.
   *
   * Recording it again overwrites, because a headcount typed from memory the next morning gets
   * corrected often. Once the order is Paid the books are closed on it and only a superadmin may
   * change the figure, which is what `orderLabor.update` gates.
   */
  async recordLabor(actor, rawId, input, ip, canOverwritePaid = false) {
    const id = validateId(rawId);
    const v = validateObject(LABOR_SCHEMA, input);
    return this.db.tx(async (t) => {
      const o = await t.one(
        `SELECT OrderId, OrderNo, CurrentStatus, LaborRatePerPax, LaborerCount, LaborCost
           FROM dbo.Orders WITH (UPDLOCK, HOLDLOCK) WHERE OrderId = @id`, { id: p.int(id) });
      if (!o) throw notFound();
      if (o.CurrentStatus === 'Cancelled') throw conflict('This order was cancelled, so no labour was spent on it.');
      if (o.CurrentStatus === 'Paid' && o.LaborerCount !== null && !canOverwritePaid) {
        throw conflict(`Order ${o.OrderNo} is already paid and its labour has been recorded. A superadmin can still correct it.`);
      }
      // Servings, not orders: an order of two 10-pax trays is 20 servings of work.
      const s = await t.one('SELECT ISNULL(SUM(Pax * Quantity), 0) AS Servings FROM dbo.OrderItems WHERE OrderId = @id', { id: p.int(id) });
      const servings = Number(s.Servings);
      const rate = Number(o.LaborRatePerPax ?? 0);
      const cost = round2(rate * servings * v.laborerCount);
      await t.query(
        `UPDATE dbo.Orders
            SET LaborerCount = @n, LaborCost = @c, LaborNote = @note,
                LaborRecordedByAccountId = @a, LaborRecordedAt = SYSUTCDATETIME()
          WHERE OrderId = @id`,
        { n: p.int(v.laborerCount), c: p.dec(cost), note: p.str(v.note ?? null), a: p.int(actor.AccountId), id: p.int(id) });
      await this.audit.record(t, { actor, action: 'order.labor', entityType: 'orders', entityId: id,
        summary: { orderNo: o.OrderNo, laborers: v.laborerCount, servings, rate, cost, previous: o.LaborCost, note: v.note }, ip });
      return { OrderId: id, OrderNo: o.OrderNo, laborerCount: v.laborerCount, servings, ratePerPax: rate, laborCost: cost };
    });
  }

  /** Delivered or paid orders whose labour nobody has entered yet - the work list for the office. */
  async laborPending(query = {}) {
    const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 50));
    const rows = await this.db.query(
      `SELECT TOP (@lim) o.OrderId, o.OrderNo, o.OrderDate, o.DeliveryAt, o.CurrentStatus, o.LaborRatePerPax,
              ISNULL(SUM(oi.Pax * oi.Quantity), 0) AS Servings
         FROM dbo.Orders o LEFT JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
        WHERE o.LaborerCount IS NULL
          AND o.CurrentStatus NOT IN ('Pending', 'Cancelled', 'Refunded')
        GROUP BY o.OrderId, o.OrderNo, o.OrderDate, o.DeliveryAt, o.CurrentStatus, o.LaborRatePerPax
        ORDER BY o.OrderDate DESC`, { lim: p.int(limit) });
    return { rows, count: rows.length };
  }
}
module.exports = { OrderService };
