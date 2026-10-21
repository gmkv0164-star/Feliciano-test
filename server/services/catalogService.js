'use strict';
const { validateObject } = require('../core/validate');
const { resources } = require('../core/resources');
const { validation } = require('../core/errors');
const { p } = require('../infra/params');
const { requirementsForItem } = require('./costing');

const VARIANT_SCHEMA = {
  Label: resources.variants.fields.Label,
  Pax: resources.variants.fields.Pax,
  Price: resources.variants.fields.Price,
};

/**
 * Whole sellable units of one variant that current stock can still produce.
 *
 * Returns null when the product has no recipe: availability is unknown, not zero. Claiming a
 * dish is sold out because nobody has costed it yet would be worse than saying nothing.
 *
 * This deliberately calls requirementsForItem, the same function the automatic deduction uses,
 * so the menu can never advertise an order that would be refused when it starts preparing.
 */
function unitsInStock(recipeEntry, onHand, pax) {
  if (!recipeEntry || !recipeEntry.lines.length) return null;
  let max = Infinity;
  for (const [ingredientId, needed] of requirementsForItem(recipeEntry.recipe, recipeEntry.lines, pax, 1)) {
    if (!(needed > 0)) continue;
    max = Math.min(max, Math.floor((onHand.get(ingredientId) || 0) / needed));
  }
  return Number.isFinite(max) ? Math.max(0, max) : null;
}

class CatalogService {
  constructor({ db, audit, recipes, lots }) { this.db = db; this.audit = audit; this.recipes = recipes; this.lots = lots; }

  /** Public menu: only active categories, products and variants. */
  async publicMenu() {
    const rows = await this.db.query(
      `SELECT c.CategoryId, c.Name AS CategoryName, c.Kind, c.SortOrder, p.ProductId, p.Name, p.Description, p.MinQuantity, p.ImageUrl,
              v.VariantId, v.Label, v.Pax, v.Price
         FROM dbo.Categories c
         JOIN dbo.Products p ON p.CategoryId = c.CategoryId AND p.IsActive = 1
         JOIN dbo.ProductVariants v ON v.ProductId = p.ProductId AND v.IsActive = 1
        WHERE c.IsActive = 1 ORDER BY c.SortOrder, c.Name, p.Name, v.Pax`);
    const cats = new Map();
    for (const r of rows) {
      if (!cats.has(r.CategoryId)) cats.set(r.CategoryId, { id: r.CategoryId, name: r.CategoryName, kind: r.Kind, products: new Map() });
      const cat = cats.get(r.CategoryId);
      if (!cat.products.has(r.ProductId)) cat.products.set(r.ProductId, { id: r.ProductId, name: r.Name, description: r.Description, minQuantity: r.MinQuantity, imageUrl: r.ImageUrl, variants: [] });
      cat.products.get(r.ProductId).variants.push({ id: r.VariantId, label: r.Label, pax: r.Pax, price: Number(r.Price) });
    }
    const categories = [...cats.values()].map((c) => ({ ...c, products: [...c.products.values()] }));
    await this.markAvailability(categories);
    return { categories };
  }

  /**
   * Adds maxUnits and available to every variant, and available to every product.
   *
   * maxUnits is null when the product has no recipe, and the variant is then treated as
   * available: the system does not know, and pretending otherwise would hide sellable food.
   * A variant counts as available only when stock covers the product's minimum order, because
   * three packs in stock are no use when the minimum order is ten.
   *
   * This labels the menu; it does not block checkout. The binding guard stays where stock is
   * actually committed, in consumeForOrder when an order moves to Preparing.
   */
  async markAvailability(categories) {
    const products = categories.flatMap((c) => c.products);
    if (!products.length || !this.recipes) return;

    const recipeMap = await this.recipes.loadForProducts(null, products.map((pr) => pr.id));
    const ingredientIds = new Set();
    for (const { lines } of recipeMap.values()) for (const l of lines) ingredientIds.add(l.IngredientId);
    // Usable stock, not the raw ledger total. An expired lot is still on hand but can never be
    // drawn for an order, so counting it here would offer the customer a tray the kitchen is
    // not allowed to make and the order would then be refused at Preparing. Falls back to the
    // ledger when no lot repository is wired in.
    const ids = [...ingredientIds];
    const onHand = !ingredientIds.size ? new Map()
      : (this.lots ? await this.lots.usable(null, ids) : await this.recipes.onHand(null, ids));

    for (const pr of products) {
      const entry = recipeMap.get(pr.id);
      for (const v of pr.variants) {
        const units = unitsInStock(entry, onHand, v.pax);
        v.maxUnits = units;
        v.available = units === null || units >= pr.minQuantity;
      }
      pr.available = pr.variants.some((v) => v.available);
    }
  }

  /** Creates a product together with its variants (price tiers) atomically. */
  async createProduct(actor, input, ip) {
    const { variants, ...productInput } = input && typeof input === 'object' ? input : {};
    const product = validateObject(resources.products.fields, productInput);
    if (!Array.isArray(variants) || variants.length < 1 || variants.length > 12) throw validation({ variants: 'Add between 1 and 12 price options.' });
    const vs = variants.map((v, i) => { try { return validateObject(VARIANT_SCHEMA, v); } catch (e) { e.details = { [`variants[${i}]`]: e.details }; throw e; } });
    if (new Set(vs.map((v) => v.Label.toLowerCase())).size !== vs.length) throw validation({ variants: 'Option labels must be unique.' });
    const id = await this.db.tx(async (t) => {
      const cat = await t.one('SELECT CategoryId FROM dbo.Categories WHERE CategoryId = @id', { id: p.int(product.CategoryId) });
      if (!cat) throw validation({ CategoryId: 'Category does not exist.' });
      const r = await t.one(
        `INSERT INTO dbo.Products (CategoryId, Name, Description, MinQuantity, ImageUrl, IsActive) OUTPUT INSERTED.ProductId AS Id VALUES (@c, @n, @d, @m, @i, @a)`,
        { c: p.int(product.CategoryId), n: product.Name, d: p.str(product.Description ?? null), m: p.int(product.MinQuantity), i: p.str(product.ImageUrl ?? null), a: p.bit(product.IsActive) });
      for (const v of vs) await t.query(`INSERT INTO dbo.ProductVariants (ProductId, Label, Pax, Price) VALUES (@p, @l, @x, @pr)`, { p: p.int(r.Id), l: v.Label, x: p.int(v.Pax), pr: p.dec(v.Price) });
      await this.audit.record(t, { actor, action: 'products.create', entityType: 'products', entityId: r.Id, summary: { ...product, variants: vs }, ip });
      return r.Id;
    });
    return { ProductId: id };
  }
}
module.exports = { CatalogService };
