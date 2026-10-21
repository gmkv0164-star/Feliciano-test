'use strict';
/** In-memory sliding-window limiter. For multi-instance deployments swap for a shared store. */
class RateLimiter {
  constructor({ windowMs, max, now = Date.now }) { this.windowMs = windowMs; this.max = max; this.now = now; this.hits = new Map(); }
  _prune(key) {
    const cutoff = this.now() - this.windowMs;
    const arr = (this.hits.get(key) || []).filter((t) => t > cutoff);
    if (arr.length) this.hits.set(key, arr); else this.hits.delete(key);
    return arr;
  }
  /** Returns true when the action is allowed and records it. */
  take(key) {
    const arr = this._prune(key);
    if (arr.length >= this.max) return false;
    arr.push(this.now()); this.hits.set(key, arr);
    if (this.hits.size > 50000) this.hits.clear();
    return true;
  }
  isBlocked(key) { return this._prune(key).length >= this.max; }
  reset(key) { this.hits.delete(key); }
}
module.exports = { RateLimiter };
