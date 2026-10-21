'use strict';
/**
 * Weekly team orders: a coordinator's submission, and the orders it books.
 *
 * The shape follows what the form already describes, rather than inventing a parallel world:
 *
 *   Submitting creates real orders, at Pending.  That is the form's own step three - received,
 *   not yet confirmed. Creating them now means the kitchen can see what is coming and purchasing
 *   can plan, while Pending keeps them out of Sales & profit because NON_SALES_STATUSES already
 *   says so. Nothing is counted as revenue until the money is real.
 *
 *   Confirming is payment being verified.  Step four. Each order moves Pending -> Confirmed
 *   through the ordinary status flow, one legal step, so every guard and audit entry that
 *   normally applies still applies.
 *
 *   A week is a week.  One submission covers one week. Repeating is a separate action that
 *   copies the choices onto a later week, which keeps the coordinator confirming a headcount
 *   that in practice changes constantly.
 */
const { validateObject, validateId } = require('../core/validate');
const { validation, conflict, notFound } = require('../core/errors');
const { PAYMENT_METHODS } = require('../core/constants');
const { round2 } = require('../core/money');
const { p } = require('../infra/params');
const { inList, paging } = require('../infra/sqlutil');

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TIME_SLOTS = Object.freeze(['6:00 am', '8:00 am', '11:00 am', '2:00 pm', '5:00 pm', '8:00 pm', '11:00 pm']);
// Minutes from midnight for each slot, so a delivery time becomes a real timestamp on the order.
const SLOT_MINUTES = { '6:00 am': 360, '8:00 am': 480, '11:00 am': 660, '2:00 pm': 840, '5:00 pm': 1020, '8:00 pm': 1200, '11:00 pm': 1380 };

const HEAD_SCHEMA = {
  department: { type: 'string', max: 120, nullable: true },
  deliveryAddress: { type: 'string', required: true, max: 500 },
  deliveryTime: { type: 'enum', values: TIME_SLOTS, required: true },
  weekStartsOn: { type: 'date', required: true },
  notes: { type: 'text', max: 600, nullable: true },
};
const DAY_SCHEMA = {
  dayOfWeek: { type: 'int', required: true, min: 1, max: 7 },
  variantId: { type: 'int', required: true, min: 1 },
  quantity: { type: 'int', required: true, min: 1, max: 1000 },
};
const CONFIRM_SCHEMA = {
  paymentMethod: { type: 'enum', values: PAYMENT_METHODS, required: true },
  note: { type: 'text', max: 300, nullable: true },
};

function parseDays(raw) {
  if (!Array.isArray(raw)) throw validation({ days: 'Send the chosen days as a list.' });
  const days = raw.map((d, i) => {
    try { return validateObject(DAY_SCHEMA, d); } catch (e) { e.details = { [`days[${i}]`]: e.details }; throw e; }
  });
  // The form makes every quantity required but every dish optional, so it will happily accept a
  // week of quantities with nothing chosen. That arrives as a request nobody can fulfil and
  // somebody has to ring about, so it is refused here.
  if (!days.length) throw validation({ days: 'Choose a meal for at least one day. A week with no meals cannot be prepared.' });
  if (new Set(days.map((d) => d.dayOfWeek)).size !== days.length) {
    throw validation({ days: 'Each day can appear only once.' });
  }
  return days.sort((a, b) => a.dayOfWeek - b.dayOfWeek);
}

/** The calendar date a weekday falls on, counting forward from the week's start date. */
function dateForDay(weekStartsOn, dayOfWeek) {
  const start = new Date(`${weekStartsOn}T00:00:00Z`);
  const startDow = ((start.getUTCDay() + 6) % 7) + 1; // 1 = Monday
  const offset = (dayOfWeek - startDow + 7) % 7;
  const d = new Date(start);
  d.setUTCDate(d.getUTCDate() + offset);
  return d;
}
function deliveryAt(weekStartsOn, dayOfWeek, slot) {
  const d = dateForDay(weekStartsOn, dayOfWeek);
  d.setUTCMinutes(d.getUTCMinutes() + (SLOT_MINUTES[slot] || 660));
  return d.toISOString();
}

class TeamOrderService {
  constructor({ db, orders, orderService, audit }) { Object.assign(this, { db, orders, orderService, audit }); }

  /**
   * Submits a week and books it.
   *
   * `customerId` is resolved by the caller: for a coordinator it is their own customer record,
   * for staff entering a phoned-in order it is the customer they picked. Either way the orders
   * belong to a real customer, which is what makes the history, the ownership checks and the
   * reports work.
   */
  async submit(actor, customerId, input, ip) {
    const { days: rawDays, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(HEAD_SCHEMA, head);
    const days = parseDays(rawDays);

    // A week that has already started cannot be cooked. The form takes a start date with nothing
    // stopping a typo in the year, and the result would be five orders dated last January sitting
    // in the kitchen queue forever.
    const today = new Date().toISOString().slice(0, 10);
    if (String(v.weekStartsOn).slice(0, 10) < today) {
      throw validation({ weekStartsOn: 'That week has already started. Choose a week beginning today or later.' });
    }

    // Every chosen dish must actually be on the menu for that day. Checked server-side because
    // the form's radio buttons are a convenience, not a control: a posted variantId that is not
    // on Wednesday's menu would otherwise sell Wednesday's team a dish nobody offered.
    const menu = await this.db.query(
      `SELECT m.DayOfWeek, m.VariantId FROM dbo.WeeklyMenuOptions m
         JOIN dbo.ProductVariants v ON v.VariantId = m.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
        WHERE m.IsActive = 1 AND v.IsActive = 1 AND pr.IsActive = 1`, {});
    const offered = new Set(menu.map((m) => `${m.DayOfWeek}:${m.VariantId}`));
    const notOffered = days.filter((d) => !offered.has(`${d.dayOfWeek}:${d.variantId}`));
    if (notOffered.length) {
      throw validation({ days: `${notOffered.map((d) => DAY_NAMES[d.dayOfWeek]).join(', ')}: that dish is not on the menu for that day.` });
    }

    const teamOrderId = await this.db.tx(async (t) => {
      if (!(await t.one('SELECT 1 AS x FROM dbo.Customers WHERE CustomerId = @c', { c: p.int(customerId) }))) {
        throw validation({ customerId: 'Customer does not exist.' });
      }
      const r = await t.one(
        `INSERT INTO dbo.TeamOrders (CustomerId, Department, DeliveryAddress, DeliveryTime, WeekStartsOn, Notes)
         OUTPUT INSERTED.TeamOrderId AS Id VALUES (@c, @dept, @addr, @time, @week, @notes)`,
        { c: p.int(customerId), dept: p.str(v.department ?? null), addr: p.str(v.deliveryAddress),
          time: v.deliveryTime, week: p.date(v.weekStartsOn), notes: p.str(v.notes ?? null) });
      for (const d of days) {
        await t.query(
          `INSERT INTO dbo.TeamOrderDays (TeamOrderId, DayOfWeek, VariantId, Quantity)
           VALUES (@t, @d, @v, @q)`,
          { t: p.int(r.Id), d: p.int(d.dayOfWeek), v: p.int(d.variantId), q: p.int(d.quantity) });
      }
      await this.audit.record(t, { actor, action: 'teamOrder.submit', entityType: 'teamOrders', entityId: r.Id,
        summary: { customerId, week: v.weekStartsOn, days: days.length, address: v.deliveryAddress }, ip });
      return r.Id;
    });

    // The orders are created outside that transaction, each through the ordinary order service,
    // so they get priced from the database, stamped with the labour rate, given a status event
    // and audited exactly like any other order. One transaction per order is also what keeps a
    // failure on Thursday from throwing away Monday to Wednesday.
    const created = [];
    for (const d of days) {
      const order = await this.orderService.placeForTeamOrder(actor, {
        teamOrderId, customerId,
        deliveryAt: deliveryAt(v.weekStartsOn, d.dayOfWeek, v.deliveryTime),
        deliveryAddress: v.deliveryAddress,
        specialInstructions: v.notes ?? null,
        items: [{ variantId: d.variantId, quantity: d.quantity }],
      }, ip);
      await this.db.query('UPDATE dbo.TeamOrderDays SET OrderId = @o WHERE TeamOrderId = @t AND DayOfWeek = @d',
        { o: p.int(order.OrderId), t: p.int(teamOrderId), d: p.int(d.dayOfWeek) });
      created.push({ dayOfWeek: d.dayOfWeek, dayName: DAY_NAMES[d.dayOfWeek], OrderId: order.OrderId, OrderNo: order.OrderNo, total: order.Total });
    }
    return this.get(teamOrderId);
  }

  /**
   * A week entered by the office for a customer who phoned or messaged it in.
   *
   * The customer is named in the body rather than taken from the session, which is the only
   * difference from a coordinator submitting their own. It still has to be a real customer record:
   * the orders, the history and every report hang off CustomerId.
   */
  async submitFor(actor, input, ip) {
    const { customerId, ...rest } = input && typeof input === 'object' ? input : {};
    return this.submit(actor, validateId(customerId), rest, ip);
  }

  async list(query = {}) {
    const { page, pageSize } = paging(query);
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (['Submitted', 'Confirmed', 'Declined', 'Cancelled'].includes(query.status)) {
      where.push('t.Status = @st'); params.st = query.status;
    }
    if (query.customerId) { where.push('t.CustomerId = @cust'); params.cust = p.int(validateId(query.customerId)); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = 'dbo.TeamOrders t JOIN dbo.Customers c ON c.CustomerId = t.CustomerId';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${from} ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT t.TeamOrderId, t.CustomerId, c.Name AS CustomerName, c.Company, t.Department,
              t.DeliveryAddress, t.DeliveryTime, t.WeekStartsOn, t.Status, t.PaymentMethod,
              t.SubmittedAt, t.ReviewedAt,
              (SELECT COUNT(*) FROM dbo.TeamOrderDays d WHERE d.TeamOrderId = t.TeamOrderId) AS Days,
              (SELECT ISNULL(SUM(o.Total), 0) FROM dbo.Orders o WHERE o.TeamOrderId = t.TeamOrderId) AS WeekTotal
         FROM ${from} ${w}
        ORDER BY t.SubmittedAt DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }

  async get(rawId, customerId = null) {
    const id = validateId(rawId);
    const t = await this.db.one(
      `SELECT t.TeamOrderId, t.CustomerId, c.Name AS CustomerName, c.Company, c.Phone AS CustomerPhone,
              t.Department, t.DeliveryAddress, t.DeliveryTime, t.WeekStartsOn, t.Status, t.PaymentMethod,
              t.Notes, t.SubmittedAt, t.ReviewedAt, t.RepeatedFromTeamOrderId
         FROM dbo.TeamOrders t JOIN dbo.Customers c ON c.CustomerId = t.CustomerId
        WHERE t.TeamOrderId = @id AND (@cust IS NULL OR t.CustomerId = @cust)`,
      { id: p.int(id), cust: p.int(customerId) });
    if (!t) throw notFound();
    t.days = await this.db.query(
      `SELECT d.TeamOrderDayId, d.DayOfWeek, d.VariantId, d.Quantity, d.OrderId,
              pr.Name AS ProductName, v.Label AS VariantLabel, v.Price,
              o.OrderNo, o.CurrentStatus, o.DeliveryAt, o.Total
         FROM dbo.TeamOrderDays d
         JOIN dbo.ProductVariants v ON v.VariantId = d.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
         LEFT JOIN dbo.Orders o ON o.OrderId = d.OrderId
        WHERE d.TeamOrderId = @id ORDER BY d.DayOfWeek`, { id: p.int(id) });
    t.days.forEach((d) => { d.DayName = DAY_NAMES[d.DayOfWeek]; });
    t.WeekTotal = round2(t.days.reduce((a, d) => a + Number(d.Total || 0), 0));
    t.Meals = t.days.reduce((a, d) => a + Number(d.Quantity), 0);
    return t;
  }

  /**
   * Payment verified: the week is confirmed and every order moves one step to Confirmed.
   *
   * Through orderService.addEvent rather than an UPDATE, so the transition is checked, a status
   * event is written and the audit trail reads the same as it would if someone had clicked the
   * button on each order. A day already past Pending is skipped rather than fought with.
   */
  async confirm(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(CONFIRM_SCHEMA, input);
    const t = await this.get(id);
    if (t.Status !== 'Submitted') throw conflict(`This week is already ${t.Status.toLowerCase()}.`);

    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE dbo.TeamOrders SET Status = 'Confirmed', PaymentMethod = @m,
                ReviewedAt = SYSUTCDATETIME(), ReviewedByAccountId = @a
          WHERE TeamOrderId = @id AND Status = 'Submitted'`,
        { m: v.paymentMethod, a: p.int(actor.AccountId), id: p.int(id) });
      // The orders were created with a placeholder method because none had been agreed yet. Now
      // one has, so each order carries it - otherwise a week paid by bank transfer would read as
      // cash on delivery on the delivery sheet and in every payment report.
      await tx.query(
        `UPDATE dbo.Orders SET PaymentMethod = @m
          WHERE TeamOrderId = @id AND CurrentStatus = 'Pending'`,
        { m: v.paymentMethod, id: p.int(id) });
      await this.audit.record(tx, { actor, action: 'teamOrder.confirm', entityType: 'teamOrders', entityId: id,
        summary: { customer: t.CustomerName, week: t.WeekStartsOn, method: v.paymentMethod, total: t.WeekTotal, note: v.note }, ip });
    });

    const advanced = [];
    for (const d of t.days) {
      if (!d.OrderId || d.CurrentStatus !== 'Pending') continue;
      await this.orderService.addEvent(actor, d.OrderId, { status: 'Confirmed', note: `Payment confirmed: ${v.paymentMethod}` }, ip);
      advanced.push(d.OrderNo);
    }
    const out = await this.get(id);
    out.advanced = advanced;
    return out;
  }

  async decline(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const reason = input && typeof input.reason === 'string' ? input.reason.trim().slice(0, 300) : null;
    const t = await this.get(id);
    if (t.Status !== 'Submitted') throw conflict(`This week is already ${t.Status.toLowerCase()}.`);

    await this.db.tx(async (tx) => {
      await tx.query(
        `UPDATE dbo.TeamOrders SET Status = 'Declined', Notes = @n,
                ReviewedAt = SYSUTCDATETIME(), ReviewedByAccountId = @a
          WHERE TeamOrderId = @id AND Status = 'Submitted'`,
        { n: p.str(reason ? `${t.Notes ? `${t.Notes}\n` : ''}Declined: ${reason}` : t.Notes), a: p.int(actor.AccountId), id: p.int(id) });
      await this.audit.record(tx, { actor, action: 'teamOrder.decline', entityType: 'teamOrders', entityId: id,
        summary: { customer: t.CustomerName, week: t.WeekStartsOn, reason }, ip });
    });

    // The orders are cancelled rather than deleted, so the week keeps its history and the reason
    // sits on each one - the same rule that made Cancelled a status instead of a delete.
    const cancelled = [];
    for (const d of t.days) {
      if (!d.OrderId || !['Pending', 'Confirmed'].includes(d.CurrentStatus)) continue;
      await this.orderService.addEvent(actor, d.OrderId, {
        status: 'Cancelled', returnStock: false,
        note: reason ? `Team order declined: ${reason}` : 'Team order declined',
      }, ip);
      cancelled.push(d.OrderNo);
    }
    const out = await this.get(id);
    out.cancelled = cancelled;
    return out;
  }

  /**
   * Copies a week's choices onto a later week.
   *
   * This is the "repeat" that stands in for a subscription. It re-reads the menu, so a dish Chef
   * Bryan has taken off since is refused rather than silently booked, and it goes through submit()
   * so the new week is priced and validated from scratch instead of inheriting old figures.
   */
  async repeat(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const src = await this.get(id);
    const week = input && typeof input.weekStartsOn === 'string' ? input.weekStartsOn : null;
    if (!week || !/^\d{4}-\d{2}-\d{2}$/.test(week)) throw validation({ weekStartsOn: 'Use the format YYYY-MM-DD.' });
    if (week <= String(src.WeekStartsOn).slice(0, 10)) throw validation({ weekStartsOn: 'The repeated week must start after the one it copies.' });

    const out = await this.submit(actor, src.CustomerId, {
      department: src.Department, deliveryAddress: src.DeliveryAddress, deliveryTime: src.DeliveryTime,
      weekStartsOn: week, notes: src.Notes,
      days: src.days.map((d) => ({ dayOfWeek: d.DayOfWeek, variantId: d.VariantId, quantity: d.Quantity })),
    }, ip);
    await this.db.query('UPDATE dbo.TeamOrders SET RepeatedFromTeamOrderId = @src WHERE TeamOrderId = @id',
      { src: p.int(id), id: p.int(out.TeamOrderId) });
    return this.get(out.TeamOrderId);
  }

  /** A coordinator's own weeks, for the customer portal. */
  async forCustomer(customerId, query = {}) {
    return this.list({ ...query, customerId });
  }
}

module.exports = { TeamOrderService, TIME_SLOTS, DAY_NAMES, dateForDay, deliveryAt };
