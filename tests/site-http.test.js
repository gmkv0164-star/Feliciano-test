'use strict';
// Task 7: the site API over HTTP, superadmin only, with a real SiteService on the memory repo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer } = require('./helpers/harness');
const { SiteService } = require('../server/services/siteService');
const { createMemorySiteRepo, createMemoryDb } = require('../server/repositories/memorySiteRepo');
const { ALL_RESOURCES } = require('../server/core/permissions');

function build() {
  const repo = createMemorySiteRepo();
  const audit = { entries: [], async record(_, e) { this.entries.push(e); }, snapshot() { return structuredClone(this.entries); }, restore(s) { this.entries = s; } };
  const site = new SiteService({ db: createMemoryDb(repo, audit), repo, audit });
  return { site, audit };
}

let srv; let ctx;
test.before(async () => { ctx = build(); srv = await startServer({ services: { site: ctx.site } }); });
test.after(async () => { await srv.close(); });

const heading = (doc) => doc.pages[0].sections[2].settings.heading;
const SU = { as: 'superadmin' };
const put = (doc, baseVersion, extra = {}) => srv.call('PUT', '/api/m/site/draft', { ...SU, body: { document: doc, baseVersion }, ...extra });

test('site resources are in the matrix', () => {
  for (const r of ['site', 'siteRevisions', 'media']) assert.ok(ALL_RESOURCES.includes(r), r);
});

test('public site route serves published only, with Cache-Control no-store', async () => {
  const pub = await srv.call('GET', '/api/public/site');
  assert.equal(pub.status, 200);
  assert.match(pub.headers.get('cache-control') || '', /no-store/);
  const oldHeading = heading(pub.json.document);
  const draft = await srv.call('GET', '/api/m/site/draft', SU);
  assert.equal(draft.status, 200);
  const doc = draft.json.document;
  doc.pages[0].sections[2].settings.heading = 'Edited, not live';
  const saved = await put(doc, draft.json.version);
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  const again = await srv.call('GET', '/api/public/site');
  assert.equal(heading(again.json.document), oldHeading);
  assert.equal(again.json.versionNo, 1);
});

test('staff, admin and customer get 403 on every site route; anonymous gets 401', async () => {
  const paths = [['GET', '/api/m/site/draft'], ['PUT', '/api/m/site/draft'], ['POST', '/api/m/site/draft/discard'], ['GET', '/api/m/site/validate'],
    ['GET', '/api/m/site/changes'], ['POST', '/api/m/site/publish'], ['GET', '/api/m/site/revisions'], ['GET', '/api/m/site/revisions/1'],
    ['GET', '/api/m/site/revisions/1/compare'], ['POST', '/api/m/site/revisions/1/restore']];
  for (const [m, p] of paths) {
    assert.equal((await srv.call(m, p)).status, 401, `anon ${m} ${p}`);
    for (const role of ['customer', 'staff', 'admin']) assert.equal((await srv.call(m, p, { as: role })).status, 403, `${role} ${m} ${p}`);
  }
});

test('PUT draft without CSRF is 403 and does not save', async () => {
  const draft = await srv.call('GET', '/api/m/site/draft', SU);
  const res = await put(draft.json.document, draft.json.version, { csrf: false });
  assert.equal(res.status, 403);
  assert.equal((await srv.call('GET', '/api/m/site/draft', SU)).json.version, draft.json.version);
});

test('stale baseVersion is 409 DRAFT_CONFLICT; invalid document is 400', async () => {
  const draft = await srv.call('GET', '/api/m/site/draft', SU);
  const stale = await put(draft.json.document, draft.json.version - 1);
  assert.equal(stale.status, 409);
  assert.equal(stale.json.error.code, 'DRAFT_CONFLICT');
  const bad = structuredClone(draft.json.document);
  bad.pages[0].sections[2].settings.heading = 'x'.repeat(81);
  assert.equal((await put(bad, draft.json.version)).status, 400);
});

test('validate, changes, publish, public shows the change, revisions, compare, restore, discard', async () => {
  const d0 = await srv.call('GET', '/api/m/site/draft', SU);
  assert.equal(heading(d0.json.document), 'Edited, not live');
  const val = await srv.call('GET', '/api/m/site/validate', SU);
  assert.equal(val.status, 200);
  assert.deepEqual(val.json.errors, {});
  const ch = await srv.call('GET', '/api/m/site/changes', SU);
  assert.equal(ch.status, 200);
  assert.equal(ch.json.isEmpty, false);

  const noConfirm = await srv.call('POST', '/api/m/site/publish', { ...SU, body: { draftVersion: d0.json.version, expectedRevisionId: d0.json.publishedRevisionId } });
  assert.equal(noConfirm.status, 400);
  const pub = await srv.call('POST', '/api/m/site/publish', { ...SU, body: { draftVersion: d0.json.version, expectedRevisionId: d0.json.publishedRevisionId, confirm: true, note: 'Heading' } });
  assert.equal(pub.status, 200, JSON.stringify(pub.json));
  assert.equal(pub.json.versionNo, 2);
  assert.ok(ctx.audit.entries.some((e) => e.action === 'site.publish' && typeof e.ip === 'string'));

  const live = await srv.call('GET', '/api/public/site');
  assert.equal(heading(live.json.document), 'Edited, not live');
  assert.equal(live.json.versionNo, 2);

  const list = await srv.call('GET', '/api/m/site/revisions?page=1&pageSize=1', SU);
  assert.equal(list.status, 200);
  assert.equal(list.json.pageSize, 1);
  assert.equal(list.json.rows.length, 1);
  assert.equal(list.json.rows[0].isCurrent, true);
  assert.equal(list.json.total, 2);
  const rev1 = (await srv.call('GET', '/api/m/site/revisions?page=2&pageSize=1', SU)).json.rows[0];
  assert.equal(rev1.VersionNo, 1);

  const one = await srv.call('GET', `/api/m/site/revisions/${rev1.RevisionId}`, SU);
  assert.equal(one.status, 200);
  assert.ok(one.json.document);
  assert.equal((await srv.call('GET', '/api/m/site/revisions/999', SU)).status, 404);
  assert.equal((await srv.call('GET', '/api/m/site/revisions/abc', SU)).status, 404);

  const cmp = await srv.call('GET', `/api/m/site/revisions/${rev1.RevisionId}/compare?to=current`, SU);
  assert.equal(cmp.status, 200);
  assert.equal(cmp.json.isEmpty, false);
  assert.equal((await srv.call('GET', `/api/m/site/revisions/${rev1.RevisionId}/compare`, SU)).json.isEmpty, false);
  assert.equal((await srv.call('GET', `/api/m/site/revisions/${rev1.RevisionId}/compare?to=sideways`, SU)).status, 400);

  const d1 = await srv.call('GET', '/api/m/site/draft', SU);
  const rest = await srv.call('POST', `/api/m/site/revisions/${rev1.RevisionId}/restore`, { ...SU, body: { baseVersion: d1.json.version, confirm: true } });
  assert.equal(rest.status, 200, JSON.stringify(rest.json));
  assert.deepEqual(rest.json.archivedMedia, []);
  assert.notEqual(heading((await srv.call('GET', '/api/m/site/draft', SU)).json.document), 'Edited, not live');
  assert.equal(heading((await srv.call('GET', '/api/public/site')).json.document), 'Edited, not live', 'restore does not publish');

  const d2 = await srv.call('GET', '/api/m/site/draft', SU);
  assert.equal((await srv.call('POST', '/api/m/site/draft/discard', { ...SU, body: { baseVersion: d2.json.version } })).status, 400);
  const disc = await srv.call('POST', '/api/m/site/draft/discard', { ...SU, body: { baseVersion: d2.json.version, confirm: true } });
  assert.equal(disc.status, 200);
  assert.equal(disc.json.version, d2.json.version + 1);
  assert.equal(heading((await srv.call('GET', '/api/m/site/draft', SU)).json.document), 'Edited, not live');
});
