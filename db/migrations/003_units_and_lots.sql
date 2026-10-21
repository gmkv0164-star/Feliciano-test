-- Feliciano's Trays & Coffee Bar - migration 003: purchase units and stock lots
--
-- Decisions this file implements (see the prototype for the reasoning behind each):
--   * Conversions live in their own table, dbo.IngredientUnits, not as columns on Ingredients.
--   * Ingredients.UnitCost stays hand-entered. It widens to DECIMAL(18,6) so the stored RATE is
--     exact; every figure shown to a person is still rounded to two decimals in the UI.
--   * Stock is drawn oldest-RECEIVED-first. IX_Lots_Pick is that pick order.
--   * Expired lots are excluded from the pick and leave only by an explicit write-off movement.
--   * A base-unit change is allowed, but only as a restatement with a factor, recorded in
--     dbo.IngredientUnitChanges.
--
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js).
-- scripts/migrate.js runs every batch in this file inside ONE transaction, so either all of it
-- lands or none of it does. Take a database backup before applying: an applied migration is
-- recorded in dbo.SchemaMigrations and never runs again, and this file cannot be edited
-- afterwards.

-------------------------------------------------------------------------------
-- 1. Cost precision
-------------------------------------------------------------------------------
-- DECIMAL(14,4) cannot hold a true per-base-unit rate. Cooking oil at P480 the 3.785 L gallon is
-- P0.126817 per ml; at four decimals that is P0.1268, and at the two decimals the old UI implied
-- it would be P0.13 - a 2.5% error on every millilitre. Rice is worse: P1,450 the 25 kg sack is
-- P0.058 per gram, which rounds to P0.06 and overstates the highest-volume ingredient in the
-- business by 3.4%. Six decimals costs two bytes and removes the question.
-- The CHECK is dropped and re-added because SQL Server will not alter a column that a constraint
-- currently references.
ALTER TABLE dbo.Ingredients DROP CONSTRAINT CK_Ingredients_Cost;
GO
ALTER TABLE dbo.Ingredients ALTER COLUMN UnitCost DECIMAL(18,6) NOT NULL;
GO
ALTER TABLE dbo.Ingredients ADD CONSTRAINT CK_Ingredients_Cost CHECK (UnitCost >= 0);
GO

-------------------------------------------------------------------------------
-- 2. Purchase units - the conversion table
-------------------------------------------------------------------------------
-- One row per way of buying an ingredient. Deliberately holds no price: prices already live in
-- dbo.SupplierIngredients, one per supplier, and duplicating them here would create two places
-- that could disagree. This table answers one question only - how many base units are in one of
-- these - and the price tables point at it.
CREATE TABLE dbo.IngredientUnits (
  IngredientUnitId INT IDENTITY(1,1) CONSTRAINT PK_IngredientUnits PRIMARY KEY,
  IngredientId     INT NOT NULL CONSTRAINT FK_IngUnits_Ing REFERENCES dbo.Ingredients(IngredientId),
  UnitLabel        NVARCHAR(40)  NOT NULL,       -- 'kg', 'sack 25 kg', 'case of 50'
  BaseQtyPerUnit   DECIMAL(18,6) NOT NULL,       -- base units inside one of these
  IsDefault        BIT NOT NULL CONSTRAINT DF_IngUnits_Default DEFAULT 0,
  IsActive         BIT NOT NULL CONSTRAINT DF_IngUnits_Active  DEFAULT 1,
  CreatedAt        DATETIME2 NOT NULL CONSTRAINT DF_IngUnits_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_IngUnits UNIQUE (IngredientId, UnitLabel),
  CONSTRAINT CK_IngUnits_Qty CHECK (BaseQtyPerUnit > 0)
);
GO
-- At most one default per ingredient. A filtered unique index enforces it in the database rather
-- than in application code, so no code path can leave two defaults behind.
CREATE UNIQUE INDEX UX_IngUnits_OneDefault ON dbo.IngredientUnits(IngredientId)
  WHERE IsDefault = 1 AND IsActive = 1;
GO

-- Which unit a quoted price is expressed in.
-- NULL deliberately means "per base unit", which is exactly what every existing row means today.
-- Leaving the backfill NULL is what keeps the old prices correct: pointing them at the new 'kg'
-- row would silently reinterpret P320 per gram as P320 per kilo and change every margin in the
-- system by a factor of a thousand.
ALTER TABLE dbo.SupplierIngredients ADD IngredientUnitId INT NULL
  CONSTRAINT FK_SupIng_Unit REFERENCES dbo.IngredientUnits(IngredientUnitId);
GO
ALTER TABLE dbo.PurchaseOrderLines ADD IngredientUnitId INT NULL
  CONSTRAINT FK_POLines_Unit REFERENCES dbo.IngredientUnits(IngredientUnitId);
GO

-------------------------------------------------------------------------------
-- 3. Lots
-------------------------------------------------------------------------------
-- Quantities are DECIMAL(14,3), matching dbo.StockMovements.Quantity exactly. They have to agree:
-- the invariant SUM(lot remainders) = SUM(movement quantities) only holds if both sides round the
-- same way. UnitCostBase keeps six decimals like Ingredients.UnitCost.
CREATE TABLE dbo.IngredientLots (
  LotId              INT IDENTITY(1,1) CONSTRAINT PK_IngredientLots PRIMARY KEY,
  IngredientId       INT NOT NULL CONSTRAINT FK_Lots_Ing REFERENCES dbo.Ingredients(IngredientId),
  LotCode            NVARCHAR(40)  NOT NULL,
  ReceivedOn         DATE          NOT NULL,
  ExpiresOn          DATE          NULL,
  QtyReceivedBase    DECIMAL(14,3) NOT NULL,
  QtyRemainingBase   DECIMAL(14,3) NOT NULL,
  UnitCostBase       DECIMAL(18,6) NOT NULL,
  PurchaseOrderId    INT NULL CONSTRAINT FK_Lots_PO REFERENCES dbo.PurchaseOrders(PurchaseOrderId),
  CreatedByAccountId INT NULL,
  CreatedAt          DATETIME2 NOT NULL CONSTRAINT DF_Lots_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_Lots_Code UNIQUE (IngredientId, LotCode),
  -- A lot may never go negative and may never give back more than it received. This is a
  -- constraint rather than a convention so that no future code path can overdraw a lot.
  CONSTRAINT CK_Lots_Qty  CHECK (QtyReceivedBase > 0
        AND QtyRemainingBase >= 0 AND QtyRemainingBase <= QtyReceivedBase),
  CONSTRAINT CK_Lots_Cost CHECK (UnitCostBase >= 0)
);
GO
-- Oldest received first, as decided. This index IS the pick order: the consumption query reads it
-- in order and stops as soon as the requirement is covered, so the decision is enforced by the
-- physical plan and not only by an ORDER BY someone could later edit.
CREATE INDEX IX_Lots_Pick ON dbo.IngredientLots(IngredientId, ReceivedOn, LotId)
  INCLUDE (QtyRemainingBase, ExpiresOn, UnitCostBase)
  WHERE QtyRemainingBase > 0;
GO
CREATE INDEX IX_Lots_Expiry ON dbo.IngredientLots(ExpiresOn)
  WHERE QtyRemainingBase > 0 AND ExpiresOn IS NOT NULL;
GO

-- Tie every movement to the lot it came out of. Nullable because movements written before this
-- migration have no lot, and because an adjustment may legitimately apply to an ingredient as a
-- whole rather than to one lot.
ALTER TABLE dbo.StockMovements ADD LotId INT NULL
  CONSTRAINT FK_Stock_Lot REFERENCES dbo.IngredientLots(LotId);
GO
CREATE INDEX IX_Stock_Lot ON dbo.StockMovements(LotId) WHERE LotId IS NOT NULL;
GO

-------------------------------------------------------------------------------
-- 4. Base-unit restatement audit
-------------------------------------------------------------------------------
-- Changing a base unit rewrites every quantity recorded against that ingredient. dbo.AuditLog
-- stores a sanitised JSON summary, which is right for ordinary edits but cannot hold the factor
-- at the precision a later reconciliation needs. This table is the permanent record of what was
-- multiplied by what, so a report produced before the change can still be explained after it.
CREATE TABLE dbo.IngredientUnitChanges (
  ChangeId           INT IDENTITY(1,1) CONSTRAINT PK_IngUnitChanges PRIMARY KEY,
  IngredientId       INT NOT NULL CONSTRAINT FK_IUC_Ing REFERENCES dbo.Ingredients(IngredientId),
  OldBaseUnit        VARCHAR(5)    NOT NULL,
  NewBaseUnit        VARCHAR(5)    NOT NULL,
  Factor             DECIMAL(18,8) NOT NULL,   -- new base units in one old base unit
  LotsRestated       INT NOT NULL,
  MovementsRestated  INT NOT NULL,
  RecipeLinesRestated INT NOT NULL,
  UnitsRestated      INT NOT NULL,
  Reason             NVARCHAR(400) NULL,
  ChangedByAccountId INT NULL,
  ChangedAt          DATETIME2 NOT NULL CONSTRAINT DF_IUC_At DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_IUC_Factor  CHECK (Factor > 0),
  CONSTRAINT CK_IUC_Differs CHECK (OldBaseUnit <> NewBaseUnit)
);
GO

-------------------------------------------------------------------------------
-- 5. Seed one default purchase unit per ingredient
-------------------------------------------------------------------------------
-- Every ingredient gets the obvious step-up for its base unit so the forms always have something
-- to offer. Chef Bryan adds the real pack sizes (sack 25 kg, case of 50, gallon 3.785 L) from the
-- ingredient screen afterwards; these are only a floor.
INSERT INTO dbo.IngredientUnits (IngredientId, UnitLabel, BaseQtyPerUnit, IsDefault, IsActive)
SELECT i.IngredientId,
       CASE i.BaseUnit WHEN 'g' THEN N'kg' WHEN 'ml' THEN N'L' ELSE N'pc' END,
       CASE i.BaseUnit WHEN 'pc' THEN 1 ELSE 1000 END,
       1, 1
FROM dbo.Ingredients i;
GO

-------------------------------------------------------------------------------
-- 6. BACKFILL - the line this migration cannot be applied without
-------------------------------------------------------------------------------
-- Without this, every ingredient has stock on hand but no lots to draw from, and the first order
-- to reach Preparing after deployment fails as a shortage on chicken that is physically sitting
-- in the chiller. It has to be in the same transaction as the tables above.
--
-- One OPENING lot per ingredient, valued at today's UnitCost, so that
-- SUM(QtyRemainingBase) = SUM(StockMovements.Quantity) for every ingredient on day one.
--
-- ExpiresOn is deliberately NULL. The honest alternatives are both worse: carrying the earliest
-- expiry from the old movements would mark the whole opening balance as expiring on the soonest
-- date in it, and carrying a date already in the past would make the opening lot unusable the
-- moment it is created - the exact failure this backfill exists to prevent. Review expiry dates
-- on the inventory screen after migrating; from here on every received lot carries its own.
INSERT INTO dbo.IngredientLots
  (IngredientId, LotCode, ReceivedOn, ExpiresOn, QtyReceivedBase, QtyRemainingBase, UnitCostBase)
SELECT i.IngredientId,
       N'OPENING',
       COALESCE(s.FirstReceipt, CAST(SYSUTCDATETIME() AS DATE)),
       NULL,
       s.OnHand,
       s.OnHand,
       i.UnitCost
FROM dbo.Ingredients i
CROSS APPLY (
  SELECT SUM(m.Quantity) AS OnHand,
         CAST(MIN(m.CreatedAt) AS DATE) AS FirstReceipt
  FROM dbo.StockMovements m
  WHERE m.IngredientId = i.IngredientId
) AS s
WHERE s.OnHand > 0;
GO

-- Movements written before this migration keep LotId = NULL on purpose. It is tempting to point
-- them all at the opening lot so the ledger looks tidy, but it would be a lie: a 'used' movement
-- from last week did not come out of a lot that represents what is left today, and the opening
-- lot would then show more consumed against it than it ever received. NULL is the truthful
-- answer - "recorded before stock was tracked by lot" - and the inventory screen shows it as a
-- dash. One visible boundary beats a tidy fiction.

-------------------------------------------------------------------------------
-- 7. Prove the invariant before the transaction commits
-------------------------------------------------------------------------------
-- If lots and the movement ledger disagree by so much as a thousandth, this migration must not
-- land. THROW rolls the whole file back, leaving the database exactly as it was, rather than
-- leaving a half-built lot system that silently miscounts stock.
DECLARE @bad INT;
SELECT @bad = COUNT(*)
FROM dbo.Ingredients i
CROSS APPLY (SELECT ISNULL(SUM(m.Quantity), 0) AS Moved
             FROM dbo.StockMovements m WHERE m.IngredientId = i.IngredientId) AS mv
CROSS APPLY (SELECT ISNULL(SUM(l.QtyRemainingBase), 0) AS Lots
             FROM dbo.IngredientLots l WHERE l.IngredientId = i.IngredientId) AS lt
WHERE mv.Moved > 0 AND ABS(mv.Moved - lt.Lots) > 0.001;

IF @bad > 0
  THROW 51010, 'Migration 003 aborted: lot remainders do not reconcile with the stock ledger.', 1;
GO
