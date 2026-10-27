'use strict';
/** A raw-body spec is checked when the route is registered, so a mistake fails at startup, not on upload. */
function checkRawBodySpec(method, pattern, spec) {
  const where = `${method} ${pattern}: opts.rawBody`;
  if (!spec || typeof spec !== 'object') throw new TypeError(`${where} must be an object.`);
  if (!Array.isArray(spec.types) || spec.types.length === 0 || !spec.types.every((t) => typeof t === 'string' && t.length > 0)) throw new TypeError(`${where}.types must be a non-empty array of strings.`);
  const m = spec.maxBytes;
  if (typeof m !== 'function' && !(typeof m === 'number' && Number.isFinite(m) && m > 0)) throw new TypeError(`${where}.maxBytes must be a positive finite number or a function.`);
}
/** A route's own JSON body cap (`opts.maxJsonBytes`), checked at registration like the raw-body spec. */
function checkMaxJson(method, pattern, m) {
  if (!(typeof m === 'number' && Number.isFinite(m) && m > 0)) throw new TypeError(`${method} ${pattern}: opts.maxJsonBytes must be a positive finite number.`);
}
class Router {
  constructor() { this.routes = []; }
  add(method, pattern, auth, handler, opts = {}) {
    if (opts && opts.rawBody !== undefined) checkRawBodySpec(method, pattern, opts.rawBody);
    if (opts && opts.maxJsonBytes !== undefined) checkMaxJson(method, pattern, opts.maxJsonBytes);
    const keys = [];
    const re = new RegExp('^' + pattern.replace(/\/:([A-Za-z]+)/g, (_, k) => { keys.push(k); return '/([^/]+)'; }) + '/?$');
    this.routes.push({ method, pattern, re, keys, auth, handler, opts: opts || {} });
  }
  match(method, path) {
    let pathMatched = false;
    for (const r of this.routes) {
      const m = r.re.exec(path);
      if (!m) continue;
      pathMatched = true;
      if (r.method !== method) continue;
      const params = {};
      try { r.keys.forEach((k, i) => { params[k] = decodeURIComponent(m[i + 1]); }); } catch { return { notFound: true }; }
      return { route: r, params };
    }
    return pathMatched ? { methodNotAllowed: true } : { notFound: true };
  }
}
module.exports = { Router };
