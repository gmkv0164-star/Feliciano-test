'use strict';
const { p } = require('../infra/params');
const { likeContains } = require('../infra/sqlutil');
const { toLocalDateKey } = require('../core/dates');

const HEADER_SELECT = `
  o.OrderId, o.OrderNo, o.OrderDate, o.DeliveryAt, o.DeliveryAddress, o.SpecialInstructions, o.PaymentMethod, o.CurrentStatus,
  o.Subtotal, o.Total, o.Source, o.CreatedByAccountId,
  c.CustomerId, c.Name AS CustomerName, c.Phone AS CustomerPhone, c.Company AS CustomerCompany,
  ISNULL(pay.Paid, 0) AS AmountPaid, o.Total - ISNULL(pay.Paid, 0) AS Balance,
  CASE WHEN ISNULL(pay.Paid, 0) = 0 THEN 'Unpaid' WHEN ISNULL(pay.Paid, 0) >= o.Total THEN 'Paid in full' ELSE 'Partially paid' END AS PaymentStatus,
  o.LaborRatePerPax, o.LaborerCount, o.LaborCost, o.LaborNote, o.LaborRecordedAt,
  o.TeamOrderId,
  typ.OrderType, typ.TotalUnits`;
const HEADER_FROM = `
  dbo.Orders o JOIN dbo.Customers c ON c.CustomerId = o.CustomerId
  OUTER APPLY (SELECT SUM(Amount) AS Paid FROM dbo.OrderPayments WHERE OrderId = o.OrderId) pay
  OUTER APPLY (SELECT SUM(oi.Quantity) AS TotalUnits,
        CASE WHEN SUM(CASE WHEN cat.Kind = 'tray' THEN 1 ELSE 0 END) > 0 AND SUM(CASE WHEN cat.Kind = 'meal' THEN 1 ELSE 0 END) > 0 THEN 'Mixed'
             WHEN SUM(CASE WHEN cat.Kind = 'tray' THEN 1 ELSE 0 END) > 0 THEN 'Party Tray'
             WHEN SUM(CASE WHEN cat.Kind = 'meal' THEN 1 ELSE 0 END) > 0 THEN 'Meal Pack' ELSE 'Add-ons only' END AS OrderType
         FROM dbo.OrderItems oi JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId JOIN dbo.Products pr ON pr.ProductId = v.ProductId JOIN dbo.Categories cat ON cat.CategoryId = pr.CategoryId
        WHERE oi.OrderId = o.OrderId) typ`;

class OrderRepo {
  constructor(db) { this.db = db; }

  async search({ q, status, from, to, customerId, page, pageSize, allowPhoneSearch }) {
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (q) { where.push(allowPhoneSearch ? "(o.OrderNo LIKE @q ESCAPE '\\' OR c.Name LIKE @q ESCAPE '\\' OR c.Phone LIKE @q ESCAPE '\\' OR c.Company LIKE @q ESCAPE '\\')" : "(o.OrderNo LIKE @q ESCAPE '\\' OR c.Name LIKE @q ESCAPE '\\')"); params.q = likeContains(q); }
    if (status) { where.push('o.CurrentStatus = @status'); params.status = status; }
    if (from) { where.push('o.DeliveryAt >= @from'); params.from = p.dt(from); }
    if (to) { where.push('o.DeliveryAt < @to'); params.to = p.dt(to); }
    if (customerId) { where.push('o.CustomerId = @cust'); params.cust = p.int(customerId); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${HEADER_FROM} ${w}`, params)).n;
    const rows = await this.db.query(`SELECT ${HEADER_SELECT} FROM ${HEADER_FROM} ${w} ORDER BY o.DeliveryAt DESC, o.OrderId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }
  async ownedBy(customerId, { page, pageSize }) {
    const params = { cust: p.int(customerId), off: (page - 1) * pageSize, lim: pageSize };
    const total = (await this.db.one('SELECT COUNT(*) AS n FROM dbo.Orders WHERE CustomerId = @cust', params)).n;
    const rows = await this.db.query(`SELECT ${HEADER_SELECT} FROM ${HEADER_FROM} WHERE o.CustomerId = @cust ORDER BY o.OrderId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }
  /** customerId, when provided, scopes the lookup to that customer (ownership enforcement in SQL). */
  async detail(exec, orderId, customerId = null) {
    const ex = exec || this.db;
    const header = await ex.one(`SELECT ${HEADER_SELECT} FROM ${HEADER_FROM} WHERE o.OrderId = @id AND (@cust IS NULL OR o.CustomerId = @cust)`, { id: p.int(orderId), cust: p.int(customerId) });
    if (!header) return null;
    header.items = await ex.query('SELECT OrderItemId, VariantId, ProductName, VariantLabel, Pax, UnitPrice, Quantity, LineTotal, Customization FROM dbo.OrderItems WHERE OrderId = @id ORDER BY OrderItemId', { id: p.int(orderId) });
    header.events = await ex.query('SELECT EventId, Status, Note, CreatedAt FROM dbo.OrderStatusEvents WHERE OrderId = @id ORDER BY EventId', { id: p.int(orderId) });
    header.payments = await ex.query('SELECT PaymentId, Amount, Method, Reference, CreatedAt FROM dbo.OrderPayments WHERE OrderId = @id ORDER BY PaymentId', { id: p.int(orderId) });
    return header;
  }
  lockHeader(t, orderId) {
    return t.one(`SELECT o.OrderId, o.OrderNo, o.CurrentStatus, o.Total, ISNULL((SELECT SUM(Amount) FROM dbo.OrderPayments WHERE OrderId = o.OrderId), 0) AS Paid
                    FROM dbo.Orders o WITH (UPDLOCK, HOLDLOCK) WHERE o.OrderId = @id`, { id: p.int(orderId) });
  }
  async insert(t, o) {
    const seq = await t.one('SELECT NEXT VALUE FOR dbo.OrderNumberSeq AS n');
    const orderNo = `FTC-${toLocalDateKey(new Date()).replace(/-/g, '')}-${String(seq.n).padStart(4, '0')}`;
    const r = await t.one(
      `INSERT INTO dbo.Orders (OrderNo, CustomerId, DeliveryAt, DeliveryAddress, SpecialInstructions, PaymentMethod, CurrentStatus, Subtotal, Total, Source, CreatedByAccountId, LaborRatePerPax, TeamOrderId)
       OUTPUT INSERTED.OrderId, INSERTED.OrderNo VALUES (@no, @cust, @at, @addr, @instr, @method, @status, @total, @total, @source, @by, @rate, @team)`,
      { no: orderNo, cust: p.int(o.customerId), at: p.dt(o.deliveryAt), addr: o.deliveryAddress, instr: p.str(o.specialInstructions ?? null), method: o.paymentMethod, status: o.status, total: p.dec(o.total), source: o.source, by: p.int(o.createdBy || null), rate: p.dec(o.laborRatePerPax ?? 0), team: p.int(o.teamOrderId ?? null) });
    for (const l of o.lines) {
      await t.query(`INSERT INTO dbo.OrderItems (OrderId, VariantId, ProductName, VariantLabel, Pax, UnitPrice, Quantity, LineTotal, Customization) VALUES (@o, @v, @pn, @vl, @pax, @up, @q, @lt, @c)`,
        { o: p.int(r.OrderId), v: p.int(l.variantId), pn: l.productName, vl: l.variantLabel, pax: p.int(l.pax), up: p.dec(l.unitPrice), q: p.int(l.quantity), lt: p.dec(l.lineTotal), c: p.str(l.customization ?? null) });
    }
    await t.query('INSERT INTO dbo.OrderStatusEvents (OrderId, Status, Note, CreatedByAccountId) VALUES (@o, @s, @n, @a)', { o: p.int(r.OrderId), s: o.status, n: o.source === 'online' ? 'Order placed online' : 'Order recorded by staff', a: p.int(o.createdBy || null) });
    return r;
  }
}
module.exports = { OrderRepo };
