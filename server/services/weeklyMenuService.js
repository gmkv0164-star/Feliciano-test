'use strict';
/**
 * The weekly menu: three dishes a day, Monday to Friday, which Chef Bryan owns.
 *
 * In the Google Form these fifteen lines are text. Changing a price means editing the form, and
 * anyone holding a half-filled copy is still looking at the old one. Here the menu is a table
 * that points at product variants, so a dish carries its recipe, its cost and its place on the
 * production sheet, and the order form is only a view of it.
 *
 * Changing the menu never touches an order that already exists. dbo.OrderItems snapshots the
 * product name and unit price when the order is created, which is the behaviour that lets a
 * coordinator pay for a week and have it stay the week they paid for.
 */
const { validateObject, validateId } = require('../core/validate');
const { validation, notFound } = require('../core/errors');
const { p } = require('../infra/params');
const { inList } = require('../infra/sqlutil');

const DAY_NAMES = ['', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const MAX_OPTIONS_PER_DAY = 8;

const OPTION_SCHEMA = { variantId: { type: 'int', required: true, min: 1 } };

function parseDay(raw) {
  const n = typeof raw === 'string' && /^[1-7]$/.test(raw.trim()) ? Number(raw) : raw;
  if (!Number.isInteger(n) || n < 1 || n > 7) throw validation({ day: 'Day must be 1 (Monday) to 7 (Sunday).' });
  return n;
}
function parseOptions(raw) {
  if (!Array.isArray(raw)) throw validation({ options: 'Send the day’s choices as a list.' });
  if (raw.length > MAX_OPTIONS_PER_DAY) throw validation({ options: `A day may offer at most ${MAX_OPTIONS_PER_DAY} choices.` });
  const out = raw.map((o, i) => {
    try { return validateObject(OPTION_SCHEMA, o); } catch (e) { e.details = { [`options[${i}]`]: e.details }; throw e; }
  });
  // The same dish twice on one day is not a choice; it is a mistake the form would render as two
  // identical radio buttons.
  if (new Set(out.map((o) => o.variantId)).size !== out.length) {
    throw validation({ options: 'The same dish cannot appear twice on one day.' });
  }
  return out;
}

class WeeklyMenuService {
  constructor({ db, audit }) { this.db = db; this.audit = audit; }

  /**
   * The whole week, as the order form needs it: day -> choices, each with the price the
   * coordinator will be charged.
   *
   * `activeOnly` is what the public form reads. The console reads everything, so Chef Bryan can
   * see a dish he has deactivated rather than wondering where it went.
   */
  async week({ activeOnly = true } = {}) {
    const rows = await this.db.query(
      `SELECT m.WeeklyMenuOptionId, m.DayOfWeek, m.VariantId, m.SortOrder, m.IsActive,
              v.Label AS VariantLabel, v.Pax, v.Price, v.IsActive AS VariantActive,
              pr.ProductId, pr.Name AS ProductName, pr.IsActive AS ProductActive,
              CASE WHEN r.RecipeId IS NULL THEN 0 ELSE 1 END AS HasRecipe
         FROM dbo.WeeklyMenuOptions m
         JOIN dbo.ProductVariants v ON v.VariantId = m.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
         LEFT JOIN dbo.Recipes r ON r.ProductId = pr.ProductId
        ORDER BY m.DayOfWeek, m.SortOrder, pr.Name`, {});
    const days = [];
    for (let d = 1; d <= 7; d += 1) {
      const options = rows.filter((r) => r.DayOfWeek === d
        && (!activeOnly || (r.IsActive && r.VariantActive && r.ProductActive)));
      if (activeOnly && !options.length) continue;
      days.push({ dayOfWeek: d, dayName: DAY_NAMES[d], options });
    }
    return { days, note: 'Prices are the variant price at the moment of reading. An order already placed keeps the price it was placed at.' };
  }

  /**
   * Replaces one day's choices.
   *
   * Replace rather than patch: the day is what Chef Bryan sees on screen, and sending the whole
   * day back means the list he is looking at is the list that gets stored. Patching individual
   * rows invites two people editing a day and neither one's screen being right.
   */
  async setDay(actor, rawDay, input, ip) {
    const day = parseDay(rawDay);
    const options = parseOptions(input && input.options);
    return this.db.tx(async (t) => {
      if (options.length) {
        const l = inList('v', options.map((o) => o.variantId));
        const found = await t.query(
          `SELECT v.VariantId, v.Label, pr.Name AS ProductName, v.IsActive AS VariantActive, pr.IsActive AS ProductActive,
                  CASE WHEN r.RecipeId IS NULL THEN 0 ELSE 1 END AS HasRecipe
             FROM dbo.ProductVariants v
             JOIN dbo.Products pr ON pr.ProductId = v.ProductId
             LEFT JOIN dbo.Recipes r ON r.ProductId = pr.ProductId
            WHERE v.VariantId IN (${l.sql})`, l.params);
        if (found.length !== options.length) throw validation({ options: 'One of those dishes no longer exists.' });
        const dead = found.filter((f) => !f.VariantActive || !f.ProductActive);
        if (dead.length) {
          throw validation({ options: `${dead.map((d) => d.ProductName).join(', ')} is not on sale, so it cannot be offered on the menu.` });
        }
      }
      await t.query('DELETE FROM dbo.WeeklyMenuOptions WHERE DayOfWeek = @d', { d: p.int(day) });
      let i = 0;
      for (const o of options) {
        i += 1;
        await t.query(
          `INSERT INTO dbo.WeeklyMenuOptions (DayOfWeek, VariantId, SortOrder, IsActive, UpdatedByAccountId)
           VALUES (@d, @v, @s, 1, @a)`,
          { d: p.int(day), v: p.int(o.variantId), s: p.int(i), a: p.int(actor.AccountId) });
      }
      await this.audit.record(t, { actor, action: 'weeklyMenu.setDay', entityType: 'weeklyMenu', entityId: day,
        summary: { day: DAY_NAMES[day], choices: options.length, variantIds: options.map((o) => o.variantId) }, ip });
      return { dayOfWeek: day, dayName: DAY_NAMES[day], choices: options.length };
    });
  }

  /**
   * Dishes with no recipe, which is the one thing that quietly breaks the costing.
   *
   * A dish on the menu without a recipe sells perfectly well and costs nothing, so margin reads
   * as a hundred percent and the profit report is wrong in the flattering direction. Surfacing it
   * next to the menu is cheaper than finding it in a month-end figure.
   */
  async problems() {
    const rows = await this.db.query(
      `SELECT DISTINCT pr.ProductId, pr.Name AS ProductName, v.VariantId, v.Label
         FROM dbo.WeeklyMenuOptions m
         JOIN dbo.ProductVariants v ON v.VariantId = m.VariantId
         JOIN dbo.Products pr ON pr.ProductId = v.ProductId
         LEFT JOIN dbo.Recipes r ON r.ProductId = pr.ProductId
        WHERE m.IsActive = 1 AND r.RecipeId IS NULL
        ORDER BY pr.Name`, {});
    return {
      withoutRecipe: rows,
      note: rows.length
        ? 'These are on the menu but have no recipe, so they deduct no stock and cost nothing. Every margin that includes them reads higher than it is.'
        : 'Every dish on the menu has a recipe.',
    };
  }
}

module.exports = { WeeklyMenuService, DAY_NAMES, MAX_OPTIONS_PER_DAY };
