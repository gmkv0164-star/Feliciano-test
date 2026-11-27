'use strict';
/**
 * Browser-navigation replies for the few routes a person visits directly (not via fetch):
 * the Google sign-in start and callback. Every other route keeps returning JSON.
 *
 * Why a "landing" page instead of a plain 302 after Google sends the user back?
 * Your session cookie is SameSite=Strict (good: it blocks CSRF). But the callback request was
 * started by accounts.google.com, so browsers treat that whole redirect chain as cross-site and will
 * not send a Strict cookie on a 302 that follows it. The user would land on "/" looking signed out.
 * A tiny same-origin page that refreshes to "/" starts a NEW, same-site navigation, so the Strict
 * cookie is sent. No script needed, so your CSP (script-src 'self') is untouched.
 */

class Navigation {
  constructor({ status, location = null, html = '', cookies = [] }) {
    Object.assign(this, { status, location, html, cookies });
  }
}

const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** 302 to an absolute https URL we built ourselves (Google's authorize URL). */
function redirect(url, cookies = []) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('Redirects leave the site only over https.');
  return new Navigation({ status: 302, location: u.href, cookies });
}

/** 200 page that moves the browser to a path on OUR site. Refuses anything that could leave it. */
function landing(path, cookies = []) {
  if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new Error('landing() only goes to same-site paths.');
  const p = escapeHtml(path);
  const html = `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><meta http-equiv="refresh" content="0;url=${p}"><title>Signing you in…</title><p><a href="${p}">Continue</a></p>`;
  return new Navigation({ status: 200, html, cookies });
}

/** The short-lived cookie that ties a Google round-trip to the browser that started it. Lax, so it survives Google's redirect back. */
function laxCookie(name, value, { secure, maxAgeSec }) {
  let c = `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}`;
  if (secure) c += '; Secure';
  return c;
}

module.exports = { Navigation, redirect, landing, laxCookie };

