'use strict';
const { validateObject, validateId } = require('../core/validate');
const { notFound, badRequest } = require('../core/errors');
const { p } = require('../infra/params');
const { paging, likeContains } = require('../infra/sqlutil');

const typedParam = (type, raw) => {
  if (type === 'int') { const n = Number(raw); if (!Number.isInteger(n)) throw badRequest('Invalid filter value.'); return n; }
  if (type === 'bool') { if (raw !== 'true' && raw !== 'false') throw badRequest('Invalid filter value.'); return raw === 'true'; }
  return String(raw).slice(0, 80);
};

class ResourceService {
  constructor({ db, audit }) { this.db = db; this.audit = audit; }

  async list(def, query) {
    const { page, pageSize } = paging(query);
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (query.q && def.search && def.search.length) { where.push(`(${def.search.map((c) => `${c} LIKE @q ESCAPE '\\'`).join(' OR ')})`); params.q = likeContains(String(query.q).slice(0, 80)); }
    for (const [name, f] of Object.entries(def.filters || {})) {
      if (query[name] === undefined || query[name] === '') continue;
      where.push(`${f.col} = @f_${name}`); params[`f_${name}`] = typedParam(f.type, query[name]);
    }
    const sortCol = def.sorts && typeof query.sort === 'string' && Object.hasOwn(def.sorts, query.sort) ? def.sorts[query.sort] : undefined;
    const dir = query.dir === 'desc' ? 'DESC' : 'ASC';
    const orderBy = sortCol ? `${sortCol} ${dir}, ${def.pkCol}` : `${def.defaultSort}, ${def.pkCol}`;
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM ${def.from} ${w}`, params)).n;
    const rows = await this.db.query(`SELECT ${def.select} FROM ${def.from} ${w} ORDER BY ${orderBy} OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }

  async get(def, rawId, exec = this.db) {
    const id = validateId(rawId);
    const row = await exec.one(`SELECT ${def.select} FROM ${def.from} WHERE ${def.pkCol} = @id`, { id: p.int(id) });
    if (!row) throw notFound();
    if (def.children) for (const [k, sqlText] of Object.entries(def.children)) row[k] = await exec.query(sqlText, { id: p.int(id) });
    return row;
  }

  async create(def, input, actor, ip) {
    const values = validateObject(def.fields, input);
    if (def.createdBy) values.CreatedByAccountId = actor.AccountId;
    const cols = Object.keys(values);
    const id = await this.db.tx(async (t) => {
      const r = await t.one(`INSERT INTO ${def.table} (${cols.join(', ')}) OUTPUT INSERTED.${def.pk} AS Id VALUES (${cols.map((c) => `@${c}`).join(', ')})`, this._params(def, values));
      await this.audit.record(t, { actor, action: `${def.key}.create`, entityType: def.key, entityId: r.Id, summary: values, ip });
      return r.Id;
    });
    return this.get(def, id);
  }

  async update(def, rawId, input, actor, ip) {
    const id = validateId(rawId);
    const values = validateObject(def.fields, input, { partial: true });
    const cols = Object.keys(values);
    await this.db.tx(async (t) => {
      const before = await t.one(`SELECT ${def.select} FROM ${def.from} WHERE ${def.pkCol} = @id`, { id: p.int(id) });
      if (!before) throw notFound();
      await t.query(`UPDATE ${def.table} SET ${cols.map((c) => `${c} = @${c}`).join(', ')} WHERE ${def.pk} = @id`, { ...this._params(def, values), id: p.int(id) });
      const changes = {}; for (const c of cols) changes[c] = { from: before[c], to: values[c] };
      await this.audit.record(t, { actor, action: `${def.key}.update`, entityType: def.key, entityId: id, summary: changes, ip });
    });
    return this.get(def, id);
  }

  async remove(def, rawId, actor, ip) {
    const id = validateId(rawId);
    await this.db.tx(async (t) => {
      const before = await t.one(`SELECT ${def.select} FROM ${def.from} WHERE ${def.pkCol} = @id`, { id: p.int(id) });
      if (!before) throw notFound();
      await t.query(`DELETE FROM ${def.table} WHERE ${def.pk} = @id`, { id: p.int(id) });
      await this.audit.record(t, { actor, action: `${def.key}.delete`, entityType: def.key, entityId: id, summary: before, ip });
    });
    return { deleted: true };
  }

  _params(def, values) {
    const out = {};
    for (const [k, v] of Object.entries(values)) {
      const t = def.fields[k] && def.fields[k].type;
      if (k === 'CreatedByAccountId') out[k] = p.int(v);
      else if (t === 'decimal') out[k] = p.dec(v);
      else if (t === 'int') out[k] = p.int(v);
      else if (t === 'bool') out[k] = p.bit(v);
      else if (t === 'date') out[k] = p.date(v);
      else if (t === 'datetime') out[k] = p.dt(v);
      else out[k] = v === null ? p.str(null) : v;
    }
    return out;
  }
}
module.exports = { ResourceService };
