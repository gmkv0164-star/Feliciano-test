'use strict';
const { p } = require('./params');
/** Builds "@prefix0, @prefix1, ..." and the matching parameter object for a parameterised IN list. */
function inList(prefix, ids) {
  const params = {}; const names = ids.map((id, i) => { params[`${prefix}${i}`] = p.int(id); return `@${prefix}${i}`; });
  return { sql: names.length ? names.join(', ') : 'NULL', params };
}
const paging = (q, maxSize = 100) => ({ page: Math.max(1, parseInt(q.page, 10) || 1), pageSize: Math.min(maxSize, Math.max(1, parseInt(q.pageSize, 10) || 25)) });
module.exports = { inList, paging };
