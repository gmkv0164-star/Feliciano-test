import { h, mount, fmtDateTime } from '../../core/dom.js';
import { get, post, patch, del } from '../../core/api.js';
import { openDialog, confirmDialog, badge, toast, toastError, buildForm, dataTable, spinner, errorBox } from '../../core/ui.js';
import { listView, selectEl, formDialog, copyButton, row2 } from '../common.js';

const roleKind = { customer: 'gray', staff: 'blue', admin: 'amber', superadmin: 'green' };
const IDENTIFIER_KINDS = {
  'generated-gmail-style': 'Generated, Gmail-style — an identifier, not a real mailbox',
  'workspace-domain-unprovisioned': 'Workspace domain — no mailbox is provisioned by this application',
};
const ACTION_LABELS = [['view', 'View'], ['create', 'Add'], ['update', 'Edit'], ['delete', 'Delete']];
const pwField = { name: 'currentPassword', type: 'string', required: true, max: 128 };
const pwLabel = { currentPassword: 'Your password (to confirm)' };
const asPassword = (f) => { f.inputs.currentPassword.el.type = 'password'; f.inputs.currentPassword.el.autocomplete = 'current-password'; };

function showSecret(title, intro, loginId, temp) {
  openDialog({ title, body: [h('p', null, intro), loginId ? h('p', null, 'Login ID: ', h('span', { class: 'login-id' }, loginId), ' ', copyButton(loginId)) : null, temp ? h('p', null, 'Temporary password: ', h('span', { class: 'login-id' }, temp), ' ', copyButton(temp)) : null,
    h('div', { class: 'alert alert-warn' }, 'This password is shown only once and is not stored in readable form. Give it to the person securely; they must change it at first sign-in.')], actions: [{ label: 'Done', kind: 'btn-primary' }] });
}

/**
 * Read-only access matrix for one role, rendered from the server's own permission matrix
 * (server/core/permissions.js via /api/m/meta) so this screen can never drift from what is enforced.
 */
function accessMatrix(ctx, role) {
  const matrix = ctx.meta && ctx.meta.matrix;
  if (!matrix) return h('p', { class: 'muted small' }, 'This server did not provide the role matrix.');
  const caps = matrix[role] || {};
  const allResources = Object.keys(matrix.superadmin || caps).sort();
  const granted = allResources.map((resource) => ({ resource, actions: caps[resource] || [] })).filter((x) => x.actions.length);
  return h('div', { class: 'stack-sm' },
    h('p', { class: 'muted small' }, role === 'customer'
      ? 'Customers hold no management permissions at all. They reach only their own profile, cart and orders, and ownership is enforced in SQL.'
      : `This role can reach ${granted.length} of ${allResources.length} management resources. Permissions come from the role stored in the database — never from the login ID.`),
    granted.length ? dataTable({ caption: `Access matrix for ${role}`, rows: granted, columns: [
      { label: 'Resource', render: (x) => h('span', { class: 'mono' }, x.resource) },
      ...ACTION_LABELS.map(([action, label]) => ({ label, render: (x) => (x.actions.includes(action) ? badge('✓', 'green') : h('span', { class: 'muted' }, '—')) })),
    ] }) : null);
}

/** Full account profile: stored details plus the access the role grants. Read-only; all changes stay in Manage. */
async function profile(ctx, r) {
  const host = h('div', null, spinner());
  openDialog({ title: `Profile · ${r.DisplayName}`, wide: true, body: [host], actions: [{ label: 'Close', kind: 'btn-primary' }] });
  try {
    const a = await get(`/api/m/accounts/${r.AccountId}`);
    mount(host,
      row2([
        ['Account ID', h('span', { class: 'mono' }, `#${a.AccountId}`)],
        ['Login ID', h('span', null, h('span', { class: 'login-id' }, a.LoginId), ' ', copyButton(a.LoginId))],
        ['Full name', a.DisplayName],
        ['Role', badge(a.Role, roleKind[a.Role])],
        ['Status', a.IsActive ? badge('Active', 'green') : badge('Disabled', 'red')],
        ['Identifier kind', IDENTIFIER_KINDS[a.IdentifierKind] || a.IdentifierKind],
        ['Contact email', a.ContactEmail ? h('span', null, a.ContactEmail, h('span', { class: 'muted small' }, ' · unverified, never used for sign-in')) : null],
        ['Password', a.MustChangePassword ? badge('Must be changed at next sign-in', 'amber') : h('span', { class: 'muted' }, 'Set by the account holder')],
        ['Created', fmtDateTime(a.CreatedAt)],
      ]),
      h('h3', null, 'What this role can do'),
      accessMatrix(ctx, a.Role));
  } catch (e) { mount(host, errorBox(e)); }
}

export default {
  id: 'accounts', title: 'Accounts & roles', requires: ['accounts', 'view'],
  async render(ctx) {
    const role = selectEl('role', 'Role', ctx.enums.roles);
    const l = listView({ load: (q) => get('/api/m/accounts', q), filters: [role], searchPlaceholder: 'Search login ID or name', caption: 'Accounts',
      columns: [{ key: 'LoginId', label: 'Login ID', render: (r) => h('span', { class: 'mono' }, r.LoginId) }, { key: 'DisplayName', label: 'Name' }, { label: 'Role', render: (r) => badge(r.Role, roleKind[r.Role]) }, { label: 'Status', render: (r) => (r.IsActive ? badge('Active', 'green') : badge('Disabled', 'red')) }, { label: 'Created', render: (r) => fmtDateTime(r.CreatedAt) },
        { label: '', render: (r) => h('span', null,
          h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => profile(ctx, r) }, 'Profile'), ' ',
          r.AccountId === ctx.me.id
            ? h('span', { class: 'muted small' }, 'You')
            : h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: () => manage(ctx, r, () => l.reload()) }, 'Manage')) }],
      extras: [h('button', { class: 'btn btn-primary', type: 'button', onClick: () => create(ctx, () => l.reload()) }, 'New account')] });
    return h('div', { class: 'stack' }, h('div', { class: 'alert alert-info' }, 'Login IDs are system-generated (role prefix + name + number). They identify an account but are not verified mailboxes and never decide permissions: the role stored below does.'), l.el);
  },
};

function create(ctx, reload) {
  const f = formDialog({ title: 'New account', fields: [{ name: 'displayName', type: 'string', required: true, max: 80 }, { name: 'role', type: 'enum', required: true, values: ctx.enums.roles }, { name: 'phone', type: 'string', max: 20 }, { name: 'contactEmail', type: 'email', nullable: true }, { name: 'currentPassword', type: 'string', max: 128 }],
    labels: { displayName: 'Full name', role: 'Role', phone: 'Phone (customers only)', contactEmail: 'Contact email (optional, unverified)', currentPassword: 'Your password' },
    hints: { currentPassword: 'Required only when creating a superadmin.', contactEmail: 'Not used for sign-in or permissions.' }, submitLabel: 'Create account',
    onSubmit: async (v) => { const r = await post('/api/m/accounts', Object.fromEntries(Object.entries(v).filter(([, x]) => x !== ''))); toast('Account created'); reload(); setTimeout(() => showSecret('Account created', 'Share these sign-in details securely.', r.account.LoginId, r.temporaryPassword), 50); } });
  f.inputs.currentPassword.el.type = 'password';
}

function manage(ctx, r, reload) {
  const close = () => document.querySelectorAll('dialog.manage').forEach((d) => d.remove());
  const dlg = openDialog({ title: r.DisplayName, wide: false, body: [row2([['Login ID', h('span', { class: 'mono' }, r.LoginId)], ['Role', badge(r.Role, roleKind[r.Role])], ['Status', r.IsActive ? 'Active' : 'Disabled']]),
    h('div', { class: 'stack-sm' },
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { dlg.close(); profile(ctx, r); } }, 'View full profile'),
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { dlg.close(); rename(r, reload); } }, 'Edit name / contact email'),
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { dlg.close(); changeRole(ctx, r, reload); } }, 'Change role'),
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { dlg.close(); toggle(r, reload); } }, r.IsActive ? 'Disable account' : 'Enable account'),
      h('button', { class: 'btn btn-ghost', type: 'button', onClick: () => { dlg.close(); reset(r, reload); } }, 'Reset password'),
      h('button', { class: 'btn btn-danger', type: 'button', onClick: () => { dlg.close(); remove(r, reload); } }, 'Delete account'))] });
  dlg.el.classList.add('manage');
}
const rename = (r, reload) => formDialog({ title: 'Edit account', partial: true, fields: [{ name: 'displayName', type: 'string', max: 80 }, { name: 'contactEmail', type: 'email', nullable: true }], values: { displayName: r.DisplayName, contactEmail: r.ContactEmail }, labels: { contactEmail: 'Contact email (unverified)' }, hints: { displayName: 'The login ID does not change when the name does.' }, onSubmit: async (v) => { await patch(`/api/m/accounts/${r.AccountId}`, v); toast('Saved'); reload(); } });
function changeRole(ctx, r, reload) {
  const f = formDialog({ title: `Change role \u00B7 ${r.DisplayName}`, fields: [{ name: 'role', type: 'enum', required: true, values: ctx.enums.roles }, pwField], values: { role: r.Role }, labels: { ...pwLabel, role: 'New role' },
    hints: { role: 'The login ID stays the same. All of this person\u2019s sessions are signed out so the change takes effect immediately.' }, submitLabel: 'Change role', onSubmit: async (v) => { await post(`/api/m/accounts/${r.AccountId}/role`, v); toast('Role changed'); reload(); } });
  asPassword(f);
}
function toggle(r, reload) {
  if (r.IsActive) {
    const f = formDialog({ title: `Disable ${r.DisplayName}?`, fields: [{ ...pwField, required: r.Role === 'superadmin' }], labels: pwLabel, hints: { currentPassword: r.Role === 'superadmin' ? 'Required for superadmin accounts.' : 'Not needed for this account.' }, submitLabel: 'Disable', onSubmit: async (v) => { await post(`/api/m/accounts/${r.AccountId}/active`, { isActive: false, ...(v.currentPassword ? v : {}) }); toast('Account disabled'); reload(); } });
    asPassword(f);
  } else post(`/api/m/accounts/${r.AccountId}/active`, { isActive: true }).then(() => { toast('Account enabled'); reload(); }).catch(toastError);
}
async function reset(r, reload) {
  if (!(await confirmDialog({ title: `Reset password for ${r.DisplayName}?`, message: 'A one-time temporary password is generated and all their sessions are signed out.', confirmLabel: 'Reset password' }))) return;
  try { const x = await post(`/api/m/accounts/${r.AccountId}/reset-password`, {}); showSecret('Password reset', `New temporary password for ${r.DisplayName}.`, r.LoginId, x.temporaryPassword); reload(); } catch (e) { toastError(e); }
}
function remove(r, reload) {
  const f = formDialog({ title: `Delete ${r.DisplayName}?`, fields: [pwField], labels: pwLabel, hints: { currentPassword: 'This permanently deletes the account. Customer order history is kept.' }, submitLabel: 'Delete account', onSubmit: async (v) => { await del(`/api/m/accounts/${r.AccountId}`, v); toast('Account deleted'); reload(); } });
  asPassword(f);
}
