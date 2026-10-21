-- Feliciano's Trays & Coffee Bar - migration 006: weekly team orders
--
-- Brings the Google Form in-house. Two things it could never do are the reason:
--
--   Chef Bryan owns the menu.  The fifteen dishes and their prices live in a table he edits
--   rather than as text typed into a form. Changing a price is a row update, not a form edit that
--   leaves everyone with a half-filled copy looking at the old one.
--
--   The total is known.  A form cannot add up its own options, which is why the payment page has
--   to say the total "will be confirmed by Feliciano's after we receive your order". The menu
--   points at product variants, so the price is a number and the coordinator sees the week's
--   total before submitting.
--
-- Everything downstream stays as it is. A submission creates ordinary rows in dbo.Orders, one per
-- day chosen, starting at Pending - which is exactly what the form's own steps three and four
-- describe: received, not yet confirmed. Verifying payment moves them to Confirmed through the
-- existing status flow. Stock still deducts from lots at Preparing, labour is still recorded per
-- order, and Sales & profit still ignores Pending because NON_SALES_STATUSES already says so.
--
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js), and the
-- whole file runs in ONE transaction. Take a backup before applying.

-------------------------------------------------------------------------------
-- 1. The weekly menu
-------------------------------------------------------------------------------
-- Points at a ProductVariant rather than holding a name and a price of its own. That is the
-- whole difference between this and the form: a variant carries a recipe, so the dish deducts
-- stock when it is cooked, costs something on Sales & profit, and appears on the production
-- sheet. A dish stored as text is invisible to every one of those.
CREATE TABLE dbo.WeeklyMenuOptions (
  WeeklyMenuOptionId INT IDENTITY(1,1) CONSTRAINT PK_WeeklyMenuOptions PRIMARY KEY,
  DayOfWeek          TINYINT NOT NULL,          -- 1 = Monday, matching the form's Mon-Fri cards
  VariantId          INT     NOT NULL CONSTRAINT FK_WMO_Variant REFERENCES dbo.ProductVariants(VariantId),
  SortOrder          INT     NOT NULL CONSTRAINT DF_WMO_Sort   DEFAULT 0,
  IsActive           BIT     NOT NULL CONSTRAINT DF_WMO_Active DEFAULT 1,
  UpdatedAt          DATETIME2 NOT NULL CONSTRAINT DF_WMO_At   DEFAULT SYSUTCDATETIME(),
  UpdatedByAccountId INT     NULL,
  -- The same dish may appear on two different days; it may not appear twice on one.
  CONSTRAINT UQ_WMO     UNIQUE (DayOfWeek, VariantId),
  CONSTRAINT CK_WMO_Day CHECK (DayOfWeek BETWEEN 1 AND 7)
);
GO

-- The order form reads this index and nothing else.
CREATE INDEX IX_WMO_Day ON dbo.WeeklyMenuOptions(DayOfWeek, SortOrder)
  INCLUDE (VariantId) WHERE IsActive = 1;
GO

-------------------------------------------------------------------------------
-- 2. A coordinator's weekly submission
-------------------------------------------------------------------------------
-- One week per submission, deliberately. The form calls itself a weekly order and takes a start
-- date; the payment page mentions a "subscription schedule". Those are two different products,
-- and a week at a time is honest about what is being committed to - it also gives a natural
-- moment to re-confirm headcount, which changes constantly. Repeating a week is one action on
-- top of this; unpicking a subscription into weeks is not.
CREATE TABLE dbo.TeamOrders (
  TeamOrderId     INT IDENTITY(1,1) CONSTRAINT PK_TeamOrders PRIMARY KEY,
  CustomerId      INT           NOT NULL CONSTRAINT FK_TO_Customer REFERENCES dbo.Customers(CustomerId),
  Department      NVARCHAR(120) NULL,
  DeliveryAddress NVARCHAR(500) NOT NULL,
  DeliveryTime    VARCHAR(10)   NOT NULL,   -- one of the seven slots the form offers
  WeekStartsOn    DATE          NOT NULL,
  -- Agreed on Viber or Messenger after the order arrives, exactly as the form describes, so it
  -- is not known at submission.
  PaymentMethod   VARCHAR(20)   NULL,
  Status          VARCHAR(12)   NOT NULL CONSTRAINT DF_TO_Status DEFAULT 'Submitted',
  Notes           NVARCHAR(600) NULL,       -- the form's Additional Notes
  SubmittedAt     DATETIME2     NOT NULL CONSTRAINT DF_TO_At DEFAULT SYSUTCDATETIME(),
  ReviewedAt      DATETIME2     NULL,
  ReviewedByAccountId INT       NULL,
  RepeatedFromTeamOrderId INT   NULL CONSTRAINT FK_TO_Repeat REFERENCES dbo.TeamOrders(TeamOrderId),
  CONSTRAINT CK_TO_Status CHECK (Status IN ('Submitted','Confirmed','Declined','Cancelled')),
  CONSTRAINT CK_TO_Method CHECK (PaymentMethod IS NULL OR PaymentMethod IN ('Cash','GCash','Bank Transfer','Cash on Delivery'))
);
GO

CREATE INDEX IX_TO_Review ON dbo.TeamOrders(SubmittedAt DESC)
  INCLUDE (CustomerId, WeekStartsOn) WHERE Status = 'Submitted';
GO
CREATE INDEX IX_TO_Customer ON dbo.TeamOrders(CustomerId, WeekStartsOn DESC);
GO

-------------------------------------------------------------------------------
-- 3. The days they actually filled in
-------------------------------------------------------------------------------
-- One row per day chosen. A day left blank is simply absent, which is what the form's
-- "fill up only desired days and quantity preferred" means. OrderId is filled in when the
-- submission creates its orders, so a day can be traced to the order it became and back.
CREATE TABLE dbo.TeamOrderDays (
  TeamOrderDayId INT IDENTITY(1,1) CONSTRAINT PK_TeamOrderDays PRIMARY KEY,
  TeamOrderId INT     NOT NULL CONSTRAINT FK_TOD_TeamOrder REFERENCES dbo.TeamOrders(TeamOrderId) ON DELETE CASCADE,
  DayOfWeek   TINYINT NOT NULL,
  VariantId   INT     NOT NULL CONSTRAINT FK_TOD_Variant REFERENCES dbo.ProductVariants(VariantId),
  Quantity    INT     NOT NULL,
  OrderId     INT     NULL CONSTRAINT FK_TOD_Order REFERENCES dbo.Orders(OrderId),
  CONSTRAINT UQ_TOD     UNIQUE (TeamOrderId, DayOfWeek),
  CONSTRAINT CK_TOD_Day CHECK (DayOfWeek BETWEEN 1 AND 7),
  CONSTRAINT CK_TOD_Qty CHECK (Quantity BETWEEN 1 AND 1000)
);
GO

-------------------------------------------------------------------------------
-- 4. Where a generated order came from
-------------------------------------------------------------------------------
-- Nullable, because almost every order has no team order behind it. The kitchen never needs to
-- know the difference; this is only so an order can be traced back to the week that booked it.
ALTER TABLE dbo.Orders ADD TeamOrderId INT NULL
  CONSTRAINT FK_Orders_TeamOrder REFERENCES dbo.TeamOrders(TeamOrderId);
GO
CREATE INDEX IX_Orders_TeamOrder ON dbo.Orders(TeamOrderId) WHERE TeamOrderId IS NOT NULL;
GO

-------------------------------------------------------------------------------
-- 5. No menu rows are seeded here, on purpose
-------------------------------------------------------------------------------
-- The fifteen dishes on the form do not exist as products yet - the seeded menu is trays, and
-- these are per-head meals. Seeding menu options now would point them at variants that are not
-- there, or worse, at whichever variant happened to have the right id.
--
-- Run `npm run seed:team-menu` after this migration. It creates the dishes as products with
-- per-head variants AND recipes, then fills this table. The recipe is the part that matters:
-- without one a dish sells fine but deducts no stock and costs zero, so every margin reads
-- better than it is - which is exactly what the costCoverage warning on the reports screen
-- exists to catch.
