'use strict';
const { validateObject, validateId } = require('../core/validate');
const { validation, conflict, notFound } = require('../core/errors');
const { suggestPurchases } = require('./purchasingPlanner');
const { requirementsForItem } = require('./costing');
const { round3 } = require('../core/money');
const { toLocalDateKey } = require('../core/dates');
const { p } = require('../infra/params');
const { paging, likeContains } = require('../infra/sqlutil');

const LINE_SCHEMA = {
  ingredientId: { type: 'int', required: true, min: 1 },
  quantity: { type: 'decimal', required: true, min: 0.001, max: 100000000, scale: 3 },
  unitPrice: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 4 },
  expiryDate: { type: 'date', nullable: true },
};
const PO_SCHEMA = {
  supplierId: { type: 'int', required: true, min: 1 },
  purchaseDate: { type: 'date', required: true },
  notes: { type: 'text', max: 600, nullable: true },
};
const PO_EDIT_SCHEMA = { purchaseDate: { type: 'date' }, notes: { type: 'text', max: 600, nullable: true } };

class PurchasingService {
  constructor({ db, recipes, lots, audit }) { this.db = db; this.recipes = recipes; this.lots = lots; this.audit = audit; }

  /** Suggested purchasing from (confirmed orders due within `days`) + par levels - stock on hand. */
  async suggestions(daysRaw) {
    const days = Math.min(60, Math.max(1, parseInt(daysRaw, 10) || 7));
    const items = await this.db.query(
      `SELECT oi.Quantity, oi.Pax, v.ProductId FROM dbo.Orders o JOIN dbo.OrderItems oi ON oi.OrderId = o.OrderId JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId
        WHERE o.CurrentStatus = 'Confirmed' AND o.DeliveryAt < DATEADD(DAY, @d, SYSUTCDATETIME())`, { d: p.int(days) });
    const recipeMap = await this.recipes.loadForProducts(null, [...new Set(items.map((i) => i.ProductId))]);
    const required = new Map();
    for (const it of items) {
      const r = recipeMap.get(it.ProductId); if (!r) continue;
      for (const [ing, q] of requirementsForItem(r.recipe, r.lines, it.Pax, it.Quantity)) required.set(ing, round3((required.get(ing) || 0) + q));
    }
    const ingredients = await this.db.query('SELECT IngredientId, Name, BaseUnit, Category, ParLevel FROM dbo.Ingredients WHERE IsActive = 1');
    // Usable stock (expired lots excluded), the same figure the deduction draws from. The raw
    // ledger would count expired stock and under-suggest the purchase that replaces it.
    const onHand = this.lots ? await this.lots.usable(null) : await this.recipes.onHand(null);
    const pref = await this.db.query(`SELECT si.IngredientId, si.SupplierId, s.Name AS SupplierName, si.UnitPrice FROM dbo.SupplierIngredients si JOIN dbo.Suppliers s ON s.SupplierId = si.SupplierId
                                       WHERE si.IsPreferred = 1 AND s.IsActive = 1 ORDER BY si.SupplierIngredientId`);
    const preferred = new Map(pref.map((r) => [r.IngredientId, r])); // latest preferred supplier wins
    return { days, ...suggestPurchases(ingredients, required, onHand, preferred) };
  }

  async list(query) {
    const { page, pageSize } = paging(query);
    const params = { off: (page - 1) * pageSize, lim: pageSize }; const where = [];
    if (query.supplierId) { where.push('po.SupplierId = @sup'); params.sup = p.int(validateId(query.supplierId)); }
    if (['Ordered', 'Received'].includes(query.status)) { where.push('po.Status = @st'); params.st = query.status; }
    if (query.q) { where.push("(po.PoNumber LIKE @q ESCAPE '\\' OR s.Name LIKE @q ESCAPE '\\')"); params.q = likeContains(String(query.q).slice(0, 80)); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const from = 'dbo.PurchaseOrders po JOIN dbo.Suppliers s ON s.SupplierId = po.SupplierId';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${from} ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT po.PurchaseOrderId, po.PoNumber, po.SupplierId, s.Name AS SupplierName, po.PurchaseDate, po.Status, po.Notes, po.CreatedAt, po.ReceivedAt,
              (SELECT COUNT(*) FROM dbo.PurchaseOrderLines l WHERE l.PurchaseOrderId = po.PurchaseOrderId) AS LineCount,
              ISNULL((SELECT SUM(l.Quantity * l.UnitPrice) FROM dbo.PurchaseOrderLines l WHERE l.PurchaseOrderId = po.PurchaseOrderId), 0) AS TotalCost
         FROM ${from} ${w} ORDER BY po.PurchaseOrderId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }
  async get(rawId) {
    const id = validateId(rawId);
    const po = await this.db.one(`SELECT po.PurchaseOrderId, po.PoNumber, po.SupplierId, s.Name AS SupplierName, s.Phone AS SupplierPhone, po.PurchaseDate, po.Status, po.Notes, po.CreatedAt, po.ReceivedAt
                                    FROM dbo.PurchaseOrders po JOIN dbo.Suppliers s ON s.SupplierId = po.SupplierId WHERE po.PurchaseOrderId = @id`, { id: p.int(id) });
    if (!po) throw notFound();
    po.lines = await this.db.query(`SELECT l.LineId, l.IngredientId, i.Name AS IngredientName, i.BaseUnit, l.Quantity, l.UnitPrice, l.Quantity * l.UnitPrice AS LineCost, l.ExpiryDate
                                      FROM dbo.PurchaseOrderLines l JOIN dbo.Ingredients i ON i.IngredientId = l.IngredientId WHERE l.PurchaseOrderId = @id ORDER BY i.Name`, { id: p.int(id) });
    return po;
  }
  async create(actor, input, ip) {
    const { lines: rawLines, ...head } = input && typeof input === 'object' ? input : {};
    const v = validateObject(PO_SCHEMA, head);
    if (!Array.isArray(rawLines) || rawLines.length < 1 || rawLines.length > 100) throw validation({ lines: 'Add between 1 and 100 lines.' });
    const lines = rawLines.map((l, i) => { try { return validateObject(LINE_SCHEMA, l); } catch (e) { e.details = { [`lines[${i}]`]: e.details }; throw e; } });
    if (new Set(lines.map((l) => l.ingredientId)).size !== lines.length) throw validation({ lines: 'Each ingredient can appear once per purchase order.' });
    const id = await this.db.tx(async (t) => {
      if (!(await t.one('SELECT 1 AS x FROM dbo.Suppliers WHERE SupplierId = @s AND IsActive = 1', { s: p.int(v.supplierId) }))) throw validation({ supplierId: 'Supplier does not exist or is inactive.' });
      const seq = await t.one('SELECT NEXT VALUE FOR dbo.PurchaseOrderSeq AS n');
      const poNo = `PO-${toLocalDateKey(new Date()).replace(/-/g, '')}-${String(seq.n).padStart(4, '0')}`;
      const r = await t.one(`INSERT INTO dbo.PurchaseOrders (PoNumber, SupplierId, PurchaseDate, Notes, CreatedByAccountId) OUTPUT INSERTED.PurchaseOrderId AS Id VALUES (@n, @s, @d, @notes, @a)`,
        { n: poNo, s: p.int(v.supplierId), d: p.date(v.purchaseDate), notes: p.str(v.notes ?? null), a: p.int(actor.AccountId) });
      for (const l of lines) {
        if (!(await t.one('SELECT 1 AS x FROM dbo.Ingredients WHERE IngredientId = @i', { i: p.int(l.ingredientId) }))) throw validation({ lines: `Ingredient ${l.ingredientId} does not exist.` });
        await t.query('INSERT INTO dbo.PurchaseOrderLines (PurchaseOrderId, IngredientId, Quantity, UnitPrice, ExpiryDate) VALUES (@p, @i, @q, @u, @e)',
          { p: p.int(r.Id), i: p.int(l.ingredientId), q: p.dec(l.quantity), u: p.dec(l.unitPrice), e: p.date(l.expiryDate ?? null) });
      }
      await this.audit.record(t, { actor, action: 'purchaseOrders.create', entityType: 'purchaseOrders', entityId: r.Id, summary: { poNo, supplierId: v.supplierId, lines: lines.length }, ip });
      return r.Id;
    });
    return this.get(id);
  }
  /**
   * Receiving appends 'received' stock movements. Allowed once per purchase order.
   *
   * Each line now also opens a lot, and the movement points at it. This is not optional: stock
   * that reaches the ledger without a lot can never be consumed, because consumption draws from
   * lots, and it would break the invariant that lot remainders sum to the ledger. The lot carries
   * the price from the purchase order line, which is what makes cost of goods reflect what this
   * delivery actually cost rather than a single standing rate.
   *
   * A line quoted in a purchase unit is converted here, the same way a manual receipt is, so the
   * ledger only ever holds base units.
   */
  async receive(actor, rawId, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const po = await t.one('SELECT PurchaseOrderId, PoNumber, Status FROM dbo.PurchaseOrders WITH (UPDLOCK, HOLDLOCK) WHERE PurchaseOrderId = @id', { id: p.int(id) });
      if (!po) throw notFound();
      if (po.Status === 'Received') throw conflict('This purchase order was already received.');
      const lines = await t.query(
        `SELECT pol.LineId, pol.IngredientId, pol.Quantity, pol.UnitPrice, pol.ExpiryDate,
                pol.IngredientUnitId, iu.BaseQtyPerUnit
           FROM dbo.PurchaseOrderLines pol
           LEFT JOIN dbo.IngredientUnits iu ON iu.IngredientUnitId = pol.IngredientUnitId
          WHERE pol.PurchaseOrderId = @id ORDER BY pol.LineId`, { id: p.int(id) });
      let n = 0;
      for (const l of lines) {
        n += 1;
        const factor = l.BaseQtyPerUnit ? Number(l.BaseQtyPerUnit) : 1;
        const quantity = round3(Number(l.Quantity) * factor);
        const unitCost = Number(l.UnitPrice) / factor;
        const expiry = l.ExpiryDate ? new Date(l.ExpiryDate).toISOString().slice(0, 10) : null;
        // Lot code carries the PO number so a delivery can be traced by eye; the line number keeps
        // it unique when the same ingredient appears on two lines of one order.
        const lotId = await this.lots.insert(t, {
          ingredientId: l.IngredientId, lotCode: `${po.PoNumber}-${n}`,
          receivedOn: new Date().toISOString().slice(0, 10), expiresOn: expiry,
          quantity, unitCost, purchaseOrderId: id, accountId: actor.AccountId,
        });
        await t.query(`INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, ExpiryDate, Note, PurchaseOrderId, LotId, CreatedByAccountId) VALUES (@i, 'received', @q, @e, @n, @po, @l, @a)`,
          { i: p.int(l.IngredientId), q: p.dec(quantity), e: p.date(expiry), n: `Received ${po.PoNumber}`, po: p.int(id), l: p.int(lotId), a: p.int(actor.AccountId) });
      }
      await t.query(`UPDATE dbo.PurchaseOrders SET Status = 'Received', ReceivedAt = SYSUTCDATETIME() WHERE PurchaseOrderId = @id`, { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'purchaseOrders.receive', entityType: 'purchaseOrders', entityId: id, summary: { poNo: po.PoNumber, lines: lines.length }, ip });
    });
    return this.get(id);
  }
  async edit(actor, rawId, input, ip) {
    const id = validateId(rawId); const v = validateObject(PO_EDIT_SCHEMA, input, { partial: true });
    await this.db.tx(async (t) => {
      const po = await t.one('SELECT PoNumber, Status FROM dbo.PurchaseOrders WITH (UPDLOCK) WHERE PurchaseOrderId = @id', { id: p.int(id) });
      if (!po) throw notFound();
      await t.query(`UPDATE dbo.PurchaseOrders SET PurchaseDate = COALESCE(@d, PurchaseDate), Notes = CASE WHEN @hasN = 1 THEN @n ELSE Notes END WHERE PurchaseOrderId = @id`,
        { id: p.int(id), d: p.date(v.purchaseDate ?? null), hasN: p.bit('notes' in v), n: p.str(v.notes ?? null) });
      await this.audit.record(t, { actor, action: 'purchaseOrders.update', entityType: 'purchaseOrders', entityId: id, summary: { poNo: po.PoNumber, ...v }, ip });
    });
    return this.get(id);
  }
  async remove(actor, rawId, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const po = await t.one('SELECT PurchaseOrderId, PoNumber, Status FROM dbo.PurchaseOrders WITH (UPDLOCK) WHERE PurchaseOrderId = @id', { id: p.int(id) });
      if (!po) throw notFound();
      await t.query('DELETE FROM dbo.PurchaseOrders WHERE PurchaseOrderId = @id', { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'purchaseOrders.delete', entityType: 'purchaseOrders', entityId: id, summary: po, ip });
    });
    return { deleted: true };
  }
}
module.exports = { PurchasingService };
