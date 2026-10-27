'use strict';
/**
 * Rate limiting counted in the database, so every instance of the app shares one allowance.
 *
 * The in-memory RateLimiter it replaces counts in a Map inside one Node process. Run two servers
 * behind a load balancer and an attacker gets the full allowance against each; restart the
 * process and every count is forgotten. Neither is acceptable for brute-force protection.
 *
 * Three things are deliberate here:
 *
 *   The clock is the database's.  SYSUTCDATETIME() decides which window a hit falls in, never
 *   Date.now() on the app server, so two machines whose clocks differ still agree.
 *
 *   One statement per check.  The MERGE below opens the window, rolls it, or increments it in a
 *   single atomic operation under HOLDLOCK, so two simultaneous requests cannot both read a count
 *   of four and both write five. SQL Server allows only one UPDATE action per MERGE (error 10714),
 *   so rolling versus incrementing is decided by CASE inside a single WHEN MATCHED.
 *
 *   It fails open, to memory.  If the database is unreachable the limiter does not block the
 *   whole site, and it does not stop limiting either: it falls back to an in-process counter,
 *   which is what the system had before. Degraded, not absent, and never a reason the shop
 *   cannot take an order.
 *
 * The interface matches RateLimiter (take / isBlocked / reset) except that these return promises.
 * Every call site already sits in an async function, and `await` on the synchronous limiter's
 * plain boolean behaves identically, so the two are interchangeable.
 */
const { RateLimiter } = require('./rateLimit');
const { p } = require('../infra/params');

const SWEEP_EVERY_MS = 5 * 60000;

class SqlRateLimiter {
  /**
   * @param {object} o
   * @param {object} o.db        the mssql wrapper (query/one)
   * @param {number} o.windowMs  how long an allowance lasts
   * @param {number} o.max       hits permitted inside one window
   * @param {string} o.prefix    namespaces the key, so two limiters never share a bucket
   * @param {object} [o.logger]
   */
  constructor({ db, windowMs, max, prefix = '', logger = console }) {
    Object.assign(this, { db, windowMs, max, prefix, logger });
    // Same window and ceiling, so behaviour degrades in scope rather than in strictness.
    this.fallback = new RateLimiter({ windowMs, max });
    this.degraded = false;
    this.lastSweep = 0;
  }

  _key(key) { return `${this.prefix}${key}`.slice(0, 200); }

  /** Logged once per outage rather than once per request, so a dead database is not a log flood. */
  _degrade(e) {
    if (!this.degraded) {
      this.degraded = true;
      this.logger.error(`Rate limiter fell back to in-process counting: ${e.message}`);
    }
  }
  _recover() {
    if (this.degraded) { this.degraded = false; this.logger.error('Rate limiter is using the shared store again.'); }
  }

  /**
   * Records a hit and says whether it is allowed.
   *
   * Counting continues past the limit on purpose: a caller who keeps hammering stays blocked for
   * the rest of the window instead of being let back in by their own restraint.
   */
  async take(key) {
    const k = this._key(key);
    try {
      const r = await this.db.one(
        `DECLARE @now DATETIME2(3) = SYSUTCDATETIME();
         DECLARE @out TABLE (Hits INT);
         MERGE dbo.RateLimits WITH (HOLDLOCK) AS t
         USING (SELECT @k AS K) AS s ON t.BucketKey = s.K
         WHEN MATCHED THEN UPDATE SET
           Hits        = CASE WHEN t.WindowStart > DATEADD(MILLISECOND, -@win, @now) THEN t.Hits + 1 ELSE 1 END,
           WindowStart = CASE WHEN t.WindowStart > DATEADD(MILLISECOND, -@win, @now) THEN t.WindowStart ELSE @now END,
           ExpiresAt   = CASE WHEN t.WindowStart > DATEADD(MILLISECOND, -@win, @now) THEN t.ExpiresAt ELSE DATEADD(MILLISECOND, @win, @now) END
         WHEN NOT MATCHED
           THEN INSERT (BucketKey, WindowStart, Hits, ExpiresAt)
                VALUES (s.K, @now, 1, DATEADD(MILLISECOND, @win, @now))
         OUTPUT INSERTED.Hits INTO @out;
         SELECT Hits FROM @out;`,
        { k: p.str(k), win: p.int(this.windowMs) });
      this._recover();
      this._sweep();
      return Number(r.Hits) <= this.max;
    } catch (e) {
      this._degrade(e);
      return this.fallback.take(key);
    }
  }

  /** Reads the current count without recording a hit. */
  async isBlocked(key) {
    const k = this._key(key);
    try {
      const r = await this.db.one(
        `SELECT Hits FROM dbo.RateLimits
           WHERE BucketKey = @k
             AND WindowStart > DATEADD(MILLISECOND, -@win, SYSUTCDATETIME())`,
        { k: p.str(k), win: p.int(this.windowMs) });
      this._recover();
      return !!r && Number(r.Hits) >= this.max;
    } catch (e) {
      this._degrade(e);
      return this.fallback.isBlocked(key);
    }
  }

  /** Clears a bucket. Used after a successful sign-in, so one typo does not count against you. */
  async reset(key) {
    const k = this._key(key);
    try {
      await this.db.query('DELETE FROM dbo.RateLimits WHERE BucketKey = @k', { k: p.str(k) });
      this._recover();
    } catch (e) {
      this._degrade(e);
    }
    // Always clear the local copy too: if the shared store was unreachable during the failures,
    // the count that needs clearing is the one in memory.
    this.fallback.reset(key);
  }

  /**
   * Removes expired buckets, at most once every few minutes and never awaited.
   *
   * Without it the table grows by one row per distinct IP forever. With it on the request path it
   * would add a delete to someone's page load, so it is fired and forgotten; if it fails, the
   * next sweep tries again and nothing the caller is doing is affected.
   */
  _sweep() {
    const now = Date.now();
    if (now - this.lastSweep < SWEEP_EVERY_MS) return;
    this.lastSweep = now;
    Promise.resolve(this.db.query('DELETE FROM dbo.RateLimits WHERE ExpiresAt < SYSUTCDATETIME()', {}))
      .catch(() => { /* the next sweep will try again; this must never fail a request */ });
  }
}

module.exports = { SqlRateLimiter, SWEEP_EVERY_MS };
