'use strict';
// The dashboard website card's data (public/js/console/site/siteStatus.js) with a stand-in API.
const test = require('node:test');
const assert = require('node:assert/strict');

const load = () => import('../public/js/console/site/siteStatus.js');
const row = (id, no, current = false) => ({ RevisionId: id, VersionNo: no, PublishedAt: '2026-10-27T02:00:00Z', isCurrent: current });

function fakeGet({ publishedRevisionId, pages, total, changes = { isEmpty: true }, media = { total: 3 }, fail = null }) {
  const calls = [];
  const get = async (path, q) => {
    calls.push(q?.page ? `${path}?page=${q.page}` : path);
    if (fail && path === fail) throw new Error('down');
    if (path === '/api/m/site/draft') return { publishedRevisionId, version: 4, document: {} };
    if (path === '/api/m/site/revisions') return { rows: pages[q.page - 1] || [], total, page: q.page, pageSize: q.pageSize };
    if (path === '/api/m/site/changes') return changes;
    if (path === '/api/m/media') return media;
    throw new Error(`unexpected ${path}`);
  };
  return { get, calls };
}

test('the live row on the first page is used, without fetching any document', async () => {
  const { loadWebsiteStatus } = await load();
  const { get, calls } = fakeGet({ publishedRevisionId: 12, pages: [[row(12, 9, true), row(11, 8)]], total: 2, changes: { isEmpty: false } });
  const s = await loadWebsiteStatus(get, { media: true });
  assert.equal(s.ok, true);
  assert.equal(s.live.VersionNo, 9);
  assert.equal(s.unpublished, true);
  assert.equal(s.mediaTotal, 3);
  assert.ok(!calls.some((c) => /revisions\/\d/.test(c)), 'no single-revision (document) request');
});

test('a live revision older than the first page is found on a later page by its id', async () => {
  const { loadWebsiteStatus, pickLiveRevision } = await load();
  const first = Array.from({ length: 100 }, (_, i) => row(500 - i, 300 - i));
  const second = [row(40, 3), row(39, 2)];
  const { get, calls } = fakeGet({ publishedRevisionId: 39, pages: [first, second], total: 102 });
  const s = await loadWebsiteStatus(get);
  assert.equal(s.ok, true);
  assert.equal(s.live.VersionNo, 2, 'the row named by publishedRevisionId, with its metadata');
  assert.equal(s.live.PublishedAt, '2026-10-27T02:00:00Z');
  assert.ok(calls.includes('/api/m/site/revisions?page=2'));
  assert.equal(s.mediaTotal, null, 'no media count when not asked');
  assert.equal(await pickLiveRevision({ rows: [row(1, 1)], total: 1, pageSize: 100 }, null, async () => { throw new Error('no'); }), null, 'nothing live');
});

test('a failing site request gives the error state', async () => {
  const { loadWebsiteStatus } = await load();
  for (const fail of ['/api/m/site/draft', '/api/m/site/revisions', '/api/m/site/changes']) {
    const { get } = fakeGet({ publishedRevisionId: 1, pages: [[row(1, 1, true)]], total: 1, fail });
    const s = await loadWebsiteStatus(get, { media: true });
    assert.equal(s.ok, false, fail);
    assert.equal(s.error.message, 'down');
  }
  const { get } = fakeGet({ publishedRevisionId: 1, pages: [[row(1, 1, true)]], total: 1, fail: '/api/m/media' });
  const s = await loadWebsiteStatus(get, { media: true });
  assert.equal(s.ok, true, 'the media count is optional');
  assert.equal(s.mediaTotal, null);
});
