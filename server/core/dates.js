'use strict';
// The business operates in Philippine Time (UTC+8, no daylight saving).
const TZ_OFFSET_MIN = 480;
const toLocalDateKey = (d) => new Date(new Date(d).getTime() + TZ_OFFSET_MIN * 60000).toISOString().slice(0, 10);
/** UTC instants [start, end) for a business-local calendar day (YYYY-MM-DD). */
function dayRangeUtc(dateStr) {
  const start = new Date(new Date(`${dateStr}T00:00:00Z`).getTime() - TZ_OFFSET_MIN * 60000);
  return { start: start.toISOString(), end: new Date(start.getTime() + 86400000).toISOString() };
}
function weekStartKey(dateKey) { // Monday
  const d = new Date(`${dateKey}T00:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
const monthKey = (dateKey) => dateKey.slice(0, 7);
module.exports = { TZ_OFFSET_MIN, toLocalDateKey, dayRangeUtc, weekStartKey, monthKey };
