'use strict';
const crypto = require('node:crypto');
const { p } = require('../infra/params');

const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
const ABSOLUTE_HOURS = 12;
const IDLE_MINUTES = 120;

class SessionRepo {
  constructor(db) { this.db = db; }
  async create(account, ip, userAgent) {
    const token = crypto.randomBytes(32).toString('base64url');
    const csrf = crypto.randomBytes(24).toString('base64url');
    await this.db.query(
      `INSERT INTO dbo.Sessions (TokenHash, AccountId, TokenVersion, CsrfToken, ExpiresAt, Ip, UserAgent)
       VALUES (@h, @acc, @tv, @csrf, DATEADD(HOUR, ${ABSOLUTE_HOURS}, SYSUTCDATETIME()), @ip, @ua)`,
      { h: sha256(token), acc: account.AccountId, tv: account.TokenVersion, csrf, ip, ua: userAgent || '' });
    return { token, csrf, maxAgeSec: ABSOLUTE_HOURS * 3600 };
  }
  async resolve(token) {
    const h = sha256(token);
    const row = await this.db.one(
      `SELECT s.SessionId, s.CsrfToken, s.TokenVersion AS SessionTokenVersion, s.LastSeenAt,
              a.AccountId, a.LoginId, a.DisplayName, a.Role, a.IsActive, a.MustChangePassword, a.TokenVersion
         FROM dbo.Sessions s JOIN dbo.Accounts a ON a.AccountId = s.AccountId
        WHERE s.TokenHash = @h AND s.RevokedAt IS NULL AND s.ExpiresAt > SYSUTCDATETIME()
          AND s.LastSeenAt > DATEADD(MINUTE, -${IDLE_MINUTES}, SYSUTCDATETIME())`, { h });
    if (!row || !row.IsActive || row.SessionTokenVersion !== row.TokenVersion) return null;
    this.db.query(`UPDATE dbo.Sessions SET LastSeenAt = SYSUTCDATETIME() WHERE SessionId = @id AND LastSeenAt < DATEADD(MINUTE, -1, SYSUTCDATETIME())`, { id: p.int(row.SessionId) }).catch(() => {});
    const { SessionId, CsrfToken, SessionTokenVersion, LastSeenAt, ...account } = row;
    return { account, csrf: CsrfToken, sessionId: SessionId };
  }
  revoke(token) { return this.db.query(`UPDATE dbo.Sessions SET RevokedAt = SYSUTCDATETIME() WHERE TokenHash = @h AND RevokedAt IS NULL`, { h: sha256(token) }); }
  revokeAllForAccount(exec, accountId, exceptToken = null) {
    return (exec || this.db).query(
      `UPDATE dbo.Sessions SET RevokedAt = SYSUTCDATETIME() WHERE AccountId = @id AND RevokedAt IS NULL AND (@keep IS NULL OR TokenHash <> @keep)`,
      { id: p.int(accountId), keep: exceptToken ? sha256(exceptToken) : p.str(null) });
  }
}
module.exports = { SessionRepo, sha256 };
