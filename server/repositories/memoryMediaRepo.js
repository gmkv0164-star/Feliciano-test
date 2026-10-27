'use strict';
// In-memory stand-in for mediaRepo, used by tests and the preview server. Same method names,
// arguments and return values as the SQL repository; models the MediaAssets constraints the
// service relies on (identity ids, unique StoredName, the Mime check, Bytes >= 0).
// It is a createMemoryDb participant (snapshot/restore), and `peek(id)` lets the memory site
// repository see the same rows for publish validation and usage, as dbo.MediaAssets does in SQL.
const { conflict } = require('../core/errors');

const MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4']);
const clone = (v) => (v == null ? null : structuredClone(v));
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const familyMatch = (mime, family) => (family === 'image' ? mime.startsWith('image/') : family === 'video' ? mime === 'video/mp4' : true);

function createMemoryMediaRepo() {
  let state = { rows: new Map(), nextId: 1 };

  const checkRow = (r, selfId = null) => {
    if (!MIMES.has(r.Mime)) throw conflict('Media type is not allowed.');
    if (!Number.isInteger(r.Bytes) || r.Bytes < 0) throw conflict('Media size is invalid.');
    for (const other of state.rows.values()) if (other.MediaId !== selfId && other.StoredName === r.StoredName) throw conflict('That value already exists.');
  };

  return {
    async get(_exec, id, _opts = {}) { return clone(state.rows.get(id) || null); },

    async list(_exec, { q = null, folder = null, family = null, archived = false, page = 1, pageSize = 25 } = {}) {
      const needle = q ? String(q).toLowerCase() : null;
      const match = (r) => (!needle || [r.DisplayName, r.OriginalName, r.AltText, r.Tags].some((v) => String(v ?? '').toLowerCase().includes(needle)))
        && (!folder || r.Folder === folder) && familyMatch(r.Mime, family) && (archived || !r.ArchivedAt);
      const sorted = [...state.rows.values()].filter(match).sort((a, b) => b.MediaId - a.MediaId);
      return { rows: sorted.slice((page - 1) * pageSize, page * pageSize).map(clone), total: sorted.length };
    },

    async insert(_exec, r) {
      checkRow(r);
      const MediaId = state.nextId++;
      const now = new Date();
      state.rows.set(MediaId, {
        MediaId, StoredName: r.StoredName, OriginalName: r.OriginalName, DisplayName: r.DisplayName, Mime: r.Mime, Bytes: r.Bytes,
        Width: r.Width ?? null, Height: r.Height ?? null, AltText: r.AltText ?? null, Folder: r.Folder ?? null, Tags: r.Tags ?? null,
        Sha256: r.Sha256, UploadedByAccountId: r.UploadedByAccountId ?? null, CreatedAt: now, UpdatedAt: now, ArchivedAt: null,
      });
      return MediaId;
    },

    async update(_exec, id, fields) {
      const row = state.rows.get(id);
      if (!row) return;
      for (const k of ['DisplayName', 'AltText', 'Folder', 'Tags']) if (has(fields, k)) row[k] = fields[k] ?? null;
      row.UpdatedAt = new Date();
    },

    async replaceFile(_exec, id, r) {
      const row = state.rows.get(id);
      if (!row) return;
      checkRow(r, id);
      Object.assign(row, { StoredName: r.StoredName, Mime: r.Mime, Bytes: r.Bytes, Width: r.Width ?? null, Height: r.Height ?? null, Sha256: r.Sha256, UpdatedAt: new Date() });
    },

    async archive(_exec, id) {
      const row = state.rows.get(id);
      if (row && !row.ArchivedAt) { row.ArchivedAt = new Date(); row.UpdatedAt = row.ArchivedAt; }
    },

    async unarchive(_exec, id) {
      const row = state.rows.get(id);
      if (row && row.ArchivedAt) { row.ArchivedAt = null; row.UpdatedAt = new Date(); }
    },

    async remove(_exec, id) { state.rows.delete(id); },

    // ---- memory-only helpers (not part of the SQL interface) ----
    /** The live row (not a copy) or null; used by the memory site repository. */
    peek(id) { return state.rows.get(id) || null; },
    snapshot() { return structuredClone(state); },
    restore(saved) { state = structuredClone(saved); },
  };
}

module.exports = { createMemoryMediaRepo };
