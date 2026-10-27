'use strict';
// SQL storage for the media library (dbo.MediaAssets). Every method takes the executor first so
// callers can run it inside db.tx. Every value is a bound parameter: optional filters are written
// as `(@x IS NULL OR …)` and partial updates as `CASE WHEN @hasX = 1 …`, so nothing is
// interpolated into SQL. Usage (dbo.SiteMediaUsage) is read through siteRepo.mediaUsage.
const { p } = require('../infra/params');

const COLUMNS = 'MediaId, StoredName, OriginalName, DisplayName, Mime, Bytes, Width, Height, AltText, Folder, Tags, Sha256, UploadedByAccountId, CreatedAt, UpdatedAt, ArchivedAt';
const GET = 'SELECT ' + COLUMNS + ' FROM dbo.MediaAssets WHERE MediaId = @id';
const GET_LOCKED = 'SELECT ' + COLUMNS + ' FROM dbo.MediaAssets WITH (UPDLOCK, HOLDLOCK) WHERE MediaId = @id';
const FILTER = `(@q IS NULL OR DisplayName LIKE @q ESCAPE '\\' OR OriginalName LIKE @q ESCAPE '\\' OR AltText LIKE @q ESCAPE '\\' OR Tags LIKE @q ESCAPE '\\')
  AND (@folder IS NULL OR Folder = @folder)
  AND (@family IS NULL OR (@family = 'image' AND Mime LIKE 'image/%') OR (@family = 'video' AND Mime = 'video/mp4'))
  AND (@archived = 1 OR ArchivedAt IS NULL)`;
const COUNT = 'SELECT COUNT(*) AS n FROM dbo.MediaAssets WHERE ' + FILTER;
const PAGE = 'SELECT ' + COLUMNS + ' FROM dbo.MediaAssets WHERE ' + FILTER + ' ORDER BY CreatedAt DESC, MediaId DESC OFFSET @off ROWS FETCH NEXT @lim ROWS ONLY';

/** `text` as a LIKE pattern matching it literally anywhere (\ escapes %, _ and [). */
const containsPattern = (text) => '%' + String(text).replace(/[\\%_[]/g, (c) => '\\' + c) + '%';
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

const mediaRepo = {
  async get(exec, id, { lock = false } = {}) {
    return exec.one(lock ? GET_LOCKED : GET, { id: p.int(id) });
  },

  /** Newest first. `family` is 'image' | 'video' | null; archived rows only when `archived`. */
  async list(exec, { q = null, folder = null, family = null, archived = false, page = 1, pageSize = 25 } = {}) {
    const params = {
      q: p.str(q ? containsPattern(q) : null), folder: p.str(folder || null), family: p.str(family || null), archived: p.bit(archived ? 1 : 0),
    };
    const total = (await exec.one(COUNT, params)).n;
    const rows = await exec.query(PAGE, { ...params, off: p.int((page - 1) * pageSize), lim: p.int(pageSize) });
    return { rows, total };
  },

  /** Returns the new MediaId. */
  async insert(exec, r) {
    const row = await exec.one(
      `INSERT INTO dbo.MediaAssets (StoredName, OriginalName, DisplayName, Mime, Bytes, Width, Height, AltText, Folder, Tags, Sha256, UploadedByAccountId)
       OUTPUT INSERTED.MediaId
       VALUES (@stored, @original, @display, @mime, @bytes, @width, @height, @alt, @folder, @tags, @sha, @actor)`,
      {
        stored: p.str(r.StoredName), original: p.str(r.OriginalName), display: p.str(r.DisplayName), mime: p.str(r.Mime),
        bytes: p.int(r.Bytes), width: p.int(r.Width ?? null), height: p.int(r.Height ?? null), alt: p.str(r.AltText ?? null),
        folder: p.str(r.Folder ?? null), tags: p.str(r.Tags ?? null), sha: p.str(r.Sha256), actor: p.int(r.UploadedByAccountId ?? null),
      },
    );
    return row.MediaId;
  },

  /** Changes only the fields present in `fields` (DisplayName, AltText, Folder, Tags). */
  async update(exec, id, fields) {
    await exec.query(
      `UPDATE dbo.MediaAssets
          SET DisplayName = CASE WHEN @hasName = 1 THEN @name ELSE DisplayName END,
              AltText = CASE WHEN @hasAlt = 1 THEN @alt ELSE AltText END,
              Folder = CASE WHEN @hasFolder = 1 THEN @folder ELSE Folder END,
              Tags = CASE WHEN @hasTags = 1 THEN @tags ELSE Tags END,
              UpdatedAt = SYSUTCDATETIME()
        WHERE MediaId = @id`,
      {
        id: p.int(id),
        hasName: p.bit(has(fields, 'DisplayName') ? 1 : 0), name: p.str(fields.DisplayName ?? null),
        hasAlt: p.bit(has(fields, 'AltText') ? 1 : 0), alt: p.str(fields.AltText ?? null),
        hasFolder: p.bit(has(fields, 'Folder') ? 1 : 0), folder: p.str(fields.Folder ?? null),
        hasTags: p.bit(has(fields, 'Tags') ? 1 : 0), tags: p.str(fields.Tags ?? null),
      },
    );
  },

  /** Points the row at a new file (same MediaId). */
  async replaceFile(exec, id, r) {
    await exec.query(
      `UPDATE dbo.MediaAssets
          SET StoredName = @stored, Mime = @mime, Bytes = @bytes, Width = @width, Height = @height, Sha256 = @sha, UpdatedAt = SYSUTCDATETIME()
        WHERE MediaId = @id`,
      { id: p.int(id), stored: p.str(r.StoredName), mime: p.str(r.Mime), bytes: p.int(r.Bytes), width: p.int(r.Width ?? null), height: p.int(r.Height ?? null), sha: p.str(r.Sha256) },
    );
  },

  async archive(exec, id) {
    await exec.query('UPDATE dbo.MediaAssets SET ArchivedAt = SYSUTCDATETIME(), UpdatedAt = SYSUTCDATETIME() WHERE MediaId = @id AND ArchivedAt IS NULL', { id: p.int(id) });
  },

  async unarchive(exec, id) {
    await exec.query('UPDATE dbo.MediaAssets SET ArchivedAt = NULL, UpdatedAt = SYSUTCDATETIME() WHERE MediaId = @id AND ArchivedAt IS NOT NULL', { id: p.int(id) });
  },

  /** Deletes the row. A usage row still pointing at it makes the foreign key refuse (409). */
  async remove(exec, id) {
    await exec.query('DELETE FROM dbo.MediaAssets WHERE MediaId = @id', { id: p.int(id) });
  },
};

module.exports = { mediaRepo, containsPattern };
