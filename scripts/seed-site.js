'use strict';
/**
 * Creates the first website revision and the draft copy when they are missing. Idempotent.
 * Run once, after migration 007:
 *
 *   node scripts/seed-site.js      (or: npm run seed:site)
 *
 * It only writes the starting content (revision 1, from the default site document). A site that
 * already has revisions is left exactly as it is.
 */
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');
const { AuditService } = require('../server/repositories/auditRepo');
const { siteRepo } = require('../server/repositories/siteRepo');
const { SiteService } = require('../server/services/siteService');

async function main() {
  await connect(loadConfig().mssql);
  const site = new SiteService({ db, repo: siteRepo, audit: new AuditService(db) });
  await site.ensureInitialized();
  const live = await site.publicSite();
  console.log(`site: revision ${live.versionNo} live`);
  await close();
}

main().catch(async (e) => {
  console.error('Site seed failed:', e.message);
  try { await close(); } catch { /* nothing to close */ }
  process.exit(1);
});
