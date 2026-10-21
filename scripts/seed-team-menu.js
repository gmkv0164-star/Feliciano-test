'use strict';
/**
 * Creates the fifteen weekly meals as products and puts them on the week.
 *
 * Run once, after migration 006. It is idempotent and it never overwrites: a dish that already
 * exists keeps its price, its description and its recipe, because by then those are Chef Bryan's
 * and not this file's. Re-running it only fills in what is missing.
 *
 *   node scripts/seed-team-menu.js      (or: npm run seed:team-menu)
 *
 * It deliberately does NOT invent recipes. A recipe decides what each meal draws from stock and
 * what it costs, and a guessed one is worse than none: the dish would sell, deduct the wrong
 * ingredients and report a margin nobody can trust. So the script finishes by listing the dishes
 * that still need one, which is the same list the Weekly menu screen shows.
 */
const { loadEnv } = require('./loadEnv');
loadEnv();
const { loadConfig } = require('../server/config');
const { connect, close, db } = require('../server/infra/db');
const { weeklyMeals, WEEKLY_CATEGORY, WEEKLY_VARIANT, WEEKLY_MIN_QUANTITY } = require('../db/weeklyMenuData');

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const dec = (v) => ({ __t: 'dec', v });

async function main() {
  await connect(loadConfig().mssql);

  // Without 006 there is nowhere to put the menu, and creating the products alone would leave
  // fifteen dishes on the public menu that no team order can reach.
  if (!(await db.one("SELECT 1 AS x FROM sys.tables WHERE name = 'WeeklyMenuOptions' AND schema_id = SCHEMA_ID('dbo')", {}))) {
    throw new Error('dbo.WeeklyMenuOptions does not exist. Run `npm run migrate` to apply 006 first.');
  }

  await db.query(
    `IF NOT EXISTS (SELECT 1 FROM dbo.Categories WHERE Name = @n)
     INSERT INTO dbo.Categories (Name, Kind, SortOrder) VALUES (@n, @k, @s)`,
    { n: WEEKLY_CATEGORY.name, k: WEEKLY_CATEGORY.kind, s: WEEKLY_CATEGORY.sort });
  const cat = await db.one('SELECT CategoryId FROM dbo.Categories WHERE Name = @n', { n: WEEKLY_CATEGORY.name });

  const made = { products: 0, variants: 0, menu: 0, kept: 0 };
  const byDay = new Map();

  for (const meal of weeklyMeals) {
    await db.query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Products WHERE CategoryId = @c AND Name = @n)
       INSERT INTO dbo.Products (CategoryId, Name, Description, MinQuantity)
       VALUES (@c, @n, @d, @m)`,
      { c: cat.CategoryId, n: meal.name, m: WEEKLY_MIN_QUANTITY,
        d: `${DAY_NAMES[meal.day]} on the weekly team menu. Per head, one pack per person.` });
    const pr = await db.one('SELECT ProductId FROM dbo.Products WHERE CategoryId = @c AND Name = @n',
      { c: cat.CategoryId, n: meal.name });

    const existing = await db.one('SELECT VariantId, Price FROM dbo.ProductVariants WHERE ProductId = @p AND Label = @l',
      { p: pr.ProductId, l: WEEKLY_VARIANT.label });
    let variantId;
    if (existing) {
      variantId = existing.VariantId;
      // The price in the file is the form's. If it has since been changed in the system, the
      // system is right: suppliers change prices and Chef Bryan changes them here.
      if (Number(existing.Price) !== meal.price) made.kept += 1;
    } else {
      const v = await db.one(
        `INSERT INTO dbo.ProductVariants (ProductId, Label, Pax, Price)
         OUTPUT INSERTED.VariantId AS Id VALUES (@p, @l, @x, @pr)`,
        { p: pr.ProductId, l: WEEKLY_VARIANT.label, x: WEEKLY_VARIANT.pax, pr: dec(meal.price) });
      variantId = v.Id;
      made.variants += 1;
      made.products += 1;
    }

    const sort = (byDay.get(meal.day) || 0) + 1;
    byDay.set(meal.day, sort);
    const before = await db.one('SELECT 1 AS x FROM dbo.WeeklyMenuOptions WHERE DayOfWeek = @d AND VariantId = @v',
      { d: meal.day, v: variantId });
    if (!before) {
      await db.query(
        `INSERT INTO dbo.WeeklyMenuOptions (DayOfWeek, VariantId, SortOrder, IsActive)
         VALUES (@d, @v, @s, 1)`, { d: meal.day, v: variantId, s: sort });
      made.menu += 1;
    }
  }

  console.log(`weekly team menu: ${made.products} dishes created, ${made.menu} menu slots filled`);
  if (made.kept) console.log(`  ${made.kept} dish price(s) already differ from the form and were left alone`);

  // The one thing that quietly breaks the costing. A dish with no recipe sells perfectly well and
  // costs nothing, so its margin reads as 100% and Sales & profit is wrong in the flattering
  // direction. This is the same check the Weekly menu screen runs.
  const noRecipe = await db.query(
    `SELECT DISTINCT pr.Name
       FROM dbo.WeeklyMenuOptions m
       JOIN dbo.ProductVariants v ON v.VariantId = m.VariantId
       JOIN dbo.Products pr ON pr.ProductId = v.ProductId
       LEFT JOIN dbo.Recipes r ON r.ProductId = pr.ProductId
      WHERE r.RecipeId IS NULL ORDER BY pr.Name`, {});
  if (noRecipe.length) {
    console.log(`\n${noRecipe.length} dish(es) on the menu still have no recipe. Until each has one it`);
    console.log('deducts no stock and costs nothing, so every margin that includes it reads too high:');
    for (const r of noRecipe) console.log(`  - ${r.Name}`);
    console.log('\nAdd them on Recipes in the console, or from the Weekly menu screen.');
  }
}

main()
  .then(() => close())
  .catch(async (e) => { console.error(e.message); await close(); process.exit(1); });
