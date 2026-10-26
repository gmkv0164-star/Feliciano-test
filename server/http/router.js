'use strict';
class Router {
  constructor() { this.routes = []; }
  add(method, pattern, auth, handler, opts = {}) {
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
