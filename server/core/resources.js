'use strict';
/**
 * Declarative definitions for the simple CRUD modules. The generic ResourceService turns each definition
 * into validated, parameterised SQL. Only listed fields are writable (mass-assignment protection);
 * column and table names come from this file, never from the client.
 */
const { PHONE } = require('./validate');
const { INGREDIENT_CATEGORIES, UNITS, EXPENSE_CATEGORIES } = require('./constants');

const resources = {
  categories: {
    perm: 'categories', table: 'dbo.Categories', pk: 'CategoryId', from: 'dbo.Categories c', pkCol: 'c.CategoryId',
    select: 'c.CategoryId, c.Name, c.Kind, c.SortOrder, c.IsActive',
    fields: {
      Name: { type: 'string', required: true, max: 80 },
      Kind: { type: 'enum', values: ['tray', 'meal', 'addon'], required: true },
      SortOrder: { type: 'int', min: 0, max: 9999, default: 0 },
      IsActive: { type: 'bool', default: true },
    },
    search: ['c.Name'], sorts: { Name: 'c.Name', SortOrder: 'c.SortOrder' }, defaultSort: 'c.SortOrder, c.Name', filters: { isActive: { col: 'c.IsActive', type: 'bool' } },
  },
  products: {
    perm: 'products', table: 'dbo.Products', pk: 'ProductId', pkCol: 'p.ProductId', customCreate: true,
    from: 'dbo.Products p JOIN dbo.Categories c ON c.CategoryId = p.CategoryId',
    select: 'p.ProductId, p.CategoryId, c.Name AS CategoryName, c.Kind AS CategoryKind, p.Name, p.Description, p.MinQuantity, p.ImageUrl, p.IsActive',
    fields: {
      CategoryId: { type: 'int', required: true, min: 1 },
      Name: { type: 'string', required: true, max: 120 },
      Description: { type: 'text', max: 600, nullable: true },
      MinQuantity: { type: 'int', min: 1, max: 1000, default: 1 },
      ImageUrl: { type: 'string', max: 200, nullable: true, pattern: /^\/assets\/[A-Za-z0-9_./-]+$/, patternMessage: 'Use a path under /assets/.' },
      IsActive: { type: 'bool', default: true },
    },
    search: ['p.Name', 'c.Name'], sorts: { Name: 'p.Name', Category: 'c.Name' }, defaultSort: 'c.SortOrder, p.Name',
    filters: { categoryId: { col: 'p.CategoryId', type: 'int' }, isActive: { col: 'p.IsActive', type: 'bool' } },
    children: { variants: 'SELECT VariantId, ProductId, Label, Pax, Price, IsActive FROM dbo.ProductVariants WHERE ProductId = @id ORDER BY Pax' },
  },
  variants: {
    perm: 'variants', table: 'dbo.ProductVariants', pk: 'VariantId', pkCol: 'v.VariantId',
    from: 'dbo.ProductVariants v JOIN dbo.Products p ON p.ProductId = v.ProductId',
    select: 'v.VariantId, v.ProductId, p.Name AS ProductName, v.Label, v.Pax, v.Price, v.IsActive',
    fields: {
      ProductId: { type: 'int', required: true, min: 1, createOnly: true },
      Label: { type: 'string', required: true, max: 40 },
      Pax: { type: 'int', required: true, min: 1, max: 1000 },
      Price: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 2 },
      IsActive: { type: 'bool', default: true },
    },
    search: ['p.Name', 'v.Label'], sorts: { Product: 'p.Name', Price: 'v.Price' }, defaultSort: 'p.Name, v.Pax', filters: { productId: { col: 'v.ProductId', type: 'int' } },
  },
  ingredients: {
    perm: 'ingredients', table: 'dbo.Ingredients', pk: 'IngredientId', from: 'dbo.Ingredients i', pkCol: 'i.IngredientId',
    select: 'i.IngredientId, i.Name, i.Category, i.BaseUnit, i.UnitCost, i.ParLevel, i.TracksExpiry, i.IsDurable, i.IsActive',
    fields: {
      Name: { type: 'string', required: true, max: 120 },
      Category: { type: 'enum', values: INGREDIENT_CATEGORIES, required: true },
      BaseUnit: { type: 'enum', values: UNITS, required: true },
      UnitCost: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 4 },
      ParLevel: { type: 'decimal', min: 0, max: 100000000, scale: 3, default: 0 },
      TracksExpiry: { type: 'bool', default: false },
      // Durable items (chafing dishes, urns, tongs) are stocked and purchased, but never consumed
      // by a recipe, so they stay out of recipe pickers and out of automatic deduction.
      IsDurable: { type: 'bool', default: false },
      IsActive: { type: 'bool', default: true },
    },
    search: ['i.Name'], sorts: { Name: 'i.Name', Category: 'i.Category' }, defaultSort: 'i.Category, i.Name',
    filters: { category: { col: 'i.Category', type: 'string' }, durable: { col: 'i.IsDurable', type: 'bool' } },
  },
  // How an ingredient is bought. One row per pack size, so rice can be a 25 kg sack and a kilo at
  // the same time. Deliberately holds no price: prices live in dbo.SupplierIngredients, one per
  // supplier, and duplicating them here would create two places that could disagree.
  // IsDefault is not writable from here. A filtered unique index allows one default per
  // ingredient, so switching it has to clear the old one in the same transaction - that is
  // POST /api/m/ingredient-units/:id/default, not a field edit that would fail on the constraint.
  ingredientUnits: {
    perm: 'ingredientUnits', table: 'dbo.IngredientUnits', pk: 'IngredientUnitId', pkCol: 'iu.IngredientUnitId',
    from: 'dbo.IngredientUnits iu JOIN dbo.Ingredients i ON i.IngredientId = iu.IngredientId',
    select: 'iu.IngredientUnitId, iu.IngredientId, i.Name AS IngredientName, i.BaseUnit, iu.UnitLabel, iu.BaseQtyPerUnit, iu.IsDefault, iu.IsActive',
    fields: {
      IngredientId: { type: 'int', required: true, min: 1, createOnly: true },
      UnitLabel: { type: 'string', required: true, max: 40 },
      BaseQtyPerUnit: { type: 'decimal', required: true, min: 0.000001, max: 100000000, scale: 6 },
      IsActive: { type: 'bool', default: true },
    },
    search: ['i.Name', 'iu.UnitLabel'], sorts: { Ingredient: 'i.Name', Unit: 'iu.UnitLabel', Size: 'iu.BaseQtyPerUnit' },
    defaultSort: 'i.Name, iu.BaseQtyPerUnit',
    filters: { ingredientId: { col: 'iu.IngredientId', type: 'int' }, isActive: { col: 'iu.IsActive', type: 'bool' } },
  },
  suppliers: {
    perm: 'suppliers', table: 'dbo.Suppliers', pk: 'SupplierId', from: 'dbo.Suppliers s', pkCol: 's.SupplierId',
    select: 's.SupplierId, s.Name, s.ContactPerson, s.Phone, s.Email, s.Address, s.Notes, s.IsActive',
    fields: {
      Name: { type: 'string', required: true, max: 120 },
      ContactPerson: { type: 'string', max: 120, nullable: true },
      Phone: { type: 'string', max: 30, nullable: true, pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
      Email: { type: 'email', nullable: true },
      Address: { type: 'string', max: 300, nullable: true },
      Notes: { type: 'text', max: 600, nullable: true },
      IsActive: { type: 'bool', default: true },
    },
    search: ['s.Name', 's.ContactPerson'], sorts: { Name: 's.Name' }, defaultSort: 's.Name', filters: {},
  },
  supplierIngredients: {
    perm: 'supplierIngredients', table: 'dbo.SupplierIngredients', pk: 'SupplierIngredientId', pkCol: 'si.SupplierIngredientId',
    from: 'dbo.SupplierIngredients si JOIN dbo.Suppliers s ON s.SupplierId = si.SupplierId JOIN dbo.Ingredients i ON i.IngredientId = si.IngredientId',
    select: 'si.SupplierIngredientId, si.SupplierId, s.Name AS SupplierName, si.IngredientId, i.Name AS IngredientName, i.BaseUnit, si.UnitPrice, si.IsPreferred',
    fields: {
      SupplierId: { type: 'int', required: true, min: 1, createOnly: true },
      IngredientId: { type: 'int', required: true, min: 1, createOnly: true },
      UnitPrice: { type: 'decimal', required: true, min: 0, max: 1000000, scale: 4 },
      IsPreferred: { type: 'bool', default: false },
    },
    search: ['s.Name', 'i.Name'], sorts: { Supplier: 's.Name', Ingredient: 'i.Name' }, defaultSort: 's.Name, i.Name',
    filters: { supplierId: { col: 'si.SupplierId', type: 'int' }, ingredientId: { col: 'si.IngredientId', type: 'int' } },
  },
  customers: {
    perm: 'customers', table: 'dbo.Customers', pk: 'CustomerId', from: 'dbo.Customers c', pkCol: 'c.CustomerId',
    select: 'c.CustomerId, c.AccountId, c.Name, c.Phone, c.Company, c.DeliveryAddress, c.Notes, c.IsCorporate, c.RecurringOrderDetails, c.CreatedAt',
    fields: {
      Name: { type: 'string', required: true, max: 120 },
      Phone: { type: 'string', required: true, pattern: PHONE, patternMessage: 'Enter a valid phone number.' },
      Company: { type: 'string', max: 120, nullable: true },
      DeliveryAddress: { type: 'string', max: 500, nullable: true },
      Notes: { type: 'text', max: 1000, nullable: true },
      IsCorporate: { type: 'bool', default: false },
      RecurringOrderDetails: { type: 'text', max: 1000, nullable: true },
    },
    search: ['c.Name', 'c.Company', 'c.Phone'], sorts: { Name: 'c.Name', Created: 'c.CreatedAt' }, defaultSort: 'c.Name', filters: { isCorporate: { col: 'c.IsCorporate', type: 'bool' } },
  },
  expenses: {
    perm: 'expenses', table: 'dbo.Expenses', pk: 'ExpenseId', from: 'dbo.Expenses e', pkCol: 'e.ExpenseId',
    select: 'e.ExpenseId, e.ExpenseDate, e.Category, e.Amount, e.Note, e.CreatedAt',
    fields: {
      ExpenseDate: { type: 'date', required: true },
      Category: { type: 'enum', values: EXPENSE_CATEGORIES, required: true },
      Amount: { type: 'decimal', required: true, min: 0.01, max: 100000000, scale: 2 },
      Note: { type: 'string', max: 300, nullable: true },
    },
    search: ['e.Note', 'e.Category'], sorts: { Date: 'e.ExpenseDate', Amount: 'e.Amount' }, defaultSort: 'e.ExpenseDate DESC, e.ExpenseId DESC', filters: { category: { col: 'e.Category', type: 'string' } },
    createdBy: true,
  },
};
for (const [k, d] of Object.entries(resources)) d.key = k;
module.exports = { resources };
