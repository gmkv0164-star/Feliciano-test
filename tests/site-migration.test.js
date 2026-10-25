'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const sql = fs.readFileSync(path.join(root, 'db', 'migrations', '007_site_content.sql'), 'utf8');

test('007 creates exactly the site tables', () => {
  const tables = [...sql.matchAll(/CREATE TABLE dbo\.(\w+)/g)].map((m) => m[1]).sort();
  assert.deepEqual(tables, ['MediaAssets', 'SiteDraft', 'SiteMediaUsage', 'SitePublished', 'SiteRevisions']);
});

test('007 makes revisions and the audit log append-only', () => {
  assert.match(sql, /TR_SiteRevisions_Immutable[\s\S]*INSTEAD OF UPDATE, DELETE/);
  assert.match(sql, /TR_AuditLog_AppendOnly[\s\S]*INSTEAD OF UPDATE, DELETE/);
  assert.match(sql, /THROW 51000, 'Rule:/);
});

test('007 only allows the safe media types', () => {
  const m = sql.match(/Mime\s+VARCHAR\(40\)[\s\S]*?CHECK \(Mime IN \(([^)]*)\)\)/);
  assert.ok(m, 'Mime CHECK present');
  const types = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]).sort();
  assert.deepEqual(types, ['image/gif', 'image/jpeg', 'image/png', 'image/webp', 'video/mp4']);
  assert.doesNotMatch(sql, /svg/i);
});

test('007 is additive', () => {
  assert.doesNotMatch(sql, /\bDROP /i);
  assert.doesNotMatch(sql, /ALTER TABLE dbo\.(Accounts|Orders|OrderPayments)/i);
  assert.doesNotMatch(sql, /DELETE FROM/i);
});

test('007 keeps the draft and revision documents valid JSON', () => {
  assert.match(sql, /CK_SiteDraft_Json CHECK \(ISJSON\(DocumentJson\) = 1\)/);
  assert.match(sql, /CK_SiteRevisions_Json CHECK \(ISJSON\(DocumentJson\) = 1\)/);
});

test('storage/ is gitignored', () => {
  const ignore = fs.readFileSync(path.join(root, '.gitignore'), 'utf8').split(/\r?\n/);
  assert.ok(ignore.includes('storage/'));
});

test('007 ties media usage scope to RevisionId', () => {
  assert.match(sql, /CONSTRAINT CK_SiteMediaUsage_ScopeRevision CHECK \(\(Scope = 'draft' AND RevisionId IS NULL\) OR \(Scope = 'revision' AND RevisionId IS NOT NULL\)\)/);
});

test('007 self-check counts missing objects instead of accumulating', () => {
  assert.match(sql, /SELECT @missing = COUNT\(\*\)[\s\S]*?AS t\(n\)\s+WHERE OBJECT_ID\(n\) IS NULL;/);
  assert.doesNotMatch(sql, /@missing = @missing \+/);
});

test('007 refuses databases below compatibility level 130 (OPENJSON)', () => {
  assert.match(sql, /IF \(SELECT compatibility_level FROM sys\.databases WHERE name = DB_NAME\(\)\) < 130\s+THROW 51012,/);
  assert.ok(sql.indexOf('THROW 51012') < sql.indexOf('CREATE TABLE'), 'guard runs before any table is created');
});
