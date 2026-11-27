'use strict';
/** Run with: node --test tests/google-sign-in.test.js */
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { createGoogleOidc, pkceChallenge } = require('../server/integrations/googleOidc');
const { GoogleAuthService } = require('../server/services/googleAuthService');
const nav = require('../server/http/navigation');

const CLIENT = 'test-client.apps.googleusercontent.com';
const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'k1', use: 'sig', alg: 'RS256' };
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);

function idToken(over = {}, header = { alg: 'RS256', kid: 'k1', typ: 'JWT' }, key = privateKey) {
  const claims = { iss: 'https://accounts.google.com', aud: CLIENT, sub: '1100220033', email: 'ana.reyes@gmail.com', email_verified: true, name: 'Ana Reyes', nonce: 'N1', iat: nowSec(), exp: nowSec() + 3600, ...over };
  const data = `${b64(header)}.${b64(claims)}`;
  return `${data}.${crypto.sign('RSA-SHA256', Buffer.from(data), key).toString('base64url')}`;
}
const oidc = (exchange) => createGoogleOidc({ clientId: CLIENT, clientSecret: 'secret', redirectUri: 'http://localhost:3000/api/auth/google/callback', fetchJwks: async () => ({ keys: [jwk] }), exchange });

// ---------- ID token checks ----------
test('a genuine Google ID token is accepted', async () => {
  assert.deepEqual(await oidc().verifyIdToken(idToken(), { nonce: 'N1' }), { sub: '1100220033', email: 'ana.reyes@gmail.com', name: 'Ana Reyes' });
});
test('forged, foreign, stale or unverified tokens are refused', async () => {
  const o = oidc();
  const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
  const cases = {
    'signed by someone else': idToken({}, undefined, other),
    'alg none': `${b64({ alg: 'none', kid: 'k1' })}.${b64({ sub: 'x' })}.`,
    'other app': idToken({ aud: 'someone-else' }),
    'wrong issuer': idToken({ iss: 'https://evil.example' }),
    expired: idToken({ exp: nowSec() - 3600 }),
    'replayed nonce': idToken({ nonce: 'N0' }),
    'email not verified': idToken({ email_verified: false }),
    'unknown key': idToken({}, { alg: 'RS256', kid: 'k9' }),
  };
  for (const [label, tok] of Object.entries(cases)) await assert.rejects(o.verifyIdToken(tok, { nonce: 'N1' }), /Google sign-in failed/, label);
  const [h, c, sig] = idToken().split('.');
  const tampered = `${h}.${b64({ ...JSON.parse(Buffer.from(c, 'base64url')), email: 'boss@gmail.com' })}.${sig}`;
  await assert.rejects(o.verifyIdToken(tampered, { nonce: 'N1' }), /bad signature/);
});
test('PKCE sends only a SHA-256 of the verifier, and the auth URL carries no secret', () => {
  const verifier = 'local-verifier-never-sent-to-google';
  assert.equal(pkceChallenge(verifier), crypto.createHash('sha256').update(verifier).digest('base64url'));
  const url = new URL(oidc().buildAuthUrl({ state: 'S', nonce: 'N', codeVerifier: verifier }));
  assert.equal(url.searchParams.get('code_challenge'), pkceChallenge(verifier));
  assert.equal(url.href.includes(verifier), false);
  assert.equal(url.host, 'accounts.google.com');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('scope'), 'openid email profile');
  assert.equal(url.href.includes('secret'), false);
});

// ---------- navigation ----------
test('landing pages only go to paths on our own site', () => {
  assert.equal(nav.landing('/#/login').status, 200);
  for (const bad of ['//evil.com', 'https://evil.com', '/\\evil.com', 'javascript:alert(1)']) assert.throws(() => nav.landing(bad), bad);
  assert.match(nav.laxCookie('fts_oauth', 'abc', { secure: true, maxAgeSec: 60 }), /HttpOnly; SameSite=Lax; Max-Age=60; Secure/);
});

// ---------- service, against an in-memory database ----------
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');
function world() {
  const st = { attempts: new Map(), identities: [], accounts: new Map(), customers: [], audits: [], sessions: [] };
  const add = (a) => { st.accounts.set(a.AccountId, { IsActive: true, IsLocked: 0, TokenVersion: 1, ...a }); };
  add({ AccountId: 1, LoginId: 'cust1', Role: 'customer', ContactEmail: 'ana.reyes@gmail.com' }); // typed by someone, unverified
  add({ AccountId: 2, LoginId: 'staff1', Role: 'staff' });
  let nextId = 100;
  // The real driver unwraps typed parameters (infra/params.js: { __t, v }); so does this fake.
  const un = (o) => Object.fromEntries(Object.entries(o || {}).map(([k, x]) => [k, x && typeof x === 'object' && '__t' in x ? x.v : x]));
  const exec = {
    async query(sql, raw) {
      const v = un(raw);
      if (sql.startsWith('DELETE TOP')) return [];
      if (sql.includes('INSERT INTO dbo.OAuthAttempts')) st.attempts.set(v.h, { AttemptId: nextId++, Purpose: v.purpose, State: v.state, Nonce: v.nonce, CodeVerifier: v.cv, LinkAccountId: v.link, Stage: 'Started' });
      else if (sql.includes("SET Stage = 'Signup'")) { for (const a of st.attempts.values()) if (a.AttemptId === v.id) Object.assign(a, { Stage: 'Signup', Subject: v.sub, Email: v.em, GivenName: v.gn }); }
      else if (sql.includes('INSERT INTO dbo.AccountIdentities')) st.identities.push({ AccountId: v.acc, Subject: v.sub, Email: v.em });
      return [];
    },
    async one(sql, raw) {
      const v = un(raw);
      if (sql.includes('UPDATE dbo.OAuthAttempts')) {
        const a = st.attempts.get(v.h); const want = sql.includes("Stage = 'Signup' AND") ? 'Signup' : 'Started';
        if (!a || a.Stage !== want) return null;
        const before = { ...a }; a.Stage = 'Done'; return before;
      }
      if (sql.includes('FROM dbo.AccountIdentities') && sql.includes('Subject = @sub')) { const i = st.identities.find((x) => x.Subject === v.sub); return i ? { AccountId: i.AccountId, x: 1 } : null; }
      if (sql.includes('FROM dbo.AccountIdentities') && sql.includes('AccountId = @acc')) return st.identities.find((x) => x.AccountId === v.acc) || null;
      if (sql.includes('FROM dbo.OAuthAttempts')) { const a = st.attempts.get(v.h); return a && a.Stage === 'Signup' ? a : null; }
      throw new Error('unexpected ' + sql.slice(0, 50));
    },
  };
  const db = { ...exec, tx: (fn) => fn(exec) };
  const accounts = {
    findById: async (_t, id) => st.accounts.get(id) || null,
    findForLogin: async (loginId) => [...st.accounts.values()].find((a) => a.LoginId === loginId) || null,
    recordSuccess: async () => {},
  };
  let tokenFor = idToken();
  const svc = new GoogleAuthService({
    db, accounts, audit: { record: async (_t, e) => st.audits.push(e.action) },
    customers: { create: async (_t, c) => st.customers.push(c) },
    sessions: { create: async (a) => { st.sessions.push(a.AccountId); return { token: 't', csrf: 'c', maxAgeSec: 60 }; } },
    hasher: { hash: async () => 'hash' },
    accountService: { insertAccount: async (_t, a) => { const id = nextId++; add({ AccountId: id, LoginId: `g${id}`, Role: a.role, ContactEmail: a.contactEmail }); return { AccountId: id, LoginId: `g${id}`, Role: a.role }; } },
    authService: { publicAccount: (a) => ({ id: a.AccountId, role: a.Role }) },
    oidc: { ...oidc(async () => ({ id_token: tokenFor })), buildAuthUrl: () => 'https://accounts.google.com/x' },
    secureCookies: false,
  });
  // Drive one round-trip; returns the callback result plus the cookie for later steps.
  const roundTrip = async ({ purpose = 'login', actor, over = {}, stateOverride } = {}) => {
    const { cookieToken } = await svc.start({ purpose, actor, ip: '1.1.1.1' });
    const att = st.attempts.get(sha(cookieToken));
    tokenFor = idToken({ nonce: att.Nonce, ...over });
    const r = await svc.callback({ cookieToken, query: { code: 'c', state: stateOverride || att.State }, ip: '1.1.1.1', userAgent: 'ua' });
    return { r, cookieToken, att };
  };
  return { st, svc, roundTrip };
}

test('an unknown Google account goes to sign-up, even if an existing account typed the same email', async () => {
  const { st, roundTrip } = world();
  const { r } = await roundTrip();
  assert.equal(r.result, 'signup');
  assert.equal(st.sessions.length, 0, 'no session for account 1 just because the email matches');
});
test('finishing sign-up creates a customer, links Google, and signs in; the cookie cannot be reused', async () => {
  const { st, svc, roundTrip } = world();
  const { cookieToken } = await roundTrip();
  assert.deepEqual(await svc.pendingSignup(cookieToken), { email: 'ana.reyes@gmail.com', name: 'Ana Reyes' });
  const out = await svc.completeSignup(cookieToken, { name: 'Ana Reyes', phone: '09171234567' }, { ip: '1.1.1.1', userAgent: 'ua' });
  assert.equal(out.account.role, 'customer');
  assert.equal(st.customers.length, 1);
  assert.equal(st.identities[0].Subject, '1100220033');
  await assert.rejects(svc.completeSignup(cookieToken, { name: 'Ana Reyes', phone: '09171234567' }, { ip: '1.1.1.1', userAgent: 'ua' }), /expired/);
  const again = await roundTrip();
  assert.equal(again.r.result, 'session', 'next time, Google signs straight in');
});
test('a replayed callback or a wrong state is refused', async () => {
  const { svc, roundTrip } = world();
  const { cookieToken, att } = await roundTrip();
  await assert.rejects(svc.callback({ cookieToken, query: { code: 'c', state: att.State }, ip: 'x', userAgent: 'x' }), /expired or already used/);
  await assert.rejects(roundTrip({ stateOverride: 'attacker-state' }), /state mismatch/);
});
test('a Google account linked to staff cannot sign in while only customers are allowed', async () => {
  const { st, roundTrip } = world();
  st.identities.push({ AccountId: 2, Subject: '1100220033', Email: 'x@gmail.com' });
  await assert.rejects(roundTrip(), /not allowed for this role/);
  assert.equal(st.sessions.length, 0);
});
test('linking needs a signed-in session, and one Google account cannot be linked to two accounts', async () => {
  const { st, svc, roundTrip } = world();
  await assert.rejects(svc.start({ purpose: 'link', actor: null, ip: 'x' }), /Sign in with your password first/);
  const { r } = await roundTrip({ purpose: 'link', actor: { AccountId: 1, Role: 'customer' } });
  assert.equal(r.result, 'linked');
  assert.ok(st.audits.includes('auth.google_link'));
  st.accounts.set(3, { AccountId: 3, LoginId: 'cust3', Role: 'customer', IsActive: true, IsLocked: 0 });
  await assert.rejects(roundTrip({ purpose: 'link', actor: { AccountId: 3, Role: 'customer' } }), /already linked to another account/);
});

// ---------- wiring: off by default, and the app can answer with a page navigation ----------
const { buildRoutes } = require('../server/routes');
const { loadConfig } = require('../server/config');
const { startServer } = require('./helpers/harness');
const googlePaths = (s) => buildRoutes(s).filter((r) => r.path.startsWith('/api/auth/google/')).map((r) => `${r.method} ${r.path}`).sort();

test('Sign in with Google is off unless GOOGLE_CLIENT_ID is set: only the "enabled?" probe exists', () => {
  assert.equal(loadConfig({}).google, null);
  assert.deepEqual(loadConfig({ GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', GOOGLE_REDIRECT_URI: 'http://localhost:3000/api/auth/google/callback' }).google.clientId, 'id');
  const stub = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => ({}) }) });
  assert.deepEqual(googlePaths(stub), ['GET /api/auth/google/enabled'], 'a stub that is not exactly enabled===true registers nothing');
  assert.deepEqual(googlePaths({ googleAuth: null }), ['GET /api/auth/google/enabled']);
  assert.deepEqual(googlePaths({ googleAuth: { enabled: true, cookieName: 'fts_oauth' } }), [
    'GET /api/auth/google/callback', 'GET /api/auth/google/enabled', 'GET /api/auth/google/pending', 'GET /api/auth/google/start', 'POST /api/auth/google/complete']);
});

test('a half-configured Google client fails at start-up instead of running insecurely', () => {
  assert.throws(() => createGoogleOidc({ clientId: CLIENT, clientSecret: '', redirectUri: 'http://localhost:3000/cb' }), /must be set/);
  assert.throws(() => createGoogleOidc({ clientId: CLIENT, clientSecret: 's', redirectUri: 'http://evil.example/cb' }), /https/);
});

test('the app sends a Navigation as a no-store redirect with its cookies, and the probe says off', async () => {
  const srv = await startServer({ routes: [
    { method: 'GET', path: '/api/auth/google/start', auth: 'public', opts: {}, handler: () => nav.redirect('https://accounts.google.com/o/oauth2/v2/auth?x=1', ['fts_oauth=abc; Path=/; HttpOnly; SameSite=Lax; Max-Age=60']) },
    ...buildRoutes({ googleAuth: null }).filter((r) => r.path === '/api/auth/google/enabled'),
  ] });
  try {
    const res = await fetch(`${srv.base}/api/auth/google/start`, { redirect: 'manual' });
    assert.equal(res.status, 302);
    assert.equal(res.headers.get('location'), 'https://accounts.google.com/o/oauth2/v2/auth?x=1');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.match(res.headers.get('set-cookie'), /^fts_oauth=abc;.*SameSite=Lax/);
    assert.deepEqual((await srv.call('GET', '/api/auth/google/enabled')).json, { enabled: false });
  } finally { await srv.close(); }
});
