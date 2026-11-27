/* =====================================================================
   008 - Sign in with Google (OpenID Connect)
   Feliciano's Trays & Coffee Bar
   ---------------------------------------------------------------------
   Run after 001_schema.sql. Every batch is guarded, so it is safe to run twice.

   1. AccountIdentities - "this Google account belongs to that Accounts row".
      Keyed by Google's `sub` (a permanent id for the Google account),
      NOT by email. People change Gmail addresses; `sub` never changes.
      An account can have at most one Google identity, and a Google
      identity can belong to at most one account.

   2. OAuthAttempts - one row per click on "Sign in with Google".
      Holds the state, nonce and PKCE verifier for that attempt, bound to
      a short-lived cookie in the browser that started it. Single use,
      expires after 10 minutes. Only a SHA-256 of the cookie is stored,
      the same way dbo.Sessions stores session tokens.
   ===================================================================== */
SET XACT_ABORT ON;
GO

IF OBJECT_ID(N'dbo.AccountIdentities', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.AccountIdentities (
    IdentityId   INT IDENTITY(1,1) CONSTRAINT PK_AccountIdentities PRIMARY KEY,
    AccountId    INT NOT NULL CONSTRAINT FK_AI_Account REFERENCES dbo.Accounts(AccountId) ON DELETE CASCADE,
    Provider     VARCHAR(20)   NOT NULL CONSTRAINT CK_AI_Provider CHECK (Provider IN ('google')),
    Subject      VARCHAR(255)  NOT NULL,          -- Google's `sub` claim
    Email        NVARCHAR(254) NOT NULL,          -- verified by Google at link time; for display only
    LinkedAt     DATETIME2 NOT NULL CONSTRAINT DF_AI_Linked DEFAULT SYSUTCDATETIME(),
    LastLoginAt  DATETIME2 NULL,
    CONSTRAINT UQ_AI_Subject UNIQUE (Provider, Subject),
    CONSTRAINT UQ_AI_AccountProvider UNIQUE (AccountId, Provider)
  );
END
GO

IF OBJECT_ID(N'dbo.OAuthAttempts', N'U') IS NULL
BEGIN
  CREATE TABLE dbo.OAuthAttempts (
    AttemptId     BIGINT IDENTITY(1,1) CONSTRAINT PK_OAuthAttempts PRIMARY KEY,
    CookieHash    CHAR(64)     NOT NULL CONSTRAINT UQ_OA_Cookie UNIQUE,  -- SHA-256 hex of the browser cookie
    Provider      VARCHAR(20)  NOT NULL CONSTRAINT CK_OA_Provider CHECK (Provider IN ('google')),
    Purpose       VARCHAR(10)  NOT NULL CONSTRAINT CK_OA_Purpose CHECK (Purpose IN ('login','link')),
    State         VARCHAR(64)  NOT NULL,
    Nonce         VARCHAR(64)  NOT NULL,
    CodeVerifier  VARCHAR(128) NOT NULL,
    LinkAccountId INT NULL,                       -- set only for Purpose = 'link'
    Stage         VARCHAR(10)  NOT NULL CONSTRAINT DF_OA_Stage DEFAULT 'Started'
                  CONSTRAINT CK_OA_Stage CHECK (Stage IN ('Started','Signup','Done')),
    Subject       VARCHAR(255)  NULL,             -- filled when Google confirms a new person (Stage = 'Signup')
    Email         NVARCHAR(254) NULL,
    GivenName     NVARCHAR(120) NULL,
    Ip            NVARCHAR(64)  NULL,
    CreatedAt     DATETIME2 NOT NULL CONSTRAINT DF_OA_Created DEFAULT SYSUTCDATETIME(),
    ExpiresAt     DATETIME2 NOT NULL
  );
END
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_OA_Expires' AND object_id = OBJECT_ID(N'dbo.OAuthAttempts'))
  CREATE INDEX IX_OA_Expires ON dbo.OAuthAttempts(ExpiresAt);
GO
