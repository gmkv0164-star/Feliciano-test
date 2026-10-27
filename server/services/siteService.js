'use strict';
// The editable public site: one draft, one published pointer, immutable revisions.
// This service owns initialisation, the draft, publishing, revision history, restore-to-draft and the public read.
const { PAYMENT_METHODS } = require('../core/constants');
const { AppError, validation, notFound } = require('../core/errors');
const { loadContent } = require('./siteContent');

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MEDIA_KEYS = new Set(['mediaId', 'asset', 'alt']);
/** A Media value: { mediaId } or { asset }, optionally with alt, and nothing else. */
const isMedia = (v) => isPlain(v) && (Number.isInteger(v.mediaId) || typeof v.asset === 'string') && Object.keys(v).every((k) => MEDIA_KEYS.has(k));
const DROPPED = Symbol('dropped media');
/** A media row's display name, or its id when it has none. */
const mediaName = (m) => (typeof m.DisplayName === 'string' && m.DisplayName ? m.DisplayName : `#${m.MediaId}`);

function requireVersion(value, key) {
  if (!Number.isInteger(value) || value < 1) throw validation({ [key]: 'Must be a whole number.' });
}

const requireConfirm = (confirm) => { if (confirm !== true) throw validation({ confirm: 'Confirm this action.' }); };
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
const NOTE_MAX = 500;
const SUMMARY_MAX = 2000;
const revisionMeta = ({ DocumentJson, ...meta }, pointer) => ({ ...meta, isCurrent: meta.RevisionId === pointer });

const draftConflict = (row) => new AppError(409, 'DRAFT_CONFLICT', 'The draft was changed somewhere else.', {
  version: row ? row.Version : null, updatedAt: row ? row.UpdatedAt : null, updatedBy: row ? row.UpdatedByAccountId : null,
});

class SiteService {
  constructor({ db, repo, audit, content = loadContent, paymentMethods = PAYMENT_METHODS }) {
    this.db = db; this.repo = repo; this.audit = audit; this.content = content; this.paymentMethods = paymentMethods;
    this._initialized = false;
  }

  /** Idempotent: creates revision 1 from defaultSite(), the pointer and the draft copy when missing. */
  async ensureInitialized(actor = null) {
    if (this._initialized) return;
    const c = await this.content();
    await this.db.tx(async (t) => {
      let pointer = await this.repo.getPointer(t, { lock: true });
      if (pointer === null) {
        // Store the validator's cleaned form, the same shape every later save stores, so diffs stay quiet.
        const initial = c.validateDocument(c.defaultSite(), { paymentMethods: this.paymentMethods });
        if (!initial.ok) throw new Error(`The default site document is invalid: ${Object.keys(initial.errors).join(', ')}`);
        const doc = initial.value;
        const json = JSON.stringify(doc);
        const rev = await this.repo.insertRevision(t, { json, summary: 'Initial website', kind: 'initial', sourceRevisionId: null, actorId: actor ? actor.AccountId : null });
        await this.repo.insertPointer(t, rev.RevisionId);
        await this.repo.replaceUsage(t, 'revision', rev.RevisionId, c.collectMediaRefs(doc));
        await this.audit.record(t, { actor, action: 'site.initialize', entityType: 'site', entityId: rev.RevisionId, summary: { versionNo: rev.VersionNo } });
        pointer = rev.RevisionId;
      }
      const draft = await this.repo.getDraft(t, { lock: true });
      if (!draft) {
        const rev = await this.repo.getRevision(t, pointer);
        await this.repo.insertDraft(t, { json: rev.DocumentJson, baseRevisionId: pointer, actorId: actor ? actor.AccountId : null });
        await this.repo.replaceUsage(t, 'draft', null, c.collectMediaRefs(JSON.parse(rev.DocumentJson)));
      }
    });
    this._initialized = true;
  }

  async getDraft() {
    await this.ensureInitialized();
    const row = await this.repo.getDraft(this.db, {});
    const publishedRevisionId = await this.repo.getPointer(this.db, {});
    return {
      document: JSON.parse(row.DocumentJson),
      version: row.Version,
      baseRevisionId: row.BaseRevisionId,
      publishedRevisionId,
      restoredFromRevisionId: row.RestoredFromRevisionId ?? null,
      updatedAt: row.UpdatedAt,
      updatedBy: row.UpdatedByAccountId,
    };
  }

  async saveDraft(actor, { document, baseVersion } = {}, ip = null) {
    requireVersion(baseVersion, 'baseVersion');
    const c = await this.content();
    const result = c.validateDocument(document, { paymentMethods: this.paymentMethods });
    if (!result.ok) throw validation(result.errors);
    const next = result.value;
    await this.ensureInitialized(actor);
    return this.db.tx(async (t) => {
      const current = await this.repo.getDraft(t, {});
      const changed = await this.repo.updateDraft(t, {
        json: JSON.stringify(next), baseVersion,
        baseRevisionId: current.BaseRevisionId, restoredFrom: current.RestoredFromRevisionId, actorId: actor.AccountId,
      });
      if (changed === 0) throw draftConflict(await this.repo.getDraft(t, {}));
      await this.repo.replaceUsage(t, 'draft', null, c.collectMediaRefs(next));
      const version = baseVersion + 1;
      const changes = c.diffSummary(c.siteDiff(JSON.parse(current.DocumentJson), next));
      await this.audit.record(t, { actor, action: 'site.draft.save', entityType: 'site', entityId: 'draft', summary: { version, changes }, ip });
      return { version };
    });
  }

  /** Resets the draft to the published document. */
  async discardDraft(actor, { baseVersion, confirm } = {}, ip = null) {
    if (confirm !== true) throw validation({ confirm: 'Confirm this action.' });
    requireVersion(baseVersion, 'baseVersion');
    const c = await this.content();
    await this.ensureInitialized(actor);
    return this.db.tx(async (t) => {
      const pointer = await this.repo.getPointer(t, { lock: true });
      const rev = await this.repo.getRevision(t, pointer);
      const changed = await this.repo.updateDraft(t, { json: rev.DocumentJson, baseVersion, baseRevisionId: pointer, restoredFrom: null, actorId: actor.AccountId });
      if (changed === 0) throw draftConflict(await this.repo.getDraft(t, {}));
      await this.repo.replaceUsage(t, 'draft', null, c.collectMediaRefs(JSON.parse(rev.DocumentJson)));
      const version = baseVersion + 1;
      await this.audit.record(t, { actor, action: 'site.draft.discard', entityType: 'site', entityId: 'draft', summary: { version, revisionId: pointer }, ip });
      return { version };
    });
  }

  /**
   * Errors block publishing; warnings are advice. Media that publish would refuse (missing or
   * archived) is listed here too, by name, so the publish dialog shows it before anything is sent.
   */
  async validateDraft() {
    const c = await this.content();
    const { document } = await this.getDraft();
    const result = c.validateDocument(document, { paymentMethods: this.paymentMethods });
    const media = await this._mediaProblems(this.db, c.collectMediaRefs(document));
    return { errors: { ...result.errors, ...media.details }, warnings: c.documentWarnings(document) };
  }

  /** siteDiff(published, draft). */
  async changes() {
    const c = await this.content();
    const { document } = await this.getDraft();
    return c.siteDiff(await this._publishedDocument(), document);
  }

  /**
   * The live document for visitors: only published pages, and media turned into URLs.
   * `{ mediaId }` becomes `{ src: '/media/<id>', alt }` when the asset exists and is not archived,
   * otherwise it is dropped (null in a field, removed from a list). `{ asset }` becomes `{ src: asset, alt }`.
   */
  async publicSite() {
    await this.ensureInitialized();
    const c = await this.content();
    const revisionId = await this.repo.getPointer(this.db, {});
    const rev = await this.repo.getRevision(this.db, revisionId);
    const doc = JSON.parse(rev.DocumentJson);
    const refs = c.collectMediaRefs(doc);
    const live = new Set((await this.repo.mediaStatus(this.db, refs)).filter((m) => !m.ArchivedAt).map((m) => m.MediaId));

    // Hidden content never reaches visitors: unpublished pages and hidden sections go, and so do
    // navigation entries that would point at them. Any other link to them (buttons, cards, rich text,
    // the announcement) becomes null, which the renderer draws as plain text (a button is left out).
    const pages = (doc.pages || []).filter((page) => page.status === 'published')
      .map((page) => ({ ...page, sections: (page.sections || []).filter((s) => s.hidden !== true) }));
    const livePages = new Set(pages.map((page) => page.id));
    const liveSections = new Set(pages.flatMap((page) => page.sections.map((s) => s.id)));
    const reachable = (link) => !isPlain(link)
      || (link.kind === 'page' ? livePages.has(link.pageId) : link.kind === 'anchor' ? liveSections.has(link.sectionId) : true);
    const pruneItems = (items) => (Array.isArray(items) ? items : [])
      .filter((item) => isPlain(item) && reachable(item.link))
      .map((item) => (Array.isArray(item.children) ? { ...item, children: pruneItems(item.children) } : item));
    doc.pages = pages.map((page) => ({ ...page, sections: page.sections.map((s) => unlinkUnreachable(s, reachable)) }));
    if (isPlain(doc.settings)) doc.settings = unlinkUnreachable(doc.settings, reachable);
    if (isPlain(doc.navigation)) {
      doc.navigation.header = pruneItems(doc.navigation.header);
      if (isPlain(doc.navigation.footer) && Array.isArray(doc.navigation.footer.columns)) {
        doc.navigation.footer.columns = doc.navigation.footer.columns.map((col) => ({ ...col, links: pruneItems(col.links) }));
      }
    }
    if (doc.settings && !pages.some((page) => page.id === doc.settings.homepageId)) {
      const home = pages.find((page) => page.systemKey === 'home') || pages[0];
      if (home) doc.settings.homepageId = home.id;
    }
    return { document: resolveMedia(doc, live), revisionId: rev.RevisionId, versionNo: rev.VersionNo };
  }

  /**
   * Puts the draft live, following spec §6 step by step inside one transaction:
   * any failure (including after the revision insert) rolls everything back and the old revision stays live.
   */
  async publish(actor, { draftVersion, expectedRevisionId, confirm, note } = {}, ip = null) {
    requireConfirm(confirm);
    requireVersion(draftVersion, 'draftVersion');
    requireVersion(expectedRevisionId, 'expectedRevisionId');
    if (note !== undefined && note !== null && (typeof note !== 'string' || note.length > NOTE_MAX)) {
      throw validation({ note: `Use text of at most ${NOTE_MAX} characters.` });
    }
    const c = await this.content();
    await this.ensureInitialized(actor);
    return this.db.tx(async (t) => {
      // 1. Lock and read the pointer and the draft.
      const pointer = await this.repo.getPointer(t, { lock: true });
      const draft = await this.repo.getDraft(t, { lock: true });
      // 2. You must publish what you previewed.
      if (draft.Version !== draftVersion) {
        throw new AppError(409, 'DRAFT_CHANGED', 'The draft changed since you previewed it.', { version: draft.Version, updatedAt: draft.UpdatedAt, updatedBy: draft.UpdatedByAccountId });
      }
      // 3. Someone or something published since editing began.
      if (pointer !== expectedRevisionId) {
        throw new AppError(409, 'PUBLISH_CONFLICT', 'A newer version was published since you started editing.', { publishedRevisionId: pointer });
      }
      // 4. Validate the draft.
      const draftDoc = JSON.parse(draft.DocumentJson);
      const result = c.validateDocument(draftDoc, { paymentMethods: this.paymentMethods });
      if (!result.ok) throw validation(result.errors);
      const doc = result.value;
      // 5. Every referenced media id exists and is not archived.
      const refs = c.collectMediaRefs(doc);
      const media = await this._mediaProblems(t, refs);
      if (Object.keys(media.details).length) throw validation(media.details);
      // 6. Insert the revision.
      const published = await this.repo.getRevision(t, pointer);
      const changes = c.diffSummary(c.siteDiff(JSON.parse(published.DocumentJson), doc));
      const trimmedNote = typeof note === 'string' ? note.trim() : '';
      const summary = (trimmedNote ? `${trimmedNote} — ${changes}` : changes).slice(0, SUMMARY_MAX);
      const restoredFrom = draft.RestoredFromRevisionId ?? null;
      const kind = restoredFrom !== null ? 'restore' : 'publish';
      const rev = await this.repo.insertRevision(t, { json: JSON.stringify(doc), summary, kind, sourceRevisionId: restoredFrom, actorId: actor.AccountId });
      // 7. Move the pointer.
      await this.repo.setPointer(t, rev.RevisionId);
      // 8. Rebase the draft on the new revision. It stores the validated document, the same JSON the revision holds.
      const changed = await this.repo.updateDraft(t, { json: JSON.stringify(doc), baseVersion: draft.Version, baseRevisionId: rev.RevisionId, restoredFrom: null, actorId: actor.AccountId });
      if (changed === 0) throw draftConflict(await this.repo.getDraft(t, {}));
      // 9. Record which media the revision uses.
      await this.repo.replaceUsage(t, 'revision', rev.RevisionId, refs);
      // 10. Audit (a summary, never the document).
      await this.audit.record(t, {
        actor, action: 'site.publish', entityType: 'site', entityId: rev.RevisionId,
        summary: { versionNo: rev.VersionNo, kind, sourceRevisionId: restoredFrom, previousRevisionId: pointer, changes: summary }, ip,
      });
      // 11. The transaction commits when this returns.
      return { revisionId: rev.RevisionId, versionNo: rev.VersionNo };
    });
  }

  /** Newest first, without documents. page ≥ 1 and 1 ≤ pageSize ≤ 100 (a negative OFFSET is a SQL error). */
  async listRevisions({ page, pageSize } = {}) {
    await this.ensureInitialized();
    const p = clampInt(page, 1, 1, 1000000);
    const size = clampInt(pageSize, 25, 1, 100);
    const pointer = await this.repo.getPointer(this.db, {});
    const { rows, total } = await this.repo.listRevisions(this.db, { page: p, pageSize: size });
    return { rows: rows.map((r) => revisionMeta(r, pointer)), total, page: p, pageSize: size };
  }

  async getRevision(id) {
    await this.ensureInitialized();
    const rev = await this._revision(this.db, id);
    const pointer = await this.repo.getPointer(this.db, {});
    return { meta: revisionMeta(rev, pointer), document: JSON.parse(rev.DocumentJson) };
  }

  /** siteDiff(revision `id`, other): what changes going from that revision to the current, the draft or another revision. */
  async compare(id, to = 'current') {
    await this.ensureInitialized();
    const c = await this.content();
    const rev = await this._revision(this.db, id);
    let other;
    if (to === 'current') other = await this._publishedDocument();
    else if (to === 'draft') other = JSON.parse((await this.repo.getDraft(this.db, {})).DocumentJson);
    else if (toId(to) !== null) other = JSON.parse((await this._revision(this.db, to)).DocumentJson);
    else throw validation({ to: 'Use current, draft or a revision id.' });
    return c.siteDiff(JSON.parse(rev.DocumentJson), other);
  }

  /**
   * Copies a revision's document into the draft (version-checked). Never touches revisions or the pointer.
   * The next publish records Kind 'restore' with this revision as its source.
   */
  async restore(actor, id, { baseVersion, confirm } = {}, ip = null) {
    requireConfirm(confirm);
    requireVersion(baseVersion, 'baseVersion');
    const c = await this.content();
    await this.ensureInitialized(actor);
    return this.db.tx(async (t) => {
      const rev = await this._revision(t, id);
      const pointer = await this.repo.getPointer(t, { lock: true });
      const doc = JSON.parse(rev.DocumentJson);
      const refs = c.collectMediaRefs(doc);
      const media = await this._mediaProblems(t, refs);
      if (media.missing.length) throw validation({ 'media.missing': media.details['media.missing'] });
      const archivedMedia = media.archived.map((m) => m.MediaId);
      const archivedNames = media.archived.map(mediaName);
      const changed = await this.repo.updateDraft(t, { json: rev.DocumentJson, baseVersion, baseRevisionId: pointer, restoredFrom: rev.RevisionId, actorId: actor.AccountId });
      if (changed === 0) throw draftConflict(await this.repo.getDraft(t, {}));
      await this.repo.replaceUsage(t, 'draft', null, refs);
      const version = baseVersion + 1;
      await this.audit.record(t, {
        actor, action: 'site.restore', entityType: 'site', entityId: rev.RevisionId,
        summary: { version, versionNo: rev.VersionNo, publishedRevisionId: pointer, archivedMedia }, ip,
      });
      return { version, archivedMedia, archivedNames };
    });
  }

  /**
   * Which referenced media publish would refuse: ids that no longer exist and rows that are
   * archived, with the validation details that name them ('media.missing', 'media.archived').
   */
  async _mediaProblems(exec, refs) {
    const status = new Map((await this.repo.mediaStatus(exec, refs)).map((m) => [m.MediaId, m]));
    const missing = refs.filter((id) => !status.has(id));
    const archived = refs.filter((id) => status.has(id) && status.get(id).ArchivedAt).map((id) => status.get(id));
    const details = {};
    if (missing.length) details['media.missing'] = `These media items no longer exist: ${missing.map((id) => `#${id}`).join(', ')}. Choose other media for them.`;
    if (archived.length) details['media.archived'] = `These media items are archived: ${archived.map((m) => `"${mediaName(m)}" (#${m.MediaId})`).join(', ')}. Un-archive them in the media library or choose other media.`;
    return { missing, archived, details };
  }

  async _revision(exec, id) {
    const revisionId = toId(id);
    const rev = revisionId === null ? null : await this.repo.getRevision(exec, revisionId);
    if (!rev) throw notFound('That version was not found.');
    return rev;
  }

  async _publishedDocument() {
    const pointer = await this.repo.getPointer(this.db, {});
    const rev = await this.repo.getRevision(this.db, pointer);
    return JSON.parse(rev.DocumentJson);
  }
}

/** A copy of `value` where every `link` that `reachable` refuses is null. */
function unlinkUnreachable(value, reachable) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (!isPlain(v)) return v;
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = k === 'link' && isPlain(x) && !reachable(x) ? null : walk(x);
    return out;
  };
  return walk(value);
}

function resolveMedia(value, live) {
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk).filter((x) => x !== DROPPED);
    if (!isPlain(v)) return v;
    if (isMedia(v)) {
      const alt = typeof v.alt === 'string' ? v.alt : '';
      if (typeof v.asset === 'string') return { src: v.asset, alt };
      return live.has(v.mediaId) ? { src: `/media/${v.mediaId}`, alt } : DROPPED;
    }
    const out = {};
    for (const [k, x] of Object.entries(v)) { const r = walk(x); out[k] = r === DROPPED ? null : r; }
    return out;
  };
  return walk(value);
}

module.exports = { SiteService };
