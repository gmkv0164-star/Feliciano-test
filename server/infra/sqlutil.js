'use strict';
const { p } = require('./params');
/** Builds "@prefix0, @prefix1, ..." and the matching parameter object for a parameterised IN list. */
function inList(prefix, ids) {
  const params = {}; const names = ids.map((id, i) => { params[`${prefix}${i}`] = p.int(id); return `@${prefix}${i}`; });
  return { sql: names.length ? names.join(', ') : 'NULL', params };
}
const paging = (q, maxSize = 100) => ({ page: Math.max(1, parseInt(q.page, 10) || 1), pageSize: Math.min(maxSize, Math.max(1, parseInt(q.pageSize, 10) || 25)) });
/**
 * Wraps search text for `col LIKE @q ESCAPE '\'` so %, _, [ and \ typed by a user match themselves
 * instead of acting as wildcards. Always pair it with ESCAPE '\' in the SQL.
 */
const escapeLike = (s) => String(s).replace(/[\\%_[]/g, (c) => `\\${c}`);
const likeContains = (s) => `%${escapeLike(s)}%`;
const likePrefix = (s) => `${escapeLike(s)}%`;
module.exports = { inList, paging, escapeLike, likeContains, likePrefix };
