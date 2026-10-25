'use strict';
const sql = require('mssql');
const { AppError, conflict, validation } = require('../core/errors');
const { p } = require('./params');

let pool;
async function connect(config) {
  if (!pool) { pool = new sql.ConnectionPool(config); pool.on('error', (e) => console.error('SQL pool error:', e.message)); await pool.connect(); }
  return pool;
}
async function close() { if (pool) { await pool.close(); pool = undefined; } }

// Typed parameter helpers keep money, dates and ids from being inferred incorrectly.
const T = { int: sql.Int, big: sql.BigInt, str: (v) => sql.NVarChar(Math.max(1, Math.min(4000, String(v).length || 1))), text: sql.NVarChar(sql.MAX), dec: sql.Decimal(18, 4), bit: sql.Bit, date: sql.Date, dt: sql.DateTime2 };

function bind(request, params = {}) {
  for (const [name, raw] of Object.entries(params)) {
    if (raw && typeof raw === 'object' && raw.__t) {
      const val = raw.v === undefined ? null : raw.v;
      if (raw.__t === 'dt' || raw.__t === 'date') request.input(name, T[raw.__t], val === null ? null : new Date(val));
      else if (raw.__t === 'str') request.input(name, val === null ? sql.NVarChar(1) : T.str(val), val);
      else request.input(name, T[raw.__t], val);
    } else if (typeof raw === 'string') request.input(name, T.str(raw), raw);
    else if (typeof raw === 'boolean') request.input(name, sql.Bit, raw);
    else if (Number.isInteger(raw)) request.input(name, sql.Int, raw);
    else if (typeof raw === 'number') request.input(name, sql.Decimal(18, 4), raw);
    else request.input(name, sql.NVarChar(1), raw === undefined ? null : raw);
  }
}

function mapSqlError(err) {
  if (err instanceof AppError) return err;
  const n = err && (err.number || (err.originalError && err.originalError.info && err.originalError.info.number));
  let out;
  if (n === 2627 || n === 2601) out = conflict('That value already exists.');
  else if (n === 547) out = conflict('This record is in use or refers to something that does not exist.');
  else if (n === 51000) out = conflict(String(err.message).replace(/^.*?:\s*/, ''));
  else if (n === 8152 || n === 2628) out = validation({ _: 'A value is too long.' });
  else if (n === 1205) out = conflict('The system was busy. Please try again.');
  else { err.message = `Database error${n ? ` ${n}` : ''}: ${err.message}`; return err; }
  out.sqlNumber = n;
  return out;
}

class Executor {
  constructor(makeRequest) { this._make = makeRequest; }
  async query(text, params) {
    try { const req = this._make(); bind(req, params); const r = await req.query(text); return r.recordset || []; }
    catch (e) { throw mapSqlError(e); }
  }
  async one(text, params) { const rows = await this.query(text, params); return rows[0] || null; }
}

const db = new Executor(() => pool.request());
/** Runs fn(trx) in a transaction. trx has the same query()/one() API. */
db.tx = async function tx(fn, isolation = sql.ISOLATION_LEVEL.READ_COMMITTED) {
  const t = new sql.Transaction(pool);
  await t.begin(isolation);
  try {
    const out = await fn(new Executor(() => new sql.Request(t)));
    await t.commit();
    return out;
  } catch (e) {
    try { await t.rollback(); } catch { /* already rolled back by the server */ }
    throw mapSqlError(e);
  }
};
db.ISOLATION = sql.ISOLATION_LEVEL;
module.exports = { db, connect, close, p, mapSqlError, sql };
