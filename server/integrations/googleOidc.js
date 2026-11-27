'use strict';
/**
 * Google OpenID Connect client: the only file that knows Google's URLs and token format.
 *
 * Flow: Authorization Code with PKCE, run entirely on the server (a "confidential client").
 *   1. buildAuthUrl()   -> send the browser to Google with state, nonce and a PKCE challenge
 *   2. Google sends the browser back to our callback with ?code=...&state=...
 *   3. exchangeCode()   -> our server trades the code (+ client secret + PKCE verifier) for tokens
 *   4. verifyIdToken()  -> check the ID token's RS256 signature against Google's published keys,
 *                          then check who issued it, who it is for, expiry, nonce, email_verified
 *
 * Endpoints (from https://accounts.google.com/.well-known/openid-configuration):
 *   authorize  https://accounts.google.com/o/oauth2/v2/auth
 *   token      https://oauth2.googleapis.com/token
 *   keys       https://www.googleapis.com/oauth2/v3/certs
 *
 * We ask only for `openid email profile`. We never get or want the user's Gmail inbox, contacts or
 * Drive: logging in needs identity, not mailbox access (least privilege).
 */
const crypto = require('node:crypto');

/**
 * The two server-to-server calls to Google (keys and code exchange), with Node's built-in fetch.
 * Only the exact Google hosts are allowed, every call has a timeout, and a non-2xx answer is an
 * error. Retries only for the idempotent key download.
 */
async function callGoogle({ url, allowedHosts, method = 'GET', form, timeoutMs, retries = 0 }) {
  const u = new URL(url);
  if (u.protocol !== 'https:' || !allowedHosts.includes(u.hostname)) throw new Error('Refusing to call a host that is not Google.');
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(u, {
        method,
        headers: { accept: 'application/json', ...(form ? { 'content-type': 'application/x-www-form-urlencoded' } : {}) },
        body: form ? new URLSearchParams(form).toString() : undefined,
        redirect: 'error',
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`Google answered ${res.status}.`);
      return await res.json();
    } catch (err) {
      if (attempt >= retries) throw err;
    }
  }
}

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const JWKS_URL = 'https://www.googleapis.com/oauth2/v3/certs';
const ISSUERS = new Set(['https://accounts.google.com', 'accounts.google.com']);
const CLOCK_SKEW_SEC = 60;
const KEY_CACHE_MS = 60 * 60 * 1000;
const MIN_REFETCH_MS = 60 * 1000;

const b64url = (buf) => Buffer.from(buf).toString('base64url');
const randomToken = (bytes = 32) => b64url(crypto.randomBytes(bytes));
/** PKCE: the verifier stays on our server; Google only ever sees its SHA-256. */
const pkceChallenge = (verifier) => b64url(crypto.createHash('sha256').update(verifier).digest());

class OidcError extends Error {
  constructor(reason) { super(`Google sign-in failed: ${reason}`); this.name = 'OidcError'; this.reason = reason; }
}

function createGoogleOidc({ clientId, clientSecret, redirectUri, fetchJwks, exchange, now = () => Date.now() }) {
  if (!clientId || !clientSecret || !redirectUri) throw new Error('GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REDIRECT_URI must be set.');
  if (!redirectUri.startsWith('https://') && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(redirectUri)) throw new Error('GOOGLE_REDIRECT_URI must be https (http is allowed only for localhost).');

  // Both network calls can be replaced in tests.
  const getJwks = fetchJwks || (() => callGoogle({ allowedHosts: ['www.googleapis.com'], url: JWKS_URL, timeoutMs: 5000, retries: 2 }));
  const postToken = exchange || ((form) => callGoogle({ allowedHosts: ['oauth2.googleapis.com'], method: 'POST', url: TOKEN_URL, form, timeoutMs: 8000, retries: 0 }));

  let keys = new Map(); let fetchedAt = 0;
  async function keyFor(kid) {
    const stale = now() - fetchedAt > KEY_CACHE_MS;
    // Google rotates keys. Refetch when the cache is old, or when we see a kid we don't know
    // (but not more than once a minute, so junk tokens can't make us hammer Google).
    if (stale || (!keys.has(kid) && now() - fetchedAt > MIN_REFETCH_MS)) {
      const jwks = await getJwks();
      const next = new Map();
      for (const k of (jwks && Array.isArray(jwks.keys) ? jwks.keys : [])) {
        if (k && k.kty === 'RSA' && typeof k.kid === 'string' && (!k.use || k.use === 'sig')) {
          next.set(k.kid, crypto.createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' }));
        }
      }
      if (next.size) { keys = next; fetchedAt = now(); }
    }
    const key = keys.get(kid);
    if (!key) throw new OidcError('unknown signing key');
    return key;
  }

  return {
    randomToken,

    /** @returns {string} the Google URL to send the browser to */
    buildAuthUrl({ state, nonce, codeVerifier, loginHint }) {
      const u = new URL(AUTH_URL);
      u.search = new URLSearchParams({
        client_id: clientId, redirect_uri: redirectUri, response_type: 'code', scope: 'openid email profile',
        state, nonce, code_challenge: pkceChallenge(codeVerifier), code_challenge_method: 'S256',
        prompt: 'select_account', // let people pick which Google account, instead of silently using one
        ...(loginHint ? { login_hint: loginHint } : {}),
      }).toString();
      return u.href;
    },

    /** Server-to-server: trade the one-time code for an ID token. */
    async exchangeCode({ code, codeVerifier }) {
      let res;
      try {
        res = await postToken({ code, code_verifier: codeVerifier, client_id: clientId, client_secret: clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' });
      } catch { throw new OidcError('code exchange refused'); }
      if (!res || typeof res.id_token !== 'string') throw new OidcError('no id_token in response');
      return res.id_token; // we do not keep the access token: we never call Google on the user's behalf
    },

    /** Returns { sub, email, name } only if every check passes; throws OidcError otherwise. */
    async verifyIdToken(idToken, { nonce }) {
      const parts = String(idToken).split('.');
      if (parts.length !== 3) throw new OidcError('malformed token');
      let header; let claims;
      try {
        header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
        claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'));
      } catch { throw new OidcError('malformed token'); }
      // Pin the algorithm. Never let the token choose it ("alg": "none" attacks).
      if (!header || header.alg !== 'RS256' || typeof header.kid !== 'string') throw new OidcError('unexpected algorithm');
      const key = await keyFor(header.kid);
      const ok = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
      if (!ok) throw new OidcError('bad signature');

      const t = Math.floor(now() / 1000);
      if (!ISSUERS.has(claims.iss)) throw new OidcError('wrong issuer');
      const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
      if (!aud.includes(clientId)) throw new OidcError('token is for another app');
      if (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId) throw new OidcError('token is for another app');
      if (!Number.isFinite(claims.exp) || claims.exp + CLOCK_SKEW_SEC < t) throw new OidcError('token expired');
      if (!Number.isFinite(claims.iat) || claims.iat - CLOCK_SKEW_SEC > t) throw new OidcError('token issued in the future');
      if (typeof claims.nonce !== 'string' || !safeEqualStr(claims.nonce, nonce)) throw new OidcError('nonce mismatch');
      if (typeof claims.sub !== 'string' || !/^[\w-]{1,255}$/.test(claims.sub)) throw new OidcError('bad subject');
      if (claims.email_verified !== true || typeof claims.email !== 'string') throw new OidcError('email not verified by Google');
      return { sub: claims.sub, email: claims.email.toLowerCase().slice(0, 254), name: typeof claims.name === 'string' ? claims.name : '' };
    },
  };
}

function safeEqualStr(a, b) {
  const x = Buffer.from(String(a)); const y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

module.exports = { createGoogleOidc, OidcError, pkceChallenge, randomToken };
