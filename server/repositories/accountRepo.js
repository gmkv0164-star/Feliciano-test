'use strict';
const { p } = require('../infra/params');
const { likeContains } = require('../infra/sqlutil');

// PasswordHash and every other secret is deliberately absent from this list.
const SAFE_COLUMNS = ['AccountId', 'LoginId', 'IdentifierKind', 'ContactEmail', 'DisplayName', 'Role', 'MustChangePassword', 'IsActive', 'CreatedAt'];
const SAFE = SAFE_COLUMNS.map((c) => `a.${c}`).join(', ');

class AccountRepo {
  constructor(db) { this.db = db; }
  findForLogin(loginId) {
    return this.db.one(`SELECT AccountId, LoginId, DisplayName, Role, PasswordHash, IsActive, MustChangePassword, TokenVersion, FailedLogins, LockedUntil,
                               CASE WHEN LockedUntil IS NOT NULL AND LockedUntil > SYSUTCDATETIME() THEN 1 ELSE 0 END AS IsLocked
                          FROM dbo.Accounts WHERE LoginId = @loginId`, { loginId });
  }
  findAuthById(exec, id) { return (exec || this.db).one(`SELECT AccountId, LoginId, PasswordHash, TokenVersion, Role FROM dbo.Accounts WHERE AccountId = @id`, { id: p.int(id) }); }
  findById(exec, id, lock = false) {
    return (exec || this.db).one(`SELECT ${SAFE}, a.TokenVersion FROM dbo.Accounts a ${lock ? 'WITH (UPDLOCK, HOLDLOCK)' : ''} WHERE a.AccountId = @id`, { id: p.int(id) });
  }
  async list({ q, role, page = 1, pageSize = 25 }) {
    const where = []; const params = { off: (page - 1) * pageSize, lim: pageSize };
    if (role) { where.push('a.Role = @role'); params.role = role; }
    if (q) { where.push("(a.LoginId LIKE @q ESCAPE '\\' OR a.DisplayName LIKE @q ESCAPE '\\')"); params.q = likeContains(q); }
    const w = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = (await this.db.one(`SELECT COUNT(*) AS n FROM dbo.Accounts a ${w}`, params)).n;
    const rows = await this.db.query(`SELECT ${SAFE} FROM dbo.Accounts a ${w} ORDER BY a.AccountId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`, params);
    return { rows, total, page, pageSize };
  }
  insert(exec, a) {
    return exec.one(
      `INSERT INTO dbo.Accounts (LoginId, IdentifierKind, ContactEmail, DisplayName, Role, PasswordHash, MustChangePassword, CreatedByAccountId)
       OUTPUT INSERTED.AccountId, INSERTED.LoginId, INSERTED.IdentifierKind, INSERTED.DisplayName, INSERTED.Role, INSERTED.MustChangePassword, INSERTED.IsActive, INSERTED.CreatedAt
       VALUES (@loginId, @kind, @contactEmail, @displayName, @role, @hash, @must, @createdBy)`,
      { loginId: a.loginId, kind: a.kind, contactEmail: p.str(a.contactEmail || null), displayName: a.displayName, role: a.role, hash: a.passwordHash, must: p.bit(!!a.mustChangePassword), createdBy: p.int(a.createdBy || null) });
  }
  countOtherActiveSuperadmins(exec, excludeId) {
    return exec.one(`SELECT COUNT(*) AS n FROM dbo.Accounts WITH (UPDLOCK, HOLDLOCK) WHERE Role = 'superadmin' AND IsActive = 1 AND AccountId <> @id`, { id: p.int(excludeId) }).then((r) => r.n);
  }
  countSuperadmins() { return this.db.one(`SELECT COUNT(*) AS n FROM dbo.Accounts WHERE Role = 'superadmin'`).then((r) => r.n); }
  setRole(exec, id, role) { return exec.query(`UPDATE dbo.Accounts SET Role = @role, TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME() WHERE AccountId = @id`, { id: p.int(id), role }); }
  setActive(exec, id, active) { return exec.query(`UPDATE dbo.Accounts SET IsActive = @a, TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME() WHERE AccountId = @id`, { id: p.int(id), a: p.bit(active) }); }
  setPassword(exec, id, hash, mustChange) { return exec.query(`UPDATE dbo.Accounts SET PasswordHash = @h, MustChangePassword = @m, FailedLogins = 0, LockedUntil = NULL, TokenVersion = TokenVersion + 1, UpdatedAt = SYSUTCDATETIME() WHERE AccountId = @id`, { id: p.int(id), h: hash, m: p.bit(mustChange) }); }
  updateProfile(exec, id, { displayName, contactEmail }) {
    return exec.query(`UPDATE dbo.Accounts SET DisplayName = COALESCE(@dn, DisplayName), ContactEmail = CASE WHEN @hasCe = 1 THEN @ce ELSE ContactEmail END, UpdatedAt = SYSUTCDATETIME() WHERE AccountId = @id`,
      { id: p.int(id), dn: p.str(displayName ?? null), hasCe: p.bit(contactEmail !== undefined), ce: p.str(contactEmail ?? null) });
  }
  remove(exec, id) { return exec.query(`DELETE FROM dbo.Accounts WHERE AccountId = @id`, { id: p.int(id) }); }
  /**
   * Five failures lock the account for 15 minutes. Once that lock has expired the count starts again
   * at 1, so one typo after the lock does not lock the owner out for another 15 minutes.
   * (Both CASEs read the row's values from before this UPDATE.)
   */
  recordFailure(id) {
    return this.db.query(
      `UPDATE dbo.Accounts SET
         FailedLogins = CASE WHEN LockedUntil IS NOT NULL AND LockedUntil <= SYSUTCDATETIME() THEN 1 ELSE FailedLogins + 1 END,
         LockedUntil  = CASE WHEN LockedUntil IS NOT NULL AND LockedUntil <= SYSUTCDATETIME() THEN NULL
                             WHEN FailedLogins + 1 >= 5 THEN DATEADD(MINUTE, 15, SYSUTCDATETIME())
                             ELSE LockedUntil END
       WHERE AccountId = @id`, { id: p.int(id) });
  }
  recordSuccess(id) { return this.db.query(`UPDATE dbo.Accounts SET FailedLogins = 0, LockedUntil = NULL WHERE AccountId = @id`, { id: p.int(id) }); }
}
module.exports = { AccountRepo, SAFE_COLUMNS };
