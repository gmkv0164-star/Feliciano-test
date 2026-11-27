'use strict';
/**
 * Sign in with Google routes. Registered only when the Google service is configured
 * (GOOGLE_CLIENT_ID set; see container.js), so the feature is OFF by default.
 *
 * All four are 'public' because the person is not signed in yet. What protects them:
 *   start     rate limit; mode=link also needs a signed-in session (checked in the service)
 *   callback  single-use attempt bound to this browser's cookie + state + nonce + PKCE + ID-token signature
 *   pending   the same cookie, only while that attempt is waiting for sign-up
 *   complete  the same cookie, Origin check (app.js), schema validation, sign-up rate limit
 * start and callback are page navigations, so they answer with a redirect or a landing page, never JSON.
 */
const nav = require('../http/navigation');
const { parseCookies } = require('../http/security');
const { created } = require('../http/reply');

const isEnabled = (s) => Boolean(s.googleAuth && s.googleAuth.enabled === true);

function addGoogleRoutes(add, s) {
  // Lets the sign-in page decide whether to show the button. Always registered; says false when off.
  add('GET', '/api/auth/google/enabled', 'public', () => ({ enabled: isEnabled(s) }));
  if (!isEnabled(s)) return;

  const g = s.googleAuth;
  const oauthToken = (ctx) => parseCookies(ctx.req.headers.cookie)[g.cookieName];
  const setOauth = (value) => nav.laxCookie(g.cookieName, value, { secure: g.secureCookies, maxAgeSec: 1800 });
  const clearOauth = () => nav.laxCookie(g.cookieName, '', { secure: g.secureCookies, maxAgeSec: 0 });
  // One vague message for every failure: the reason goes to the log, not to the address bar.
  const failed = (err) => {
    console.warn('google sign-in failed:', err && err.message);
    return nav.landing(`/#/login?google=${err && err.reason === 'cancelled' ? 'cancelled' : 'failed'}`, [clearOauth()]);
  };

  add('GET', '/api/auth/google/start', 'public', async (ctx) => {
    try {
      const purpose = ctx.query.mode === 'link' ? 'link' : 'login';
      const { url, cookieToken } = await g.start({ purpose, actor: ctx.actor, ip: ctx.ip });
      return nav.redirect(url, [setOauth(cookieToken)]);
    } catch (err) { return failed(err); }
  });

  add('GET', '/api/auth/google/callback', 'public', async (ctx) => {
    try {
      const r = await g.callback({ cookieToken: oauthToken(ctx), query: ctx.query, ip: ctx.ip, userAgent: ctx.userAgent });
      if (r.result === 'session') {
        ctx.setSessionCookie(r.session.token, r.session.maxAgeSec);
        return nav.landing(r.next, [clearOauth()]);
      }
      if (r.result === 'linked') return nav.landing(r.next, [clearOauth()]);
      return nav.landing(r.next); // signup: keep the cookie, the next page needs it
    } catch (err) { return failed(err); }
  });

  add('GET', '/api/auth/google/pending', 'public', (ctx) => g.pendingSignup(oauthToken(ctx)));

  add('POST', '/api/auth/google/complete', 'public', async (ctx) => {
    const r = await g.completeSignup(oauthToken(ctx), ctx.body, { ip: ctx.ip, userAgent: ctx.userAgent });
    ctx.setSessionCookie(r.session.token, r.session.maxAgeSec);
    return created(r.account);
  });
}

module.exports = { addGoogleRoutes, isEnabled };
