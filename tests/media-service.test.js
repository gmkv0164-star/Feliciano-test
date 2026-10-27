'use strict';
// Task 19: the media library service, its storage and its routes.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { MediaService } = require('../server/services/mediaService');
const { SiteService } = require('../server/services/siteService');
const { createMemoryMediaRepo } = require('../server/repositories/memoryMediaRepo');
const { createMemorySiteRepo, createMemoryDb } = require('../server/repositories/memorySiteRepo');
const { createMemoryStore, createDiskStore } = require('../server/infra/mediaStore');
const { startServer, sessions, stubServices } = require('./helpers/harness');
const { buildRoutes } = require('../server/routes');
const { MEDIA_LIMITS } = require('../server/services/mediaFormat');

const actor = { AccountId: 4, Role: 'superadmin', LoginId: 'superadmin.a1234@gmail.com' };
const STORED = /^[0-9a-f]{32}\.(png|jpg|webp|gif|mp4)$/;

const ascii = (s) => Buffer.from(s, 'latin1');
const u32be = (n) => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const png = (w, h) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), u32be(13), ascii('IHDR'), u32be(w), u32be(h), Buffer.from([8, 6, 0, 0, 0])]);
const gif = (w, h) => { const b = Buffer.alloc(13); b.write('GIF89a', 0, 'latin1'); b.writeUInt16LE(w, 6); b.writeUInt16LE(h, 8); return b; };
const mp4 = () => Buffer.concat([u32be(24), ascii('ftyp'), ascii('isom'), u32be(0), ascii('isom'), ascii('mp42')]);
const SVG = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');

function fakeAudit() {
  let entries = [];
  return {
    get entries() { return entries; },
    async record(_, e) { entries.push(e); },
    snapshot() { return structuredClone(entries); },
    restore(saved) { entries = structuredClone(saved); },
  };
}

function world({ store = createMemoryStore(), wrapRepo = (r) => r } = {}) {
  const mediaRepo = createMemoryMediaRepo();
  const siteRepo = createMemorySiteRepo({ media: mediaRepo });
  const audit = fakeAudit();
  const db = createMemoryDb(siteRepo, mediaRepo, audit);
  const site = new SiteService({ db, repo: siteRepo, audit });
  const media = new MediaService({ db, repo: wrapRepo(mediaRepo), store, audit, site: siteRepo });
  return { mediaRepo, siteRepo, audit, db, site, media, store };
}

const rejects = (promise, status, code) => assert.rejects(promise, (e) => {
  assert.equal(e.status, status, e.message);
  if (code) assert.equal(e.code, code);
  return true;
});

async function edit(w, change) {
  const d = await w.site.getDraft();
  change(d.document);
  await w.site.saveDraft(actor, { document: d.document, baseVersion: d.version });
}
async function publishNow(w) {
  const d = await w.site.getDraft();
  return w.site.publish(actor, { draftVersion: d.version, expectedRevisionId: d.publishedRevisionId, confirm: true });
}
const useImage = (id) => (doc) => { doc.pages[0].sections[0].settings.images[0] = { mediaId: id, alt: 'Tray' }; };
const dropImage = (doc) => { doc.pages[0].sections[0].settings.images[0] = { asset: '/assets/hero.jpg', alt: 'Tray' }; };
const readAll = async (stream) => { const chunks = []; for await (const c of stream) chunks.push(c); return Buffer.concat(chunks); };

test('upload stores a random name and records dimensions', async () => {
  const w = world();
  const buf = png(640, 480);
  const row = await w.media.upload(actor, { buffer: buf, declaredType: 'image/png', name: 'Tray photo.png', folder: 'Trays', alt: 'A tray' }, '127.0.0.1');
  assert.ok(Number.isInteger(row.MediaId));
  assert.match(row.StoredName, STORED);
  assert.ok(!row.StoredName.includes('Tray'));
  assert.equal(row.Mime, 'image/png');
  assert.equal(row.Width, 640);
  assert.equal(row.Height, 480);
  assert.equal(row.Bytes, buf.length);
  assert.equal(row.Sha256, crypto.createHash('sha256').update(buf).digest('hex'));
  assert.equal(row.OriginalName, 'Tray photo.png');
  assert.equal(row.DisplayName, 'Tray photo');
  assert.equal(row.Folder, 'Trays');
  assert.equal(row.AltText, 'A tray');
  assert.equal(row.UploadedByAccountId, actor.AccountId);
  assert.ok(await w.store.exists(row.StoredName));
  assert.deepEqual(await readAll(await w.store.stream(row.StoredName)), buf);
  const second = await w.media.upload(actor, { buffer: buf, declaredType: 'image/png', name: 'Tray photo.png' }, null);
  assert.notEqual(second.StoredName, row.StoredName);
  assert.deepEqual(w.audit.entries.map((e) => e.action), ['media.upload', 'media.upload']);
  assert.equal(w.audit.entries[0].entityId, row.MediaId);
});

test('SVG and mismatched types are refused', async () => {
  const w = world();
  const fileError = (e) => { assert.equal(e.status, 400); assert.equal(e.code, 'VALIDATION_FAILED'); assert.deepEqual(e.details, { file: 'This file type is not allowed.' }); return true; };
  await assert.rejects(w.media.upload(actor, { buffer: SVG, declaredType: 'image/png', name: 'x.png' }), fileError);
  await assert.rejects(w.media.upload(actor, { buffer: SVG, declaredType: 'image/svg+xml', name: 'x.svg' }), fileError);
  await assert.rejects(w.media.upload(actor, { buffer: Buffer.from('hello'), declaredType: 'image/jpeg' }), fileError);
  // Sniffed family differs from the declared family.
  await assert.rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'video/mp4' }), fileError);
  await assert.rejects(w.media.upload(actor, { buffer: mp4(), declaredType: 'image/png' }), fileError);
  // Over the family limit, judged by the sniffed type.
  const big = Buffer.concat([png(4, 4), Buffer.alloc(MEDIA_LIMITS.image)]);
  await rejects(w.media.upload(actor, { buffer: big, declaredType: 'image/png' }), 413);
  // Query fields are validated.
  await rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'x'.repeat(201) }), 400, 'VALIDATION_FAILED');
  await rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', folder: 'f'.repeat(61) }), 400, 'VALIDATION_FAILED');
  await rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', alt: 'a'.repeat(301) }), 400, 'VALIDATION_FAILED');
  await rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'bad\u0007name' }), 400, 'VALIDATION_FAILED');
  assert.equal(w.store.size(), 0);
  assert.equal((await w.media.list({})).total, 0);
  assert.equal(w.audit.entries.length, 0);
});

test('the sniffed MIME is stored, never the declared one', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: gif(8, 8), declaredType: 'image/png', name: 'claims-png.png' });
  assert.equal(row.Mime, 'image/gif');
  assert.match(row.StoredName, /\.gif$/);
  assert.equal((await w.media.open(row.MediaId)).mime, 'image/gif');
  const video = await w.media.upload(actor, { buffer: mp4(), declaredType: 'video/mp4', name: 'clip.mp4' });
  assert.equal(video.Mime, 'video/mp4');
  assert.equal(video.Width, null);
});

test('a failed insert leaves no file behind', async () => {
  const w = world({ wrapRepo: (r) => ({ ...r, insert: async () => { throw new Error('insert failed'); } }) });
  await assert.rejects(w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png' }), /insert failed/);
  assert.equal(w.store.size(), 0);
  assert.equal(w.audit.entries.length, 0);
});

test('delete is refused while the draft or live site uses the asset', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'a.png' });
  await rejects(w.media.remove(actor, row.MediaId, {}), 400, 'VALIDATION_FAILED');
  await edit(w, useImage(row.MediaId));
  await assert.rejects(w.media.remove(actor, row.MediaId, { confirm: true }), (e) => {
    assert.equal(e.status, 409); assert.equal(e.code, 'MEDIA_IN_USE'); assert.deepEqual(e.details, { draft: true, live: false }); return true;
  });
  await publishNow(w);
  await assert.rejects(w.media.remove(actor, row.MediaId, { confirm: true }), (e) => e.code === 'MEDIA_IN_USE' && e.details.draft === true && e.details.live === true);
  // Out of the draft but still live.
  await edit(w, dropImage);
  await assert.rejects(w.media.remove(actor, row.MediaId, { confirm: true }), (e) => e.code === 'MEDIA_IN_USE' && e.details.draft === false && e.details.live === true);
  const listed = (await w.media.list({})).rows.find((r) => r.MediaId === row.MediaId);
  assert.deepEqual(listed.usage, { draft: false, live: true, revisions: 1 });
  assert.ok(await w.store.exists(row.StoredName));
});

test('asset used only by an old revision is archived, file kept, restore still reports it', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'old.png' });
  await edit(w, useImage(row.MediaId));
  const old = await publishNow(w);
  await edit(w, dropImage);
  await publishNow(w);
  assert.deepEqual((await w.media.list({})).rows[0].usage, { draft: false, live: false, revisions: 1 });
  assert.deepEqual(await w.media.remove(actor, row.MediaId, { confirm: true }, '127.0.0.1'), { archived: true });
  assert.ok(await w.store.exists(row.StoredName), 'file kept');
  assert.equal((await w.media.list({})).total, 0, 'archived rows hidden by default');
  const withArchived = await w.media.list({ archived: '1' });
  assert.equal(withArchived.total, 1);
  assert.ok(withArchived.rows[0].ArchivedAt);
  assert.ok(await w.media.open(row.MediaId), 'archived media is still served');
  const d = await w.site.getDraft();
  const restored = await w.site.restore(actor, old.revisionId, { baseVersion: d.version, confirm: true });
  assert.deepEqual(restored.archivedMedia, [row.MediaId]);
  assert.equal(w.audit.entries.filter((e) => e.action === 'media.archive').length, 1);
  // Archived media blocks publishing (the uploaded row is what publish validation sees).
  await rejects(publishNow(w), 400, 'VALIDATION_FAILED');
});

test('unused asset is deleted with its file', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png' });
  assert.deepEqual(await w.media.remove(actor, row.MediaId, { confirm: true }), { deleted: true });
  assert.equal(await w.store.exists(row.StoredName), false);
  assert.equal(await w.media.open(row.MediaId), null);
  assert.equal((await w.media.list({ archived: '1' })).total, 0);
  await rejects(w.media.remove(actor, row.MediaId, { confirm: true }), 404);
  assert.ok(w.audit.entries.some((e) => e.action === 'media.delete' && e.entityId === row.MediaId));
});

test('replace keeps the id so references remain valid', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'a.png', alt: 'Kept' });
  await edit(w, useImage(row.MediaId));
  const next = gif(30, 20);
  const replaced = await w.media.replace(actor, row.MediaId, { buffer: next, declaredType: 'image/gif' }, '127.0.0.1');
  assert.equal(replaced.MediaId, row.MediaId);
  assert.equal(replaced.Mime, 'image/gif');
  assert.equal(replaced.Width, 30);
  assert.equal(replaced.Height, 20);
  assert.equal(replaced.AltText, 'Kept');
  assert.notEqual(replaced.StoredName, row.StoredName);
  assert.equal(await w.store.exists(row.StoredName), false, 'old file removed');
  assert.deepEqual(await readAll((await w.media.open(row.MediaId)).stream), next);
  assert.equal(await publishNow(w).then(() => true), true, 'the draft reference is still valid');
  // Family must match the existing row.
  await assert.rejects(w.media.replace(actor, row.MediaId, { buffer: mp4(), declaredType: 'video/mp4' }), (e) => e.status === 400 && !!e.details.file);
  await rejects(w.media.replace(actor, 999, { buffer: png(2, 2), declaredType: 'image/png' }), 404);
  assert.ok(w.audit.entries.some((e) => e.action === 'media.replace'));
});

test('replace keeps the old file on disk (and logs it) when earlier published versions used the item', async () => {
  const w = world();
  const logged = [];
  w.media.logger = { info: (...a) => logged.push(a.join(' ')), error: (...a) => logged.push(a.join(' ')) };
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'old.png' });
  await edit(w, useImage(row.MediaId));
  await publishNow(w);
  const replaced = await w.media.replace(actor, row.MediaId, { buffer: gif(8, 8), declaredType: 'image/gif' });
  assert.ok(await w.store.exists(row.StoredName), 'the old file stays');
  assert.ok(await w.store.exists(replaced.StoredName));
  assert.equal(logged.length, 1);
  assert.match(logged[0], new RegExp(row.StoredName));
  const audit = w.audit.entries.find((e) => e.action === 'media.replace');
  assert.equal(audit.summary.keptOldFile, row.StoredName);
});

test('un-archive: PATCH { Archived: false } brings an archived item back, audited, and unblocks publishing', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'old.png' });
  await edit(w, useImage(row.MediaId));
  const old = await publishNow(w);
  await edit(w, dropImage);
  await publishNow(w);
  await w.media.remove(actor, row.MediaId, { confirm: true });
  const d = await w.site.getDraft();
  const restored = await w.site.restore(actor, old.revisionId, { baseVersion: d.version, confirm: true });
  assert.deepEqual(restored.archivedNames, ['old'], 'restore names what is archived');
  const check = await w.site.validateDraft();
  assert.match(check.errors['media.archived'] || '', /"old"/, 'the publish dialog can show it before publishing');
  await rejects(publishNow(w), 400, 'VALIDATION_FAILED');

  await rejects(w.media.update(actor, row.MediaId, { Archived: true }), 400, 'VALIDATION_FAILED');
  await rejects(w.media.update(actor, row.MediaId, { Archived: 'no' }), 400, 'VALIDATION_FAILED');
  const back = await w.media.update(actor, row.MediaId, { Archived: false }, '127.0.0.1');
  assert.equal(back.ArchivedAt, null);
  assert.equal((await w.media.list({})).total, 1, 'listed again');
  const entries = w.audit.entries.filter((e) => e.action === 'media.unarchive');
  assert.equal(entries.length, 1);
  assert.equal(entries[0].entityId, row.MediaId);
  assert.equal(entries[0].ip, '127.0.0.1');
  assert.deepEqual((await w.site.validateDraft()).errors, {});
  await publishNow(w);

  // Not archived: nothing to do, nothing audited. Other fields still save alongside.
  const again = await w.media.update(actor, row.MediaId, { Archived: false, AltText: 'Tray' });
  assert.equal(again.AltText, 'Tray');
  assert.equal(w.audit.entries.filter((e) => e.action === 'media.unarchive').length, 1);
});

test('validateDraft lists missing media too', async () => {
  const w = world();
  await edit(w, useImage(4321));
  const check = await w.site.validateDraft();
  assert.match(check.errors['media.missing'] || '', /4321/);
});

test('rename/alt update rejects unknown fields', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'a.png' });
  await assert.rejects(w.media.update(actor, row.MediaId, { DisplayName: 'x', StoredName: '../../etc/passwd' }), (e) => e.status === 400 && e.details.StoredName === 'Unknown field.' && !('DisplayName' in e.details));
  await assert.rejects(w.media.update(actor, row.MediaId, { Mime: 'text/html' }), (e) => e.status === 400 && e.details.Mime === 'Unknown field.');
  await rejects(w.media.update(actor, row.MediaId, { DisplayName: 'x'.repeat(121) }), 400, 'VALIDATION_FAILED');
  const updated = await w.media.update(actor, row.MediaId, { DisplayName: 'Hero tray', AltText: 'Chicken tray', Folder: 'Hero', Tags: 'tray, chicken' }, '127.0.0.1');
  assert.equal(updated.DisplayName, 'Hero tray');
  assert.equal(updated.AltText, 'Chicken tray');
  assert.equal(updated.Folder, 'Hero');
  assert.equal(updated.Tags, 'tray, chicken');
  assert.equal(updated.StoredName, row.StoredName);
  assert.ok(w.audit.entries.some((e) => e.action === 'media.update'));
  await rejects(w.media.update(actor, 999, { DisplayName: 'x' }), 404);
});

test('list searches, filters by folder and type, and pages', async () => {
  const w = world();
  await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'Chicken tray.png', folder: 'Trays' });
  await w.media.upload(actor, { buffer: gif(4, 4), declaredType: 'image/gif', name: 'Logo.gif', folder: 'Brand', alt: 'Feliciano logo' });
  await w.media.upload(actor, { buffer: mp4(), declaredType: 'video/mp4', name: 'Kitchen.mp4', folder: 'Trays' });
  assert.equal((await w.media.list({})).total, 3);
  assert.deepEqual((await w.media.list({ q: 'chicken' })).rows.map((r) => r.DisplayName), ['Chicken tray']);
  assert.deepEqual((await w.media.list({ q: 'feliciano' })).rows.map((r) => r.DisplayName), ['Logo']);
  assert.equal((await w.media.list({ q: '%' })).total, 0, 'LIKE wildcards are literal');
  assert.equal((await w.media.list({ folder: 'Trays' })).total, 2);
  assert.deepEqual((await w.media.list({ type: 'video' })).rows.map((r) => r.Mime), ['video/mp4']);
  assert.equal((await w.media.list({ type: 'image' })).total, 2);
  const p = await w.media.list({ page: '2', pageSize: '2' });
  assert.equal(p.rows.length, 1); assert.equal(p.page, 2); assert.equal(p.pageSize, 2);
  assert.equal((await w.media.list({ pageSize: '1000' })).pageSize, 100);
  assert.equal((await w.media.list({ pageSize: '0', page: '-3' })).pageSize, 1);
  await rejects(w.media.list({ type: 'pdf' }), 400, 'VALIDATION_FAILED');
  for (const r of (await w.media.list({})).rows) assert.deepEqual(r.usage, { draft: false, live: false, revisions: 0 });
});

test('disk store: root created on first write, names are checked, remove is idempotent', async () => {
  const root = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'media-')), 'nested', 'media');
  const store = createDiskStore(root);
  assert.equal(fs.existsSync(root), false);
  const name = `${'a'.repeat(32)}.png`;
  await store.put(name, png(2, 2));
  assert.ok(fs.existsSync(path.join(root, name)));
  assert.equal(await store.exists(name), true);
  assert.deepEqual(await readAll(await store.stream(name)), png(2, 2));
  await assert.rejects(store.put('../escape.png', png(2, 2)));
  await assert.rejects(store.put(`${'a'.repeat(32)}.svg`, SVG));
  assert.equal(await store.stream(`${'b'.repeat(32)}.png`), null);
  await store.remove(name);
  await store.remove(name);
  assert.equal(await store.exists(name), false);
  fs.rmSync(path.dirname(path.dirname(root)), { recursive: true, force: true });
});

// ---- over HTTP ----

function rawCall(base, method, urlPath, { as = 'superadmin', type, body, csrf } = {}) {
  const headers = {};
  if (as) { headers.cookie = `fts_sid=${as}`; if (method !== 'GET') headers['x-csrf-token'] = csrf || sessions[as].csrf; }
  if (type) headers['content-type'] = type;
  return fetch(base + urlPath, { method, headers, body });
}

async function httpWorld() {
  const w = world();
  const stub = stubServices();
  const services = new Proxy({ media: w.media, site: w.site }, { get: (t, k) => (k in t ? t[k] : stub[k]) });
  const srv = await startServer({ services, media: w.media });
  return { ...w, srv };
}

test('/media/:id serves with nosniff and stored type; unknown → 404 over HTTP', async () => {
  const w = await httpWorld();
  try {
    const buf = gif(10, 10);
    const up = await rawCall(w.srv.base, 'POST', '/api/m/media?name=Logo.gif&folder=Brand&alt=Logo', { type: 'image/png', body: buf });
    assert.equal(up.status, 201);
    const row = await up.json();
    assert.equal(row.Mime, 'image/gif');
    const res = await fetch(`${w.srv.base}/media/${row.MediaId}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'image/gif');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('cache-control'), 'public, max-age=300');
    assert.equal(res.headers.get('content-disposition'), 'inline');
    assert.equal(res.headers.get('content-length'), String(buf.length));
    assert.ok(res.headers.get('content-security-policy'), 'security headers still applied');
    assert.deepEqual(Buffer.from(await res.arrayBuffer()), buf);
    const head = await fetch(`${w.srv.base}/media/${row.MediaId}`, { method: 'HEAD' });
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(buf.length));
    const missing = await fetch(`${w.srv.base}/media/999`);
    assert.equal(missing.status, 404);
    assert.match(missing.headers.get('content-type'), /^text\/plain/);
    assert.equal((await fetch(`${w.srv.base}/media/0012345678`)).status, 404);
    // File gone from the store: 404 rather than an error.
    await w.store.remove(row.StoredName);
    assert.equal((await fetch(`${w.srv.base}/media/${row.MediaId}`)).status, 404);
    assert.equal((await fetch(`${w.srv.base}/media/${row.MediaId}`, { method: 'POST' })).status, 405);
  } finally { await w.srv.close(); }
});

test('upload refusals over HTTP', async () => {
  const w = await httpWorld();
  try {
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'image/svg+xml', body: SVG })).status, 415);
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'text/html', body: '<p>x</p>' })).status, 415);
    const svgAsPng = await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'image/png', body: SVG });
    assert.equal(svgAsPng.status, 400);
    assert.deepEqual((await svgAsPng.json()).error.details, { file: 'This file type is not allowed.' });
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'video/mp4', body: png(2, 2) })).status, 400);
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { as: 'admin', type: 'image/png', body: png(2, 2) })).status, 403);
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { as: null, type: 'image/png', body: png(2, 2) })).status, 401);
    assert.equal((await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'image/png', body: png(2, 2), csrf: 'wrong' })).status, 403);
    const tooBig = await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'image/png', body: Buffer.concat([png(2, 2), Buffer.alloc(MEDIA_LIMITS.image)]) });
    assert.equal(tooBig.status, 413);
    assert.equal(w.store.size(), 0);
  } finally { await w.srv.close(); }
});

test('media routes over HTTP: list, patch, replace, delete', async () => {
  const w = await httpWorld();
  try {
    const row = await (await rawCall(w.srv.base, 'POST', '/api/m/media?name=a.png', { type: 'image/png', body: png(4, 4) })).json();
    const list = await (await rawCall(w.srv.base, 'GET', '/api/m/media?q=a')).json();
    assert.equal(list.total, 1);
    assert.deepEqual(list.rows[0].usage, { draft: false, live: false, revisions: 0 });
    const patched = await w.srv.call('PATCH', `/api/m/media/${row.MediaId}`, { as: 'superadmin', body: { AltText: 'New alt' } });
    assert.equal(patched.status, 200);
    assert.equal(patched.json.AltText, 'New alt');
    assert.equal((await w.srv.call('PATCH', `/api/m/media/${row.MediaId}`, { as: 'superadmin', body: { Bytes: 1 } })).status, 400);
    assert.equal((await w.srv.call('PATCH', `/api/m/media/${row.MediaId}`, { as: 'admin', body: { Archived: false } })).status, 403, 'un-archive is superadmin only');
    assert.equal((await w.srv.call('PATCH', `/api/m/media/${row.MediaId}`, { as: 'superadmin', body: { Archived: false } })).status, 200);
    const put = await rawCall(w.srv.base, 'PUT', `/api/m/media/${row.MediaId}/file`, { type: 'image/gif', body: gif(9, 9) });
    assert.equal(put.status, 200);
    assert.equal((await put.json()).MediaId, row.MediaId);
    assert.equal((await fetch(`${w.srv.base}/media/${row.MediaId}`)).headers.get('content-type'), 'image/gif');
    assert.equal((await w.srv.call('DELETE', `/api/m/media/${row.MediaId}`, { as: 'superadmin', body: {} })).status, 400);
    const del = await w.srv.call('DELETE', `/api/m/media/${row.MediaId}`, { as: 'superadmin', body: { confirm: true } });
    assert.equal(del.status, 200);
    assert.deepEqual(del.json, { deleted: true });
    assert.equal((await fetch(`${w.srv.base}/media/${row.MediaId}`)).status, 404);
  } finally { await w.srv.close(); }
});

test('R21: a maxBytes function returning a non-finite or non-positive cap fails closed with 500', async () => {
  let handled = 0;
  const route = (pathName, cap) => ({
    method: 'POST', path: pathName, auth: 'management',
    opts: { rawBody: { maxBytes: () => cap, types: ['image/png'] } },
    handler: () => { handled++; return { ok: true }; },
  });
  const srv = await startServer({ routes: [route('/api/m/r21/nan', NaN), route('/api/m/r21/inf', Infinity), route('/api/m/r21/zero', 0), route('/api/m/r21/neg', -5), route('/api/m/r21/str', '100')] });
  try {
    for (const p of ['nan', 'inf', 'zero', 'neg', 'str']) {
      const res = await rawCall(srv.base, 'POST', `/api/m/r21/${p}`, { type: 'image/png', body: png(2, 2) });
      assert.equal(res.status, 500, p);
      assert.equal((await res.json()).error.code, 'INTERNAL');
    }
    assert.equal(handled, 0);
  } finally { await srv.close(); }
});

test('routes: media rows are registered before the generic resource block', () => {
  const routes = buildRoutes(stubServices());
  const idx = (m, p) => routes.findIndex((r) => r.method === m && r.path === p);
  const generic = idx('GET', '/api/m/:resource');
  for (const [m, p] of [['GET', '/api/m/media'], ['POST', '/api/m/media'], ['PATCH', '/api/m/media/:id'], ['PUT', '/api/m/media/:id/file'], ['DELETE', '/api/m/media/:id']]) {
    const i = idx(m, p);
    assert.ok(i >= 0 && i < generic, `${m} ${p}`);
  }
  const upload = routes[idx('POST', '/api/m/media')];
  assert.deepEqual(upload.opts.rawBody.types, ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4']);
  assert.equal(upload.opts.rawBody.maxBytes('video/mp4'), MEDIA_LIMITS.video);
  assert.equal(upload.opts.rawBody.maxBytes('image/png'), MEDIA_LIMITS.image);
  assert.deepEqual(upload.auth, { resource: 'media', action: 'create' });
});

// ---- R22: locked usage check, byte ranges, rate limit, quieter audits ----

test('R22: remove reads usage with a lock inside the transaction', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png' });
  const calls = [];
  const spySite = { mediaUsage: (exec, list, opts) => { calls.push(opts); return w.siteRepo.mediaUsage(exec, list, opts); } };
  const media = new MediaService({ db: w.db, repo: w.mediaRepo, store: w.store, audit: w.audit, site: spySite });
  await media.list({});
  await media.remove(actor, row.MediaId, { confirm: true });
  assert.deepEqual(calls, [undefined, { lock: true }]);
  // The SQL repository uses a literal hint on dbo.SiteMediaUsage only when asked.
  const { siteRepo } = require('../server/repositories/siteRepo');
  const seen = [];
  const exec = { query: async (sql) => { seen.push(sql); return []; } };
  await siteRepo.mediaUsage(exec, [1]);
  await siteRepo.mediaUsage(exec, [1], { lock: true });
  assert.doesNotMatch(seen[0], /UPDLOCK/);
  assert.match(seen[1], /FROM dbo\.SiteMediaUsage u WITH \(UPDLOCK, HOLDLOCK\)/);
});

test('R22: removing an already archived item again adds no audit row', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png' });
  await edit(w, useImage(row.MediaId));
  await publishNow(w);
  await edit(w, dropImage);
  await publishNow(w);
  // Now only an old revision uses it... except the second publish is live and has no image.
  assert.deepEqual(await w.media.remove(actor, row.MediaId, { confirm: true }), { archived: true });
  const before = w.audit.entries.length;
  const archivedAt = (await w.mediaRepo.get(null, row.MediaId)).ArchivedAt;
  assert.deepEqual(await w.media.remove(actor, row.MediaId, { confirm: true }), { archived: true });
  assert.equal(w.audit.entries.length, before);
  assert.deepEqual((await w.mediaRepo.get(null, row.MediaId)).ArchivedAt, archivedAt);
});

test('R22: an update with no fields returns the row unchanged, without an audit row', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png', name: 'a.png' });
  const before = w.audit.entries.length;
  const same = await w.media.update(actor, row.MediaId, {});
  assert.deepEqual(same, row);
  assert.equal(w.audit.entries.length, before);
  await rejects(w.media.update(actor, 999, {}), 404);
});

test('R22: stores stream a byte range', async () => {
  const buf = Buffer.from('0123456789');
  const name = `${'c'.repeat(32)}.png`;
  const mem = createMemoryStore();
  await mem.put(name, buf);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'media-'));
  const disk = createDiskStore(root);
  await disk.put(name, buf);
  for (const store of [mem, disk]) {
    const s = await store.stream(name, { start: 2, end: 5 });
    assert.equal(s.bytes, 10, 'bytes is the whole file size');
    assert.equal((await readAll(s)).toString(), '2345');
    assert.equal((await readAll(await store.stream(name))).toString(), '0123456789');
  }
  fs.rmSync(root, { recursive: true, force: true });
});

test('R22: /media/:id honours a single byte range', async () => {
  const w = await httpWorld();
  try {
    const buf = gif(10, 10);
    const row = await (await rawCall(w.srv.base, 'POST', '/api/m/media', { type: 'image/gif', body: buf })).json();
    const url = `${w.srv.base}/media/${row.MediaId}`;
    const full = await fetch(url);
    assert.equal(full.headers.get('accept-ranges'), 'bytes');
    const r1 = await fetch(url, { headers: { range: 'bytes=0-3' } });
    assert.equal(r1.status, 206);
    assert.equal(r1.headers.get('content-range'), `bytes 0-3/${buf.length}`);
    assert.equal(r1.headers.get('content-length'), '4');
    assert.deepEqual(Buffer.from(await r1.arrayBuffer()), buf.subarray(0, 4));
    const r2 = await fetch(url, { headers: { range: 'bytes=6-' } });
    assert.equal(r2.status, 206);
    assert.equal(r2.headers.get('content-range'), `bytes 6-${buf.length - 1}/${buf.length}`);
    assert.deepEqual(Buffer.from(await r2.arrayBuffer()), buf.subarray(6));
    const r3 = await fetch(url, { headers: { range: 'bytes=-4' } });
    assert.equal(r3.status, 206);
    assert.deepEqual(Buffer.from(await r3.arrayBuffer()), buf.subarray(buf.length - 4));
    const r4 = await fetch(url, { headers: { range: 'bytes=5-1000' } });
    assert.equal(r4.status, 206);
    assert.equal(r4.headers.get('content-range'), `bytes 5-${buf.length - 1}/${buf.length}`);
    for (const bad of ['bytes=100-200', 'bytes=-0', `bytes=${buf.length}-`]) {
      const r = await fetch(url, { headers: { range: bad } });
      assert.equal(r.status, 416, bad);
      assert.equal(r.headers.get('content-range'), `bytes */${buf.length}`);
      assert.equal(r.headers.get('cache-control'), 'no-store', 'a 416 is never cached');
      await r.arrayBuffer();
    }
    const multi = await fetch(url, { headers: { range: 'bytes=0-1,4-5' } });
    assert.equal(multi.status, 200);
    assert.deepEqual(Buffer.from(await multi.arrayBuffer()), buf);
    const head = await fetch(url, { method: 'HEAD', headers: { range: 'bytes=0-1' } });
    assert.equal(head.status, 206);
    assert.equal(head.headers.get('content-length'), '2');
  } finally { await w.srv.close(); }
});

test('/media/:id has its own, larger allowance, separate from the API limiter', async () => {
  const w = world();
  const row = await w.media.upload(actor, { buffer: png(4, 4), declaredType: 'image/png' });
  const srv = await startServer({ services: stubServices(), media: w.media, config: { apiRateLimit: 2, mediaRateLimit: 4 } });
  try {
    const media = async () => { const r = await fetch(`${srv.base}/media/${row.MediaId}`); await r.arrayBuffer(); return r.status; };
    const codes = [];
    for (let i = 0; i < 4; i++) codes.push(await media());
    assert.deepEqual(codes, [200, 200, 200, 200], 'a page full of pictures does not use the API allowance');
    assert.equal((await srv.call('GET', '/api/m/media', { as: 'superadmin' })).status, 200, 'the API allowance is untouched');
    assert.equal(await media(), 429, 'the media allowance has its own cap');
    assert.equal((await srv.call('GET', '/api/m/media', { as: 'superadmin' })).status, 200);
    assert.equal((await srv.call('GET', '/api/m/media', { as: 'superadmin' })).status, 429);
  } finally { await srv.close(); }
});
