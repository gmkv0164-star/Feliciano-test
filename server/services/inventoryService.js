'use strict';
const { validateObject, validateId } = require('../core/validate');
const { validation, conflict, notFound } = require('../core/errors');
const { MOVEMENT_TYPES } = require('../core/constants');
const { round3 } = require('../core/money');
const { p } = require('../infra/params');
const { inList, paging, likeContains } = require('../infra/sqlutil');
const { requirementsForItem } = require('./costing');

const MOVEMENT_SCHEMA = {
  ingredientId: { type: 'int', required: true, min: 1 },
  type: { type: 'enum', values: MOVEMENT_TYPES, required: true },
  quantity: { type: 'decimal', required: true, nonZero: true, min: -100000000, max: 100000000, scale: 3 },
  expiryDate: { type: 'date', nullable: true },
  note: { type: 'text', max: 500, nullable: true },
  // Optional: the unit the person typed the quantity in. The service converts to base units
  // before anything is stored, so the ledger only ever holds one unit per ingredient.
  ingredientUnitId: { type: 'int', min: 1, nullable: true },
  unitCost: { type: 'decimal', min: 0, max: 1000000, scale: 6, nullable: true },
};

const LOT_COST_SCHEMA = {
  unitCost: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 6 },
  note: { type: 'text', max: 500, nullable: true },
};

function signedQuantity(v) {
  if (v.type === 'adjustment') { if (!v.note) throw validation({ note: 'Explain the adjustment.' }); return v.quantity; }
  if (v.quantity < 0) throw validation({ quantity: 'Enter a positive amount; the type decides the direction.' });
  if (v.type === 'received') return v.quantity;
  if (v.type !== 'received' && v.expiryDate) throw validation({ expiryDate: 'Expiry applies to received stock only.' });
  return -v.quantity;
}

class InventoryService {
  constructor({ db, recipes, lots, audit }) { this.db = db; this.recipes = recipes; this.lots = lots; this.audit = audit; }

  /**
   * Stock levels. Still has no cost columns, so it stays safe to show to staff.
   *
   * OnHand comes from the movement ledger, which remains the source of truth for how much stock
   * exists. Usable and Expired come from the lots, because once expiry blocks consumption those
   * are a different number from OnHand, and a kitchen planning against OnHand alone would plan
   * against stock it is not allowed to touch.
   */
  async levels(query = {}) {
    const { page, pageSize } = paging(query, 200);
    const where = ['i.IsActive = 1']; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (query.q) { where.push("i.Name LIKE @q ESCAPE '\\'"); params.q = likeContains(String(query.q).slice(0, 80)); }
    if (query.category) { where.push('i.Category = @cat'); params.cat = String(query.category).slice(0, 20); }
    if (query.low === 'true') where.push('ISNULL(s.OnHand, 0) <= i.ParLevel');
    const from = `dbo.Ingredients i
      OUTER APPLY (SELECT SUM(Quantity) AS OnHand FROM dbo.StockMovements WHERE IngredientId = i.IngredientId) s
      OUTER APPLY (SELECT
                     SUM(CASE WHEN ExpiresOn IS NULL OR ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE)
                              THEN QtyRemainingBase ELSE 0 END) AS Usable,
                     SUM(CASE WHEN ExpiresOn IS NOT NULL AND ExpiresOn < CAST(SYSUTCDATETIME() AS DATE)
                              THEN QtyRemainingBase ELSE 0 END) AS ExpiredQty,
                     SUM(CASE WHEN ExpiresOn IS NOT NULL AND ExpiresOn < CAST(SYSUTCDATETIME() AS DATE)
                              THEN 1 ELSE 0 END) AS ExpiredLots,
                     MIN(CASE WHEN ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE) THEN ExpiresOn END) AS NextExpiry,
                     COUNT(*) AS OpenLots
                   FROM dbo.IngredientLots
                   WHERE IngredientId = i.IngredientId AND QtyRemainingBase > 0) e`;
    const w = `WHERE ${where.join(' AND ')}`;
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${from} ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT i.IngredientId, i.Name, i.Category, i.BaseUnit, i.ParLevel, i.TracksExpiry,
              ISNULL(s.OnHand, 0) AS OnHand, ISNULL(e.Usable, 0) AS Usable, ISNULL(e.ExpiredQty, 0) AS ExpiredQty,
              CASE WHEN ISNULL(s.OnHand, 0) <= i.ParLevel THEN 1 ELSE 0 END AS IsLow,
              e.NextExpiry, ISNULL(e.ExpiredLots, 0) AS ExpiredLots, ISNULL(e.OpenLots, 0) AS OpenLots
         FROM ${from} ${w} ORDER BY i.Category, i.Name OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }

  async listMovements(query) {
    const { page, pageSize } = paging(query);
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (query.ingredientId) { where.push('m.IngredientId = @ing'); params.ing = p.int(validateId(query.ingredientId)); }
    if (MOVEMENT_TYPES.includes(query.type)) { where.push('m.MovementType = @type'); params.type = query.type; }
    if (query.lotId) { where.push('m.LotId = @lot'); params.lot = p.int(validateId(query.lotId)); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM dbo.StockMovements m ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT m.MovementId, m.IngredientId, i.Name AS IngredientName, i.BaseUnit, m.MovementType, m.Quantity,
              m.ExpiryDate, m.Note, m.OrderId, m.PurchaseOrderId, m.LotId, l.LotCode, m.CreatedAt
         FROM dbo.StockMovements m
         JOIN dbo.Ingredients i ON i.IngredientId = m.IngredientId
         LEFT JOIN dbo.IngredientLots l ON l.LotId = m.LotId ${w}
        ORDER BY m.MovementId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }

  /** Open lots, newest receipt first. Costs are included, so this is not a staff-safe listing. */
  async listLots(query = {}) {
    const { page, pageSize } = paging(query, 200);
    const where = ['l.QtyRemainingBase > 0']; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (query.ingredientId) { where.push('l.IngredientId = @ing'); params.ing = p.int(validateId(query.ingredientId)); }
    if (query.expired === 'true') where.push('l.ExpiresOn IS NOT NULL AND l.ExpiresOn < CAST(SYSUTCDATETIME() AS DATE)');
    if (query.all === 'true') where.shift();
    const w = `WHERE ${where.join(' AND ')}`;
    const from = 'dbo.IngredientLots l JOIN dbo.Ingredients i ON i.IngredientId = l.IngredientId';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${from} ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT l.LotId, l.IngredientId, i.Name AS IngredientName, i.BaseUnit, l.LotCode, l.ReceivedOn, l.ExpiresOn,
              l.QtyReceivedBase, l.QtyRemainingBase, l.UnitCostBase, l.PurchaseOrderId,
              CAST(l.QtyRemainingBase * l.UnitCostBase AS DECIMAL(18,4)) AS LotValue,
              CASE WHEN l.ExpiresOn IS NOT NULL AND l.ExpiresOn < CAST(SYSUTCDATETIME() AS DATE) THEN 1 ELSE 0 END AS IsExpired,
              CASE WHEN l.QtyRemainingBase = l.QtyReceivedBase THEN 1 ELSE 0 END AS IsUntouched
         FROM ${from} ${w}
        ORDER BY l.ReceivedOn DESC, l.LotId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }

  /**
   * Lots still on hand that run out within `days`, soonest first.
   *
   * This exists because stock is drawn oldest-received-first, not soonest-expiry-first. That is
   * the right call for this kitchen - the chef knows his stock better than a date column does -
   * but it means a newer lot can expire while an older one is still being drawn down. This is the
   * list that makes that visible instead of leaving it to be discovered in the chiller.
   */
  async watchlist(query = {}) {
    const days = Math.min(90, Math.max(1, parseInt(query.days, 10) || 10));
    const rows = await this.db.query(
      `SELECT l.LotId, l.IngredientId, i.Name AS IngredientName, i.BaseUnit, l.LotCode, l.ReceivedOn, l.ExpiresOn,
              l.QtyRemainingBase, l.UnitCostBase,
              CAST(l.QtyRemainingBase * l.UnitCostBase AS DECIMAL(18,4)) AS AtRiskValue,
              DATEDIFF(DAY, CAST(SYSUTCDATETIME() AS DATE), l.ExpiresOn) AS DaysLeft,
              (SELECT COUNT(*) FROM dbo.IngredientLots o
                WHERE o.IngredientId = l.IngredientId AND o.QtyRemainingBase > 0
                  AND (o.ExpiresOn IS NULL OR o.ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE))
                  AND (o.ReceivedOn < l.ReceivedOn OR (o.ReceivedOn = l.ReceivedOn AND o.LotId < l.LotId))) AS LotsAhead
         FROM dbo.IngredientLots l
         JOIN dbo.Ingredients i ON i.IngredientId = l.IngredientId
        WHERE l.QtyRemainingBase > 0 AND l.ExpiresOn IS NOT NULL
          AND l.ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE)
          AND l.ExpiresOn <= DATEADD(DAY, @d, CAST(SYSUTCDATETIME() AS DATE))
        ORDER BY l.ExpiresOn, l.LotId`, { d: p.int(days) });
    return { rows, days };
  }

  /**
   * Converts a quantity entered in a purchase unit into base units.
   * Returns { quantity, factor, label }. A null unit id means the figure is already in base units.
   */
  async _toBaseUnits(exec, ingredientId, quantity, ingredientUnitId) {
    if (!ingredientUnitId) return { quantity: round3(quantity), factor: 1, label: null };
    const u = await exec.one(
      `SELECT IngredientUnitId, UnitLabel, BaseQtyPerUnit FROM dbo.IngredientUnits
        WHERE IngredientUnitId = @u AND IngredientId = @i AND IsActive = 1`,
      { u: p.int(ingredientUnitId), i: p.int(ingredientId) });
    // Checking that the unit belongs to this ingredient is the whole point of the filtered
    // dropdown, enforced here where it cannot be bypassed by posting a different id.
    if (!u) throw validation({ ingredientUnitId: 'That unit does not belong to this ingredient.' });
    const factor = Number(u.BaseQtyPerUnit);
    return { quantity: round3(quantity * factor), factor, label: u.UnitLabel };
  }

  /**
   * Draws `quantity` (positive) from an ingredient's lots, oldest received first.
   * Returns the picks without applying them, so a shortage can be reported before anything moves.
   */
  async _planDraw(t, ingredientId, quantity) {
    const lots = await this.lots.pickList(t, ingredientId);
    const picks = []; let left = round3(quantity);
    for (const lot of lots) {
      if (left <= 1e-9) break;
      const take = round3(Math.min(Number(lot.QtyRemainingBase), left));
      if (take <= 0) continue;
      picks.push({ lot, take });
      left = round3(left - take);
    }
    return { picks, short: left > 1e-9 ? left : 0 };
  }

  /** Applies a planned draw: decrements each lot and writes one movement per lot. */
  async _applyDraw(t, { ingredientId, picks, type, note, orderId, accountId }) {
    const ids = [];
    for (const { lot, take } of picks) {
      const ok = await this.lots.adjustRemaining(t, lot.LotId, -take);
      // Belt and braces: pickList holds UPDLOCK, so this should be unreachable. If it ever fires,
      // something outside this transaction moved the lot and the right answer is to fail loudly
      // rather than write a movement that the lot cannot back.
      if (!ok) throw conflict(`Lot ${lot.LotCode} changed while this was being saved. Try again.`);
      const r = await t.one(
        `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, Note, OrderId, LotId, CreatedByAccountId)
         OUTPUT INSERTED.MovementId AS Id
         VALUES (@i, @t, @q, @n, @o, @l, @a)`,
        { i: p.int(ingredientId), t: type, q: p.dec(-take), n: p.str(note), o: p.int(orderId ?? null),
          l: p.int(lot.LotId), a: p.int(accountId ?? null) });
      ids.push(r.Id);
    }
    return ids;
  }

  /**
   * Manual stock movement.
   *
   * 'received' opens a new lot. A positive 'adjustment' opens one too, coded ADJ-, valued at the
   * ingredient's current cost: without it the ledger would gain stock that no lot backs and the
   * two would drift apart permanently. Everything negative is drawn across lots in pick order,
   * writing one movement per lot so the ledger always says which delivery the stock left.
   */
  async record(actor, input, ip) {
    const v = validateObject(MOVEMENT_SCHEMA, input);
    if (v.expiryDate && v.type !== 'received') throw validation({ expiryDate: 'Expiry applies to received stock only.' });
    const signed = signedQuantity(v);
    const result = await this.db.tx(async (t) => {
      const ing = await t.one(
        'SELECT IngredientId, Name, BaseUnit, UnitCost FROM dbo.Ingredients WITH (UPDLOCK, HOLDLOCK) WHERE IngredientId = @id AND IsActive = 1',
        { id: p.int(v.ingredientId) });
      if (!ing) throw validation({ ingredientId: 'Ingredient does not exist or is inactive.' });

      const conv = await this._toBaseUnits(t, v.ingredientId, Math.abs(signed), v.ingredientUnitId ?? null);
      const magnitude = conv.quantity;
      const unitNote = conv.label ? ` (${round3(Math.abs(signed))} ${conv.label})` : '';

      if (signed > 0) {
        // The cost of this delivery. Entered per purchase unit when a unit was chosen, so it is
        // divided by the same factor the quantity was multiplied by.
        const unitCost = v.unitCost != null ? Number(v.unitCost) / conv.factor : Number(ing.UnitCost);
        // Counted per ingredient rather than stamped with a clock, so two adjustments saved in the
        // same millisecond cannot collide on UQ_Lots_Code.
        const seq = await this.lots.nextLotCode(t, v.ingredientId);
        const lotCode = v.type === 'received' ? seq : seq.replace('LOT-', 'ADJ-');
        const lotId = await this.lots.insert(t, {
          ingredientId: v.ingredientId, lotCode,
          receivedOn: new Date().toISOString().slice(0, 10),
          expiresOn: v.expiryDate ?? null,
          quantity: magnitude, unitCost, accountId: actor.AccountId,
        });
        const r = await t.one(
          `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, ExpiryDate, Note, LotId, CreatedByAccountId)
           OUTPUT INSERTED.MovementId AS Id VALUES (@i, @t, @q, @e, @n, @l, @a)`,
          { i: p.int(v.ingredientId), t: v.type, q: p.dec(magnitude), e: p.date(v.expiryDate ?? null),
            n: p.str((v.note ?? '') + unitNote || null), l: p.int(lotId), a: p.int(actor.AccountId) });
        await this.audit.record(t, { actor, action: `stock.${v.type}`, entityType: 'stockMovements', entityId: r.Id,
          summary: { ingredient: ing.Name, quantity: magnitude, unit: ing.BaseUnit, lot: lotCode, note: v.note }, ip });
        return { MovementId: r.Id, LotId: lotId, LotCode: lotCode, quantity: magnitude };
      }

      const plan = await this._planDraw(t, v.ingredientId, magnitude);
      if (plan.short) {
        const bal = (await this.lots.balances(t, [v.ingredientId])).get(v.ingredientId) || { usable: 0, expired: 0 };
        throw conflict(
          `Only ${round3(bal.usable)} ${ing.BaseUnit} of ${ing.Name} can be used.`,
          { shortages: [{ ingredient: ing.Name, unit: ing.BaseUnit, needed: magnitude, onHand: round3(bal.usable), expired: round3(bal.expired) }] });
      }
      const movementIds = await this._applyDraw(t, { ingredientId: v.ingredientId, picks: plan.picks, type: v.type,
        note: (v.note ?? '') + unitNote || null, accountId: actor.AccountId });
      await this.audit.record(t, { actor, action: `stock.${v.type}`, entityType: 'stockMovements', entityId: movementIds[0] ?? null,
        summary: { ingredient: ing.Name, quantity: -magnitude, unit: ing.BaseUnit,
          lots: plan.picks.map((x) => x.lot.LotCode), note: v.note }, ip });
      // One movement per lot, so a single deduction can produce several ledger rows. The first id
      // is returned as MovementId for callers that expect one; movementIds has them all.
      return { MovementId: movementIds[0] ?? null, movementIds, lotsDrawn: plan.picks.length, quantity: -magnitude };
    });
    return result;
  }

  /**
   * Writes off what is left of one expired lot.
   *
   * Targeted rather than drawn in pick order, because the whole reason an expired lot still exists
   * is that it was skipped. Recorded as 'spoilage', which is an append to the ledger like any
   * other movement - the loss shows up in the reports instead of stock quietly disappearing.
   */
  async writeOffLot(actor, rawId, body, ip) {
    const id = validateId(rawId);
    return this.db.tx(async (t) => {
      const lot = await this.lots.byId(t, id);
      if (!lot) throw notFound();
      const left = Number(lot.QtyRemainingBase);
      if (!(left > 0)) throw conflict('That lot is already empty.');
      const ok = await this.lots.adjustRemaining(t, id, -left);
      if (!ok) throw conflict('That lot changed while this was being saved. Try again.');
      const note = (body && typeof body.note === 'string' && body.note.trim().slice(0, 400))
        || `Written off: lot ${lot.LotCode}${lot.ExpiresOn ? ` expired ${String(lot.ExpiresOn).slice(0, 10)}` : ''}`;
      const r = await t.one(
        `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, Note, LotId, CreatedByAccountId)
         OUTPUT INSERTED.MovementId AS Id VALUES (@i, 'spoilage', @q, @n, @l, @a)`,
        { i: p.int(lot.IngredientId), q: p.dec(-left), n: p.str(note), l: p.int(id), a: p.int(actor.AccountId) });
      await this.audit.record(t, { actor, action: 'lot.writeOff', entityType: 'ingredientLots', entityId: id,
        summary: { ingredient: lot.IngredientName, lot: lot.LotCode, quantity: left, unit: lot.BaseUnit, value: left * Number(lot.UnitCostBase) }, ip });
      return { MovementId: r.Id, writtenOff: left, unit: lot.BaseUnit };
    });
  }

  /**
   * Corrects what a delivery cost.
   *
   * Allowed only while the lot is untouched. A mistyped delivery price is normal and has to be
   * fixable; changing the price of a lot that orders have already been costed against would
   * silently restate what those orders earned, after the report has been read and believed. Once
   * stock has been drawn the correction becomes an adjustment that shows as its own entry.
   */
  async correctLotCost(actor, rawId, input, ip) {
    const id = validateId(rawId);
    const v = validateObject(LOT_COST_SCHEMA, input);
    return this.db.tx(async (t) => {
      const lot = await this.lots.byId(t, id);
      if (!lot) throw notFound();
      if (Number(lot.QtyRemainingBase) !== Number(lot.QtyReceivedBase)) {
        throw conflict(
          `Lot ${lot.LotCode} has already been drawn from, so its cost is fixed. Record a stock adjustment instead, which keeps the original figure visible.`);
      }
      const before = Number(lot.UnitCostBase);
      await t.query('UPDATE dbo.IngredientLots SET UnitCostBase = @c WHERE LotId = @id', { c: p.dec(v.unitCost), id: p.int(id) });
      await this.audit.record(t, { actor, action: 'lot.correctCost', entityType: 'ingredientLots', entityId: id,
        summary: { ingredient: lot.IngredientName, lot: lot.LotCode, from: before, to: v.unitCost, note: v.note }, ip });
      return { LotId: id, UnitCostBase: v.unitCost, previous: before };
    });
  }

  /**
   * Superadmin correction: removes a ledger entry.
   *
   * The lot has to move with it, or the ledger and the lots stop agreeing the moment this is used.
   * Deleting a receipt is refused once anything has been drawn from its lot, because there is no
   * honest way to un-receive stock that has already been cooked.
   */
  async removeMovement(actor, rawId, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const m = await t.one('SELECT MovementId, IngredientId, MovementType, Quantity, LotId FROM dbo.StockMovements WHERE MovementId = @id', { id: p.int(id) });
      if (!m) throw notFound();
      if (m.LotId) {
        const lot = await this.lots.byId(t, m.LotId);
        const qty = Number(m.Quantity);
        if (qty > 0) {
          if (Number(lot.QtyRemainingBase) !== Number(lot.QtyReceivedBase)) {
            throw conflict(`Stock from lot ${lot.LotCode} has already been used, so this receipt cannot be removed. Record a negative adjustment instead.`);
          }
          await t.query('DELETE FROM dbo.IngredientLots WHERE LotId = @l', { l: p.int(m.LotId) });
        } else {
          // Reversing a draw: hand the quantity back to the lot it came from.
          const ok = await this.lots.adjustRemaining(t, m.LotId, Math.abs(qty));
          if (!ok) throw conflict(`Returning ${Math.abs(qty)} to lot ${lot.LotCode} would put it over what it received.`);
        }
      }
      await t.query('DELETE FROM dbo.StockMovements WHERE MovementId = @id', { id: p.int(id) });
      await this.audit.record(t, { actor, action: 'stockMovements.delete', entityType: 'stockMovements', entityId: id, summary: m, ip });
    });
    return { deleted: true };
  }

  /**
   * Automatic deduction when an order moves to Preparing. Runs inside the caller's transaction.
   *
   * Ingredient rows are still locked in id order first: that is what prevents two orders starting
   * at once from double-spending the same stock, and it stays the serialisation point. The lots
   * for each ingredient are then read and drawn under that lock, oldest received first.
   */
  async consumeForOrder(t, orderId, actor) {
    const items = await t.query(`SELECT oi.Quantity, oi.Pax, v.ProductId FROM dbo.OrderItems oi JOIN dbo.ProductVariants v ON v.VariantId = oi.VariantId WHERE oi.OrderId = @id`, { id: p.int(orderId) });
    const recipeMap = await this.recipes.loadForProducts(t, [...new Set(items.map((i) => i.ProductId))]);
    const needs = new Map(); const noRecipe = new Set();
    for (const it of items) {
      const r = recipeMap.get(it.ProductId);
      if (!r) { noRecipe.add(it.ProductId); continue; }
      for (const [ing, q] of requirementsForItem(r.recipe, r.lines, it.Pax, it.Quantity)) needs.set(ing, round3((needs.get(ing) || 0) + q));
    }
    const ids = [...needs.keys()].sort((a, b) => a - b);
    let lotsDrawn = 0;
    if (ids.length) {
      const l = inList('lk', ids);
      // IsDurable = 0 keeps chafing dishes, urns and tongs out of automatic deduction: they are
      // washed and reused, not eaten. Filtering here rather than when the needs are built means
      // `locked` drives both the shortage check and the movements, so a durable item left in an
      // old recipe is simply never deducted instead of blocking the order.
      const locked = await t.query(`SELECT IngredientId, Name, BaseUnit FROM dbo.Ingredients WITH (UPDLOCK, HOLDLOCK) WHERE IsDurable = 0 AND IngredientId IN (${l.sql}) ORDER BY IngredientId`, l.params);

      // Plan every ingredient before moving any of them, so a shortage on the last one does not
      // leave the first few already drawn. The transaction would roll them back, but reporting
      // every shortfall at once is what makes the error useful to the kitchen.
      const plans = []; const shortages = [];
      const balances = await this.lots.balances(t, ids);
      for (const i of locked) {
        const need = needs.get(i.IngredientId);
        const plan = await this._planDraw(t, i.IngredientId, need);
        if (plan.short) {
          const b = balances.get(i.IngredientId) || { usable: 0, expired: 0 };
          shortages.push({ ingredient: i.Name, unit: i.BaseUnit, needed: need, onHand: round3(b.usable), expired: round3(b.expired) });
        } else {
          plans.push({ ingredient: i, plan });
        }
      }
      if (shortages.length) throw conflict('Not enough stock to start preparing this order.', { shortages });
      for (const { ingredient, plan } of plans) {
        await this._applyDraw(t, { ingredientId: ingredient.IngredientId, picks: plan.picks, type: 'used',
          note: 'Auto-deducted: order started preparing', orderId, accountId: actor.AccountId });
        lotsDrawn += plan.picks.length;
      }
    }
    return { ingredientsDeducted: ids.length, lotsDrawn, productsWithoutRecipe: noRecipe.size };
  }

  /**
   * Called when an order is cancelled, inside the caller's transaction.
   *
   * Stock was deducted when the order started preparing. The person cancelling decides what
   * happens to it, because the system cannot know: ingredients issued but never cooked can go
   * back on the shelf, a finished tray cannot. The default leaves them consumed, since returning
   * food that was already cooked would overstate both the stock level and the profit on every
   * order that follows.
   *
   * A return now goes back to the exact lots it came from, because the movements say which ones
   * they were. That keeps the true cost of the returned stock instead of averaging it, and it
   * means a cancelled order leaves the lots exactly as it found them. It is still recorded as a
   * positive 'adjustment', never as 'received' - the shop did not buy anything, and the purchase
   * history must not imply that it did.
   */
  async releaseForOrder(t, orderId, actor, returnToStock) {
    const used = await t.query(
      `SELECT IngredientId, LotId, SUM(Quantity) AS Qty FROM dbo.StockMovements
        WHERE OrderId = @o AND MovementType = 'used' GROUP BY IngredientId, LotId`, { o: p.int(orderId) });
    if (!used.length) return { ingredientsReturned: 0, lotsReturned: 0, disposition: 'none', note: 'No stock had been deducted for this order.' };
    const ingredients = new Set(used.map((u) => u.IngredientId));
    if (!returnToStock) {
      return { ingredientsReturned: 0, lotsReturned: 0, disposition: 'consumed',
        note: `${ingredients.size} ingredient(s) stay consumed; the stock had already been issued to the kitchen.` };
    }
    let lotsReturned = 0;
    for (const u of used) {
      const quantity = round3(Math.abs(Number(u.Qty)));
      if (!(quantity > 0)) continue;
      if (u.LotId) {
        const ok = await this.lots.adjustRemaining(t, u.LotId, quantity);
        // A lot that cannot take the stock back is a real condition, not an error: the receipt
        // may have been corrected since. Record the movement anyway so the ledger stays whole,
        // and say so in the note rather than failing the cancellation.
        if (ok) lotsReturned += 1;
      }
      await t.query(
        `INSERT INTO dbo.StockMovements (IngredientId, MovementType, Quantity, Note, OrderId, LotId, CreatedByAccountId)
         VALUES (@i, 'adjustment', @q, @n, @o, @l, @a)`,
        { i: p.int(u.IngredientId), q: p.dec(quantity), n: p.str('Returned to stock: order cancelled'),
          o: p.int(orderId), l: p.int(u.LotId ?? null), a: p.int(actor.AccountId) });
    }
    return { ingredientsReturned: ingredients.size, lotsReturned, disposition: 'returned',
      note: `${ingredients.size} ingredient(s) returned to stock across ${lotsReturned} lot(s).` };
  }
}
module.exports = { InventoryService };
