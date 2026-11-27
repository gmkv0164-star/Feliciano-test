'use strict';
const { summaryJson } = require('../infra/sanitize');
const { likeContains, likePrefix } = require('../infra/sqlutil');

class AuditService {
  constructor(db) { this.db = db; }
  /** exec may be a transaction so the audit row commits atomically with the change. */
  async record(exec, { actor, action, entityType, entityId = null, summary = null, ip = null }) {
    await (exec || this.db).query(
      `INSERT INTO dbo.AuditLog (ActorAccountId, ActorRole, Action, EntityType, EntityId, Summary, Ip)
       VALUES (@actorId, @role, @action, @entityType, @entityId, @summary, @ip)`,
      { actorId: actor ? actor.AccountId : null, role: actor ? actor.Role : null, action, entityType, entityId: entityId === null ? null : String(entityId), summary: summary === null ? null : summaryJson(summary), ip },
    );
  }
  async list({ q, action, page = 1, pageSize = 25 }) {
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (action) { where.push("Action LIKE @action ESCAPE '\\'"); params.action = likePrefix(action); }
    if (q) { where.push("(Summary LIKE @q ESCAPE '\\' OR EntityType LIKE @q ESCAPE '\\' OR EntityId = @qExact)"); params.q = likeContains(q); params.qExact = q; }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM dbo.AuditLog ${w}`, params)).n;
    const rows = await this.db.query(
      `SELECT AuditId, ActorAccountId, ActorRole, Action, EntityType, EntityId, Summary, Ip, CreatedAt FROM dbo.AuditLog ${w}
       ORDER BY AuditId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }
}
module.exports = { AuditService };
