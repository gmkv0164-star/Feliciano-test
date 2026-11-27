'use strict';
/**
 * Pure helpers for the order calendar, the daily tray limit and the food cost variance report.
 *
 * Nothing here touches the database, so every rule can be tested without SQL Server, and the
 * services that do touch it stay short: they fetch rows and hand them to these functions.
 */
const { round2 } = require('../core/money');

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const DATE_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

/** A real calendar date in YYYY-MM-DD form (rejects 2026-02-31, which the regex alone allows). */
function isDateKey(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
const isMonthKey = (s) => typeof s === 'string' && MONTH_RE.test(s);

function addDays(dateKey, n) {
  const d = new Date(`${dateKey}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function shiftMonth(monthKey, n) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}
function daysOfMonth(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const count = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return Array.from({ length: count }, (_, i) => `${monthKey}-${String(i + 1).padStart(2, '0')}`);
}
/** Inclusive day count between two date keys. */
const daySpan = (from, to) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000) + 1;

/**
 * Does an order of `adding` party trays fit on a day that already has `booked`?
 * A limit of 0 means "no limit", so the answer is always yes and `remaining` is null.
 */
function roomFor({ max, booked, adding }) {
  const limit = Number(max) || 0;
  if (limit <= 0) return { ok: true, remaining: null };
  const remaining = Math.max(0, limit - (Number(booked) || 0));
  return { ok: (Number(adding) || 0) <= remaining, remaining };
}

/** How full a day looks on the calendar: 'open', 'busy' (75% or more) or 'full'. */
function dayLoad(trays, max) {
  if (!max) return 'open';
  if (trays >= max) return 'full';
  return trays >= max * 0.75 ? 'busy' : 'open';
}

/**
 * One month of the calendar.
 *
 * `rows` are the per-day aggregates from SQL ({ Day, Orders, Pending, Trays, MealPacks, Sales }).
 * Days without orders are filled in here so the console can draw a full grid without guessing.
 * `showMoney` decides whether Sales is included at all: for staff the key is absent, not zero,
 * so nobody can mistake a hidden figure for a quiet day.
 */
function buildCalendar({ month, rows, max, todayKey, showMoney }) {
  const byDay = new Map(rows.map((r) => [r.Day, r]));
  const days = daysOfMonth(month).map((date) => {
    const r = byDay.get(date) || {};
    const trays = Number(r.Trays || 0);
    const day = {
      date,
      orders: Number(r.Orders || 0),
      pending: Number(r.Pending || 0),
      trays,
      mealPacks: Number(r.MealPacks || 0),
      load: dayLoad(trays, max),
      remaining: max ? Math.max(0, max - trays) : null,
      past: date < todayKey,
    };
    if (showMoney) day.sales = round2(Number(r.Sales || 0));
    return day;
  });
  const upcoming = days.filter((d) => !d.past);
  const summary = {
    upcomingOrders: upcoming.reduce((s, d) => s + d.orders, 0),
    upcomingTrays: upcoming.reduce((s, d) => s + d.trays, 0),
    fullDays: upcoming.filter((d) => d.load === 'full').length,
  };
  if (showMoney) summary.upcomingSales = round2(upcoming.reduce((s, d) => s + d.sales, 0));
  return { month, prev: shiftMonth(month, -1), next: shiftMonth(month, 1), today: todayKey, maxTraysPerDay: max || 0, summary, days };
}

/**
 * Food cost variance: what the recipes say the kitchen should have used, against what left the
 * shelf.
 *
 * Why it is built from movement types rather than "used vs recipe": stock is deducted
 * automatically from the recipe when an order starts Preparing, so the 'used' rows ARE the
 * recipe quantity by construction. Comparing them to the recipe would always show zero. The
 * real difference shows up elsewhere in the ledger:
 *
 *   expected    = used by orders - returned when an order was cancelled
 *   waste       = 'waste' rows          (dropped, burnt, over-portioned and thrown out)
 *   spoilage    = 'spoilage' rows       (expired or gone bad)
 *   count gap   = minus the 'adjustment' rows that are NOT tied to an order. A negative
 *                 adjustment is stock that was counted as missing: food that left the kitchen
 *                 without a record, usually generous portions. A positive one offsets it.
 *   actual      = expected + waste + spoilage + count gap
 *
 * Each figure comes with a quantity (base unit) and a value (peso). Values use the cost of the
 * lot each movement was drawn from, so the gap is priced at what the food actually cost.
 */
function buildVariance(rows, { watchPct = 2, checkPct = 5 } = {}) {
  const n = (v) => Number(v) || 0;
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const out = rows.map((r) => {
    const expectedQty = n(r.UsedQty) - n(r.ReturnedQty);
    const expectedValue = n(r.UsedValue) - n(r.ReturnedValue);
    const countGapQty = -n(r.CountAdjQty);
    const countGapValue = -n(r.CountAdjValue);
    const gapQty = n(r.WasteQty) + n(r.SpoilageQty) + countGapQty;
    const gapValue = n(r.WasteValue) + n(r.SpoilageValue) + countGapValue;
    const pct = expectedQty > 0 ? (gapQty / expectedQty) * 100 : null;
    let flag = 'ok';
    if (pct === null) flag = gapQty > 0 ? 'check' : 'ok';
    else if (pct > checkPct) flag = 'check';
    else if (pct > watchPct) flag = 'watch';
    return {
      ingredientId: r.IngredientId, name: r.Name, category: r.Category, unit: r.BaseUnit,
      expectedQty: r3(expectedQty), actualQty: r3(expectedQty + gapQty), gapQty: r3(gapQty),
      wasteQty: r3(n(r.WasteQty)), spoilageQty: r3(n(r.SpoilageQty)), countGapQty: r3(countGapQty),
      expectedValue: round2(expectedValue), actualValue: round2(expectedValue + gapValue), gapValue: round2(gapValue),
      gapPct: pct === null ? null : Math.round(pct * 10) / 10,
      flag,
    };
  })
    // Ingredients with no movement of interest add noise, not information.
    .filter((x) => x.expectedQty !== 0 || x.gapQty !== 0)
    .sort((a, b) => b.gapValue - a.gapValue || a.name.localeCompare(b.name));
  const expectedValue = round2(out.reduce((s, x) => s + x.expectedValue, 0));
  const gapValue = round2(out.reduce((s, x) => s + x.gapValue, 0));
  return {
    rows: out,
    totals: {
      expectedValue, actualValue: round2(expectedValue + gapValue), gapValue,
      gapPct: expectedValue > 0 ? Math.round((gapValue / expectedValue) * 1000) / 10 : null,
      toCheck: out.filter((x) => x.flag === 'check').length,
    },
    thresholds: { watchPct, checkPct },
  };
}

module.exports = { isDateKey, isMonthKey, addDays, shiftMonth, daysOfMonth, daySpan, roomFor, dayLoad, buildCalendar, buildVariance };
