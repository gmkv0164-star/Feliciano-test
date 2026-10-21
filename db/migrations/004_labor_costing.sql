-- Feliciano's Trays & Coffee Bar - migration 004: labour costing per order
--
-- The system has had two different labour numbers blurred into one. This separates them:
--
--   The estimate   One business-wide rate per pax, held in dbo.AppSettings under
--                  'labor.cost_per_pax'. It prices a quote and gives a margin before the job is
--                  done. From here it replaces dbo.Recipes.LaborCostPerServing, which stops
--                  being read. The column stays - dropping it would destroy history - but
--                  nothing uses it.
--
--   The actual     How many helpers really worked a given order, recorded afterwards. Cost is
--                  rate x servings x helpers, so three helpers on a 10-pax tray at P14 is P420,
--                  not P140.
--
-- Sales & profit uses the actual once it exists and the estimate until then, never both. Adding
-- them would double-count the same labour, which is the mistake the report already warns about.
--
-- The rate is stamped on each order when it is created. Raising the rate from P14 to P16 in
-- March therefore leaves February's orders costed at P14, so a report that has already been read
-- never changes underneath you - the same rule that keeps a lot at the price it was bought for.
--
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js), and the
-- whole file runs in ONE transaction. Take a backup before applying; an applied migration is
-- recorded in dbo.SchemaMigrations and can never be edited.

-------------------------------------------------------------------------------
-- 1. Labour columns on the order
-------------------------------------------------------------------------------
-- LaborRatePerPax is the stamp: the rate as it stood the moment this order was created.
-- LaborerCount NULL means "nobody has said yet", which is different from zero helpers, so the
-- report can tell an unrecorded order apart from one that genuinely needed no extra hands.
-- LaborCost is stored rather than derived because the order's items can be edited afterwards,
-- and what the helpers were paid for the job they actually did must not drift when they are.
ALTER TABLE dbo.Orders ADD
  LaborRatePerPax          DECIMAL(12,4) NULL,
  LaborerCount             INT           NULL,
  LaborCost                DECIMAL(12,2) NULL,
  LaborNote                NVARCHAR(300) NULL,
  LaborRecordedByAccountId INT           NULL,
  LaborRecordedAt          DATETIME2     NULL;
GO

ALTER TABLE dbo.Orders ADD CONSTRAINT CK_Orders_LaborerCount
  CHECK (LaborerCount IS NULL OR (LaborerCount >= 0 AND LaborerCount <= 200));
GO
ALTER TABLE dbo.Orders ADD CONSTRAINT CK_Orders_LaborCost
  CHECK (LaborCost IS NULL OR LaborCost >= 0);
GO
ALTER TABLE dbo.Orders ADD CONSTRAINT CK_Orders_LaborRate
  CHECK (LaborRatePerPax IS NULL OR LaborRatePerPax >= 0);
GO
-- The headcount and the money it produced travel together. One without the other would let a
-- report show a labour cost nobody can explain, or a headcount that costs nothing.
ALTER TABLE dbo.Orders ADD CONSTRAINT CK_Orders_LaborPair
  CHECK ((LaborerCount IS NULL AND LaborCost IS NULL)
      OR (LaborerCount IS NOT NULL AND LaborCost IS NOT NULL));
GO

-------------------------------------------------------------------------------
-- 2. Stamp a rate on the orders that already exist
-------------------------------------------------------------------------------
-- Orders placed before today were costed at their recipe's own labour figure (P11 to P13 in the
-- demo data). From here every order carries a stamped rate instead, so these need one too or
-- they would fall back to today's setting forever and their reported labour would move every
-- time the rate changes.
--
-- This is a one-time restatement: those orders' labour cost changes from their recipe's rate to
-- the rate below. It is visible, it happens once, and after it every order's labour figure is
-- fixed for good. Reads the configured rate if one has been saved, otherwise the P14 default.
DECLARE @rate DECIMAL(12,4) =
  (SELECT TRY_CONVERT(DECIMAL(12,4), SettingValue) FROM dbo.AppSettings WHERE SettingKey = 'labor.cost_per_pax');

UPDATE dbo.Orders SET LaborRatePerPax = ISNULL(@rate, 14.0000) WHERE LaborRatePerPax IS NULL;
GO

-------------------------------------------------------------------------------
-- 3. Finding the orders still waiting for a headcount
-------------------------------------------------------------------------------
-- Filtered to the unrecorded ones, which is the only set anyone queries: the work list of orders
-- that have been delivered but whose labour nobody has entered yet.
CREATE INDEX IX_Orders_LaborPending ON dbo.Orders(OrderDate DESC)
  INCLUDE (OrderNo, CurrentStatus, LaborRatePerPax)
  WHERE LaborerCount IS NULL;
GO
