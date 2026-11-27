'use strict';
/**
 * Stock lots: every receipt of an ingredient keeps its own quantity, expiry and the price actually
 * paid for it. The ledger in dbo.StockMovements still says how much moved; these rows say which
 * delivery it moved out of and what that delivery cost.
 *
 * Two rules are enforced here rather than left to callers:
 *   * Stock is drawn oldest-RECEIVED-first (ORDER BY ReceivedOn, LotId). IX_Lots_Pick is built in
 *     exactly that order, so the index drives the plan.
 *   * An expired lot is never drawn. It still exists and still has value, but it leaves only by a
 *     deliberate write-off, so spoiled stock is a decision someone makes and not something the
 *     system quietly serves.
 */
const { inList } = require('../infra/sqlutil');
const { p } = require('../infra/params');

class LotRepo {
  constructor(db) { this.db = db; }

  /**
   * Map ingredientId -> { usable, expired }.
   * `usable` is what an order may actually consume; `expired` is stock that is on hand but
   * unavailable. The two are separate numbers on purpose: once expiry blocks consumption,
   * "how much is in the building" and "how much can I cook with" stop being the same question,
   * and a screen that shows only the first lets the kitchen plan against stock it cannot touch.
   */
  async balances(exec, ids = null) {
    const ex = exec || this.db;
    // Built the same way as RecipeRepo.loadForProducts: an optional, parameterised IN list.
    // `filter` and `l.sql` are the reviewed interpolations in tests/data-integrity.test.js.
    let filter = ''; let params = {};
    if (ids) {
      if (!ids.length) return new Map();
      const l = inList('lb', ids);
      filter = `AND l.IngredientId IN (${l.sql})`;
      params = l.params;
    }
    const rows = await ex.query(
      `SELECT l.IngredientId,
              SUM(CASE WHEN l.ExpiresOn IS NULL OR l.ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE)
                       THEN l.QtyRemainingBase ELSE 0 END) AS Usable,
              SUM(CASE WHEN l.ExpiresOn IS NOT NULL AND l.ExpiresOn < CAST(SYSUTCDATETIME() AS DATE)
                       THEN l.QtyRemainingBase ELSE 0 END) AS Expired
         FROM dbo.IngredientLots l
        WHERE l.QtyRemainingBase > 0 ${filter}
        GROUP BY l.IngredientId`, params);
    return new Map(rows.map((r) => [r.IngredientId, { usable: Number(r.Usable), expired: Number(r.Expired) }]));
  }

  /**
   * Every lot that still holds stock, in pick order (oldest received first), with its expiry.
   * Read-only and unlocked: it feeds the production look-ahead, which only predicts. The real
   * draw still happens in pickList, under UPDLOCK, when an order moves to Preparing.
   */
  async openLots(exec) {
    return (exec || this.db).query(
      `SELECT l.IngredientId, l.QtyRemainingBase, l.ExpiresOn, l.ReceivedOn
         FROM dbo.IngredientLots l
        WHERE l.QtyRemainingBase > 0
        ORDER BY l.IngredientId, l.ReceivedOn, l.LotId`);
  }

  /** Convenience: ingredientId -> usable quantity only. */
  async usable(exec, ids = null) {
    const m = await this.balances(exec, ids);
    return new Map([...m].map(([k, v]) => [k, v.usable]));
  }

  /**
   * Lots for one ingredient in pick order, locked for the rest of the transaction.
   * UPDLOCK/HOLDLOCK stops two orders starting at once from both reading the same remainder and
   * each believing there is enough — the same double-spend guard the ingredient rows already use.
   */
  async pickList(exec, ingredientId) {
    return exec.query(
      `SELECT l.LotId, l.LotCode, l.QtyRemainingBase, l.UnitCostBase, l.ExpiresOn, l.ReceivedOn
         FROM dbo.IngredientLots l WITH (UPDLOCK, HOLDLOCK)
        WHERE l.IngredientId = @i
          AND l.QtyRemainingBase > 0
          AND (l.ExpiresOn IS NULL OR l.ExpiresOn >= CAST(SYSUTCDATETIME() AS DATE))
        ORDER BY l.ReceivedOn, l.LotId`,
      { i: p.int(ingredientId) });
  }

  async byId(exec, lotId) {
    return (exec || this.db).one(
      `SELECT l.LotId, l.IngredientId, l.LotCode, l.ReceivedOn, l.ExpiresOn, l.QtyReceivedBase,
              l.QtyRemainingBase, l.UnitCostBase, l.PurchaseOrderId, i.Name AS IngredientName, i.BaseUnit
         FROM dbo.IngredientLots l WITH (UPDLOCK, HOLDLOCK)
         JOIN dbo.Ingredients i ON i.IngredientId = l.IngredientId
        WHERE l.LotId = @id`, { id: p.int(lotId) });
  }

  /** Creates a lot and returns its id. Quantity and cost are already in base units. */
  async insert(exec, { ingredientId, lotCode, receivedOn, expiresOn, quantity, unitCost, purchaseOrderId, accountId }) {
    const r = await exec.one(
      `INSERT INTO dbo.IngredientLots
         (IngredientId, LotCode, ReceivedOn, ExpiresOn, QtyReceivedBase, QtyRemainingBase,
          UnitCostBase, PurchaseOrderId, CreatedByAccountId)
       OUTPUT INSERTED.LotId AS Id
       VALUES (@i, @c, @r, @e, @q, @q, @u, @po, @a)`,
      {
        i: p.int(ingredientId), c: p.str(lotCode), r: p.date(receivedOn), e: p.date(expiresOn ?? null),
        q: p.dec(quantity), u: p.dec(unitCost), po: p.int(purchaseOrderId ?? null), a: p.int(accountId ?? null),
      });
    return r.Id;
  }

  /**
   * Moves a lot's remainder by `delta` (negative draws, positive returns).
   * The WHERE clause repeats the constraint rather than trusting the caller's arithmetic: if a
   * concurrent transaction has changed the remainder, zero rows update and the caller is told,
   * instead of a lot silently going negative or over-returning.
   */
  async adjustRemaining(exec, lotId, delta) {
    // OUTPUT rather than a row count: it works the same on every driver, and an empty result is
    // an unambiguous "the guard in the WHERE clause refused this".
    const rows = await exec.query(
      `UPDATE dbo.IngredientLots
          SET QtyRemainingBase = QtyRemainingBase + @d
        OUTPUT INSERTED.LotId AS Id
        WHERE LotId = @id
          AND QtyRemainingBase + @d >= 0
          AND QtyRemainingBase + @d <= QtyReceivedBase`,
      { id: p.int(lotId), d: p.dec(delta) });
    return rows.length === 1;
  }

  /** Next lot code for an ingredient: LOT-000123-4. Unique per ingredient by constraint. */
  async nextLotCode(exec, ingredientId) {
    const r = await exec.one(
      `SELECT COUNT(*) AS n FROM dbo.IngredientLots WHERE IngredientId = @i`, { i: p.int(ingredientId) });
    return `LOT-${String(ingredientId).padStart(6, '0')}-${Number(r.n) + 1}`;
  }
}

module.exports = { LotRepo };
