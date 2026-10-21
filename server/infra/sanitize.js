'use strict';
const SENSITIVE = /pass(word)?|secret|token|hash|csrf|cookie|authorization|api[-_]?key|credential/i;
/** Removes anything credential-like before it can reach an audit log or an API response. */
function sanitize(value, depth = 0) {
  if (depth > 5) return '[truncated]';
  if (Array.isArray(value)) return value.slice(0, 50).map((v) => sanitize(v, depth + 1));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = SENSITIVE.test(k) ? '[redacted]' : sanitize(v, depth + 1);
    return out;
  }
  if (typeof value === 'string') return value.length > 300 ? `${value.slice(0, 300)}…` : value;
  return value;
}
const summaryJson = (v) => { const s = JSON.stringify(sanitize(v) ?? null); return s.length > 2000 ? `${s.slice(0, 1990)}…"}` : s; };
module.exports = { sanitize, summaryJson };
