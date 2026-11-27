'use strict';
const OVERFLOW_KEY = '__overflow__';
/**
 * In-memory sliding-window limiter. Production counts in dbo.RateLimits (see sqlRateLimit.js);
 * this one is the fallback while the database is unreachable, and what the tests use.
 *
 * Memory is bounded by maxKeys. When the table is full, expired keys are swept out; if it is
 * still full, new keys share one overflow bucket. Existing counts are never thrown away, so
 * flooding the table with fresh keys cannot reset the count of the key being attacked.
 */
class RateLimiter {
  constructor({ windowMs, max, now = Date.now, maxKeys = 50000 }) {
    this.windowMs = windowMs; this.max = max; this.now = now; this.maxKeys = maxKeys;
    this.hits = new Map(); this.lastSweep = -Infinity;
  }
  _prune(key) {
    const cutoff = this.now() - this.windowMs;
    const arr = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length) this.hits.set(key, arr); else this.hits.delete(key);
    return arr;
  }
  /** Drops keys whose hits have all expired. At most once a second, so a flood cannot make every request O(n). */
  _sweep() {
    const t = this.now();
    if (t - this.lastSweep < 1000) return;
    this.lastSweep = t;
    for (const key of [...this.hits.keys()]) this._prune(key);
  }
  /** The bucket a key counts against: its own, unless the table is full and it is new. */
  _bucket(key) {
    if (this.hits.has(key) || this.hits.size < this.maxKeys) return key;
    this._sweep();
    return this.hits.size < this.maxKeys ? key : OVERFLOW_KEY;
  }
  /** Returns true when the action is allowed and records it. */
  take(key) {
    const bucket = this._bucket(key);
    const arr = this._prune(bucket);
    if (arr.length >= this.max) return false;
    arr.push(this.now()); this.hits.set(bucket, arr);
    return true;
  }
  isBlocked(key) { return this._prune(this._bucket(key)).length >= this.max; }
  reset(key) { this.hits.delete(key); }
}
module.exports = { RateLimiter, OVERFLOW_KEY };
