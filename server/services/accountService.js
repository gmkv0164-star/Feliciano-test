'use strict';
const { validateObject, validateId, PHONE } = require('../core/validate');
const { validatePassword, generateTempPassword } = require('../infra/passwordHasher');
const { conflict, forbidden, notFound, validation } = require('../core/errors');
const { ROLE_LIST } = require('../core/constants');

const CREATE_SCHEMA = {
  displayName: { type: 'string', required: true, min: 2, max: 80 },
  role: { type: 'enum', values: ROLE_LIST, required: true },
  password: { type: 'string', max: 128 },
  contactEmail: { type: 'email', nullable: true },
  phone: { type: 'string', pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
  currentPassword: { type: 'string', max: 128 },
};
const UPDATE_SCHEMA = {
  displayName: { type: 'string', min: 2, max: 80 },
  contactEmail: { type: 'email', nullable: true },
};
const ROLE_SCHEMA = { role: { type: 'enum', values: ROLE_LIST, required: true }, currentPassword: { type: 'string', required: true, max: 128 } };
const ACTIVE_SCHEMA = { isActive: { type: 'bool', required: true }, currentPassword: { type: 'string', max: 128 } };
const STEPUP_SCHEMA = { currentPassword: { type: 'string', required: true, max: 128 } };

class AccountService {
  constructor({ db, accounts, customers, sessions, audit, hasher, identifiers }) {
    Object.assign(this, { db, accounts, customers, sessions, audit, hasher, identifiers });
  }

  /** Shared by superadmin creation and public customer registration. Role is always decided by the caller, never by input. */
  async insertAccount(exec, { displayName, role, passwordHash, mustChangePassword, contactEmail, createdBy }) {
    for (let attempt = 0; attempt < 6; attempt++) {
      const { loginId, kind } = this.identifiers.generate(role, displayName, attempt);
      try {
        return await this.accounts.insert(exec, { loginId, kind, contactEmail, displayName, role, passwordHash, mustChangePassword, createdBy });
      } catch (e) {
        if (e.sqlNumber === 2627 || e.sqlNumber === 2601) continue;
        throw e;
      }
    }
    throw conflict('Could not generate a unique login ID. Try again.');
  }

  async requireStepUp(actor, password) {
    const me = await this.accounts.findAuthById(null, actor.AccountId);
    if (!password || !me || !(await this.hasher.verify(me.PasswordHash, password))) throw forbidden('Enter your current password to confirm this change.');
  }

  list(actor, query) {
    const role = ROLE_LIST.includes(query.role) ? query.role : undefined;
    const page = Math.max(1, parseInt(query.page, 10) || 1);
    const pageSize = Math.min(100, Math.max(1, parseInt(query.pageSize, 10) || 25));
    return this.accounts.list({ q: (query.q || '').slice(0, 80) || undefined, role, page, pageSize });
  }
  async get(id) { const a = await this.accounts.findById(null, validateId(id)); if (!a) throw notFound(); delete a.TokenVersion; return a; }

  async create(actor, input, ip) {
    const v = validateObject(CREATE_SCHEMA, input);
    if (v.role === 'customer' && !v.phone) throw validation({ phone: 'A phone number is required for customer accounts.' });
    if (v.role === 'superadmin') await this.requireStepUp(actor, v.currentPassword);
    let temporaryPassword = null;
    let password = v.password;
    if (password) validatePassword(password); else { temporaryPassword = generateTempPassword(); password = temporaryPassword; }
    const hash = await this.hasher.hash(password);
    const created = await this.db.tx(async (t) => {
      const acc = await this.insertAccount(t, { displayName: v.displayName, role: v.role, passwordHash: hash, mustChangePassword: true, contactEmail: v.contactEmail, createdBy: actor.AccountId });
      if (v.role === 'customer') await this.customers.create(t, { accountId: acc.AccountId, name: v.displayName, phone: v.phone });
      await this.audit.record(t, { actor, action: 'account.create', entityType: 'Account', entityId: acc.AccountId, summary: { loginId: acc.LoginId, role: acc.Role }, ip });
      return acc;
    });
    return { account: created, temporaryPassword, note: 'The login ID is system-generated and is not a verified mailbox.' };
  }

  async update(actor, id, input, ip) {
    id = validateId(id);
    const v = validateObject(UPDATE_SCHEMA, input, { partial: true });
    return this.db.tx(async (t) => {
      const target = await this.accounts.findById(t, id, true);
      if (!target) throw notFound();
      await this.accounts.updateProfile(t, id, { displayName: v.displayName, contactEmail: v.contactEmail });
      await this.audit.record(t, { actor, action: 'account.update', entityType: 'Account', entityId: id, summary: v, ip });
      return this.accounts.findById(t, id);
    });
  }

  async changeRole(actor, id, input, ip) {
    id = validateId(id);
    const v = validateObject(ROLE_SCHEMA, input);
    if (id === actor.AccountId) throw forbidden('You cannot change your own role.');
    await this.requireStepUp(actor, v.currentPassword);
    return this.db.tx(async (t) => {
      const target = await this.accounts.findById(t, id, true);
      if (!target) throw notFound();
      if (target.Role === v.role) throw conflict('The account already has that role.');
      if (target.Role === 'superadmin' && target.IsActive && (await this.accounts.countOtherActiveSuperadmins(t, id)) === 0) throw conflict('You cannot remove the last active superadmin.');
      await this.accounts.setRole(t, id, v.role);
      await this.sessions.revokeAllForAccount(t, id);
      await this.audit.record(t, { actor, action: 'account.role_change', entityType: 'Account', entityId: id, summary: { from: target.Role, to: v.role, loginId: target.LoginId }, ip });
      return this.accounts.findById(t, id);
    });
  }

  async setActive(actor, id, input, ip) {
    id = validateId(id);
    const v = validateObject(ACTIVE_SCHEMA, input);
    if (id === actor.AccountId && !v.isActive) throw forbidden('You cannot disable your own account.');
    return this.db.tx(async (t) => {
      const target = await this.accounts.findById(t, id, true);
      if (!target) throw notFound();
      if (target.Role === 'superadmin') await this.requireStepUp(actor, v.currentPassword);
      if (!v.isActive && target.Role === 'superadmin' && target.IsActive && (await this.accounts.countOtherActiveSuperadmins(t, id)) === 0) throw conflict('You cannot disable the last active superadmin.');
      await this.accounts.setActive(t, id, v.isActive);
      if (!v.isActive) await this.sessions.revokeAllForAccount(t, id);
      await this.audit.record(t, { actor, action: v.isActive ? 'account.enable' : 'account.disable', entityType: 'Account', entityId: id, summary: { loginId: target.LoginId }, ip });
      return this.accounts.findById(t, id);
    });
  }

  async resetPassword(actor, id, ip) {
    id = validateId(id);
    if (id === actor.AccountId) throw forbidden('Use "Change password" for your own account.');
    const temp = generateTempPassword();
    const hash = await this.hasher.hash(temp);
    await this.db.tx(async (t) => {
      const target = await this.accounts.findById(t, id, true);
      if (!target) throw notFound();
      await this.accounts.setPassword(t, id, hash, true);
      await this.sessions.revokeAllForAccount(t, id);
      await this.audit.record(t, { actor, action: 'account.password_reset', entityType: 'Account', entityId: id, summary: { loginId: target.LoginId }, ip });
    });
    return { temporaryPassword: temp };
  }

  async remove(actor, id, input, ip) {
    id = validateId(id);
    const v = validateObject(STEPUP_SCHEMA, input);
    if (id === actor.AccountId) throw forbidden('You cannot delete your own account.');
    await this.requireStepUp(actor, v.currentPassword);
    await this.db.tx(async (t) => {
      const target = await this.accounts.findById(t, id, true);
      if (!target) throw notFound();
      if (target.Role === 'superadmin' && target.IsActive && (await this.accounts.countOtherActiveSuperadmins(t, id)) === 0) throw conflict('You cannot delete the last active superadmin.');
      await this.accounts.remove(t, id);
      await this.audit.record(t, { actor, action: 'account.delete', entityType: 'Account', entityId: id, summary: { loginId: target.LoginId, role: target.Role }, ip });
    });
    return { deleted: true };
  }
}
module.exports = { AccountService };
