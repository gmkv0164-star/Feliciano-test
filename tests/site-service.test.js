'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { SiteService } = require('../server/services/siteService');
const { createMemorySiteRepo, createMemoryDb } = require('../server/repositories/memorySiteRepo');
const { loadContent } = require('../server/services/siteContent');

const actor = { AccountId: 1, Role: 'superadmin', LoginId: 'super.1@gmail.com' };

function world() {
  const repo = createMemorySiteRepo();
  const audit = { entries: [], async record(_, e) { this.entries.push(e); } };
  const db = createMemoryDb(repo);
  const site = new SiteService({ db, repo, audit });
  return { repo, audit, db, site };
}

const rejects = (promise, status, code) => assert.rejects(promise, (e) => {
  assert.equal(e.status, status);
  if (code) assert.equal(e.code, code);
  return true;
});

/** Puts `doc` live the way a publish would, without the publish service (Task 6). */
async function publishDirect(w, doc) {
  const rev = await w.repo.insertRevision(null, { json: JSON.stringify(doc), summary: 'test', kind: 'publish', sourceRevisionId: null, actorId: 1 });
  await w.repo.setPointer(null, rev.RevisionId);
  return rev;
}

test('loadContent is cached and exposes the content model', async () => {
  const a = await loadContent();
  const b = await loadContent();
  assert.equal(a, b);
  for (const k of ['validateDocument', 'siteDiff', 'diffSummary', 'collectMediaRefs', 'documentWarnings', 'defaultSite']) assert.equal(typeof a[k], 'function', k);
  assert.ok(a.SECTION_TYPES.hero);
  assert.ok(a.COPY_KEYS);
});

test('ensureInitialized creates revision 1, pointer, draft copy, idempotent', async () => {
  const w = world();
  await w.site.ensureInitialized(actor);
  await w.site.ensureInitialized(actor);
  const fresh = new SiteService({ db: w.db, repo: w.repo, audit: w.audit });
  await fresh.ensureInitialized();
  const list = await w.repo.listRevisions(null, { page: 1, pageSize: 10 });
  assert.equal(list.total, 1);
  assert.equal(list.rows[0].VersionNo, 1);
  assert.equal(list.rows[0].Kind, 'initial');
  assert.equal(list.rows[0].DocumentJson, undefined);
  const pointer = await w.repo.getPointer(null, {});
  assert.equal(pointer, list.rows[0].RevisionId);
  const draft = await w.site.getDraft();
  const { defaultSite, validateDocument } = await loadContent();
  assert.deepEqual(draft.document, validateDocument(defaultSite()).value, 'the canonical (cleaned) default site');
  assert.equal(draft.version, 1);
  assert.equal(draft.baseRevisionId, pointer);
  assert.equal(draft.publishedRevisionId, pointer);
  assert.equal(draft.restoredFromRevisionId, null);
});

test('saveDraft with stale baseVersion → 409 DRAFT_CONFLICT carrying current version', async () => {
  const w = world();
  const { document } = await w.site.getDraft();
  document.settings.tagline = 'First save';
  assert.deepEqual(await w.site.saveDraft(actor, { document, baseVersion: 1 }, '127.0.0.1'), { version: 2 });
  document.settings.tagline = 'Second tab';
  await assert.rejects(w.site.saveDraft(actor, { document, baseVersion: 1 }, '127.0.0.1'), (e) => {
    assert.equal(e.status, 409);
    assert.equal(e.code, 'DRAFT_CONFLICT');
    assert.equal(e.details.version, 2);
    assert.ok(e.details.updatedAt);
    return true;
  });
  assert.equal((await w.site.getDraft()).document.settings.tagline, 'First save');
});

test('saveDraft validates server-side and returns path-keyed errors', async () => {
  const w = world();
  const { document } = await w.site.getDraft();
  document.pages[0].sections[2].settings.heading = 'x'.repeat(81);
  await assert.rejects(w.site.saveDraft(actor, { document, baseVersion: 1 }), (e) => {
    assert.equal(e.status, 400);
    assert.equal(e.code, 'VALIDATION_FAILED');
    assert.ok(e.details['pages.0.sections.2.settings.heading'], JSON.stringify(e.details));
    return true;
  });
  await rejects(w.site.saveDraft(actor, { document, baseVersion: 'one' }), 400, 'VALIDATION_FAILED');
  assert.equal((await w.site.getDraft()).version, 1);
});

test('saveDraft records usage and audits a summary, never the document', async () => {
  const w = world();
  w.repo.seedMedia([{ MediaId: 7, ArchivedAt: null }]);
  const { document } = await w.site.getDraft();
  document.pages[0].sections[0].settings.images[0] = { mediaId: 7, alt: 'A tray' };
  document.pages[0].sections[2].settings.heading = 'Who are you feeding?';
  await w.site.saveDraft(actor, { document, baseVersion: 1 }, '10.0.0.1');
  assert.deepEqual(w.repo.usage('draft', null), [7]);
  const e = w.audit.entries.find((x) => x.action === 'site.draft.save');
  assert.ok(e);
  assert.equal(e.ip, '10.0.0.1');
  assert.equal(e.summary.version, 2);
  assert.match(e.summary.changes, /Menu highlight \(Heading\)/);
  const text = JSON.stringify(e.summary);
  assert.ok(text.length < 2000);
  assert.ok(!text.includes('"sections"'));
  assert.ok(!text.includes('Who are you feeding?'));
});

test('discardDraft requires confirm and resets to published', async () => {
  const w = world();
  const { document } = await w.site.getDraft();
  document.settings.tagline = 'Unpublished idea';
  await w.site.saveDraft(actor, { document, baseVersion: 1 });
  await assert.rejects(w.site.discardDraft(actor, { baseVersion: 2 }), (e) => e.status === 400 && e.details.confirm === 'Confirm this action.');
  await rejects(w.site.discardDraft(actor, { baseVersion: 1, confirm: true }), 409, 'DRAFT_CONFLICT');
  const r = await w.site.discardDraft(actor, { baseVersion: 2, confirm: true }, '10.0.0.2');
  assert.equal(r.version, 3);
  const draft = await w.site.getDraft();
  const { defaultSite, validateDocument } = await loadContent();
  assert.deepEqual(draft.document, validateDocument(defaultSite()).value, 'the canonical (cleaned) default site');
  assert.equal(draft.restoredFromRevisionId, null);
  assert.ok(w.audit.entries.some((x) => x.action === 'site.draft.discard'));
});

test('publicSite never contains draft edits', async () => {
  const w = world();
  const { document } = await w.site.getDraft();
  document.pages[0].sections[2].settings.heading = 'Draft-only heading';
  await w.site.saveDraft(actor, { document, baseVersion: 1 });
  const pub = await w.site.publicSite();
  assert.equal(pub.versionNo, 1);
  assert.equal(pub.document.pages[0].sections[2].settings.heading, 'What are you feeding?');
  assert.ok(!JSON.stringify(pub).includes('Draft-only heading'));
});

test('publicSite omits hidden pages and resolves media to /media/<id>', async () => {
  const w = world();
  await w.site.ensureInitialized();
  w.repo.seedMedia([{ MediaId: 5, ArchivedAt: null }, { MediaId: 6, ArchivedAt: new Date() }]);
  const { defaultSite, validateDocument } = await loadContent();
  const doc = defaultSite();
  const seo = { title: '', description: '', image: null, noindex: false };
  doc.pages.push({ id: 'pgabout1', slug: 'about', title: 'About', kind: 'content', status: 'hidden', seo, sections: [] });
  doc.pages.push({ id: 'pgold001', slug: 'old', title: 'Old', kind: 'content', status: 'archived', seo, sections: [] });
  doc.pages.push({ id: 'pgteam01', slug: 'team', title: 'Team', kind: 'content', status: 'published', seo, sections: [] });
  const hero = doc.pages[0].sections[0].settings;
  hero.images = [{ mediaId: 5, alt: 'Live tray' }, { mediaId: 6, alt: 'Archived tray' }, { asset: '/assets/dish-lengua.jpg', alt: 'Lengua' }];
  assert.equal(validateDocument(doc).ok, true, JSON.stringify(validateDocument(doc).errors));
  const rev = await publishDirect(w, doc);

  const pub = await w.site.publicSite();
  assert.equal(pub.revisionId, rev.RevisionId);
  assert.equal(pub.versionNo, 2);
  const slugs = pub.document.pages.map((p) => p.slug);
  assert.ok(!slugs.includes('about'));
  assert.ok(!slugs.includes('old'));
  assert.ok(slugs.includes('team'));
  assert.ok(pub.document.pages.some((p) => p.id === pub.document.settings.homepageId));
  assert.deepEqual(pub.document.pages[0].sections[0].settings.images, [
    { src: '/media/5', alt: 'Live tray' },
    { src: '/assets/dish-lengua.jpg', alt: 'Lengua' },
  ]);
  assert.deepEqual(pub.document.settings.logo, { src: '/assets/logo.jpg', alt: "Feliciano's Trays & Coffee Bar" });
  assert.ok(!JSON.stringify(pub).includes('mediaId'));
});

test('validateDraft and changes report on the draft', async () => {
  const w = world();
  const { document } = await w.site.getDraft();
  assert.equal((await w.site.changes()).isEmpty, true);
  document.settings.tagline = 'Changed';
  await w.site.saveDraft(actor, { document, baseVersion: 1 });
  const diff = await w.site.changes();
  assert.deepEqual(diff.settings, ['tagline']);
  const v = await w.site.validateDraft();
  assert.deepEqual(v.errors, {});
  assert.ok(Array.isArray(v.warnings));
});

test('memory db rolls the repo back when the transaction throws', async () => {
  const w = world();
  await w.site.ensureInitialized();
  const before = await w.site.getDraft();
  await assert.rejects(w.db.tx(async (t) => {
    await w.repo.updateDraft(t, { json: '{"x":1}', baseVersion: 1, baseRevisionId: before.baseRevisionId, restoredFrom: null, actorId: 1 });
    await w.repo.insertRevision(t, { json: '{}', summary: 's', kind: 'publish', sourceRevisionId: null, actorId: 1 });
    throw new Error('boom');
  }), /boom/);
  const after = await w.site.getDraft();
  assert.deepEqual(after.document, before.document);
  assert.equal(after.version, 1);
  assert.equal((await w.repo.listRevisions(null, { page: 1, pageSize: 10 })).total, 1);
});

test('memory repo models the version check and revision numbering', async () => {
  const repo = createMemorySiteRepo();
  assert.equal(await repo.getDraft(null, {}), null);
  assert.equal(await repo.getPointer(null, {}), null);
  const r1 = await repo.insertRevision(null, { json: '{}', summary: 'a', kind: 'initial', sourceRevisionId: null, actorId: null });
  const r2 = await repo.insertRevision(null, { json: '{}', summary: 'b', kind: 'publish', sourceRevisionId: r1.RevisionId, actorId: 1 });
  assert.deepEqual([r1.VersionNo, r2.VersionNo], [1, 2]);
  assert.equal(r2.RevisionId, r1.RevisionId + 1);
  await repo.insertDraft(null, { json: '{}', baseRevisionId: r1.RevisionId, actorId: null });
  await assert.rejects(repo.insertDraft(null, { json: '{}', baseRevisionId: r1.RevisionId, actorId: null }), (e) => e.status === 409);
  assert.equal(await repo.updateDraft(null, { json: '{}', baseVersion: 9, baseRevisionId: r1.RevisionId, restoredFrom: null, actorId: 1 }), 0);
  assert.equal(await repo.updateDraft(null, { json: '{"a":1}', baseVersion: 1, baseRevisionId: r2.RevisionId, restoredFrom: r1.RevisionId, actorId: 1 }), 1);
  const d = await repo.getDraft(null, { lock: true });
  assert.deepEqual([d.Version, d.BaseRevisionId, d.RestoredFromRevisionId, d.DocumentJson], [2, r2.RevisionId, r1.RevisionId, '{"a":1}']);
  repo.seedMedia([{ MediaId: 3, ArchivedAt: null }]);
  assert.deepEqual(await repo.mediaStatus(null, [3, 4]), [{ MediaId: 3, ArchivedAt: null, DisplayName: null }]);
  assert.deepEqual(await repo.mediaStatus(null, []), []);
  await repo.replaceUsage(null, 'revision', r2.RevisionId, [3, 4, 3]);
  assert.deepEqual(repo.usage('revision', r2.RevisionId), [3]);
  await assert.rejects(repo.replaceUsage(null, 'revision', null, [3]));
  const rev = await repo.getRevision(null, r2.RevisionId);
  assert.equal(rev.Summary, 'b');
  assert.equal(await repo.getRevision(null, 999), null);
});

test('siteRepo SQL binds every value and locks with a literal hint', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '../server/repositories/siteRepo.js'), 'utf8');
  assert.match(src, /WITH \(UPDLOCK, HOLDLOCK\)/);
  for (const m of src.matchAll(/`([^`]*)`/g)) assert.doesNotMatch(m[1], /\$\{/, 'no interpolation in siteRepo SQL');
});

test('publicSite removes hidden sections and their text', async () => {
  const w = world();
  await w.site.ensureInitialized();
  const { defaultSite } = await loadContent();
  const doc = defaultSite();
  doc.pages[0].sections.push({ id: 'secsecr1', type: 'banner', hidden: true, settings: { heading: 'Secret launch zq7x', text: '' }, style: { background: 'none', align: 'left', spacing: 'medium', width: 'normal', tone: 'light' } });
  await publishDirect(w, doc);
  const text = JSON.stringify(await w.site.publicSite());
  assert.ok(!text.includes('secsecr1'));
  assert.ok(!text.includes('Secret launch zq7x'));
});

test('publicSite prunes navigation that targets removed pages or sections', async () => {
  const w = world();
  await w.site.ensureInitialized();
  const { defaultSite } = await loadContent();
  const doc = defaultSite();
  const seo = { title: '', description: '', image: null, noindex: false };
  doc.pages.push({ id: 'pgabout1', slug: 'about', title: 'About', kind: 'content', status: 'hidden', seo, sections: [] });
  doc.pages.push({ id: 'pgteam01', slug: 'team', title: 'Team', kind: 'content', status: 'published', seo, sections: [] });
  doc.pages[0].sections.find((s) => s.id === 'secstep1').hidden = true;
  doc.navigation.header.push({ id: 'nvabout1', label: 'About', link: { kind: 'page', pageId: 'pgabout1' } });
  doc.navigation.header.push({
    id: 'nvmore01', label: 'More', link: { kind: 'page', pageId: 'pgteam01' },
    children: [{ id: 'nvabout2', label: 'About us', link: { kind: 'page', pageId: 'pgabout1' } }, { id: 'nvteam01', label: 'Team', link: { kind: 'page', pageId: 'pgteam01' } }],
  });
  doc.navigation.footer.columns.push({ id: 'colinfo1', heading: 'Info', links: [
    { id: 'nvabout3', label: 'About', link: { kind: 'page', pageId: 'pgabout1' } },
    { id: 'nvhow002', label: 'How', link: { kind: 'anchor', sectionId: 'secstep1' } },
    { id: 'nvteam02', label: 'Team', link: { kind: 'page', pageId: 'pgteam01' } },
  ] });
  await publishDirect(w, doc);
  const nav = (await w.site.publicSite()).document.navigation;
  assert.deepEqual(nav.header.map((n) => n.id), ['nvmenu01', 'nvweek01', 'nvcont01', 'nvmore01']);
  assert.deepEqual(nav.header[3].children.map((n) => n.id), ['nvteam01']);
  assert.deepEqual(nav.footer.columns[0].links.map((n) => n.id), ['nvteam02']);
});

test('memory db refuses nested transactions instead of hanging', async () => {
  const w = world();
  await assert.rejects(w.db.tx(async () => w.db.tx(async () => 1)), /Nested transactions are not supported by the memory database\./);
  assert.equal(await w.db.tx(async () => 2), 2);
});

// ---------- Checkout honours the payment methods that are switched off ----------
const { CustomerPortalService } = require('../server/services/customerPortalService');
const { OrderService } = require('../server/services/orderService');

async function checkoutWorld(offMethods = []) {
  const w = world();
  await w.site.ensureInitialized(actor);
  const doc = JSON.parse((await w.repo.getRevision(null, await w.repo.getPointer(null, {}))).DocumentJson);
  doc.checkout.methods = doc.checkout.methods.map((m) => (offMethods.includes(m.method) ? { ...m, enabled: false } : m));
  await publishDirect(w, doc);
  const placed = [];
  const orderService = { placeOnline: async (a, c, input) => { placed.push(input); return { OrderId: 1 }; } };
  const portal = new CustomerPortalService({ db: {}, customers: { findByAccountId: async () => ({ CustomerId: 5 }) }, orderService, team: {}, site: w.site });
  return { w, portal, placed };
}

test('customer cannot use a switched-off method', async () => {
  const { portal, placed } = await checkoutWorld(['GCash']);
  await assert.rejects(portal.placeOrder({ AccountId: 9 }, { paymentMethod: 'GCash', items: [] }, 'ip'), (e) => {
    assert.equal(e.status, 400);
    assert.equal(e.details?.paymentMethod ?? e.fields?.paymentMethod, 'This payment method is not offered right now.');
    return true;
  });
  assert.equal(placed.length, 0, 'orderService is never reached');
  await portal.placeOrder({ AccountId: 9 }, { paymentMethod: 'Cash', items: [] }, 'ip');
  assert.equal(placed.length, 1);
});

test('a method missing from the published list is refused; non-string values fall through to order validation', async () => {
  const { w, portal, placed } = await checkoutWorld();
  const doc = JSON.parse((await w.repo.getRevision(null, await w.repo.getPointer(null, {}))).DocumentJson);
  doc.checkout.methods = doc.checkout.methods.filter((m) => m.method !== 'Bank Transfer');
  await publishDirect(w, doc);
  await rejects(portal.placeOrder({ AccountId: 9 }, { paymentMethod: 'Bank Transfer', items: [] }, 'ip'), 400);
  assert.equal(placed.length, 0);
  await rejects(portal.placeOrder({ AccountId: 9 }, { paymentMethod: 'Bitcoin', items: [] }, 'ip'), 400); // not listed
  await portal.placeOrder({ AccountId: 9 }, { paymentMethod: 7 }, 'ip'); // non-strings are left to order validation
  await portal.placeOrder({ AccountId: 9 }, null, 'ip');
  assert.equal(placed.length, 2);
});

test('admin manual order with the same method still works', async () => {
  await checkoutWorld(['GCash']); // GCash is off on the site
  const inserted = [];
  const t = { one: async () => ({ x: 1 }), query: async (sql) => (/FROM dbo\.ProductVariants v/.test(sql) ? [{ VariantId: 1, Label: '20 Pax', Pax: 20, Price: '2520.00', ProductId: 10, ProductName: 'Teriyaki Chicken', MinQuantity: 1 }] : []) };
  const orders = { insert: async (_, o) => { inserted.push(o); return { OrderId: 1, OrderNo: 'FTC-1' }; }, detail: async () => ({ OrderId: 1 }) };
  const svc = new OrderService({ db: { tx: async (fn) => fn(t) }, orders, inventory: {}, settings: { getInt: async () => 24, getDecimal: async () => 14 }, audit: { record: async () => {} } });
  await svc.placeManual({ AccountId: 1, Role: 'admin' }, { deliveryAt: new Date(Date.now() + 3 * 86400000).toISOString(), deliveryAddress: '12 President St, Novaliches', customerId: 5, paymentMethod: 'GCash', items: [{ variantId: 1, quantity: 1 }] });
  assert.equal(inserted[0].paymentMethod, 'GCash');
});

test('the SQL repository never binds a media id above the INT range (CAST would overflow)', async () => {
  const { siteRepo } = require('../server/repositories/siteRepo');
  const seen = [];
  const exec = { query: async (_sql, params) => { seen.push(JSON.parse(params.ids.v)); return []; } };
  await siteRepo.mediaStatus(exec, [5, 2147483647, 2147483648, 9007199254740991]);
  await siteRepo.mediaUsage(exec, [2147483648, 7]);
  assert.deepEqual(seen, [[5, 2147483647], [7]]);
  const memory = createMemorySiteRepo();
  memory.seedMedia([{ MediaId: 2147483647, ArchivedAt: null }]);
  assert.equal((await memory.mediaStatus(null, [2147483647, 2147483648])).length, 1);
});

test('checkout logs a distinct error when the site content cannot be read, then refuses the order', async () => {
  const logged = [];
  const logger = { error: (...a) => logged.push(a.join(' ')) };
  const site = { publicSite: async () => { throw new Error('database unreachable'); } };
  const placed = [];
  const orderService = { placeOnline: async (a, c, input) => { placed.push(input); return { OrderId: 1 }; } };
  const portal = new CustomerPortalService({ db: {}, customers: { findByAccountId: async () => ({ CustomerId: 5 }) }, orderService, team: {}, site, logger });
  await assert.rejects(portal.placeOrder({ AccountId: 9 }, { paymentMethod: 'Cash', items: [] }, 'ip'), /database unreachable/);
  assert.equal(placed.length, 0);
  assert.equal(logged.length, 1);
  assert.match(logged[0], /^\[checkout\] site content unavailable/);
  assert.match(logged[0], /database unreachable/);
});

test('publicSite turns links to unpublished pages and hidden sections into plain text, everywhere', async () => {
  const w = world();
  await w.site.ensureInitialized();
  const { defaultSite, validateDocument, SECTION_TYPES } = await loadContent();
  const doc = defaultSite();
  const seo = { title: '', description: '', image: null, noindex: false };
  const toHidden = { kind: 'page', pageId: 'pgabout1' };
  const toHiddenSection = { kind: 'anchor', sectionId: 'sechide1' };
  const toTeam = { kind: 'page', pageId: 'pgteam01' };
  doc.pages.push({ id: 'pgabout1', slug: 'about', title: 'About', kind: 'content', status: 'hidden', seo, sections: [] });
  doc.pages.push({
    id: 'pgteam01', slug: 'team', title: 'Team', kind: 'content', status: 'published', seo,
    sections: [
      { id: 'secctaa1', type: 'cta', hidden: false, style: {}, settings: { ...SECTION_TYPES.cta.defaults(), buttons: [
        { label: 'About', link: toHidden, style: 'primary' }, { label: 'Team', link: toTeam, style: 'outline' }] } },
      { id: 'sechide1', type: 'richText', hidden: true, style: {}, settings: { heading: 'Hidden', body: [] } },
      { id: 'secrich2', type: 'richText', hidden: false, style: {}, settings: { heading: '', body: [{ type: 'p', children: [
        { text: 'See ' }, { text: 'about', link: toHidden }, { text: ' or ' }, { text: 'below', link: toHiddenSection }, { text: ' or ' }, { text: 'the team', link: toTeam }] }] } },
    ],
  });
  doc.settings.announcement = { enabled: true, text: 'Read about us', link: toHidden, tone: 'info' };
  const checked = validateDocument(doc);
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  await publishDirect(w, checked.value);

  const pub = (await w.site.publicSite()).document;
  const team = pub.pages.find((p) => p.id === 'pgteam01');
  assert.deepEqual(team.sections.map((s) => s.id), ['secctaa1', 'secrich2']);
  assert.deepEqual(team.sections[0].settings.buttons.map((b) => b.link), [null, toTeam]);
  assert.deepEqual(team.sections[1].settings.body[0].children.map((r) => r.link ?? null), [null, null, null, null, null, toTeam]);
  assert.equal(team.sections[1].settings.body[0].children[1].text, 'about', 'the words stay');
  assert.equal(pub.settings.announcement.link, null);
  assert.equal(pub.settings.announcement.text, 'Read about us');
  assert.ok(!JSON.stringify(pub).includes('pgabout1'), 'nothing points at the unpublished page');
  assert.ok(!JSON.stringify(pub).includes('sechide1'), 'nothing points at the hidden section');
});
