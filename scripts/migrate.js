'use strict';
// Applies db/migrations/*.sql in order, once each, tracked in dbo.SchemaMigrations.
const fs = require('node:fs');
const path = require('node:path');
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig, assertProductionReady } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');

(async () => {
  const cfg = loadConfig();
  assertProductionReady(cfg);
  await connect(cfg.mssql);
  await db.query(`IF OBJECT_ID('dbo.SchemaMigrations') IS NULL CREATE TABLE dbo.SchemaMigrations (Name NVARCHAR(200) PRIMARY KEY, AppliedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME())`);
  const dir = path.join(__dirname, '..', 'db', 'migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (await db.one('SELECT 1 AS x FROM dbo.SchemaMigrations WHERE Name = @n', { n: file })) { console.log(`skip   ${file}`); continue; }
    const batches = fs.readFileSync(path.join(dir, file), 'utf8').split(/^\s*GO\s*$/im).map((s) => s.trim()).filter(Boolean);
    await db.tx(async (t) => { for (const b of batches) await t.query(b); await t.query('INSERT INTO dbo.SchemaMigrations (Name) VALUES (@n)', { n: file }); });
    console.log(`applied ${file}`);
  }
  await close();
})().catch((e) => { console.error('Migration failed:', e.message); process.exit(1); });
