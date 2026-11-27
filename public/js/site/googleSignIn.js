// Sign in with Google, customer side. No Google script tag: the CSP is script-src 'self', and the
// server-side redirect flow needs nothing from Google in the browser. The button is a plain link
// to OUR /api/auth/google/start; the server does the OpenID Connect round-trip.
//
// The feature is off unless the server has GOOGLE_CLIENT_ID set. Every piece here asks
// /api/auth/google/enabled first and draws nothing when it is off.
import { h, mount } from '../core/dom.js';
import { get, post, describeError } from '../core/api.js';
import { spinner } from '../core/ui.js';
import { setMe } from './state.js';

let enabledOnce = null;
/** Asked once per page load. Any failure counts as "off". */
export function googleEnabled() {
  if (!enabledOnce) enabledOnce = get('/api/auth/google/enabled').then((r) => r && r.enabled === true, () => false);
  return enabledOnce;
}

/** The callback sends people back with ?google=failed|cancelled|linked in the hash route. */
function noticeFor(q) {
  const v = q.get('google');
  if (v === 'cancelled') return h('div', { class: 'alert', role: 'status' }, 'Google sign-in was cancelled. You can try again, or sign in with your login ID.');
  if (v === 'failed') return h('div', { class: 'alert alert-error', role: 'alert' }, 'We could not sign you in with Google. Please try again, or sign in with your login ID and password.');
  if (v === 'linked') return h('div', { class: 'alert', role: 'status' }, 'Your Google account is linked. Next time you can use "Continue with Google".');
  return null;
}

/**
 * A slot that fills itself with the Google button (and any notice) once the server says the
 * feature is on. `link: true` is for a signed-in customer's account page.
 */
export function googleSlot({ link = false } = {}) {
  const slot = h('div', { class: 'stack-sm' });
  const q = new URLSearchParams(location.hash.split('?')[1] || '');
  googleEnabled().then((on) => {
    if (!on) return;
    const a = h('a', { class: 'btn btn-ghost btn-block', href: link ? '/api/auth/google/start?mode=link' : '/api/auth/google/start', rel: 'nofollow' },
      link ? 'Link my Google account' : 'Continue with Google');
    mount(slot, noticeFor(q), a);
  });
  return slot;
}

/** #/google-signup: Google gave us a verified email; we still need a name and a phone number. */
export function googleSignupView(navigate, afterAuth) {
  const box = h('div', { class: 'card auth-card' }, spinner());
  (async () => {
    let pending;
    try { pending = await get('/api/auth/google/pending'); } catch (ex) {
      mount(box, h('h1', { tabindex: -1 }, 'Finish signing up'), h('div', { class: 'alert alert-error', role: 'alert' }, describeError(ex)), h('p', null, h('a', { href: '#/login' }, 'Back to sign in')));
      return;
    }
    const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
    const field = (id, label, attrs) => {
      const input = h('input', { id, name: id, ...attrs });
      const msg = h('small', { class: 'field-error', id: `${id}-error` });
      input.setAttribute('aria-describedby', msg.id);
      return { el: h('div', { class: 'field' }, h('label', { for: id }, label), input, msg), input, msg };
    };
    const name = field('gs-name', 'Your name', { type: 'text', required: true, maxlength: 80, autocomplete: 'name', value: pending.name || '' });
    const phone = field('gs-phone', 'Mobile number', { type: 'tel', required: true, maxlength: 20, autocomplete: 'tel', placeholder: '0917 123 4567' });
    const addr = field('gs-address', 'Delivery address (optional)', { type: 'text', maxlength: 300, autocomplete: 'street-address' });
    const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Create my account');
    const form = h('form', { class: 'auth-form', noValidate: true, onSubmit: async (e) => {
      e.preventDefault(); btn.disabled = true; err.hidden = true;
      for (const f of [name, phone, addr]) f.msg.textContent = '';
      try {
        const body = { name: name.input.value.trim(), phone: phone.input.value.trim() };
        if (addr.input.value.trim()) body.address = addr.input.value.trim();
        const me = await post('/api/auth/google/complete', body);
        setMe(me); await afterAuth(); navigate('#/');
      } catch (ex) {
        const d = (ex && ex.details) || {};
        if (typeof d.name === 'string') name.msg.textContent = d.name;
        if (typeof d.phone === 'string') phone.msg.textContent = d.phone;
        if (typeof d.address === 'string') addr.msg.textContent = d.address;
        err.textContent = describeError(ex); err.hidden = false;
      } finally { btn.disabled = false; }
    } },
    h('h1', { tabindex: -1 }, 'Finish signing up'),
    // textContent through h(): the email and name came from Google and are never parsed as HTML.
    h('p', { class: 'muted' }, `You're signing up as ${pending.email}. Add a mobile number so we can reach you about deliveries.`),
    err, name.el, phone.el, addr.el, btn);
    mount(box, form);
  })();
  return h('div', { class: 'wrap narrow section' }, box);
}
