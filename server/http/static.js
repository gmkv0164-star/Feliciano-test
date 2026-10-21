'use strict';
const fs = require('node:fs');
const path = require('node:path');

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2' };

function createStaticHandler(root) {
  const base = path.resolve(root);
  return async function serve(req, res, urlPath) {
    let rel;
    try { rel = decodeURIComponent(urlPath); } catch { res.statusCode = 400; return res.end(); }
    if (rel.includes('\0') || rel.split('/').some((s) => s.startsWith('.'))) { res.statusCode = 404; return res.end('Not found'); }
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.resolve(base, '.' + rel);
    if (file !== base && !file.startsWith(base + path.sep)) { res.statusCode = 404; return res.end('Not found'); }
    try {
      let st = await fs.promises.stat(file);
      if (st.isDirectory()) { file = path.join(file, 'index.html'); st = await fs.promises.stat(file); }
      const ext = path.extname(file).toLowerCase();
      if (!MIME[ext]) { res.statusCode = 404; return res.end('Not found'); }
      res.setHeader('Content-Type', MIME[ext]);
      res.setHeader('Content-Length', st.size);
      res.setHeader('Cache-Control', ext === '.html' ? 'no-cache' : 'public, max-age=3600');
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(file).pipe(res);
    } catch { res.statusCode = 404; res.setHeader('Content-Type', 'text/plain; charset=utf-8'); res.end('Not found'); }
  };
}
module.exports = { createStaticHandler };
