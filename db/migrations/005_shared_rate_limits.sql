-- Feliciano's Trays & Coffee Bar - migration 005: rate limiting in a shared store
--
-- Brute-force protection and API throttling were counted in a Map inside the Node process. That
-- works for exactly one server: start a second, and an attacker gets the full allowance against
-- each of them, while a restart forgets every count. This moves the counters into the database,
-- which is the one thing every instance already shares.
--
-- Fixed window rather than the sliding window the in-memory limiter used. A sliding window needs
-- a row per hit; a fixed window needs one row per key, and one statement to update it. The honest
-- cost of that trade is the boundary: someone can spend their whole allowance at the end of one
-- window and again at the start of the next, so a determined caller gets up to twice the limit
-- across two adjacent windows. For throttling an ordering site that is an acceptable price for a
-- table that stays small and a check that is one seek.
--
-- Timestamps come from SYSUTCDATETIME() on the database, never from the application clock, so two
-- servers whose clocks disagree still count into the same window.
--
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js).

CREATE TABLE dbo.RateLimits (
  -- 'api:203.0.113.4', 'id:admin.maria3377@gmail.com', 'reg:203.0.113.4'. The caller composes
  -- the key; this table only counts. Latin1_General_BIN2 so that two keys differing in case are
  -- two buckets, which matters because an IP and a login id are both case-sensitive here.
  BucketKey   VARCHAR(200) COLLATE Latin1_General_BIN2 NOT NULL CONSTRAINT PK_RateLimits PRIMARY KEY,
  WindowStart DATETIME2(3) NOT NULL,
  Hits        INT          NOT NULL,
  ExpiresAt   DATETIME2(3) NOT NULL,
  CONSTRAINT CK_RateLimits_Hits CHECK (Hits >= 0)
);
GO

-- The sweep reads this; nothing else ever scans the table.
CREATE INDEX IX_RateLimits_Expiry ON dbo.RateLimits(ExpiresAt);
GO
