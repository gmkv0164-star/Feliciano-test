'use strict';
// SQL storage for the site document: one draft row, one published pointer, immutable revisions.
// Every method takes the executor first so callers can run it inside db.tx.
// Lock hints are written out as separate literal queries; nothing is interpolated into SQL here.
const { p } = require('../infra/params');

const DRAFT = 'SELECT DocumentJson, Version, BaseRevisionId, RestoredFromRevisionId, UpdatedByAccountId, UpdatedAt FROM dbo.SiteDraft WHERE Id = 1';
const DRAFT_LOCKED = 'SELECT DocumentJson, Version, BaseRevisionId, RestoredFromRevisionId, UpdatedByAccountId, UpdatedAt FROM dbo.SiteDraft WITH (UPDLOCK, HOLDLOCK) WHERE Id = 1';
const POINTER = 'SELECT CurrentRevisionId FROM dbo.SitePublished WHERE Id = 1';
const POINTER_LOCKED = 'SELECT CurrentRevisionId FROM dbo.SitePublished WITH (UPDLOCK, HOLDLOCK) WHERE Id = 1';

const USAGE = `SELECT u.MediaId,
              MAX(CASE WHEN u.Scope = 'draft' THEN 1 ELSE 0 END) AS InDraft,
              MAX(CASE WHEN u.Scope = 'revision' AND u.RevisionId = sp.CurrentRevisionId THEN 1 ELSE 0 END) AS InLive,
              SUM(CASE WHEN u.Scope = 'revision' THEN 1 ELSE 0 END) AS Revisions
         FROM dbo.SiteMediaUsage u
         LEFT JOIN dbo.SitePublished sp ON sp.Id = 1
        WHERE u.MediaId IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))
        GROUP BY u.MediaId`;
const USAGE_LOCKED = `SELECT u.MediaId,
              MAX(CASE WHEN u.Scope = 'draft' THEN 1 ELSE 0 END) AS InDraft,
              MAX(CASE WHEN u.Scope = 'revision' AND u.RevisionId = sp.CurrentRevisionId THEN 1 ELSE 0 END) AS InLive,
              SUM(CASE WHEN u.Scope = 'revision' THEN 1 ELSE 0 END) AS Revisions
         FROM dbo.SiteMediaUsage u WITH (UPDLOCK, HOLDLOCK)
         LEFT JOIN dbo.SitePublished sp ON sp.Id = 1
        WHERE u.MediaId IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids))
        GROUP BY u.MediaId`;

/** Media ids as a JSON array for OPENJSON; only values that fit an INT, so the CAST can never overflow. */
const MAX_INT = 2147483647;
const ids = (list) => JSON.stringify([...new Set((list || []).filter((n) => Number.isInteger(n) && n > 0 && n <= MAX_INT))]);

const siteRepo = {
  async getDraft(exec, { lock = false } = {}) {
    return exec.one(lock ? DRAFT_LOCKED : DRAFT);
  },

  /** Optimistic write: returns 1 when the draft was at `baseVersion`, otherwise 0 and nothing changes. */
  async updateDraft(exec, { json, baseVersion, baseRevisionId, restoredFrom, actorId }) {
    const rows = await exec.query(
      `UPDATE dbo.SiteDraft
          SET DocumentJson = @json, Version = Version + 1, BaseRevisionId = @base, RestoredFromRevisionId = @restored,
              UpdatedByAccountId = @actor, UpdatedAt = SYSUTCDATETIME()
       OUTPUT INSERTED.Version
        WHERE Id = 1 AND Version = @baseVersion`,
      { json: p.text(json), base: p.int(baseRevisionId ?? null), restored: p.int(restoredFrom ?? null), actor: p.int(actorId ?? null), baseVersion: p.int(baseVersion) },
    );
    return rows.length;
  },

  async insertDraft(exec, { json, baseRevisionId, actorId }) {
    await exec.query(
      `INSERT INTO dbo.SiteDraft (Id, DocumentJson, Version, BaseRevisionId, RestoredFromRevisionId, UpdatedByAccountId)
       VALUES (1, @json, 1, @base, NULL, @actor)`,
      { json: p.text(json), base: p.int(baseRevisionId ?? null), actor: p.int(actorId ?? null) },
    );
  },

  async getPointer(exec, { lock = false } = {}) {
    const row = await exec.one(lock ? POINTER_LOCKED : POINTER);
    return row ? row.CurrentRevisionId : null;
  },

  async setPointer(exec, revisionId) {
    await exec.query('UPDATE dbo.SitePublished SET CurrentRevisionId = @id, UpdatedAt = SYSUTCDATETIME() WHERE Id = 1', { id: p.int(revisionId) });
  },

  async insertPointer(exec, revisionId) {
    await exec.query('INSERT INTO dbo.SitePublished (Id, CurrentRevisionId) VALUES (1, @id)', { id: p.int(revisionId) });
  },

  /**
   * VersionNo is max + 1 under a range lock, so two publishes cannot take the same number.
   * OUTPUT goes through a table variable because SiteRevisions has a trigger.
   */
  async insertRevision(exec, { json, summary, kind, sourceRevisionId, actorId }) {
    return exec.one(
      `DECLARE @out TABLE (RevisionId INT, VersionNo INT);
       INSERT INTO dbo.SiteRevisions (VersionNo, DocumentJson, Summary, SourceRevisionId, Kind, PublishedByAccountId)
       OUTPUT INSERTED.RevisionId, INSERTED.VersionNo INTO @out
       SELECT ISNULL(MAX(VersionNo), 0) + 1, @json, @summary, @source, @kind, @actor FROM dbo.SiteRevisions WITH (UPDLOCK, HOLDLOCK);
       SELECT RevisionId, VersionNo FROM @out;`,
      { json: p.text(json), summary: p.str(String(summary || '').slice(0, 2000)), source: p.int(sourceRevisionId ?? null), kind: p.str(kind), actor: p.int(actorId ?? null) },
    );
  },

  async getRevision(exec, revisionId) {
    return exec.one(
      `SELECT RevisionId, VersionNo, DocumentJson, Summary, SourceRevisionId, Kind, PublishedByAccountId, PublishedAt
         FROM dbo.SiteRevisions WHERE RevisionId = @id`,
      { id: p.int(revisionId) },
    );
  },

  /** Newest first, without DocumentJson. */
  async listRevisions(exec, { page = 1, pageSize = 25 } = {}) {
    const total = (await exec.one('SELECT COUNT(*) AS n FROM dbo.SiteRevisions')).n;
    const rows = await exec.query(
      `SELECT RevisionId, VersionNo, Summary, SourceRevisionId, Kind, PublishedByAccountId, PublishedAt
         FROM dbo.SiteRevisions ORDER BY VersionNo DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY`,
      { off: p.int((page - 1) * pageSize), lim: p.int(pageSize) },
    );
    return { rows, total };
  },

  /**
   * Replaces the usage rows of one scope ('draft' with revisionId null, or 'revision' with its id).
   * Ids that name no media row are skipped, so a stale reference never fails a save.
   */
  async replaceUsage(exec, scope, revisionId, mediaIds) {
    const params = { scope: p.str(scope), rev: p.int(revisionId ?? null), ids: p.text(ids(mediaIds)) };
    await exec.query(
      `DELETE FROM dbo.SiteMediaUsage
        WHERE Scope = @scope AND ((@rev IS NULL AND RevisionId IS NULL) OR RevisionId = @rev);
       INSERT INTO dbo.SiteMediaUsage (Scope, RevisionId, MediaId)
       SELECT DISTINCT @scope, @rev, m.MediaId
         FROM OPENJSON(@ids) j JOIN dbo.MediaAssets m ON m.MediaId = CAST(j.value AS INT);`,
      params,
    );
  },

  /** The rows that exist among `ids`; missing ids are simply absent from the result. */
  async mediaStatus(exec, mediaIds) {
    if (!mediaIds || !mediaIds.length) return [];
    return exec.query(
      `SELECT m.MediaId, m.ArchivedAt, m.DisplayName FROM dbo.MediaAssets m
        WHERE m.MediaId IN (SELECT CAST(value AS INT) FROM OPENJSON(@ids)) ORDER BY m.MediaId`,
      { ids: p.text(ids(mediaIds)) },
    );
  },

  /**
   * Where each of `ids` is used: InDraft and InLive (the published revision) as 0/1, Revisions as
   * the number of revisions referencing it. Ids with no usage rows are absent from the result.
   * With { lock: true } (inside a transaction) the usage rows are read WITH (UPDLOCK, HOLDLOCK), so
   * a draft save racing a delete is serialised and the delete answers MEDIA_IN_USE.
   */
  async mediaUsage(exec, mediaIds, { lock = false } = {}) {
    if (!mediaIds || !mediaIds.length) return [];
    return exec.query(lock ? USAGE_LOCKED : USAGE, { ids: p.text(ids(mediaIds)) });
  },
};

module.exports = { siteRepo };
