-- Feliciano's Trays & Coffee Bar - schema (Microsoft SQL Server 2019+)
-- Scope: see docs/REQUIREMENTS_TRACEABILITY.md for the list of features intentionally not modelled.
-- Batches are separated by lines containing only GO (handled by scripts/migrate.js).

CREATE TABLE dbo.Accounts (
  AccountId           INT IDENTITY(1,1) CONSTRAINT PK_Accounts PRIMARY KEY,
  LoginId             NVARCHAR(120) NOT NULL,
  IdentifierKind      VARCHAR(40)   NOT NULL CONSTRAINT DF_Accounts_Kind DEFAULT 'generated-gmail-style',
  ContactEmail        NVARCHAR(254) NULL,            -- optional, UNVERIFIED, never used for login or authorization
  DisplayName         NVARCHAR(120) NOT NULL,
  Role                VARCHAR(20)   NOT NULL,        -- the ONLY source of truth for permissions
  PasswordHash        NVARCHAR(255) NOT NULL,        -- Argon2id
  MustChangePassword  BIT NOT NULL CONSTRAINT DF_Accounts_Must DEFAULT 0,
  IsActive            BIT NOT NULL CONSTRAINT DF_Accounts_Active DEFAULT 1,
  TokenVersion        INT NOT NULL CONSTRAINT DF_Accounts_TV DEFAULT 1,   -- bump to invalidate sessions
  FailedLogins        INT NOT NULL CONSTRAINT DF_Accounts_Fail DEFAULT 0,
  LockedUntil         DATETIME2 NULL,
  CreatedByAccountId  INT NULL,
  CreatedAt           DATETIME2 NOT NULL CONSTRAINT DF_Accounts_Created DEFAULT SYSUTCDATETIME(),
  UpdatedAt           DATETIME2 NOT NULL CONSTRAINT DF_Accounts_Updated DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_Accounts_Role CHECK (Role IN ('customer','staff','admin','superadmin')),
  CONSTRAINT CK_Accounts_LoginLower CHECK (LoginId COLLATE Latin1_General_BIN2 = LOWER(LoginId) COLLATE Latin1_General_BIN2)
);
CREATE UNIQUE INDEX UX_Accounts_LoginId ON dbo.Accounts(LoginId);
CREATE INDEX IX_Accounts_Role ON dbo.Accounts(Role, IsActive);
GO

-- Defence in depth: the database itself refuses to leave the system without an active superadmin.
-- NOTE: the trigger covers UPDATE and DELETE only. SQL Server forbids OUTPUT (without INTO) on statements whose
-- action has a trigger, so INSERT ... OUTPUT on this table (used to read back new IDs) stays legal. Do not add an
-- INSERT trigger or an UPDATE ... OUTPUT statement on dbo.Accounts without revisiting the repositories.
CREATE TRIGGER dbo.TR_Accounts_KeepSuperadmin ON dbo.Accounts AFTER UPDATE, DELETE AS
BEGIN
  SET NOCOUNT ON;
  IF EXISTS (SELECT 1 FROM deleted WHERE Role = 'superadmin' AND IsActive = 1)
     AND NOT EXISTS (SELECT 1 FROM dbo.Accounts WHERE Role = 'superadmin' AND IsActive = 1)
  BEGIN
    ROLLBACK TRANSACTION;
    THROW 51000, 'Rule: the last active superadmin cannot be removed, demoted or disabled.', 1;
  END
END;
GO

CREATE TABLE dbo.Sessions (
  SessionId     BIGINT IDENTITY(1,1) CONSTRAINT PK_Sessions PRIMARY KEY,
  TokenHash     CHAR(64) NOT NULL,                 -- SHA-256 of the cookie token; the token itself is never stored
  AccountId     INT NOT NULL CONSTRAINT FK_Sessions_Account REFERENCES dbo.Accounts(AccountId) ON DELETE CASCADE,
  TokenVersion  INT NOT NULL,
  CsrfToken     VARCHAR(64) NOT NULL,
  CreatedAt     DATETIME2 NOT NULL CONSTRAINT DF_Sessions_Created DEFAULT SYSUTCDATETIME(),
  LastSeenAt    DATETIME2 NOT NULL CONSTRAINT DF_Sessions_Seen DEFAULT SYSUTCDATETIME(),
  ExpiresAt     DATETIME2 NOT NULL,
  RevokedAt     DATETIME2 NULL,
  Ip            NVARCHAR(64) NULL,
  UserAgent     NVARCHAR(200) NULL
);
CREATE UNIQUE INDEX UX_Sessions_Token ON dbo.Sessions(TokenHash);
CREATE INDEX IX_Sessions_Account ON dbo.Sessions(AccountId);
GO

CREATE TABLE dbo.Customers (
  CustomerId            INT IDENTITY(1,1) CONSTRAINT PK_Customers PRIMARY KEY,
  AccountId             INT NULL CONSTRAINT FK_Customers_Account REFERENCES dbo.Accounts(AccountId) ON DELETE SET NULL,
  Name                  NVARCHAR(120) NOT NULL,
  Phone                 NVARCHAR(20)  NOT NULL,
  Company               NVARCHAR(120) NULL,
  DeliveryAddress       NVARCHAR(500) NULL,
  Notes                 NVARCHAR(1000) NULL,           -- notes for repeat / special customers
  IsCorporate           BIT NOT NULL CONSTRAINT DF_Customers_Corp DEFAULT 0,
  RecurringOrderDetails NVARCHAR(1000) NULL,
  CreatedAt             DATETIME2 NOT NULL CONSTRAINT DF_Customers_Created DEFAULT SYSUTCDATETIME()
);
CREATE UNIQUE INDEX UX_Customers_Account ON dbo.Customers(AccountId) WHERE AccountId IS NOT NULL;
CREATE INDEX IX_Customers_Name ON dbo.Customers(Name);
GO

CREATE TABLE dbo.Categories (
  CategoryId INT IDENTITY(1,1) CONSTRAINT PK_Categories PRIMARY KEY,
  Name       NVARCHAR(80) NOT NULL CONSTRAINT UQ_Categories_Name UNIQUE,
  Kind       VARCHAR(10) NOT NULL CONSTRAINT DF_Categories_Kind DEFAULT 'meal' CONSTRAINT CK_Categories_Kind CHECK (Kind IN ('tray','meal','addon')),
  SortOrder  INT NOT NULL CONSTRAINT DF_Categories_Sort DEFAULT 0,
  IsActive   BIT NOT NULL CONSTRAINT DF_Categories_Active DEFAULT 1
);
CREATE TABLE dbo.Products (
  ProductId   INT IDENTITY(1,1) CONSTRAINT PK_Products PRIMARY KEY,
  CategoryId  INT NOT NULL CONSTRAINT FK_Products_Category REFERENCES dbo.Categories(CategoryId),
  Name        NVARCHAR(120) NOT NULL,
  Description NVARCHAR(600) NULL,
  MinQuantity INT NOT NULL CONSTRAINT DF_Products_Min DEFAULT 1 CONSTRAINT CK_Products_Min CHECK (MinQuantity >= 1),
  ImageUrl    NVARCHAR(200) NULL,
  IsActive    BIT NOT NULL CONSTRAINT DF_Products_Active DEFAULT 1,
  CreatedAt   DATETIME2 NOT NULL CONSTRAINT DF_Products_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_Products_CatName UNIQUE (CategoryId, Name)
);
CREATE TABLE dbo.ProductVariants (
  VariantId INT IDENTITY(1,1) CONSTRAINT PK_Variants PRIMARY KEY,
  ProductId INT NOT NULL CONSTRAINT FK_Variants_Product REFERENCES dbo.Products(ProductId) ON DELETE CASCADE,
  Label     NVARCHAR(40) NOT NULL,                       -- "10 Pax", "Per pack"
  Pax       INT NOT NULL CONSTRAINT CK_Variants_Pax CHECK (Pax >= 1),   -- servings per sellable unit
  Price     DECIMAL(12,2) NOT NULL CONSTRAINT CK_Variants_Price CHECK (Price >= 0),
  IsActive  BIT NOT NULL CONSTRAINT DF_Variants_Active DEFAULT 1,
  CONSTRAINT UQ_Variants_Label UNIQUE (ProductId, Label)
);
GO

CREATE TABLE dbo.Ingredients (
  IngredientId INT IDENTITY(1,1) CONSTRAINT PK_Ingredients PRIMARY KEY,
  Name         NVARCHAR(120) NOT NULL CONSTRAINT UQ_Ingredients_Name UNIQUE,
  Category     VARCHAR(20) NOT NULL CONSTRAINT CK_Ingredients_Cat CHECK (Category IN ('meat','poultry','seafood','vegetable','rice','sauce','dry goods','dairy','packaging')),
  BaseUnit     VARCHAR(5)  NOT NULL CONSTRAINT CK_Ingredients_Unit CHECK (BaseUnit IN ('g','ml','pc')),
  UnitCost     DECIMAL(14,4) NOT NULL CONSTRAINT CK_Ingredients_Cost CHECK (UnitCost >= 0),   -- cost per base unit
  ParLevel     DECIMAL(14,3) NOT NULL CONSTRAINT DF_Ingredients_Par DEFAULT 0 CONSTRAINT CK_Ingredients_Par CHECK (ParLevel >= 0),
  TracksExpiry BIT NOT NULL CONSTRAINT DF_Ingredients_Exp DEFAULT 0,
  IsActive     BIT NOT NULL CONSTRAINT DF_Ingredients_Active DEFAULT 1
);
CREATE TABLE dbo.Recipes (
  RecipeId               INT IDENTITY(1,1) CONSTRAINT PK_Recipes PRIMARY KEY,
  ProductId              INT NOT NULL CONSTRAINT FK_Recipes_Product REFERENCES dbo.Products(ProductId) ON DELETE CASCADE,
  YieldServings          DECIMAL(10,2) NOT NULL CONSTRAINT CK_Recipes_Yield CHECK (YieldServings > 0),
  LaborCostPerServing    DECIMAL(12,4) NOT NULL CONSTRAINT DF_Recipes_Labor DEFAULT 0 CONSTRAINT CK_Recipes_Labor CHECK (LaborCostPerServing >= 0),
  OverheadCostPerServing DECIMAL(12,4) NOT NULL CONSTRAINT DF_Recipes_Over DEFAULT 0 CONSTRAINT CK_Recipes_Over CHECK (OverheadCostPerServing >= 0),  -- gas, electricity, other production overhead
  Notes                  NVARCHAR(600) NULL,
  CONSTRAINT UQ_Recipes_Product UNIQUE (ProductId)
);
CREATE TABLE dbo.RecipeLines (
  RecipeLineId INT IDENTITY(1,1) CONSTRAINT PK_RecipeLines PRIMARY KEY,
  RecipeId     INT NOT NULL CONSTRAINT FK_RecipeLines_Recipe REFERENCES dbo.Recipes(RecipeId) ON DELETE CASCADE,
  IngredientId INT NOT NULL CONSTRAINT FK_RecipeLines_Ing REFERENCES dbo.Ingredients(IngredientId),
  Quantity     DECIMAL(14,4) NOT NULL CONSTRAINT CK_RecipeLines_Qty CHECK (Quantity > 0),
  Basis        VARCHAR(5) NOT NULL CONSTRAINT CK_RecipeLines_Basis CHECK (Basis IN ('batch','unit')),
  CONSTRAINT UQ_RecipeLines UNIQUE (RecipeId, IngredientId, Basis)
);
GO

-- Append-only ledger. Current stock = SUM(Quantity). Corrections are superadmin-only.
CREATE TABLE dbo.StockMovements (
  MovementId          BIGINT IDENTITY(1,1) CONSTRAINT PK_StockMovements PRIMARY KEY,
  IngredientId        INT NOT NULL CONSTRAINT FK_Stock_Ing REFERENCES dbo.Ingredients(IngredientId),
  MovementType        VARCHAR(12) NOT NULL CONSTRAINT CK_Stock_Type CHECK (MovementType IN ('received','used','adjustment','waste','spoilage')),
  Quantity            DECIMAL(14,3) NOT NULL,
  ExpiryDate          DATE NULL,
  Note                NVARCHAR(500) NULL,
  OrderId             INT NULL,
  PurchaseOrderId     INT NULL,
  CreatedByAccountId  INT NULL,
  CreatedAt           DATETIME2 NOT NULL CONSTRAINT DF_Stock_Created DEFAULT SYSUTCDATETIME(),
  CONSTRAINT CK_Stock_Sign CHECK (
    (MovementType = 'received' AND Quantity > 0) OR
    (MovementType IN ('used','waste','spoilage') AND Quantity < 0) OR
    (MovementType = 'adjustment' AND Quantity <> 0))
);
CREATE INDEX IX_Stock_Ing ON dbo.StockMovements(IngredientId) INCLUDE (Quantity);
GO

CREATE TABLE dbo.Suppliers (
  SupplierId    INT IDENTITY(1,1) CONSTRAINT PK_Suppliers PRIMARY KEY,
  Name          NVARCHAR(120) NOT NULL CONSTRAINT UQ_Suppliers_Name UNIQUE,
  ContactPerson NVARCHAR(120) NULL,
  Phone         NVARCHAR(30) NULL,
  Email         NVARCHAR(254) NULL,
  Address       NVARCHAR(300) NULL,
  Notes         NVARCHAR(600) NULL,
  IsActive      BIT NOT NULL CONSTRAINT DF_Suppliers_Active DEFAULT 1
);
CREATE TABLE dbo.SupplierIngredients (
  SupplierIngredientId INT IDENTITY(1,1) CONSTRAINT PK_SupplierIng PRIMARY KEY,
  SupplierId   INT NOT NULL CONSTRAINT FK_SupIng_Sup REFERENCES dbo.Suppliers(SupplierId) ON DELETE CASCADE,
  IngredientId INT NOT NULL CONSTRAINT FK_SupIng_Ing REFERENCES dbo.Ingredients(IngredientId) ON DELETE CASCADE,
  UnitPrice    DECIMAL(14,4) NOT NULL CONSTRAINT CK_SupIng_Price CHECK (UnitPrice >= 0),
  IsPreferred  BIT NOT NULL CONSTRAINT DF_SupIng_Pref DEFAULT 0,
  CONSTRAINT UQ_SupIng UNIQUE (SupplierId, IngredientId)
);
CREATE SEQUENCE dbo.PurchaseOrderSeq AS INT START WITH 1 INCREMENT BY 1;
CREATE TABLE dbo.PurchaseOrders (
  PurchaseOrderId INT IDENTITY(1,1) CONSTRAINT PK_PO PRIMARY KEY,
  PoNumber        VARCHAR(30) NOT NULL CONSTRAINT UQ_PO_Number UNIQUE,
  SupplierId      INT NOT NULL CONSTRAINT FK_PO_Sup REFERENCES dbo.Suppliers(SupplierId),
  PurchaseDate    DATE NOT NULL,
  Status          VARCHAR(10) NOT NULL CONSTRAINT DF_PO_Status DEFAULT 'Ordered' CONSTRAINT CK_PO_Status CHECK (Status IN ('Ordered','Received')),
  Notes           NVARCHAR(600) NULL,
  CreatedByAccountId INT NULL,
  CreatedAt       DATETIME2 NOT NULL CONSTRAINT DF_PO_Created DEFAULT SYSUTCDATETIME(),
  ReceivedAt      DATETIME2 NULL
);
CREATE TABLE dbo.PurchaseOrderLines (
  LineId          INT IDENTITY(1,1) CONSTRAINT PK_POLines PRIMARY KEY,
  PurchaseOrderId INT NOT NULL CONSTRAINT FK_POLines_PO REFERENCES dbo.PurchaseOrders(PurchaseOrderId) ON DELETE CASCADE,
  IngredientId    INT NOT NULL CONSTRAINT FK_POLines_Ing REFERENCES dbo.Ingredients(IngredientId),
  Quantity        DECIMAL(14,3) NOT NULL CONSTRAINT CK_POLines_Qty CHECK (Quantity > 0),
  UnitPrice       DECIMAL(14,4) NOT NULL CONSTRAINT CK_POLines_Price CHECK (UnitPrice >= 0),
  ExpiryDate      DATE NULL
);
GO

CREATE SEQUENCE dbo.OrderNumberSeq AS INT START WITH 1 INCREMENT BY 1;
CREATE TABLE dbo.Orders (
  OrderId          INT IDENTITY(1,1) CONSTRAINT PK_Orders PRIMARY KEY,
  OrderNo          VARCHAR(30) NOT NULL CONSTRAINT UQ_Orders_No UNIQUE,
  CustomerId       INT NOT NULL CONSTRAINT FK_Orders_Customer REFERENCES dbo.Customers(CustomerId),
  OrderDate        DATETIME2 NOT NULL CONSTRAINT DF_Orders_Date DEFAULT SYSUTCDATETIME(),
  DeliveryAt       DATETIME2 NOT NULL,
  DeliveryAddress  NVARCHAR(500) NOT NULL,
  SpecialInstructions NVARCHAR(1000) NULL,
  PaymentMethod    VARCHAR(20) NOT NULL CONSTRAINT CK_Orders_Method CHECK (PaymentMethod IN ('Cash','GCash','Bank Transfer','Cash on Delivery')),
  CurrentStatus    VARCHAR(20) NOT NULL CONSTRAINT CK_Orders_Status CHECK (CurrentStatus IN ('Pending','Confirmed','Preparing','Packed','Out for Delivery','Delivered','Paid')),
  Subtotal         DECIMAL(12,2) NOT NULL CONSTRAINT CK_Orders_Sub CHECK (Subtotal >= 0),
  Total            DECIMAL(12,2) NOT NULL CONSTRAINT CK_Orders_Total CHECK (Total >= 0),
  Source           VARCHAR(10) NOT NULL CONSTRAINT CK_Orders_Source CHECK (Source IN ('online','manual')),
  CreatedByAccountId INT NULL
);
CREATE INDEX IX_Orders_Delivery ON dbo.Orders(DeliveryAt, CurrentStatus);
CREATE INDEX IX_Orders_Customer ON dbo.Orders(CustomerId, OrderId DESC);
CREATE TABLE dbo.OrderItems (
  OrderItemId   INT IDENTITY(1,1) CONSTRAINT PK_OrderItems PRIMARY KEY,
  OrderId       INT NOT NULL CONSTRAINT FK_OrderItems_Order REFERENCES dbo.Orders(OrderId) ON DELETE CASCADE,
  VariantId     INT NOT NULL CONSTRAINT FK_OrderItems_Variant REFERENCES dbo.ProductVariants(VariantId),
  ProductName   NVARCHAR(120) NOT NULL,       -- snapshots: later menu edits never rewrite history
  VariantLabel  NVARCHAR(40) NOT NULL,
  Pax           INT NOT NULL,
  UnitPrice     DECIMAL(12,2) NOT NULL,
  Quantity      INT NOT NULL CONSTRAINT CK_OrderItems_Qty CHECK (Quantity > 0),
  LineTotal     DECIMAL(12,2) NOT NULL,
  Customization NVARCHAR(500) NULL
);
CREATE INDEX IX_OrderItems_Order ON dbo.OrderItems(OrderId);
CREATE TABLE dbo.OrderStatusEvents (
  EventId   INT IDENTITY(1,1) CONSTRAINT PK_OrderEvents PRIMARY KEY,
  OrderId   INT NOT NULL CONSTRAINT FK_OrderEvents_Order REFERENCES dbo.Orders(OrderId) ON DELETE CASCADE,
  Status    VARCHAR(20) NOT NULL,
  Note      NVARCHAR(500) NULL,
  CreatedByAccountId INT NULL,
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_OrderEvents_Created DEFAULT SYSUTCDATETIME()
);
CREATE TABLE dbo.OrderPayments (
  PaymentId INT IDENTITY(1,1) CONSTRAINT PK_OrderPayments PRIMARY KEY,
  OrderId   INT NOT NULL CONSTRAINT FK_Payments_Order REFERENCES dbo.Orders(OrderId) ON DELETE CASCADE,
  Amount    DECIMAL(12,2) NOT NULL CONSTRAINT CK_Payments_Amount CHECK (Amount > 0),
  Method    VARCHAR(20) NOT NULL CONSTRAINT CK_Payments_Method CHECK (Method IN ('Cash','GCash','Bank Transfer','Cash on Delivery')),
  Reference NVARCHAR(100) NULL,
  CreatedByAccountId INT NULL,
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_Payments_Created DEFAULT SYSUTCDATETIME()
);
CREATE INDEX IX_Payments_Order ON dbo.OrderPayments(OrderId);
GO

ALTER TABLE dbo.StockMovements ADD CONSTRAINT FK_Stock_Order FOREIGN KEY (OrderId) REFERENCES dbo.Orders(OrderId) ON DELETE SET NULL;
ALTER TABLE dbo.StockMovements ADD CONSTRAINT FK_Stock_PO FOREIGN KEY (PurchaseOrderId) REFERENCES dbo.PurchaseOrders(PurchaseOrderId) ON DELETE SET NULL;
GO

CREATE TABLE dbo.Carts (
  CartId    INT IDENTITY(1,1) CONSTRAINT PK_Carts PRIMARY KEY,
  AccountId INT NOT NULL CONSTRAINT FK_Carts_Account REFERENCES dbo.Accounts(AccountId) ON DELETE CASCADE CONSTRAINT UQ_Carts_Account UNIQUE,
  UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_Carts_Updated DEFAULT SYSUTCDATETIME()
);
CREATE TABLE dbo.CartItems (
  CartItemId INT IDENTITY(1,1) CONSTRAINT PK_CartItems PRIMARY KEY,
  CartId     INT NOT NULL CONSTRAINT FK_CartItems_Cart REFERENCES dbo.Carts(CartId) ON DELETE CASCADE,
  VariantId  INT NOT NULL CONSTRAINT FK_CartItems_Variant REFERENCES dbo.ProductVariants(VariantId) ON DELETE CASCADE,
  Quantity   INT NOT NULL CONSTRAINT CK_CartItems_Qty CHECK (Quantity BETWEEN 1 AND 1000),
  Customization NVARCHAR(500) NULL,
  CONSTRAINT UQ_CartItems UNIQUE (CartId, VariantId)
);
CREATE TABLE dbo.Expenses (
  ExpenseId   INT IDENTITY(1,1) CONSTRAINT PK_Expenses PRIMARY KEY,
  ExpenseDate DATE NOT NULL,
  Category    VARCHAR(12) NOT NULL CONSTRAINT CK_Expenses_Cat CHECK (Category IN ('labor','gas','electricity','rent','other')),
  Amount      DECIMAL(12,2) NOT NULL CONSTRAINT CK_Expenses_Amount CHECK (Amount > 0),
  Note        NVARCHAR(300) NULL,
  CreatedByAccountId INT NULL,
  CreatedAt   DATETIME2 NOT NULL CONSTRAINT DF_Expenses_Created DEFAULT SYSUTCDATETIME()
);
CREATE INDEX IX_Expenses_Date ON dbo.Expenses(ExpenseDate);
CREATE TABLE dbo.AppSettings (
  SettingKey   VARCHAR(60) CONSTRAINT PK_Settings PRIMARY KEY,
  SettingValue NVARCHAR(300) NOT NULL,
  UpdatedByAccountId INT NULL,
  UpdatedAt    DATETIME2 NOT NULL CONSTRAINT DF_Settings_Updated DEFAULT SYSUTCDATETIME()
);
CREATE TABLE dbo.AuditLog (
  AuditId        BIGINT IDENTITY(1,1) CONSTRAINT PK_Audit PRIMARY KEY,
  ActorAccountId INT NULL,          -- no FK: history must survive account deletion
  ActorRole      VARCHAR(20) NULL,
  Action         VARCHAR(60) NOT NULL,
  EntityType     VARCHAR(40) NOT NULL,
  EntityId       VARCHAR(40) NULL,
  Summary        NVARCHAR(2000) NULL,   -- sanitised JSON; never contains secrets
  Ip             NVARCHAR(64) NULL,
  CreatedAt      DATETIME2 NOT NULL CONSTRAINT DF_Audit_Created DEFAULT SYSUTCDATETIME()
);
CREATE INDEX IX_Audit_Created ON dbo.AuditLog(AuditId DESC);
CREATE INDEX IX_Audit_Action ON dbo.AuditLog(Action);
GO
