-- Feliciano's Trays & Coffee Bar - migration 002
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js).
--
-- Three changes, each closing a reported gap:
--
--   1. Cancelled and Refunded order statuses. Until now the only way to clear an order was to
--      delete it, which destroyed the financial and audit trail. Cancellation is now a recorded
--      event like any other status change, so a cancelled order keeps its history.
--
--   2. Refunds as negative payments. OrderPayments gains a Kind, and the amount rule becomes
--      sign-by-kind. The balance is read everywhere as SUM(Amount), so a refund reduces the paid
--      amount with no change to a single query, and the ledger stays append-only: money paid back
--      is a new row, never an edit or a deletion of the original payment.
--
--   3. IsDurable on Ingredients. Chafing dishes, urns and tongs are stocked but never consumed by
--      a recipe, so they must be excluded from recipe lines, from automatic deduction when an
--      order starts preparing, and from par-level purchasing suggestions.
--
-- Deliberately NOT enforced in the database: that a durable item cannot carry an expiry date, and
-- that a durable item cannot appear in a recipe. Both are checked in the application, where the
-- message can explain itself; a CHECK violation surfaces here as a generic constraint error that
-- would tell the user nothing useful.

-- ---------------------------------------------------------------------------
-- 1. Order statuses
-- The linear flow (Pending -> Confirmed -> Preparing -> Packed -> Out for Delivery -> Delivered
-- -> Paid) is unchanged. Cancelled and Refunded sit outside that line as terminal states; which
-- states they may be reached from is enforced by the application, not by this constraint, because
-- a CHECK can only see the row's new value and not the transition.
-- ---------------------------------------------------------------------------
ALTER TABLE dbo.Orders DROP CONSTRAINT IF EXISTS CK_Orders_Status;
GO
ALTER TABLE dbo.Orders ADD CONSTRAINT CK_Orders_Status CHECK (CurrentStatus IN
  ('Pending', 'Confirmed', 'Preparing', 'Packed', 'Out for Delivery', 'Delivered', 'Paid', 'Cancelled', 'Refunded'));
GO

-- ---------------------------------------------------------------------------
-- 2. Refunds
-- Existing rows become Kind = 'payment', which is what they are.
-- ---------------------------------------------------------------------------
ALTER TABLE dbo.OrderPayments ADD Kind VARCHAR(10) NOT NULL CONSTRAINT DF_Payments_Kind DEFAULT 'payment';
GO
ALTER TABLE dbo.OrderPayments ADD CONSTRAINT CK_Payments_Kind CHECK (Kind IN ('payment', 'refund'));
GO
-- The old rule was Amount > 0, which made a refund impossible to record.
ALTER TABLE dbo.OrderPayments DROP CONSTRAINT IF EXISTS CK_Payments_Amount;
GO
ALTER TABLE dbo.OrderPayments ADD CONSTRAINT CK_Payments_Amount CHECK (
  (Kind = 'payment' AND Amount > 0) OR (Kind = 'refund' AND Amount < 0));
GO

-- ---------------------------------------------------------------------------
-- 3. Durable goods
-- ---------------------------------------------------------------------------
ALTER TABLE dbo.Ingredients ADD IsDurable BIT NOT NULL CONSTRAINT DF_Ingredients_Durable DEFAULT 0;
GO
-- Durable items are listed and counted far more often than they are consumed, and every screen
-- that offers ingredients now filters on this column.
CREATE INDEX IX_Ingredients_Durable ON dbo.Ingredients(IsDurable, IsActive) INCLUDE (Name);
GO
