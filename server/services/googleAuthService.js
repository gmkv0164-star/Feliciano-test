'use strict';
/**
 * Sign in with Google, on top of your existing accounts and sessions.
 *
 * Google proves "this person controls Google account <sub>". YOUR database still decides who they
 * are here and what they may do: Accounts.Role stays the only source of permissions, and a Google
 * sign-in ends with the same dbo.Sessions row and SameSite=Strict cookie as a password sign-in.
 *
 * Account-linking rules (the part that prevents account takeover):
 *  1. Accounts are matched by Google `sub` in dbo.AccountIdentities. NEVER by email.
 *     Your ContactEmail column is unverified by design, so anyone could have typed someone else's
 *     Gmail address into it. Matching on it would hand that account to whoever owns the Gmail.
 *  2. An unknown Google account gets a NEW customer account, after the person adds a phone number
 *     (Customers.Phone is required). Role is hard-coded to 'customer'.
 *  3. Linking Google to an existing account happens only while signed in to that account with its
 *     password (mode=link), so the person proves they own both.
 *  4. Only roles in `loginRoles` may use Google at all. Default: customers only. A stolen Google
 *     account then can't become a stolen superadmin account.
 */
const crypto = require('node:crypto');
const { validateObject, PHONE } = require('../core/validate');
const { conflict, forbidden, notFound, tooMany } = require('../core/errors');
const { RateLimiter } = require('../http/rateLimit');
const { OidcError } = require('../integrations/googleOidc');
const { p } = require('../infra/params');

// Change these to your real front-end routes.
const PAGES = Object.freeze({ signup: '/#/google-signup', login: '/#/login', linked: '/#/account?google=linked' });
const homeFor = (role) => (role === 'customer' ? '/' : `/${role}/`);

const SIGNUP_SCHEMA = {
  name: { type: 'string', required: true, min: 2, max: 80 },
  phone: { type: 'string', required: true, pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
  address: { type: 'string', max: 300 },
};
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
/** Google's display name is user-controlled text: strip control chars, collapse spaces, cap length. */
const cleanName = (s) => String(s || '').replace(/[\u0000-\u001F\u007F<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, 80);
const COOKIE_TOKEN = /^[A-Za-z0-9_-]{43}$/; // 32 random bytes, base64url

class GoogleAuthService {
  /**
   * @param {object} d
   *  db, accounts (AccountRepo), customers (CustomerRepo), sessions, audit, hasher, accountService,
   *  authService (for publicAccount), oidc (createGoogleOidc(...)), secureCookies,
   *  loginRoles = ['customer'], limiters?
   */
  constructor(d) {
    Object.assign(this, d);
    // The routes are registered only when this is exactly true (see routes/index.js), and the
    // container builds this service only when GOOGLE_CLIENT_ID is set. Off by default.
    this.enabled = true;
    this.loginRoles = new Set(d.loginRoles || ['customer']);
    this.cookieName = d.secureCookies ? '__Host-fts_oauth' : 'fts_oauth';
    this.signups = (d.limiters && d.limiters.signups) || new RateLimiter({ windowMs: 3600000, max: 10 });
    this.starts = (d.limiters && d.limiters.starts) || new RateLimiter({ windowMs: 60000, max: 20 });
  }

  /** Step 1. Returns Google's URL and the cookie value that binds this attempt to this browser. */
  async start({ purpose, actor, ip }) {
    if (!(await this.starts.take(`gstart:${ip}`))) throw tooMany();
    if (purpose === 'link') {
      if (!actor) throw forbidden('Sign in with your password first, then link Google from your profile.');
      if (!this.loginRoles.has(actor.Role)) throw forbidden('Google sign-in is not available for this account type.');
    }
    const cookieToken = this.oidc.randomToken(32);
    const state = this.oidc.randomToken(24);
    const nonce = this.oidc.randomToken(24);
    const codeVerifier = this.oidc.randomToken(48);
    await this.db.query(`DELETE TOP (200) FROM dbo.OAuthAttempts WHERE ExpiresAt < SYSUTCDATETIME()`, {});
    await this.db.query(
      `INSERT INTO dbo.OAuthAttempts (CookieHash, Provider, Purpose, State, Nonce, CodeVerifier, LinkAccountId, Ip, ExpiresAt)
       VALUES (@h, 'google', @purpose, @state, @nonce, @cv, @link, @ip, DATEADD(MINUTE, 10, SYSUTCDATETIME()))`,
      { h: sha256(cookieToken), purpose, state, nonce, cv: codeVerifier, link: p.int(purpose === 'link' ? actor.AccountId : null), ip: p.str(ip) },
    );
    return { url: this.oidc.buildAuthUrl({ state, nonce, codeVerifier }), cookieToken };
  }

  /**
   * Step 2. Google sent the browser back. Returns where to send the person next:
   *   { result: 'session', session, account, next }  signed in
   *   { result: 'signup', next }                      new person: ask for a phone number
   *   { result: 'linked', next }                      Google linked to the signed-in account
   * Throws OidcError for every failure; the route turns that into a redirect to the login page.
   */
  async callback({ cookieToken, query, ip, userAgent }) {
    if (typeof query.error === 'string') throw new OidcError(query.error === 'access_denied' ? 'cancelled' : 'provider error');
    if (!COOKIE_TOKEN.test(String(cookieToken || ''))) throw new OidcError('no sign-in in progress in this browser');
    const code = typeof query.code === 'string' && query.code.length <= 512 ? query.code : null;
    const state = typeof query.state === 'string' && query.state.length <= 64 ? query.state : null;
    if (!code || !state) throw new OidcError('missing code or state');

    // Single use: the UPDATE flips Stage, so a replayed callback finds nothing to claim.
    const attempt = await this.db.one(
      `UPDATE dbo.OAuthAttempts SET Stage = 'Done'
       OUTPUT deleted.AttemptId, deleted.Purpose, deleted.State, deleted.Nonce, deleted.CodeVerifier, deleted.LinkAccountId
       WHERE CookieHash = @h AND Stage = 'Started' AND ExpiresAt > SYSUTCDATETIME()`,
      { h: sha256(cookieToken) },
    );
    if (!attempt) throw new OidcError('sign-in expired or already used');
    // state proves this callback answers the request THIS browser started (stops login CSRF).
    if (!timingSafeEq(attempt.State, state)) throw new OidcError('state mismatch');

    const idToken = await this.oidc.exchangeCode({ code, codeVerifier: attempt.CodeVerifier });
    const who = await this.oidc.verifyIdToken(idToken, { nonce: attempt.Nonce });

    if (attempt.Purpose === 'link') return this.link(attempt.LinkAccountId, who, ip);

    const existing = await this.db.one(`SELECT AccountId FROM dbo.AccountIdentities WHERE Provider = 'google' AND Subject = @sub`, { sub: who.sub });
    if (existing) return this.signIn(existing.AccountId, who, ip, userAgent);

    await this.db.query(
      `UPDATE dbo.OAuthAttempts SET Stage = 'Signup', Subject = @sub, Email = @em, GivenName = @gn, ExpiresAt = DATEADD(MINUTE, 15, SYSUTCDATETIME())
       WHERE AttemptId = @id`,
      { id: attempt.AttemptId, sub: who.sub, em: who.email, gn: p.str(cleanName(who.name) || null) },
    );
    return { result: 'signup', next: PAGES.signup };
  }

  async signIn(accountId, who, ip, userAgent) {
    const row = await this.accounts.findById(null, accountId);
    const full = row && (await this.accounts.findForLogin(row.LoginId));
    if (!full || !full.IsActive || full.IsLocked) {
      await this.audit.record(null, { actor: full ? { AccountId: full.AccountId, Role: full.Role } : null, action: 'auth.login_failed', entityType: 'Account', entityId: accountId, summary: { method: 'google', reason: !full ? 'missing' : !full.IsActive ? 'disabled' : 'locked' }, ip });
      throw new OidcError('account disabled or locked');
    }
    // Role can change after linking (a customer promoted to staff). Re-check every time.
    if (!this.loginRoles.has(full.Role)) throw new OidcError('Google sign-in is not allowed for this role');
    await this.db.query(`UPDATE dbo.AccountIdentities SET LastLoginAt = SYSUTCDATETIME(), Email = @em WHERE Provider = 'google' AND Subject = @sub`, { sub: who.sub, em: who.email });
    await this.accounts.recordSuccess(full.AccountId);
    const session = await this.sessions.create(full, ip, userAgent);
    await this.audit.record(null, { actor: { AccountId: full.AccountId, Role: full.Role }, action: 'auth.login', entityType: 'Account', entityId: full.AccountId, summary: { method: 'google' }, ip });
    return { result: 'session', session, account: this.authService.publicAccount(full, session.csrf), next: homeFor(full.Role) };
  }

  async link(accountId, who, ip) {
    await this.db.tx(async (t) => {
      const acc = await this.accounts.findById(t, accountId, true);
      if (!acc || !acc.IsActive || !this.loginRoles.has(acc.Role)) throw new OidcError('account cannot be linked');
      const bySub = await t.one(`SELECT AccountId FROM dbo.AccountIdentities WITH (UPDLOCK, HOLDLOCK) WHERE Provider = 'google' AND Subject = @sub`, { sub: who.sub });
      if (bySub && bySub.AccountId !== accountId) throw new OidcError('that Google account is already linked to another account');
      if (bySub) return;
      const mine = await t.one(`SELECT Email FROM dbo.AccountIdentities WITH (UPDLOCK, HOLDLOCK) WHERE Provider = 'google' AND AccountId = @acc`, { acc: p.int(accountId) });
      if (mine) throw new OidcError('a different Google account is already linked');
      await t.query(`INSERT INTO dbo.AccountIdentities (AccountId, Provider, Subject, Email) VALUES (@acc, 'google', @sub, @em)`, { acc: p.int(accountId), sub: who.sub, em: who.email });
      await this.audit.record(t, { actor: { AccountId: acc.AccountId, Role: acc.Role }, action: 'auth.google_link', entityType: 'Account', entityId: accountId, summary: { email: who.email }, ip });
    });
    return { result: 'linked', next: PAGES.linked };
  }

  /** For the finish-sign-up page: shows which Google account is being used. */
  async pendingSignup(cookieToken) {
    if (!COOKIE_TOKEN.test(String(cookieToken || ''))) throw notFound('No Google sign-up in progress.');
    const row = await this.db.one(
      `SELECT Email, GivenName FROM dbo.OAuthAttempts WHERE CookieHash = @h AND Stage = 'Signup' AND ExpiresAt > SYSUTCDATETIME()`,
      { h: sha256(cookieToken) },
    );
    if (!row) throw notFound('No Google sign-up in progress. Start again from the sign-in page.');
    return { email: row.Email, name: row.GivenName || '' };
  }

  /** Step 3 for new people: create the customer account and sign them in. */
  async completeSignup(cookieToken, input, { ip, userAgent }) {
    if (!(await this.signups.take(`gsignup:${ip}`))) throw tooMany('Too many sign-ups from this network. Try again later.');
    if (!COOKIE_TOKEN.test(String(cookieToken || ''))) throw notFound('No Google sign-up in progress.');
    const v = validateObject(SIGNUP_SCHEMA, input); // `role` is not in the schema, so it can't be supplied
    const name = cleanName(v.name);
    // A random password nobody knows: the password hash column is NOT NULL, and this account signs in with Google.
    const hash = await this.hasher.hash(crypto.randomBytes(32).toString('base64url'));

    const acc = await this.db.tx(async (t) => {
      const att = await t.one(
        `UPDATE dbo.OAuthAttempts SET Stage = 'Done'
         OUTPUT deleted.Subject, deleted.Email
         WHERE CookieHash = @h AND Stage = 'Signup' AND ExpiresAt > SYSUTCDATETIME()`,
        { h: sha256(cookieToken) },
      );
      if (!att) throw notFound('This Google sign-up expired. Start again from the sign-in page.');
      const taken = await t.one(`SELECT 1 AS x FROM dbo.AccountIdentities WITH (UPDLOCK, HOLDLOCK) WHERE Provider = 'google' AND Subject = @sub`, { sub: att.Subject });
      if (taken) throw conflict('This Google account already has an account here. Sign in with Google instead.');
      const a = await this.accountService.insertAccount(t, { displayName: name, role: 'customer', passwordHash: hash, mustChangePassword: false, contactEmail: att.Email, createdBy: null });
      await this.customers.create(t, { accountId: a.AccountId, name, phone: v.phone, address: v.address });
      await t.query(`INSERT INTO dbo.AccountIdentities (AccountId, Provider, Subject, Email, LastLoginAt) VALUES (@acc, 'google', @sub, @em, SYSUTCDATETIME())`, { acc: p.int(a.AccountId), sub: att.Subject, em: att.Email });
      await this.audit.record(t, { actor: { AccountId: a.AccountId, Role: 'customer' }, action: 'account.register', entityType: 'Account', entityId: a.AccountId, summary: { loginId: a.LoginId, method: 'google' }, ip });
      return a;
    });
    const full = { ...acc, TokenVersion: 1 };
    const session = await this.sessions.create(full, ip, userAgent);
    return { session, account: this.authService.publicAccount(full, session.csrf) };
  }
}

function timingSafeEq(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

module.exports = { GoogleAuthService, PAGES, homeFor };
