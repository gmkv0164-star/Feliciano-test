'use strict';
/**
 * Rate limiting in a shared store: one allowance across every instance, counted on the database's
 * clock, and degrading to an in-process count rather than to nothing when the database is away.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { SqlRateLimiter } = require('../server/http/sqlRateLimiter');
const { RateLimiter } = require('../server/http/rateLimit');

/**
 * A fake database that implements the fixed-window behaviour the MERGE encodes, so the limiter's
 * own logic is exercised rather than a stub that always says yes.
 */
function fakeDb({ failing = false } = {}) {
  const state = new Map();
  const db = {
    queries: [], now: 1000000, deleted: 0,
    async one(sql, params) {
      db.queries.push(sql);
      if (failing) throw new Error('database is unreachable');
      const k = params.k.v; const win = params.win.v;
      if (/MERGE dbo\.RateLimits/.test(sql)) {
        const row = state.get(k);
        if (!row || row.windowStart <= db.now - win) state.set(k, { windowStart: db.now, hits: 1 });
        else row.hits += 1;
        return { Hits: state.get(k).hits };
      }
      if (/SELECT Hits FROM dbo\.RateLimits/.test(sql)) {
        const row = state.get(k);
        return row && row.windowStart > db.now - win ? { Hits: row.hits } : null;
      }
      return null;
    },
    async query(sql, params) {
      db.queries.push(sql);
      if (failing) throw new Error('database is unreachable');
      if (/DELETE FROM dbo\.RateLimits WHERE BucketKey/.test(sql)) { state.delete(params.k.v); return []; }
      if (/DELETE FROM dbo\.RateLimits WHERE ExpiresAt/.test(sql)) { db.deleted += 1; return []; }
      return [];
    },
    state,
  };
  return db;
}
const quiet = { error() {} };

test('an allowance is spent, then refused, and the window eventually rolls', async () => {
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 3, prefix: 'api:', logger: quiet });
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.take('1.2.3.4'), false);
  assert.equal(await rl.isBlocked('1.2.3.4'), true);
  // A different caller has their own bucket.
  assert.equal(await rl.take('5.6.7.8'), true);
  db.now += 1001;
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.isBlocked('1.2.3.4'), false);
});

test('two instances sharing one store share one allowance', async () => {
  // The whole point of the migration: this is what the in-memory limiter could not do.
  const db = fakeDb();
  const serverA = new SqlRateLimiter({ db, windowMs: 1000, max: 3, prefix: 'api:', logger: quiet });
  const serverB = new SqlRateLimiter({ db, windowMs: 1000, max: 3, prefix: 'api:', logger: quiet });
  assert.equal(await serverA.take('attacker'), true);
  assert.equal(await serverB.take('attacker'), true);
  assert.equal(await serverA.take('attacker'), true);
  // Four hits across two servers is still four hits.
  assert.equal(await serverB.take('attacker'), false);
});

test('two limiters never share a bucket, whatever the caller names its key', async () => {
  const db = fakeDb();
  const api = new SqlRateLimiter({ db, windowMs: 1000, max: 1, prefix: 'api:', logger: quiet });
  const logins = new SqlRateLimiter({ db, windowMs: 1000, max: 1, prefix: 'lf:', logger: quiet });
  assert.equal(await api.take('1.2.3.4'), true);
  // Spending the API allowance must not lock the same address out of signing in.
  assert.equal(await logins.take('1.2.3.4'), true);
  assert.equal(await api.take('1.2.3.4'), false);
});

test('counting continues past the limit, so hammering does not earn a way back in', async () => {
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 2, prefix: 'x:', logger: quiet });
  for (let i = 0; i < 10; i += 1) await rl.take('k');
  assert.equal(db.state.get('x:k').hits, 10);
  assert.equal(await rl.isBlocked('k'), true);
});

test('a successful sign-in clears the bucket', async () => {
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 2, prefix: 'lid:', logger: quiet });
  await rl.take('someone'); await rl.take('someone');
  assert.equal(await rl.isBlocked('someone'), true);
  await rl.reset('someone');
  assert.equal(await rl.isBlocked('someone'), false);
});

test('an unreachable database degrades to counting in memory, it does not stop limiting', async () => {
  // Fail open for availability, but never fail open into no protection at all. The shop must be
  // able to take an order while the limiter is degraded, and a brute-force attempt must still hit
  // a ceiling - just a per-process one, which is what the system had before this migration.
  const db = fakeDb({ failing: true });
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 2, prefix: 'lf:', logger: quiet });
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.take('1.2.3.4'), true);
  assert.equal(await rl.take('1.2.3.4'), false);
  assert.equal(await rl.isBlocked('1.2.3.4'), true);
  assert.equal(rl.degraded, true);
});

test('the outage is logged once, not once per request', async () => {
  const lines = [];
  const rl = new SqlRateLimiter({ db: fakeDb({ failing: true }), windowMs: 1000, max: 100, prefix: 'x:', logger: { error: (m) => lines.push(m) } });
  for (let i = 0; i < 25; i += 1) await rl.take('k');
  assert.equal(lines.length, 1);
  assert.match(lines[0], /fell back to in-process/);
});

test('recovery is noticed and the shared store is used again', async () => {
  const db = fakeDb();
  let broken = true;
  const realOne = db.one.bind(db);
  db.one = async (sql, params) => { if (broken) throw new Error('down'); return realOne(sql, params); };
  const lines = [];
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 5, prefix: 'x:', logger: { error: (m) => lines.push(m) } });
  await rl.take('k');
  assert.equal(rl.degraded, true);
  broken = false;
  await rl.take('k');
  assert.equal(rl.degraded, false);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /using the shared store again/);
});

test('expired buckets are swept, but not on every request', async () => {
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 1000, prefix: 'x:', logger: quiet });
  for (let i = 0; i < 20; i += 1) await rl.take(`k${i}`);
  await new Promise((r) => setTimeout(r, 5));
  // One sweep for the whole burst: it must not add a delete to every page load.
  assert.equal(db.deleted, 1);
});

test('a sweep that fails never reaches the caller', async () => {
  const db = fakeDb();
  db.query = async (sql) => { if (/ExpiresAt/.test(sql)) throw new Error('sweep failed'); return []; };
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 5, prefix: 'x:', logger: quiet });
  assert.equal(await rl.take('k'), true);
  await new Promise((r) => setTimeout(r, 5));
});

test('the key is namespaced and never grows past the column', async () => {
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 5, prefix: 'api:', logger: quiet });
  await rl.take('x'.repeat(400));
  const [key] = [...db.state.keys()];
  assert.ok(key.startsWith('api:'));
  assert.equal(key.length, 200, 'VARCHAR(200) would otherwise raise a truncation error');
});

test('the shared limiter is a drop-in for the in-memory one', async () => {
  // Every call site awaits. Awaiting the synchronous limiter's plain boolean behaves identically,
  // which is what lets the two be swapped by configuration.
  const mem = new RateLimiter({ windowMs: 1000, max: 1 });
  assert.equal(await mem.take('k'), true);
  assert.equal(await mem.take('k'), false);
  assert.equal(await mem.isBlocked('k'), true);
  for (const m of ['take', 'isBlocked', 'reset']) {
    assert.equal(typeof SqlRateLimiter.prototype[m], 'function', `${m} must exist on both`);
    assert.equal(typeof RateLimiter.prototype[m], 'function', `${m} must exist on both`);
  }
});

test('the counters are read from the database clock, never the application clock', async () => {
  // Two app servers with skewed clocks must still agree on which window a hit falls in, so the
  // SQL must not take a timestamp as a parameter.
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 5, prefix: 'x:', logger: quiet });
  await rl.take('k');
  await rl.isBlocked('k');
  const sql = db.queries.join('\n');
  assert.match(sql, /SYSUTCDATETIME\(\)/);
  assert.ok(!/@now\s*=\s*@/.test(sql), 'the window must not be anchored to a value sent by the app');
});

test('the MERGE has a single WHEN MATCHED action, as SQL Server requires', async () => {
  // SQL Server refuses a MERGE with two UPDATE actions (error 10714). The fake above simulates the
  // MERGE, so without this check a statement the real server rejects would still pass every test
  // while production quietly fell back to in-process counting.
  const db = fakeDb();
  const rl = new SqlRateLimiter({ db, windowMs: 1000, max: 5, prefix: 'x:', logger: quiet });
  await rl.take('k');
  const merge = db.queries.find((q) => /MERGE dbo\.RateLimits/.test(q));
  assert.ok(merge, 'take() must use the MERGE');
  assert.equal((merge.match(/WHEN MATCHED/g) || []).length, 1);
  assert.equal((merge.match(/THEN UPDATE/g) || []).length, 1);
});
