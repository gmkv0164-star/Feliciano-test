'use strict';
const crypto = require('node:crypto');

const PREVIEW_PATH = '/site/preview.html';

const CSP_DIRECTIVES = [
  "default-src 'self'", "script-src 'self'", "style-src 'self'", "img-src 'self' data:", "font-src 'self'",
  "connect-src 'self'", "object-src 'none'", "base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'",
];
const CSP = CSP_DIRECTIVES.join('; ');
// Only the editor's preview page may be framed, and only by our own origin.
const FRAMABLE_CSP = CSP_DIRECTIVES.map((d) => (d.startsWith('frame-ancestors') ? "frame-ancestors 'self'" : d)).join('; ');

function applySecurityHeaders(res, { secure, framable = false }) {
  res.setHeader('Content-Security-Policy', framable ? FRAMABLE_CSP : CSP);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', framable ? 'SAMEORIGIN' : 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a || '')); const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

/** Rejects cross-site unsafe requests. Browsers always send Origin on cross-origin POST/PATCH/DELETE. */
function originAllowed(req, allowedOrigin) {
  const origin = req.headers.origin;
  if (!origin) return true; // non-browser clients (CSRF needs a browser); CSRF token still required when a session exists
  const host = req.headers.host;
  const allowed = (Array.isArray(allowedOrigin) ? allowedOrigin : [allowedOrigin]).filter(Boolean);
  if (allowed.includes(origin)) return true;
  try { return new URL(origin).host === host && allowed.length === 0; } catch { return false; }
}

function parseCookies(header) {
  const out = Object.create(null); // no prototype, so a cookie named __proto__ is just a name
  if (!header) return out;
  for (const part of String(header).split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const name = part.slice(0, i).trim();
    let value;
    try { value = decodeURIComponent(part.slice(i + 1).trim()); } catch { continue; } // a broken cookie is skipped, never fatal
    if (name && !Object.hasOwn(out, name)) out[name] = value; // first one wins, as browsers send the most specific first
  }
  return out;
}

function serializeCookie(name, value, { secure, maxAgeSec }) {
  let c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Strict`;
  if (secure) c += '; Secure';
  if (maxAgeSec !== undefined) c += `; Max-Age=${maxAgeSec}`;
  return c;
}

module.exports = { applySecurityHeaders, safeEqual, originAllowed, parseCookies, serializeCookie, CSP, PREVIEW_PATH };
