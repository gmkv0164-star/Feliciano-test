'use strict';
// Task 6: publish, revision history, compare and restore-to-draft.
const test = require('node:test');
const assert = require('node:assert/strict');
const { SiteService } = require('../server/services/siteService');
const { createMemorySiteRepo, createMemoryDb } = require('../server/repositories/memorySiteRepo');

const actor = { AccountId: 1, Role: 'superadmin', LoginId: 'super.1@gmail.com' };

function fakeAudit() {
  let entries = [];
  return {
    get entries() { return entries; },
    async record(_, e) { entries.push(e); },
    snapshot() { return structuredClone(entries); },
    restore(saved) { entries = structuredClone(saved); },
  };
}

/** `wrap` lets a test replace repo methods while the db still snapshots the real repo. */
function world(wrap = (r) => r) {
  const base = createMemorySiteRepo();
  const audit = fakeAudit();
  const db = createMemoryDb(base, audit);
  const repo = wrap(base);
  const site = new SiteService({ db, repo, audit });
  return { base, repo, audit, db, site };
}

const rejects = (promise, status, code) => assert.rejects(promise, (e) => {
  assert.equal(e.status, status, e.message);
  if (code) assert.equal(e.code, code);
  return true;
});

/** Saves an edited draft and returns the new draft state. */
async function edit(w, change) {
  const d = await w.site.getDraft();
  change(d.document);
  await w.site.saveDraft(actor, { document: d.document, baseVersion: d.version });
  return w.site.getDraft();
}

const publishNow = async (w, extra = {}) => {
  const d = await w.site.getDraft();
  return w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: d.publishedRevisionId, confirm: true, ...extra }, '10.0.0.9');
};

test('publish creates revision 2, moves pointer, rebases draft, audits', async () => {
  const w = world();
  const d = await edit(w, (doc) => { doc.pages[0].sections[2].settings.heading = 'Fresh heading'; });
  const r = await w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: d.publishedRevisionId, confirm: true, note: 'Spring copy' }, '10.0.0.9');
  assert.equal(r.versionNo, 2);
  assert.equal(await w.base.getPointer(null, {}), r.revisionId);
  const rev = await w.base.getRevision(null, r.revisionId);
  assert.equal(rev.Kind, 'publish');
  assert.equal(rev.SourceRevisionId, null);
  assert.equal(rev.PublishedByAccountId, 1);
  assert.match(rev.Summary, /Spring copy/);
  assert.match(rev.Summary, /Heading/);
  assert.ok(rev.Summary.length <= 2000);
  assert.equal(JSON.parse(rev.DocumentJson).pages[0].sections[2].settings.heading, 'Fresh heading');

  const after = await w.site.getDraft();
  assert.equal(after.version, d.version + 1);
  assert.equal(after.baseRevisionId, r.revisionId);
  assert.equal(after.publishedRevisionId, r.revisionId);
  assert.equal(after.restoredFromRevisionId, null);
  assert.equal((await w.site.changes()).isEmpty, true);
  assert.equal((await w.site.publicSite()).versionNo, 2);

  const e = w.audit.entries.find((x) => x.action === 'site.publish');
  assert.ok(e);
  assert.equal(e.ip, '10.0.0.9');
  assert.equal(e.entityId, r.revisionId);
  assert.equal(e.summary.versionNo, 2);
  assert.ok(!JSON.stringify(e.summary).includes('Fresh heading'));
});

test('publish with stale draftVersion → 409 DRAFT_CHANGED; nothing written', async () => {
  const w = world();
  const d = await edit(w, (doc) => { doc.settings.tagline = 'One'; });
  await rejects(w.site.publish(actor, { draftVersion: d.version - 1, expectedRevisionId: d.publishedRevisionId, confirm: true }), 409, 'DRAFT_CHANGED');
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
  assert.equal(await w.base.getPointer(null, {}), d.publishedRevisionId);
  assert.equal((await w.site.getDraft()).version, d.version);
  assert.ok(!w.audit.entries.some((x) => x.action === 'site.publish'));
});

test('publish with stale expectedRevisionId → 409 PUBLISH_CONFLICT', async () => {
  const w = world();
  await edit(w, (doc) => { doc.settings.tagline = 'One'; });
  const first = await w.site.getDraft();
  await publishNow(w);
  const d = await edit(w, (doc) => { doc.settings.tagline = 'Two'; });
  await rejects(w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: first.publishedRevisionId, confirm: true }), 409, 'PUBLISH_CONFLICT');
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 2);
  const after = await w.site.getDraft();
  assert.equal(after.version, d.version);
  assert.equal(after.baseRevisionId, d.baseRevisionId);
  assert.equal(w.audit.entries.filter((x) => x.action === 'site.publish').length, 1, 'only the first publish was audited');
});

test('publish of an invalid draft → 400 VALIDATION_FAILED; pointer unchanged', async () => {
  const w = world();
  const d = await w.site.getDraft();
  // Write an invalid draft directly, as an older or corrupted save would have left it.
  d.document.pages[0].sections[2].settings.heading = 'x'.repeat(81);
  await w.base.updateDraft(null, { json: JSON.stringify(d.document), baseVersion: d.version, baseRevisionId: d.baseRevisionId, restoredFrom: null, actorId: 1 });
  await assert.rejects(w.site.publish(actor, { draftVersion: d.version + 1, expectedRevisionId: d.publishedRevisionId, confirm: true }), (e) => {
    assert.equal(e.status, 400);
    assert.equal(e.code, 'VALIDATION_FAILED');
    assert.ok(e.details['pages.0.sections.2.settings.heading'], JSON.stringify(e.details));
    return true;
  });
  assert.equal(await w.base.getPointer(null, {}), d.publishedRevisionId);
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
});

test('failure after revision insert rolls back everything', async () => {
  let inserted = 0;
  const w = world((base) => ({
    ...base,
    async insertRevision(exec, args) { const r = await base.insertRevision(exec, args); if (args.kind !== 'initial') inserted += 1; return r; },
    async setPointer() { throw new Error('pointer write failed'); },
  }));
  const d = await edit(w, (doc) => { doc.settings.tagline = 'Never live'; });
  const auditBefore = w.audit.entries.length;
  await assert.rejects(publishNow(w), /pointer write failed/);
  assert.equal(inserted, 1, 'the revision insert ran before the failure');
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
  assert.equal(await w.base.getPointer(null, {}), d.publishedRevisionId);
  const after = await w.site.getDraft();
  assert.equal(after.version, d.version);
  assert.equal(after.baseRevisionId, d.baseRevisionId);
  assert.equal(w.audit.entries.length, auditBefore);
  assert.deepEqual(w.base.usage('revision', 2), []);
});

// A failure at the very end (after the pointer moved) must leave no trace anywhere.
for (const [label, wrap] of [
  ['audit.record throws', null],
  ['replaceUsage throws', (base) => ({ ...base, async replaceUsage(exec, scope, ...rest) { if (scope === 'revision' && rest[0] !== 1) throw new Error('usage write failed'); return base.replaceUsage(exec, scope, ...rest); } })],
]) {
  test(`late failure (${label}) rolls back revision, pointer, draft and audit`, async () => {
    const w = world(wrap || undefined);
    const d = await edit(w, (doc) => { doc.settings.tagline = 'Never live'; });
    const auditBefore = w.audit.snapshot();
    const usageBefore = w.base.usage('revision', 2);
    if (!wrap) {
      const real = w.audit.record.bind(w.audit);
      w.audit.record = async (t, e) => { if (e.action === 'site.publish') { await real(t, e); throw new Error('audit write failed'); } return real(t, e); };
    }
    await assert.rejects(publishNow(w), /audit write failed|usage write failed/);
    assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
    assert.equal(await w.base.getPointer(null, {}), d.publishedRevisionId);
    const after = await w.site.getDraft();
    assert.equal(after.version, d.version);
    assert.equal(after.baseRevisionId, d.baseRevisionId);
    assert.deepEqual(after.document, d.document);
    assert.deepEqual(w.audit.entries, auditBefore);
    assert.deepEqual(w.base.usage('revision', 2), usageBefore);
  });
}

test('publish refuses archived or missing media', async () => {
  const w = world();
  w.base.seedMedia([{ MediaId: 7, ArchivedAt: new Date() }, { MediaId: 8, ArchivedAt: null }]);
  await edit(w, (doc) => { doc.pages[0].sections[0].settings.images[0] = { mediaId: 7, alt: 'Old tray' }; });
  await rejects(publishNow(w), 400, 'VALIDATION_FAILED');
  await edit(w, (doc) => { doc.pages[0].sections[0].settings.images[0] = { mediaId: 99, alt: 'Gone' }; });
  await assert.rejects(publishNow(w), (e) => e.status === 400 && e.code === 'VALIDATION_FAILED' && /99/.test(JSON.stringify(e.details)));
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
  await edit(w, (doc) => { doc.pages[0].sections[0].settings.images[0] = { mediaId: 8, alt: 'Live tray' }; });
  const r = await publishNow(w);
  assert.deepEqual(w.base.usage('revision', r.revisionId), [8]);
});

test('restore copies the revision into the draft, never changes revisions, next publish is Kind restore with SourceRevisionId', async () => {
  const w = world();
  const initial = await w.site.getDraft();
  const rev1 = initial.publishedRevisionId;
  await edit(w, (doc) => { doc.settings.tagline = 'Version two'; });
  const p2 = await publishNow(w);
  const before = w.base.snapshot().revisions;

  const d = await w.site.getDraft();
  const r = await w.site.restore(actor, rev1, { baseVersion: d.version, confirm: true }, '10.0.0.3');
  assert.deepEqual(r, { version: d.version + 1, archivedMedia: [], archivedNames: [] });
  assert.deepEqual(w.base.snapshot().revisions, before, 'revisions untouched');
  assert.equal(await w.base.getPointer(null, {}), p2.revisionId, 'restore does not publish');
  const restored = await w.site.getDraft();
  assert.deepEqual(restored.document, initial.document);
  assert.equal(restored.restoredFromRevisionId, rev1);
  assert.equal(restored.baseRevisionId, p2.revisionId);
  assert.ok(w.audit.entries.some((x) => x.action === 'site.restore' && x.ip === '10.0.0.3'));

  await rejects(w.site.restore(actor, rev1, { baseVersion: d.version, confirm: true }), 409, 'DRAFT_CONFLICT');
  await rejects(w.site.restore(actor, 9999, { baseVersion: restored.version, confirm: true }), 404, 'NOT_FOUND');

  const p3 = await publishNow(w);
  const rev3 = await w.base.getRevision(null, p3.revisionId);
  assert.equal(rev3.Kind, 'restore');
  assert.equal(rev3.SourceRevisionId, rev1);
  assert.equal((await w.site.getDraft()).restoredFromRevisionId, null);

  const p4 = await (async () => { await edit(w, (doc) => { doc.settings.tagline = 'Four'; }); return publishNow(w); })();
  const rev4 = await w.base.getRevision(null, p4.revisionId);
  assert.equal(rev4.Kind, 'publish');
  assert.equal(rev4.SourceRevisionId, null);
});

test('restore reports archived media but succeeds', async () => {
  const w = world();
  w.base.seedMedia([{ MediaId: 7, ArchivedAt: null }]);
  await edit(w, (doc) => { doc.pages[0].sections[0].settings.images[0] = { mediaId: 7, alt: 'Tray' }; });
  const p2 = await publishNow(w);
  w.base.seedMedia([{ MediaId: 7, ArchivedAt: new Date() }]);
  const d = await w.site.getDraft();
  const r = await w.site.restore(actor, p2.revisionId, { baseVersion: d.version, confirm: true });
  assert.deepEqual(r.archivedMedia, [7]);
  assert.equal(r.version, d.version + 1);
  assert.deepEqual(w.base.usage('draft', null), [7]);
});

test('compare to current lists the changed field', async () => {
  const w = world();
  const rev1 = (await w.site.getDraft()).publishedRevisionId;
  await edit(w, (doc) => { doc.settings.tagline = 'Compared'; });
  const diffDraft = await w.site.compare(rev1, 'draft');
  assert.deepEqual(diffDraft.settings, ['tagline']);
  assert.equal((await w.site.compare(rev1, 'current')).isEmpty, true);
  const p2 = await publishNow(w);
  const diff = await w.site.compare(rev1, 'current');
  assert.deepEqual(diff.settings, ['tagline']);
  assert.deepEqual((await w.site.compare(rev1, p2.revisionId)).settings, ['tagline']);
  assert.deepEqual((await w.site.compare(rev1, String(p2.revisionId))).settings, ['tagline']);
  await rejects(w.site.compare(9999, 'current'), 404, 'NOT_FOUND');
  await rejects(w.site.compare(rev1, 'sideways'), 400, 'VALIDATION_FAILED');
});

test('listRevisions pages newest first with a current marker; getRevision returns meta and document', async () => {
  const w = world();
  await edit(w, (doc) => { doc.settings.tagline = 'Two'; });
  const p2 = await publishNow(w);
  const list = await w.site.listRevisions({ page: 1, pageSize: 10 });
  assert.equal(list.total, 2);
  assert.equal(list.page, 1);
  assert.equal(list.pageSize, 10);
  assert.deepEqual(list.rows.map((r) => r.VersionNo), [2, 1]);
  assert.deepEqual(list.rows.map((r) => r.isCurrent), [true, false]);
  assert.equal(list.rows[0].DocumentJson, undefined);
  const clamped = await w.site.listRevisions({ page: -3, pageSize: 500 });
  assert.equal(clamped.page, 1);
  assert.equal(clamped.pageSize, 100);
  assert.equal((await w.site.listRevisions({ page: '2', pageSize: '1' })).rows[0].VersionNo, 1);
  assert.equal((await w.site.listRevisions({ pageSize: 0 })).pageSize, 1);

  const one = await w.site.getRevision(p2.revisionId);
  assert.equal(one.meta.VersionNo, 2);
  assert.equal(one.meta.isCurrent, true);
  assert.equal(one.meta.DocumentJson, undefined);
  assert.equal(one.document.settings.tagline, 'Two');
  await rejects(w.site.getRevision(9999), 404, 'NOT_FOUND');
  await rejects(w.site.getRevision('abc'), 404, 'NOT_FOUND');
  await rejects(w.site.getRevision(2147483648), 404, 'NOT_FOUND');
  await rejects(w.site.getRevision('9999999999'), 404, 'NOT_FOUND');
});

test('restore and publish require confirm:true', async () => {
  const w = world();
  const d = await edit(w, (doc) => { doc.settings.tagline = 'Unconfirmed'; });
  for (const confirm of [undefined, false, 'true']) {
    await assert.rejects(w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: d.publishedRevisionId, confirm }),
      (e) => e.status === 400 && e.details.confirm === 'Confirm this action.');
    await assert.rejects(w.site.restore(actor, d.publishedRevisionId, { baseVersion: d.version, confirm }),
      (e) => e.status === 400 && e.details.confirm === 'Confirm this action.');
  }
  await rejects(w.site.publish(actor, { draftVersion: 'x', expectedRevisionId: d.publishedRevisionId, confirm: true }), 400, 'VALIDATION_FAILED');
  await rejects(w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: null, confirm: true }), 400, 'VALIDATION_FAILED');
  assert.equal((await w.base.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
  assert.equal((await w.site.getDraft()).version, d.version);
});
