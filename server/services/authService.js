'use strict';
const { validateObject, PHONE } = require('../core/validate');
const { validatePassword } = require('../infra/passwordHasher');
const { AppError, validation, tooMany, unauthorized } = require('../core/errors');
const { RateLimiter } = require('../http/rateLimit');
const { capabilitiesFor } = require('../core/policy');

const LOGIN_SCHEMA = { loginId: { type: 'string', required: true, max: 120 }, password: { type: 'string', required: true, max: 128 } };
const REGISTER_SCHEMA = {
  name: { type: 'string', required: true, min: 2, max: 80 },
  phone: { type: 'string', required: true, pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
  password: { type: 'string', required: true, max: 128 },
  contactEmail: { type: 'email', nullable: true },
  address: { type: 'string', max: 300 },
};
const CHANGE_SCHEMA = { currentPassword: { type: 'string', required: true, max: 128 }, newPassword: { type: 'string', required: true, max: 128 } };
const GENERIC = 'Login ID or password is incorrect, or the account is temporarily locked.';

class AuthService {
  constructor({ db, accounts, customers, sessions, audit, hasher, accountService, limiters }) {
    Object.assign(this, { db, accounts, customers, sessions, audit, hasher, accountService });
    this.ipFails = limiters?.ipFails || new RateLimiter({ windowMs: 15 * 60000, max: 20 });
    this.idFails = limiters?.idFails || new RateLimiter({ windowMs: 15 * 60000, max: 8 });
    this.registrations = limiters?.registrations || new RateLimiter({ windowMs: 3600000, max: 10 });
    this._dummy = null;
  }
  async _dummyHash() { if (!this._dummy) this._dummy = await this.hasher.hash('dummy-password-for-timing-equalisation'); return this._dummy; }

  publicAccount(a, csrf) {
    return { id: a.AccountId, loginId: a.LoginId, displayName: a.DisplayName, role: a.Role, mustChangePassword: !!a.MustChangePassword, capabilities: capabilitiesFor(a.Role), csrfToken: csrf,
      loginIdNote: 'Your login ID is system-generated. It is not a verified email mailbox.' };
  }

  async login(input, { ip, userAgent }) {
    const v = validateObject(LOGIN_SCHEMA, input);
    const loginId = v.loginId.toLowerCase();
    if ((await this.ipFails.isBlocked(`ip:${ip}`)) || (await this.idFails.isBlocked(`id:${loginId}`))) throw tooMany();
    const acc = await this.accounts.findForLogin(loginId);
    const ok = acc ? await this.hasher.verify(acc.PasswordHash, v.password) : (await this.hasher.verify(await this._dummyHash(), v.password), false);
    if (!acc || !ok || !acc.IsActive || acc.IsLocked) {
      await this.ipFails.take(`ip:${ip}`); await this.idFails.take(`id:${loginId}`);
      if (acc && !ok && !acc.IsLocked) await this.accounts.recordFailure(acc.AccountId);
      await this.audit.record(null, { actor: acc ? { AccountId: acc.AccountId, Role: acc.Role } : null, action: 'auth.login_failed', entityType: 'Account', entityId: acc ? acc.AccountId : null, summary: { reason: !acc ? 'unknown' : !ok ? 'bad_credentials' : !acc.IsActive ? 'disabled' : 'locked' }, ip });
      throw new AppError(401, 'INVALID_CREDENTIALS', GENERIC);
    }
    await this.accounts.recordSuccess(acc.AccountId);
    await this.idFails.reset(`id:${loginId}`);
    const s = await this.sessions.create(acc, ip, userAgent);
    await this.audit.record(null, { actor: { AccountId: acc.AccountId, Role: acc.Role }, action: 'auth.login', entityType: 'Account', entityId: acc.AccountId, ip });
    return { session: s, account: this.publicAccount(acc, s.csrf) };
  }

  async registerCustomer(input, { ip, userAgent }) {
    if (!(await this.registrations.take(`reg:${ip}`))) throw tooMany('Too many sign-ups from this network. Try again later.');
    // `role` is not in the schema, so any attempt to supply one is rejected as an unknown field.
    const v = validateObject(REGISTER_SCHEMA, input);
    validatePassword(v.password);
    const hash = await this.hasher.hash(v.password);
    const acc = await this.db.tx(async (t) => {
      const a = await this.accountService.insertAccount(t, { displayName: v.name, role: 'customer', passwordHash: hash, mustChangePassword: false, contactEmail: v.contactEmail, createdBy: null });
      await this.customers.create(t, { accountId: a.AccountId, name: v.name, phone: v.phone, address: v.address });
      await this.audit.record(t, { actor: { AccountId: a.AccountId, Role: 'customer' }, action: 'account.register', entityType: 'Account', entityId: a.AccountId, summary: { loginId: a.LoginId }, ip });
      return a;
    });
    const full = { ...acc, TokenVersion: 1 };
    const s = await this.sessions.create(full, ip, userAgent);
    return { session: s, account: this.publicAccount(full, s.csrf) };
  }

  async logout(token) { if (token) await this.sessions.revoke(token); }

  async changePassword(actor, input, { ip, currentToken }) {
    const v = validateObject(CHANGE_SCHEMA, input);
    // Someone holding a stolen session must not be able to guess the current password without limit.
    const guessKey = `pw:${actor.AccountId}`;
    if (await this.idFails.isBlocked(guessKey)) throw tooMany();
    const me = await this.accounts.findAuthById(null, actor.AccountId);
    if (!me || !(await this.hasher.verify(me.PasswordHash, v.currentPassword))) {
      await this.idFails.take(guessKey);
      throw validation({ currentPassword: 'Current password is incorrect.' });
    }
    await this.idFails.reset(guessKey);
    validatePassword(v.newPassword, { loginId: me.LoginId });
    if (v.newPassword === v.currentPassword) throw validation({ newPassword: 'Choose a different password.' });
    const hash = await this.hasher.hash(v.newPassword);
    await this.db.tx(async (t) => {
      await this.accounts.setPassword(t, actor.AccountId, hash, false);
      await this.sessions.revokeAllForAccount(t, actor.AccountId);
      await this.audit.record(t, { actor, action: 'auth.password_change', entityType: 'Account', entityId: actor.AccountId, ip });
    });
    // setPassword bumped TokenVersion, so every old session (including this one) is now invalid: issue a fresh one.
    const fresh = await this.accounts.findForLogin(me.LoginId);
    const s = await this.sessions.create(fresh, ip, '');
    return { session: s, account: this.publicAccount(fresh, s.csrf) };
  }

  me(actor, csrf) { if (!actor) throw unauthorized(); return this.publicAccount(actor, csrf); }
}
module.exports = { AuthService };
