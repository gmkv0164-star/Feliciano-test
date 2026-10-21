'use strict';
// Protected bootstrap: creates the FIRST superadmin from environment variables. Further superadmins are
// created inside the application by an existing superadmin (with password confirmation).
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig, assertProductionReady } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');
const { buildContainer } = require('../server/container');
const { validatePassword } = require('../server/infra/passwordHasher');

(async () => {
  const cfg = loadConfig(); assertProductionReady(cfg);
  const name = (process.env.SUPERADMIN_NAME || '').trim(); const pw = process.env.SUPERADMIN_PASSWORD || '';
  if (name.length < 2) throw new Error('Set SUPERADMIN_NAME.');
  validatePassword(pw);
  await connect(cfg.mssql);
  const c = buildContainer(cfg);
  if ((await c.accounts.countSuperadmins()) > 0 && !process.argv.includes('--force')) throw new Error('A superadmin already exists. Use the superadmin dashboard to add more (or pass --force).');
  const hash = await c.hasher.hash(pw);
  const acc = await db.tx(async (t) => {
    const a = await c.accountService.insertAccount(t, { displayName: name, role: 'superadmin', passwordHash: hash, mustChangePassword: false, contactEmail: null, createdBy: null });
    await c.audit.record(t, { actor: null, action: 'account.bootstrap', entityType: 'Account', entityId: a.AccountId, summary: { loginId: a.LoginId, role: 'superadmin' } });
    return a;
  });
  console.log(`Superadmin created.\nLogin ID: ${acc.LoginId}\n(The login ID is system-generated and is not a verified mailbox. Keep it with your password.)`);
  await close();
})().catch((e) => { console.error('Failed:', e.message); process.exit(1); });
