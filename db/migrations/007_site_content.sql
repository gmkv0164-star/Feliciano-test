-- 007: website content. Draft, published pointer, immutable revisions and media assets.
-- Account ids are plain INT with no FK, like dbo.AuditLog, so history never blocks removing an account.
-- Additive only: no existing table is altered or dropped. The one touch on an existing table is
-- a trigger that makes dbo.AuditLog append-only.
-- scripts/migrate.js splits on GO lines and runs every batch in one transaction.

-------------------------------------------------------------------------------
-- 0. The site repository reads id lists with OPENJSON, which needs compatibility level 130+
-------------------------------------------------------------------------------
IF (SELECT compatibility_level FROM sys.databases WHERE name = DB_NAME()) < 130
  THROW 51012, 'Migration 007 aborted: the database compatibility level must be 130 or higher (SQL Server 2016+) for OPENJSON.', 1;
GO

-------------------------------------------------------------------------------
-- 1. Revisions (immutable history of everything ever published)
-------------------------------------------------------------------------------
CREATE TABLE dbo.SiteRevisions (
  RevisionId          INT IDENTITY(1,1) NOT NULL,
  VersionNo           INT           NOT NULL,
  DocumentJson        NVARCHAR(MAX) NOT NULL,
  Summary             NVARCHAR(2000) NOT NULL,
  -- No ON DELETE CASCADE: the INSTEAD OF DELETE trigger below forbids cascading actions on this table.
  SourceRevisionId    INT NULL,
  Kind                VARCHAR(10)   NOT NULL,
  PublishedByAccountId INT NULL,
  PublishedAt         DATETIME2     NOT NULL CONSTRAINT DF_SiteRevisions_PublishedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_SiteRevisions PRIMARY KEY (RevisionId),
  CONSTRAINT UQ_SiteRevisions_VersionNo UNIQUE (VersionNo),
  CONSTRAINT CK_SiteRevisions_Kind CHECK (Kind IN ('initial','publish','restore')),
  CONSTRAINT CK_SiteRevisions_Json CHECK (ISJSON(DocumentJson) = 1),
  CONSTRAINT FK_SiteRevisions_Source FOREIGN KEY (SourceRevisionId) REFERENCES dbo.SiteRevisions(RevisionId)
);
GO

CREATE TRIGGER dbo.TR_SiteRevisions_Immutable ON dbo.SiteRevisions INSTEAD OF UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  THROW 51000, 'Rule: published website revisions are permanent and cannot be changed or removed.', 1;
END;
GO

-------------------------------------------------------------------------------
-- 2. Draft (one row) and published pointer (one row)
-------------------------------------------------------------------------------
CREATE TABLE dbo.SiteDraft (
  Id                     TINYINT       NOT NULL,
  DocumentJson           NVARCHAR(MAX) NOT NULL,
  Version                INT           NOT NULL,
  BaseRevisionId         INT NULL,
  RestoredFromRevisionId INT NULL,     -- set by restore, cleared by publish or discard
  UpdatedByAccountId     INT NULL,
  UpdatedAt              DATETIME2     NOT NULL CONSTRAINT DF_SiteDraft_UpdatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_SiteDraft PRIMARY KEY (Id),
  CONSTRAINT CK_SiteDraft_Id CHECK (Id = 1),
  CONSTRAINT CK_SiteDraft_Json CHECK (ISJSON(DocumentJson) = 1),
  CONSTRAINT FK_SiteDraft_Base FOREIGN KEY (BaseRevisionId) REFERENCES dbo.SiteRevisions(RevisionId),
  CONSTRAINT FK_SiteDraft_RestoredFrom FOREIGN KEY (RestoredFromRevisionId) REFERENCES dbo.SiteRevisions(RevisionId)
);
GO

CREATE TABLE dbo.SitePublished (
  Id                TINYINT   NOT NULL,
  CurrentRevisionId INT       NOT NULL,
  UpdatedAt         DATETIME2 NOT NULL CONSTRAINT DF_SitePublished_UpdatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT PK_SitePublished PRIMARY KEY (Id),
  CONSTRAINT CK_SitePublished_Id CHECK (Id = 1),
  CONSTRAINT FK_SitePublished_Revision FOREIGN KEY (CurrentRevisionId) REFERENCES dbo.SiteRevisions(RevisionId)
);
GO

-------------------------------------------------------------------------------
-- 3. Media
-------------------------------------------------------------------------------
CREATE TABLE dbo.MediaAssets (
  MediaId             INT IDENTITY(1,1) NOT NULL,
  StoredName          VARCHAR(80)   NOT NULL,
  OriginalName        NVARCHAR(200) NOT NULL,
  DisplayName         NVARCHAR(120) NOT NULL,
  Mime                VARCHAR(40)   NOT NULL,
  Bytes               INT           NOT NULL,
  Width               INT NULL,
  Height              INT NULL,
  AltText             NVARCHAR(300) NULL,
  Folder              NVARCHAR(60)  NULL,
  Tags                NVARCHAR(300) NULL,
  Sha256              CHAR(64)      NOT NULL,
  UploadedByAccountId INT NULL,
  CreatedAt           DATETIME2     NOT NULL CONSTRAINT DF_MediaAssets_CreatedAt DEFAULT SYSUTCDATETIME(),
  UpdatedAt           DATETIME2     NOT NULL CONSTRAINT DF_MediaAssets_UpdatedAt DEFAULT SYSUTCDATETIME(),
  ArchivedAt          DATETIME2 NULL,
  CONSTRAINT PK_MediaAssets PRIMARY KEY (MediaId),
  CONSTRAINT UQ_MediaAssets_StoredName UNIQUE (StoredName),
  CONSTRAINT CK_MediaAssets_Mime CHECK (Mime IN ('image/png','image/jpeg','image/webp','image/gif','video/mp4')),
  CONSTRAINT CK_MediaAssets_Bytes CHECK (Bytes >= 0)
);
GO

CREATE INDEX IX_MediaAssets_Folder ON dbo.MediaAssets(Folder);
CREATE INDEX IX_MediaAssets_Created ON dbo.MediaAssets(CreatedAt DESC);
GO

-- Which media each draft or revision references; maintained on every draft save and publish.
-- RevisionId is NULL for the draft scope and required for the revision scope.
CREATE TABLE dbo.SiteMediaUsage (
  Scope      VARCHAR(8) NOT NULL,
  RevisionId INT NULL,
  MediaId    INT NOT NULL,
  CONSTRAINT CK_SiteMediaUsage_Scope CHECK (Scope IN ('draft','revision')),
  CONSTRAINT CK_SiteMediaUsage_ScopeRevision CHECK ((Scope = 'draft' AND RevisionId IS NULL) OR (Scope = 'revision' AND RevisionId IS NOT NULL)),
  CONSTRAINT UQ_SiteMediaUsage UNIQUE (Scope, RevisionId, MediaId),
  CONSTRAINT FK_SiteMediaUsage_Revision FOREIGN KEY (RevisionId) REFERENCES dbo.SiteRevisions(RevisionId),
  CONSTRAINT FK_SiteMediaUsage_Media FOREIGN KEY (MediaId) REFERENCES dbo.MediaAssets(MediaId)
);
GO

CREATE INDEX IX_SiteMediaUsage_Media ON dbo.SiteMediaUsage(MediaId);
GO

-------------------------------------------------------------------------------
-- 4. The audit trail becomes append-only
-------------------------------------------------------------------------------
-- No application code updates or deletes dbo.AuditLog; INSERT is untouched.
CREATE TRIGGER dbo.TR_AuditLog_AppendOnly ON dbo.AuditLog INSTEAD OF UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  THROW 51000, 'Rule: the audit log is append-only and cannot be changed or removed.', 1;
END;
GO

-------------------------------------------------------------------------------
-- 5. Prove the objects exist before the transaction commits
-------------------------------------------------------------------------------
DECLARE @missing INT = 0;
SELECT @missing = COUNT(*)
FROM (VALUES (N'dbo.SiteDraft'), (N'dbo.SiteRevisions'), (N'dbo.SitePublished'), (N'dbo.MediaAssets'),
             (N'dbo.SiteMediaUsage'), (N'dbo.TR_SiteRevisions_Immutable'), (N'dbo.TR_AuditLog_AppendOnly')) AS t(n)
WHERE OBJECT_ID(n) IS NULL;

IF @missing > 0
  THROW 51011, 'Migration 007 aborted: site content objects are missing.', 1;
GO
