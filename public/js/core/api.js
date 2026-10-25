// Thin fetch wrapper: same-origin cookies + per-session CSRF token held only in memory.
let csrf = null;
export const setCsrf = (t) => { csrf = t; };
// The editor preview turns this on before anything else: then only GET requests leave the page.
let readOnly = false;
export const setReadOnly = (on) => { readOnly = on === true; };
export const isReadOnly = () => readOnly;

export class ApiError extends Error {
  constructor(status, body) { super((body && body.error && body.error.message) || 'Request failed.'); this.status = status; this.code = body?.error?.code; this.details = body?.error?.details; }
}
export function describeError(e) {
  if (!(e instanceof ApiError)) return 'Could not reach the server. Check your connection and try again.';
  const d = e.details;
  if (d && typeof d === 'object' && !Array.isArray(d)) {
    const parts = Object.entries(d).map(([k, v]) => (typeof v === 'string' ? (k === '_' ? v : `${k}: ${v}`) : null)).filter(Boolean);
    if (parts.length) return parts.join(' ');
    if (Array.isArray(d.shortages)) return `${e.message} ${d.shortages.map((s) => `${s.ingredient}: need ${s.needed}${s.unit}, have ${s.onHand}${s.unit}`).join('; ')}`;
  }
  return e.message;
}

const listeners = new Set();
export const onUnauthenticated = (fn) => listeners.add(fn);

export async function api(method, path, body) {
  if (readOnly && method !== 'GET') throw new ApiError(0, { error: { message: 'Preview mode: nothing is saved or sent.' } });
  const headers = { Accept: 'application/json' };
  if (method !== 'GET') { headers['Content-Type'] = 'application/json'; if (csrf) headers['X-CSRF-Token'] = csrf; }
  let res;
  try { res = await fetch(path, { method, headers, credentials: 'same-origin', body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) }); }
  catch { throw new ApiError(0, { error: { message: 'Could not reach the server.' } }); }
  let json = null;
  try { json = await res.json(); } catch { /* empty body */ }
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) listeners.forEach((fn) => fn());
    throw new ApiError(res.status, json);
  }
  return json;
}
export const get = (p, q) => api('GET', q ? `${p}?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '' && v !== null))}` : p);
export const post = (p, b) => api('POST', p, b);
export const patch = (p, b) => api('PATCH', p, b);
export const put = (p, b) => api('PUT', p, b);
export const del = (p, b) => api('DELETE', p, b);
