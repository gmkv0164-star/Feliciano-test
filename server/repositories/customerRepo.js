'use strict';
const { p } = require('../infra/params');

class CustomerRepo {
  constructor(db) { this.db = db; }
  create(exec, c) {
    return exec.one(
      `INSERT INTO dbo.Customers (AccountId, Name, Phone, Company, DeliveryAddress, Notes, IsCorporate, RecurringOrderDetails)
       OUTPUT INSERTED.CustomerId VALUES (@acc, @name, @phone, @company, @addr, @notes, @corp, @rec)`,
      { acc: p.int(c.accountId || null), name: c.name, phone: c.phone, company: p.str(c.company || null), addr: p.str(c.address || null), notes: p.str(c.notes || null), corp: p.bit(!!c.isCorporate), rec: p.str(c.recurring || null) });
  }
  findByAccountId(exec, accountId) {
    return (exec || this.db).one(`SELECT CustomerId, AccountId, Name, Phone, Company, DeliveryAddress FROM dbo.Customers WHERE AccountId = @id`, { id: p.int(accountId) });
  }
  async updateOwn(accountId, f) {
    return this.db.tx(async (t) => {
      await t.query(`UPDATE dbo.Customers SET Name = COALESCE(@name, Name), Phone = COALESCE(@phone, Phone), Company = CASE WHEN @hasCompany = 1 THEN @company ELSE Company END,
                            DeliveryAddress = CASE WHEN @hasAddr = 1 THEN @addr ELSE DeliveryAddress END WHERE AccountId = @id`,
        { id: p.int(accountId), name: p.str(f.Name ?? null), phone: p.str(f.Phone ?? null), hasCompany: p.bit(f.Company !== undefined), company: p.str(f.Company ?? null), hasAddr: p.bit(f.DeliveryAddress !== undefined), addr: p.str(f.DeliveryAddress ?? null) });
      if (f.Name) await t.query(`UPDATE dbo.Accounts SET DisplayName = @n, UpdatedAt = SYSUTCDATETIME() WHERE AccountId = @id`, { id: p.int(accountId), n: f.Name });
      return this.findByAccountId(t, accountId);
    });
  }
  /** Customer database insight for staff-facing admin screens. */
  async profile(customerId) {
    const c = await this.db.one(`SELECT CustomerId, AccountId, Name, Phone, Company, DeliveryAddress, Notes, IsCorporate, RecurringOrderDetails, CreatedAt FROM dbo.Customers WHERE CustomerId = @id`, { id: p.int(customerId) });
    if (!c) return null;
    const stats = await this.db.one(
      `SELECT COUNT(*) AS Orders, ISNULL(AVG(Total), 0) AS AverageOrderValue, MAX(OrderDate) AS LastOrderDate, ISNULL(SUM(Total), 0) AS LifetimeValue
         FROM dbo.Orders WHERE CustomerId = @id AND CurrentStatus NOT IN ('Pending', 'Cancelled', 'Refunded')`, { id: p.int(customerId) });
    const favorites = await this.db.query(
      `SELECT TOP 5 oi.ProductName, SUM(oi.Quantity) AS TotalQuantity, COUNT(DISTINCT oi.OrderId) AS Orders
         FROM dbo.OrderItems oi JOIN dbo.Orders o ON o.OrderId = oi.OrderId WHERE o.CustomerId = @id
        GROUP BY oi.ProductName ORDER BY SUM(oi.Quantity) DESC`, { id: p.int(customerId) });
    const recent = await this.db.query(
      `SELECT TOP 10 OrderId, OrderNo, OrderDate, DeliveryAt, CurrentStatus, Total FROM dbo.Orders WHERE CustomerId = @id ORDER BY OrderId DESC`, { id: p.int(customerId) });
    return { ...c, stats, favorites, recentOrders: recent };
  }
}
module.exports = { CustomerRepo };
