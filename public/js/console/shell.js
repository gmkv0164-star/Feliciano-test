import { h, mount } from '../core/dom.js';
import { get, post, setCsrf, onUnauthenticated, describeError } from '../core/api.js';
import { spinner, errorBox, toast } from '../core/ui.js';
import { buildForm } from '../core/ui.js';
import { MODULES } from './modules/index.js';
import { buildNav, markCurrent, store } from './nav.js';

const ROLE_HOME = { staff: '/staff/', admin: '/admin/', superadmin: '/superadmin/' };
const ROLE_LABEL = { staff: 'Staff', admin: 'Admin', superadmin: 'Superadmin' };

export async function boot(root, role) {
  mount(root, spinner());
  let me = null;
  try { me = await get('/api/auth/session'); if (me.anonymous) me = null; else setCsrf(me.csrfToken); } catch { me = null; }
  onUnauthenticated(() => start(root, role));
  return start(root, role, me);
}

async function start(root, role, known) {
  let me = known;
  if (me === undefined || me === null) { try { me = await get('/api/auth/session'); if (me.anonymous) me = null; else setCsrf(me.csrfToken); } catch { me = null; } }
  if (!me) return mount(root, loginScreen(root, role));
  if (me.mustChangePassword) return mount(root, passwordScreen(root, role, me));
  if (me.role !== role) return mount(root, wrongRole(me, role));
  let meta;
  try { meta = await get('/api/m/meta'); } catch (e) { return mount(root, h('div', { class: 'center-card' }, errorBox(e))); }
  mount(root, shell(root, role, me, meta));
}

function logo() { return h('img', { class: 'logo', src: '/assets/logo.jpg', alt: '', width: 44, height: 44 }); }
function gate(title, ...kids) { return h('main', { class: 'gate' }, h('div', { class: 'gate-card' }, h('div', { class: 'gate-brand' }, logo(), h('div', null, h('strong', null, "Feliciano's"), h('div', { class: 'muted' }, 'Trays & Coffee Bar'))), h('h1', null, title), ...kids)); }

function loginScreen(root, role) {
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  const id = h('input', { id: 'cid', type: 'text', autocomplete: 'username', required: true, autocapitalize: 'none', spellcheck: 'false' });
  const pw = h('input', { id: 'cpw', type: 'password', autocomplete: 'current-password', required: true });
  const btn = h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Sign in');
  return gate(`${ROLE_LABEL[role]} sign in`, h('form', { onSubmit: async (e) => {
    e.preventDefault(); btn.disabled = true; err.hidden = true;
    try { const me = await post('/api/auth/login', { loginId: id.value, password: pw.value }); setCsrf(me.csrfToken); await start(root, role, me); }
    catch (ex) { err.textContent = describeError(ex); err.hidden = false; } finally { btn.disabled = false; }
  } }, err, h('div', { class: 'field' }, h('label', { for: 'cid' }, 'Login ID'), id), h('div', { class: 'field' }, h('label', { for: 'cpw' }, 'Password'), pw), btn),
  h('p', { class: 'muted small' }, h('a', { href: '/' }, '\u2190 Back to the website')));
}
function passwordScreen(root, role, me) {
  const f = buildForm([{ name: 'currentPassword', type: 'string', required: true, max: 128 }, { name: 'newPassword', type: 'string', required: true, max: 128 }], { labels: { currentPassword: 'Temporary password', newPassword: 'New password' }, hints: { newPassword: 'At least 12 characters.' } });
  f.inputs.currentPassword.el.type = 'password'; f.inputs.newPassword.el.type = 'password'; f.inputs.newPassword.el.autocomplete = 'new-password';
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  return gate('Choose a new password', h('p', null, 'Your account uses a temporary password. Set your own to continue.'), h('form', { onSubmit: async (e) => {
    e.preventDefault(); err.hidden = true; f.showErrors({});
    try { const next = await post('/api/auth/change-password', f.read()); setCsrf(next.csrfToken); await start(root, role, next); } catch (ex) { if (ex.details) f.showErrors(ex.details); err.textContent = describeError(ex); err.hidden = false; }
  } }, err, f.el, h('button', { class: 'btn btn-primary btn-block', type: 'submit' }, 'Save and continue')));
}
function wrongRole(me, role) {
  const mine = ROLE_HOME[me.role];
  return gate('This area is not for your account', h('p', null, `You are signed in as ${me.displayName} (${me.role}). This is the ${ROLE_LABEL[role]} console.`),
    h('div', { class: 'cart-actions' }, mine ? h('a', { class: 'btn btn-primary', href: mine }, `Go to your ${ROLE_LABEL[me.role]} console`) : h('a', { class: 'btn btn-primary', href: '/' }, 'Go to the website'),
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: async () => { try { await post('/api/auth/logout'); } catch { /* ignore */ } location.reload(); } }, 'Sign out')));
}

function shell(root, role, me, meta) {
  const can = (res, act) => !!meta.capabilities[res]?.includes(act);
  const ctx = { me, meta, can, role, enums: meta.enums, forms: meta.forms };
  const available = MODULES.filter((m) => !m.requires || can(m.requires[0], m.requires[1]));
  const main = h('main', { id: 'main', class: 'console-main', tabindex: -1 });
  const title = h('h1', { class: 'console-title', tabindex: -1 });
  const nav = h('nav', { class: 'side-nav', 'aria-label': 'Console sections', id: 'side-nav' });
  const sidebar = h('aside', { class: 'sidebar' }, h('div', { class: 'side-brand' }, logo(), h('div', null, h('strong', null, "Feliciano's"), h('span', { class: 'role-chip' }, ROLE_LABEL[role]))), nav,
    h('div', { class: 'side-foot' }, h('div', { class: 'small' }, me.displayName), h('div', { class: 'small muted-light' }, me.loginId), h('a', { class: 'side-link', href: '/' }, 'View website'),
      h('button', { class: 'side-link', type: 'button', onClick: async () => { try { await post('/api/auth/logout'); } catch { /* ignore */ } location.reload(); } }, 'Sign out')));
  // One "Menu" button for every screen size:
  //  - desktop (> 960px): hides/shows the whole sidebar column, and remembers the choice per role;
  //  - phone/tablet: slides the sidebar in over the page, as before (never remembered).
  const desktop = window.matchMedia('(min-width: 961px)');
  const HIDDEN_KEY = `ftcb.nav.hidden.${role}`;
  const layout = h('div', { class: 'console' });
  const toggle = h('button', { class: 'btn btn-ghost nav-toggle', type: 'button', 'aria-controls': 'side-nav', onClick: () => {
    if (desktop.matches) { const hidden = layout.classList.toggle('nav-hidden'); store.set(HIDDEN_KEY, hidden ? '1' : '0'); } else sidebar.classList.toggle('open');
    syncToggle();
  } }, h('span', { 'aria-hidden': 'true' }, '\u2630'), ' Menu');
  function syncToggle() {
    const shown = desktop.matches ? !layout.classList.contains('nav-hidden') : sidebar.classList.contains('open');
    toggle.setAttribute('aria-expanded', String(shown));
    toggle.title = shown ? 'Hide the menu' : 'Show the menu';
  }
  if (store.get(HIDDEN_KEY) === '1') layout.classList.add('nav-hidden');
  desktop.addEventListener('change', () => { sidebar.classList.remove('open'); syncToggle(); });
  syncToggle();
  let seq = 0;
  async function render() {
    const id = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] || available[0].id;
    const mod = available.find((m) => m.id === id) || available[0];
    const my = ++seq;
    markCurrent(nav, mod.id);
    title.textContent = mod.title; document.title = `${mod.title} \u00B7 ${ROLE_LABEL[role]} \u00B7 Feliciano's`;
    sidebar.classList.remove('open'); syncToggle();
    mount(main, spinner());
    try { const node = await mod.render(ctx); if (my === seq) mount(main, node); } catch (e) { if (my === seq) mount(main, errorBox(e)); }
    title.focus({ preventScroll: true });
  }
  mount(nav, ...buildNav(available, role));
  window.addEventListener('hashchange', render); render();
  return mount(layout, h('a', { class: 'skip-link', href: '#main' }, 'Skip to content'), sidebar, h('div', { class: 'console-col' }, h('header', { class: 'topbar' }, toggle, title), main));
}
