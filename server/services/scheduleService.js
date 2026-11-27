'use strict';
/**
 * Order calendar, daily party-tray limit and kitchen board.
 *
 * All three answer "what is booked for which day", so they share one service and one way of
 * turning a UTC DeliveryAt into a Philippine calendar day (core/dates.js). Every query is
 * parameterized; dates are validated before they reach SQL.
 */
const { validation } = require('../core/errors');
const { can, redactOrder } = require('../core/policy');
const { toLocalDateKey, dayRangeUtc, TZ_OFFSET_MIN } = require('../core/dates');
const { inList } = require('../infra/sqlutil');
const { p } = require('../infra/params');
const { isDateKey, isMonthKey, shiftMonth, roomFor, buildCalendar } = require('./scheduleMath');

// Statuses that hold a slot on the day. Pending counts: a customer who has checked out is
// waiting on that date, and letting a second customer take the same capacity would force the
// office to turn one of them away later.
// Cancelled and Refunded are written as literals in each query below (no ${} in SQL text).
// The board shows the kitchen's working states. Paid is grouped with Delivered: by then the
// food has left, and the kitchen does not care whether the money has been recorded yet.
const BOARD_STATUSES = Object.freeze(['Pending', 'Confirmed', 'Preparing', 'Packed', 'Out for Delivery', 'Delivered', 'Paid']);
// The board query repeats this list as literals: the SQL audit test allows no ${} in SQL text.
// A test checks the two stay in step.

const prettyDay = (key) => new Intl.DateTimeFormat('en-PH', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${key}T00:00:00Z`));

class ScheduleService {
  constructor({ db, settings }) { this.db = db; this.settings = settings; }

  /** The configured limit, or 0 for "no limit". Read before a transaction opens. */
  async maxTraysPerDay() {
    if (!this.settings) return 0;
    const n = await this.settings.getInt('orders.max_trays_per_day');
    return Number.isInteger(n) && n > 0 ? n : 0;
  }

  /**
   * Refuses an order that would push its delivery day past the limit.
   *
   * Runs INSIDE the checkout transaction, after the cart has been priced and before the order is
   * inserted. UPDLOCK + HOLDLOCK take a key-range lock on that day's slice of IX_Orders_Delivery
   * and keep it until commit, so two customers checking out for the same day at the same moment
   * are served one after the other: the second one sees the first one's trays. Without the lock
   * both would read "2 trays left" and both would be accepted.
   */
  async assertRoom(t, deliveryAt, adding, max) {
    if (!max || !adding) return;
    const day = toLocalDateKey(deliveryAt);
    const { start, end } = dayRangeUtc(day);
    const r = await t.one(
      `SELECT ISNULL(SUM(oi.Quantity), 0) AS Trays
         FROM dbo.Orders o WITH (UPDLOCK, HOLDLOCK)
         JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
         JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
         JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
        WHERE o.DeliveryAt >= @s AND o.DeliveryAt < @e
          AND o.CurrentStatus NOT IN ('Cancelled','Refunded')
          AND cat.Kind = 'tray'`,
      { s: p.dt(start), e: p.dt(end) });
    const room = roomFor({ max, booked: Number(r?.Trays || 0), adding });
    if (room.ok) return;
    throw validation({
      deliveryAt: room.remaining > 0
        ? `Only ${room.remaining} more party ${room.remaining === 1 ? 'tray' : 'trays'} can be booked for ${prettyDay(day)}. Order fewer trays or choose another date.`
        : `${prettyDay(day)} is fully booked for party trays. Please choose another date.`,
    });
  }

  /** One month of bookings for the calendar. Sales are included only for roles that may see reports. */
  async calendar(actor, monthRaw) {
    const todayKey = toLocalDateKey(new Date());
    const month = isMonthKey(monthRaw) ? monthRaw : todayKey.slice(0, 7);
    const { start } = dayRangeUtc(`${month}-01`);
    const { start: end } = dayRangeUtc(`${shiftMonth(month, 1)}-01`);
    const rows = await this.db.query(
      `SELECT CONVERT(char(10), DATEADD(minute, @tz, o.DeliveryAt), 23) AS Day,
              COUNT(DISTINCT o.OrderId) AS Orders,
              COUNT(DISTINCT CASE WHEN o.CurrentStatus = 'Pending' THEN o.OrderId END) AS Pending,
              SUM(CASE WHEN cat.Kind = 'tray' THEN oi.Quantity ELSE 0 END) AS Trays,
              SUM(CASE WHEN cat.Kind = 'meal' THEN oi.Quantity ELSE 0 END) AS MealPacks,
              SUM(oi.LineTotal) AS Sales
         FROM dbo.Orders o
         JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId
         JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
         JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
        WHERE o.DeliveryAt >= @s AND o.DeliveryAt < @e
          AND o.CurrentStatus NOT IN ('Cancelled','Refunded')
        GROUP BY CONVERT(char(10), DATEADD(minute, @tz, o.DeliveryAt), 23)`,
      { s: p.dt(start), e: p.dt(end), tz: p.int(TZ_OFFSET_MIN) });
    return buildCalendar({ month, rows, max: await this.maxTraysPerDay(), todayKey, showMoney: can(actor.Role, 'reports', 'view') });
  }

  /**
   * The kitchen board for one delivery day: every order, its items and where it is in the flow.
   * Rows go through redactOrder, the same function the Orders screen uses, so staff lose the
   * same money and contact fields here that they lose everywhere else.
   */
  async board(actor, dateRaw) {
    const date = isDateKey(dateRaw) ? dateRaw : toLocalDateKey(new Date());
    const { start, end } = dayRangeUtc(date);
    const orders = await this.db.query(
      `SELECT o.OrderId, o.OrderNo, o.DeliveryAt, o.DeliveryAddress, o.SpecialInstructions, o.CurrentStatus,
              o.Total, o.Total - ISNULL(pay.Paid, 0) AS Balance,
              c.Name AS CustomerName, c.Phone AS CustomerPhone, c.Company AS CustomerCompany
         FROM dbo.Orders o
         JOIN dbo.Customers c ON c.CustomerId = o.CustomerId
         OUTER APPLY (SELECT SUM(Amount) AS Paid FROM dbo.OrderPayments WHERE OrderId = o.OrderId) pay
        WHERE o.DeliveryAt >= @s AND o.DeliveryAt < @e AND o.CurrentStatus IN ('Pending','Confirmed','Preparing','Packed','Out for Delivery','Delivered','Paid')
        ORDER BY o.DeliveryAt, o.OrderId`,
      { s: p.dt(start), e: p.dt(end) });
    const byId = new Map(orders.map((o) => [o.OrderId, { ...o, items: [] }]));
    if (byId.size) {
      const l = inList('bo', [...byId.keys()]);
      const items = await this.db.query(
        `SELECT oi.OrderId, oi.ProductName, oi.VariantLabel, oi.Pax, oi.Quantity, oi.UnitPrice, oi.LineTotal, oi.Customization, cat.Kind AS CategoryKind
           FROM dbo.OrderItems oi
           JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId
           JOIN dbo.Products pr ON pr.ProductId = v.ProductId
           JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
          WHERE oi.OrderId IN (${l.sql})
          ORDER BY oi.OrderId, oi.OrderItemId`, l.params);
      for (const it of items) { const o = byId.get(it.OrderId); if (o) { const { OrderId: _drop, ...rest } = it; o.items.push(rest); } }
    }
    const rows = [...byId.values()].map((o) => redactOrder(o, actor.Role));
    return {
      date,
      today: toLocalDateKey(new Date()),
      statuses: BOARD_STATUSES,
      pending: rows.filter((o) => o.CurrentStatus === 'Pending').length,
      orders: rows,
    };
  }
}

module.exports = { ScheduleService, BOARD_STATUSES };
