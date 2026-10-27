'use strict';
// In-memory stand-in for siteRepo, used by tests and the preview server.
// It keeps the same method names, arguments and return values as the SQL repository, and models
// the parts of the schema the service relies on: the Id = 1 keys, the optimistic version check,
// VersionNo = max + 1, ISJSON checks, the media usage scope rule and immutable revision rows.
const { AsyncLocalStorage } = require('node:async_hooks');
const { conflict } = require('../core/errors');

const clone = (v) => (v === undefined ? undefined : structuredClone(v));
const validIds = (list) => [...new Set((list || []).filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647))];

function assertJson(json, table) {
  try { JSON.parse(json); } catch { throw conflict(`${table}.DocumentJson must be valid JSON.`); }
}

/**
 * `media` (optional) is a memory media repository: when given, its rows stand in for
 * dbo.MediaAssets, so an uploaded item is what publish validation and usage see, and the
 * built-in map filled by seedMedia() is not consulted.
 */
function createMemorySiteRepo({ media = null } = {}) {
  let state = { draft: null, pointer: null, revisions: [], usage: [], media: new Map(), nextRevisionId: 1 };
  const findMedia = (id) => (media ? media.peek(id) : state.media.get(id) || null);

  const repo = {
    async getDraft(_exec, _opts = {}) { return clone(state.draft); },

    async updateDraft(_exec, { json, baseVersion, baseRevisionId, restoredFrom, actorId }) {
      const d = state.draft;
      if (!d || d.Version !== baseVersion) return 0;
      assertJson(json, 'SiteDraft');
      Object.assign(d, {
        DocumentJson: json, Version: d.Version + 1, BaseRevisionId: baseRevisionId ?? null,
        RestoredFromRevisionId: restoredFrom ?? null, UpdatedByAccountId: actorId ?? null, UpdatedAt: new Date(),
      });
      return 1;
    },

    async insertDraft(_exec, { json, baseRevisionId, actorId }) {
      if (state.draft) throw conflict('That value already exists.');
      assertJson(json, 'SiteDraft');
      state.draft = { DocumentJson: json, Version: 1, BaseRevisionId: baseRevisionId ?? null, RestoredFromRevisionId: null, UpdatedByAccountId: actorId ?? null, UpdatedAt: new Date() };
    },

    async getPointer(_exec, _opts = {}) { return state.pointer ? state.pointer.CurrentRevisionId : null; },

    async setPointer(_exec, revisionId) {
      if (!state.pointer) return;
      if (!state.revisions.some((r) => r.RevisionId === revisionId)) throw conflict('This record is in use or refers to something that does not exist.');
      state.pointer = { CurrentRevisionId: revisionId, UpdatedAt: new Date() };
    },

    async insertPointer(_exec, revisionId) {
      if (state.pointer) throw conflict('That value already exists.');
      if (!state.revisions.some((r) => r.RevisionId === revisionId)) throw conflict('This record is in use or refers to something that does not exist.');
      state.pointer = { CurrentRevisionId: revisionId, UpdatedAt: new Date() };
    },

    async insertRevision(_exec, { json, summary, kind, sourceRevisionId, actorId }) {
      assertJson(json, 'SiteRevisions');
      if (!['initial', 'publish', 'restore'].includes(kind)) throw conflict('Unknown revision kind.');
      const RevisionId = state.nextRevisionId++;
      const VersionNo = state.revisions.reduce((m, r) => Math.max(m, r.VersionNo), 0) + 1;
      state.revisions.push({
        RevisionId, VersionNo, DocumentJson: json, Summary: String(summary || '').slice(0, 2000), SourceRevisionId: sourceRevisionId ?? null,
        Kind: kind, PublishedByAccountId: actorId ?? null, PublishedAt: new Date(),
      });
      return { RevisionId, VersionNo };
    },

    async getRevision(_exec, revisionId) { return clone(state.revisions.find((r) => r.RevisionId === revisionId) || null); },

    async listRevisions(_exec, { page = 1, pageSize = 25 } = {}) {
      const sorted = [...state.revisions].sort((a, b) => b.VersionNo - a.VersionNo);
      const rows = sorted.slice((page - 1) * pageSize, page * pageSize).map(({ DocumentJson, ...rest }) => clone(rest));
      return { rows, total: sorted.length };
    },

    async replaceUsage(_exec, scope, revisionId, mediaIds) {
      const rev = revisionId ?? null;
      if (!((scope === 'draft' && rev === null) || (scope === 'revision' && rev !== null))) throw conflict('Media usage scope and revision do not match.');
      state.usage = state.usage.filter((u) => !(u.Scope === scope && u.RevisionId === rev));
      for (const id of validIds(mediaIds)) if (findMedia(id)) state.usage.push({ Scope: scope, RevisionId: rev, MediaId: id });
    },

    async mediaStatus(_exec, mediaIds) {
      return validIds(mediaIds).filter((id) => findMedia(id)).sort((a, b) => a - b)
        .map((id) => ({ MediaId: id, ArchivedAt: clone(findMedia(id).ArchivedAt ?? null), DisplayName: findMedia(id).DisplayName ?? null }));
    },

    /** `{ lock }` is accepted for parity with the SQL repository; a single-threaded map needs no lock. */
    async mediaUsage(_exec, mediaIds, _opts = {}) {
      const live = state.pointer ? state.pointer.CurrentRevisionId : null;
      return validIds(mediaIds).map((id) => {
        const rows = state.usage.filter((u) => u.MediaId === id);
        return {
          MediaId: id,
          InDraft: rows.some((u) => u.Scope === 'draft') ? 1 : 0,
          InLive: rows.some((u) => u.Scope === 'revision' && u.RevisionId === live) ? 1 : 0,
          Revisions: rows.filter((u) => u.Scope === 'revision').length,
        };
      }).filter((r) => r.InDraft || r.InLive || r.Revisions);
    },

    // ---- test and preview helpers (not part of the SQL interface) ----
    /** Adds or replaces media rows: [{ MediaId, ArchivedAt }]. */
    seedMedia(rows) { for (const r of rows) state.media.set(r.MediaId, { MediaId: r.MediaId, ArchivedAt: r.ArchivedAt ?? null, DisplayName: r.DisplayName ?? null }); },
    /** Sorted media ids recorded for one usage scope. */
    usage(scope, revisionId = null) { return state.usage.filter((u) => u.Scope === scope && u.RevisionId === revisionId).map((u) => u.MediaId).sort((a, b) => a - b); },
    snapshot() { return structuredClone(state); },
    restore(saved) { state = structuredClone(saved); },
  };
  return repo;
}

/**
 * A db stand-in whose tx(fn) runs one transaction at a time (like the row locks the SQL version takes),
 * snapshots every participant first, and restores them all if fn throws.
 * Participants are the memory repo plus any other fakes that offer snapshot()/restore().
 */
function createMemoryDb(...participants) {
  let queue = Promise.resolve();
  const exec = { memory: true };
  // Marks the async context of a running transaction, so a tx() started inside it fails instead of
  // waiting forever behind itself in the queue. Unrelated concurrent callers still queue normally.
  const inside = new AsyncLocalStorage();
  async function run(fn) {
    const saved = participants.map((x) => x.snapshot());
    try { return await inside.run(true, () => fn(exec)); }
    catch (e) { participants.forEach((x, i) => x.restore(saved[i])); throw e; }
  }
  return {
    exec,
    tx(fn) {
      if (inside.getStore()) return Promise.reject(new Error('Nested transactions are not supported by the memory database.'));
      const result = queue.then(() => run(fn));
      queue = result.catch(() => {});
      return result;
    },
  };
}

module.exports = { createMemorySiteRepo, createMemoryDb };
