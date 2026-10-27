'use strict';
// The website's media library: upload, list with usage, edit details, replace in place, and
// delete/archive under the usage rules. Files are identified by their magic bytes, never by the
// client's claim: the sniffed MIME is what is stored and later served.
// Dependencies: db (tx), repo (mediaRepo or memory), store (mediaStore), audit, and `site`, the
// site repository whose mediaUsage() reads dbo.SiteMediaUsage plus the published pointer.
const crypto = require('node:crypto');
const { AppError, validation, notFound } = require('../core/errors');
const { validateObject } = require('../core/validate');
const { sniff, familyOf, MEDIA_LIMITS } = require('./mediaFormat');
const { newStoredName } = require('../infra/mediaStore');

const MEDIA_TYPES = Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'video/mp4']);
const NOT_ALLOWED = 'This file type is not allowed.';
const SAME_FAMILY = { image: 'Replace an image with another image.', video: 'Replace a video with another video.' };

const UPLOAD_FIELDS = {
  name: { type: 'string', max: 200 },
  folder: { type: 'string', max: 60 },
  alt: { type: 'string', max: 300 },
};
const UPDATE_FIELDS = {
  DisplayName: { type: 'string', min: 1, max: 120 },
  AltText: { type: 'string', max: 300, nullable: true },
  Folder: { type: 'string', max: 60, nullable: true },
  Tags: { type: 'string', max: 300, nullable: true },
};

/** A positive integer id from a number or a digit string, otherwise null. */
const toId = (v) => {
  const n = typeof v === 'string' && /^\d{1,10}$/.test(v) ? Number(v) : v;
  return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : null;
};
/** A whole number clamped to [min, max]; anything unreadable becomes `fallback`. */
const clampInt = (v, fallback, min, max) => {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};
const text = (v, max) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const stripExt = (name) => name.replace(/\.[A-Za-z0-9]{1,5}$/, '').trim();
const usageOf = (row) => ({ draft: !!(row && row.InDraft), live: !!(row && row.InLive), revisions: row ? Number(row.Revisions) || 0 : 0 });

/** Checks an uploaded buffer against the declared type; returns the sniffed { mime, ext, width, height }. */
function checkFile(buffer, declaredType) {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) throw validation({ file: NOT_ALLOWED });
  const declared = typeof declaredType === 'string' ? declaredType.split(';')[0].trim().toLowerCase() : '';
  const found = sniff(buffer);
  const family = found ? familyOf(found.mime) : null;
  if (!found || !MEDIA_TYPES.includes(found.mime) || !family || family !== familyOf(declared)) throw validation({ file: NOT_ALLOWED });
  if (buffer.length > MEDIA_LIMITS[family]) throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'The file is too large.');
  return found;
}

class MediaService {
  constructor({ db, repo, store, audit, site, logger = console }) {
    this.db = db; this.repo = repo; this.store = store; this.audit = audit; this.site = site; this.logger = logger;
  }

  /** Search q (name, alt text, tags), folder, type 'image'|'video', paged; archived only with archived=1. */
  async list(query = {}) {
    const type = query.type === undefined || query.type === '' ? null : query.type;
    if (type !== null && type !== 'image' && type !== 'video') throw validation({ type: 'Use image or video.' });
    const page = clampInt(query.page, 1, 1, 1000000);
    const pageSize = clampInt(query.pageSize, 25, 1, 100);
    const archived = query.archived === '1' || query.archived === 1 || query.archived === true || query.archived === 'true';
    const { rows, total } = await this.repo.list(this.db, { q: text(query.q, 100), folder: text(query.folder, 60), family: type, archived, page, pageSize });
    const usage = new Map((await this.site.mediaUsage(this.db, rows.map((r) => r.MediaId))).map((u) => [u.MediaId, u]));
    return { rows: rows.map((r) => ({ ...r, usage: usageOf(usage.get(r.MediaId)) })), total, page, pageSize };
  }

  async upload(actor, { buffer, declaredType, name, folder, alt } = {}, ip = null) {
    const meta = validateObject(UPLOAD_FIELDS, { name, folder, alt });
    const file = checkFile(buffer, declaredType);
    const storedName = newStoredName(file.ext);
    const originalName = meta.name || `upload.${file.ext}`;
    const row = {
      StoredName: storedName, OriginalName: originalName, DisplayName: (stripExt(originalName) || originalName).slice(0, 120),
      Mime: file.mime, Bytes: buffer.length, Width: file.width, Height: file.height,
      AltText: meta.alt || null, Folder: meta.folder || null, Tags: null, Sha256: sha256(buffer), UploadedByAccountId: actor ? actor.AccountId : null,
    };
    // The file goes first so a row never points at nothing; if the row cannot be written the file is removed.
    await this.store.put(storedName, buffer);
    try {
      return await this.db.tx(async (t) => {
        const id = await this.repo.insert(t, row);
        await this.audit.record(t, { actor, action: 'media.upload', entityType: 'media', entityId: id, summary: { name: row.DisplayName, mime: row.Mime, bytes: row.Bytes }, ip });
        return this.repo.get(t, id);
      });
    } catch (e) {
      await this._discard(storedName);
      throw e;
    }
  }

  /**
   * Edits the details. `{ Archived: false }` (alone or with other fields) un-archives the item, so a
   * restored version that uses it can be published again; archiving stays the job of DELETE.
   */
  async update(actor, id, body, ip = null) {
    const isObject = body && typeof body === 'object' && !Array.isArray(body);
    const { Archived: archived, ...rest } = isObject ? body : {};
    const unarchive = isObject && Object.prototype.hasOwnProperty.call(body, 'Archived');
    if (unarchive && archived !== false) throw validation({ Archived: 'Only false is accepted here (un-archive). Use Delete to archive an item.' });
    // An empty body is a no-op (the details dialog saved with nothing changed), not an error.
    const isEmpty = isObject && Object.keys(rest).length === 0;
    const fields = isEmpty ? {} : validateObject(UPDATE_FIELDS, isObject ? rest : body, { partial: true });
    const mediaId = this._id(id);
    return this.db.tx(async (t) => {
      const current = await this.repo.get(t, mediaId, { lock: true });
      if (!current) throw notFound('That media item was not found.');
      const bringBack = unarchive && !!current.ArchivedAt;
      // Nothing to change: no write, no audit row, UpdatedAt untouched.
      if (!Object.keys(fields).length && !bringBack) return current;
      if (Object.keys(fields).length) {
        await this.repo.update(t, mediaId, fields);
        await this.audit.record(t, { actor, action: 'media.update', entityType: 'media', entityId: mediaId, summary: { fields: Object.keys(fields) }, ip });
      }
      if (bringBack) {
        await this.repo.unarchive(t, mediaId);
        await this.audit.record(t, { actor, action: 'media.unarchive', entityType: 'media', entityId: mediaId, summary: { name: current.DisplayName }, ip });
      }
      return this.repo.get(t, mediaId);
    });
  }

  /**
   * New file, same MediaId, so every reference stays valid. The family (image or video) must match.
   * It takes effect at once wherever the item is used. When earlier published versions used it, the
   * old file is kept on disk (and logged) rather than deleted, so it can still be recovered by hand.
   */
  async replace(actor, id, { buffer, declaredType } = {}, ip = null) {
    const mediaId = this._id(id);
    const file = checkFile(buffer, declaredType);
    const sameFamily = (row) => {
      if (!row) throw notFound('That media item was not found.');
      if (familyOf(row.Mime) !== familyOf(file.mime)) throw validation({ file: SAME_FAMILY[familyOf(row.Mime)] });
    };
    sameFamily(await this.repo.get(this.db, mediaId));
    const storedName = newStoredName(file.ext);
    await this.store.put(storedName, buffer);
    let result;
    try {
      result = await this.db.tx(async (t) => {
        const current = await this.repo.get(t, mediaId, { lock: true });
        sameFamily(current);
        const usage = usageOf((await this.site.mediaUsage(t, [mediaId]))[0]);
        const keep = usage.revisions > 0;
        await this.repo.replaceFile(t, mediaId, { StoredName: storedName, Mime: file.mime, Bytes: buffer.length, Width: file.width, Height: file.height, Sha256: sha256(buffer) });
        await this.audit.record(t, {
          actor, action: 'media.replace', entityType: 'media', entityId: mediaId,
          summary: { from: current.Mime, to: file.mime, bytes: buffer.length, ...(keep ? { keptOldFile: current.StoredName } : {}) }, ip,
        });
        return { row: await this.repo.get(t, mediaId), old: current.StoredName, keep, revisions: usage.revisions };
      });
    } catch (e) {
      await this._discard(storedName);
      throw e;
    }
    if (result.keep) {
      this.logger.info(`media ${mediaId}: replaced; kept the old file ${result.old} because ${result.revisions} published version(s) used it.`);
    } else {
      await this._discard(result.old); // after commit: the row no longer points at it
    }
    return result.row;
  }

  /**
   * Used by the draft or the live site → 409 MEDIA_IN_USE { draft, live }.
   * Used only by past revisions → archived (file kept so those revisions and restores still render).
   * Unused → row and file removed.
   */
  async remove(actor, id, { confirm } = {}, ip = null) {
    if (confirm !== true) throw validation({ confirm: 'Confirm this action.' });
    const mediaId = this._id(id);
    const outcome = await this.db.tx(async (t) => {
      const row = await this.repo.get(t, mediaId, { lock: true });
      if (!row) throw notFound('That media item was not found.');
      // Locked read: a draft save that adds this id waits for us, or we wait for it and see its usage.
      const usage = usageOf((await this.site.mediaUsage(t, [mediaId], { lock: true }))[0]);
      if (usage.draft || usage.live) {
        throw new AppError(409, 'MEDIA_IN_USE', 'This media is used by the draft or the live site.', { draft: usage.draft, live: usage.live });
      }
      if (usage.revisions > 0) {
        if (row.ArchivedAt) return { archived: true }; // already archived: nothing changes, nothing to audit
        await this.repo.archive(t, mediaId);
        await this.audit.record(t, { actor, action: 'media.archive', entityType: 'media', entityId: mediaId, summary: { revisions: usage.revisions }, ip });
        return { archived: true };
      }
      await this.repo.remove(t, mediaId);
      await this.audit.record(t, { actor, action: 'media.delete', entityType: 'media', entityId: mediaId, summary: { name: row.DisplayName, mime: row.Mime }, ip });
      return { deleted: true, storedName: row.StoredName };
    });
    if (outcome.deleted) { await this._discard(outcome.storedName); return { deleted: true }; }
    return outcome;
  }

  /**
   * For GET /media/:id. Archived media is still served. Null when the row or its file is missing.
   * `rangeFor(size)` (optional) picks a byte range once the size is known: it returns
   * { start, end } (inclusive) for a slice, null for the whole file, or 'unsatisfiable'.
   * Result: { mime, bytes (whole size), stream, range } or { mime, bytes, unsatisfiable: true }.
   */
  async open(id, rangeFor = null) {
    const mediaId = toId(id);
    if (mediaId === null) return null;
    const row = await this.repo.get(this.db, mediaId);
    if (!row) return null;
    const size = await this.store.fileSize(row.StoredName);
    if (size === null) return null;
    const range = rangeFor ? rangeFor(size) : null;
    if (range === 'unsatisfiable') return { mime: row.Mime, bytes: size, unsatisfiable: true };
    const stream = await this.store.stream(row.StoredName, range || undefined);
    if (!stream) return null;
    return { mime: row.Mime, bytes: stream.bytes, stream, range: range || null };
  }

  _id(id) {
    const mediaId = toId(id);
    if (mediaId === null) throw notFound('That media item was not found.');
    return mediaId;
  }

  /** Removes a file that no row points at. A failure here leaves an orphan file, never a broken row, so it is logged, not thrown. */
  async _discard(storedName) {
    try { await this.store.remove(storedName); } catch (e) { this.logger.error(`media: could not remove ${storedName}:`, e && e.message); }
  }
}

module.exports = { MediaService, MEDIA_TYPES };
