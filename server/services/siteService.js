'use strict';
// The editable public site: one draft, one published pointer, immutable revisions.
// Publishing and restoring arrive in a later task; this service owns initialisation, the draft and the public read.
const { PAYMENT_METHODS } = require('../core/constants');
const { AppError, validation } = require('../core/errors');
const { loadContent } = require('./siteContent');

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const MEDIA_KEYS = new Set(['mediaId', 'asset', 'alt']);
/** A Media value: { mediaId } or { asset }, optionally with alt, and nothing else. */
const isMedia = (v) => isPlain(v) && (Number.isInteger(v.mediaId) || typeof v.asset === 'string') && Object.keys(v).every((k) => MEDIA_KEYS.has(k));
const DROPPED = Symbol('dropped media');

function requireVersion(value, key) {
  if (!Number.isInteger(value) || value < 1) throw validation({ [key]: 'Must be a whole number.' });
}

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

  /** Errors block publishing; warnings are advice. */
  async validateDraft() {
    const c = await this.content();
    const { document } = await this.getDraft();
    const result = c.validateDocument(document, { paymentMethods: this.paymentMethods });
    return { errors: result.errors, warnings: c.documentWarnings(document) };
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
    // navigation entries that would point at them.
    const pages = (doc.pages || []).filter((page) => page.status === 'published')
      .map((page) => ({ ...page, sections: (page.sections || []).filter((s) => s.hidden !== true) }));
    const livePages = new Set(pages.map((page) => page.id));
    const liveSections = new Set(pages.flatMap((page) => page.sections.map((s) => s.id)));
    const reachable = (link) => !isPlain(link)
      || (link.kind === 'page' ? livePages.has(link.pageId) : link.kind === 'anchor' ? liveSections.has(link.sectionId) : true);
    const pruneItems = (items) => (Array.isArray(items) ? items : [])
      .filter((item) => isPlain(item) && reachable(item.link))
      .map((item) => (Array.isArray(item.children) ? { ...item, children: pruneItems(item.children) } : item));
    doc.pages = pages;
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

  async _publishedDocument() {
    const pointer = await this.repo.getPointer(this.db, {});
    const rev = await this.repo.getRevision(this.db, pointer);
    return JSON.parse(rev.DocumentJson);
  }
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
