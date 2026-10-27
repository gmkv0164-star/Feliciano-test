// Time Machine (superadmin): every published version of the website, newest first. A version opens
// at #/history/<revisionId> with its details, a comparison with the live version, the draft or
// another version, and a read-only preview drawn by the same frame and renderer as the editor.
// "Restore to draft" copies that version into the draft (never touching published history) and
// opens the editor; the public site changes only when the draft is published.

import { h, mount, fmtDateTime } from '../../core/dom.js';
import { get, post, ApiError } from '../../core/api.js';
import { dataTable, pager, badge, openDialog, confirmDialog, toast, toastError, spinner, errorBox, empty } from '../../core/ui.js';
import { DEVICES, previewCanvas } from '../site/canvas.js';
import { renderDiff } from '../site/diffView.js';

const PAGE_SIZE = 25;
const RESTORE_MESSAGE = 'This replaces your current draft. Published history is kept.';
const KIND = { initial: ['Initial', 'gray'], publish: ['Published', 'blue'], restore: ['Restored', 'amber'] };
const API = '/api/m/site/revisions';

const who = (r) => (r.PublishedByAccountId === null || r.PublishedByAccountId === undefined ? 'System' : `Account #${r.PublishedByAccountId}`);
const kindText = (r, versions) => {
  const [label] = KIND[r.Kind] || [r.Kind];
  const from = r.Kind === 'restore' && r.SourceRevisionId ? versions.get(r.SourceRevisionId) : null;
  return from ? `${label} from v${from}` : label;
};
const kindBadge = (r, versions) => badge(kindText(r, versions), (KIND[r.Kind] || [])[1]);
const liveBadge = (r) => (r.isCurrent ? badge('Live', 'green') : null);

export default {
  id: 'history', title: 'Time Machine', requires: ['siteRevisions', 'view'],
  async render({ can }) {
    const id = location.hash.replace(/^#\/?/, '').split(/[/?]/)[1];
    if (id) return detailView(id, { canRestore: can('siteRevisions', 'update') && can('site', 'view') });
    return listView();
  },
};

/** RevisionId -> VersionNo for the given rows and the versions their restores came from. */
async function versionNumbers(rows) {
  const map = new Map(rows.map((r) => [r.RevisionId, r.VersionNo]));
  const missing = [...new Set(rows.map((r) => r.SourceRevisionId).filter((id) => id && !map.has(id)))];
  await Promise.all(missing.map(async (id) => {
    try { map.set(id, (await get(`${API}/${id}`)).meta.VersionNo); } catch { /* shown without "from vN" */ }
  }));
  return map;
}

// ---------- list ----------
async function listView() {
  const body = h('div');
  const root = h('div', { class: 'tm tm-list' },
    h('p', { class: 'muted tm-intro' }, 'Every version of the website that was published is kept here. Open one to see what it changed, preview it, or bring it back as the draft.'),
    body);
  let page = 1;
  async function load() {
    mount(body, spinner());
    try {
      const r = await get(`${API}?page=${page}&pageSize=${PAGE_SIZE}`);
      if (!r.rows.length) { mount(body, empty('Nothing has been published yet.')); return; }
      const versions = await versionNumbers(r.rows);
      const table = dataTable({
        caption: 'Published versions of the website',
        rows: r.rows,
        onRow: (row) => { location.hash = `#/history/${row.RevisionId}`; },
        columns: [
          { key: 'VersionNo', label: 'Version', render: (row) => h('span', { class: 'tm-version' }, `v${row.VersionNo}`, liveBadge(row) ? ' ' : null, liveBadge(row)) },
          { key: 'Kind', label: 'Kind', render: (row) => kindBadge(row, versions) },
          { key: 'PublishedAt', label: 'When', render: (row) => fmtDateTime(row.PublishedAt) },
          { key: 'PublishedByAccountId', label: 'Who', render: who },
          { key: 'Summary', label: 'Summary', render: (row) => h('span', { class: 'tm-summary' }, row.Summary || '—') },
        ],
      });
      table.querySelectorAll('tbody tr').forEach((tr, i) => {
        tr.setAttribute('data-version', String(r.rows[i].VersionNo));
        tr.setAttribute('aria-label', `Open version ${r.rows[i].VersionNo}`);
      });
      mount(body, table, pager({ page: r.page, pageSize: r.pageSize, total: r.total, onPage: (p) => { page = p; load(); } }));
    } catch (e) { mount(body, errorBox(e)); }
  }
  await load();
  return root;
}

// ---------- detail ----------
async function detailView(id, { canRestore }) {
  const [rev, list] = await Promise.all([get(`${API}/${encodeURIComponent(id)}`), get(`${API}?page=1&pageSize=100`)]);
  const { meta, document: doc } = rev;
  const versions = await versionNumbers([meta, ...list.rows]);
  const n = meta.VersionNo;

  // ---- metadata ----
  const row = (term, value) => [h('dt', null, term), h('dd', null, value)];
  const source = meta.SourceRevisionId ? versions.get(meta.SourceRevisionId) : null;
  const details = h('dl', { class: 'tm-meta' },
    row('Kind', kindBadge(meta, versions)),
    row('Published', fmtDateTime(meta.PublishedAt)),
    row('By', who(meta)),
    source ? row('Restored from', h('a', { href: `#/history/${meta.SourceRevisionId}` }, `Version ${source}`)) : null,
    row('Summary', meta.Summary || '—'));

  const restoreBtn = canRestore ? h('button', { type: 'button', class: 'btn btn-primary btn-sm', onClick: () => restoreFlow() }, 'Restore to draft') : null;
  const head = h('div', { class: 'tm-head' },
    h('a', { class: 'btn btn-ghost btn-sm', href: '#/history' }, '← All versions'),
    h('h2', null, `Version ${n}`), liveBadge(meta),
    h('span', { class: 'tm-head-end' }, restoreBtn));

  // ---- compare ----
  const targets = [['current', 'the live version', 'Live version'], ['draft', 'the current draft', 'Current draft'],
    ...list.rows.filter((r) => r.RevisionId !== meta.RevisionId).map((r) => [String(r.RevisionId), `version ${r.VersionNo}`, `Version ${r.VersionNo}${r.isCurrent ? ' (live)' : ''}`])];
  const initial = meta.isCurrent ? 'draft' : 'current';
  const picker = h('select', { id: 'tm-compare', onChange: () => compare() },
    targets.map(([value, , label]) => h('option', { value, selected: value === initial }, label)));
  const diffTitle = h('h3', { class: 'tm-diff-title' });
  const diffBox = h('div', { class: 'tm-diff-box', 'aria-live': 'polite' });
  let compareSeq = 0;
  async function compare() {
    const my = ++compareSeq;
    const [value, phrase] = targets.find(([v]) => v === picker.value) || targets[0];
    diffTitle.textContent = `What changes from version ${n} to ${phrase}`;
    mount(diffBox, spinner('Comparing…'));
    try {
      const diff = await get(`${API}/${meta.RevisionId}/compare?to=${encodeURIComponent(value)}`);
      if (my === compareSeq) mount(diffBox, renderDiff(diff));
    } catch (e) { if (my === compareSeq) mount(diffBox, errorBox(e)); }
  }
  const comparePanel = h('section', { class: 'tm-compare', 'aria-label': 'Compare' },
    h('div', { class: 'field' }, h('label', { for: 'tm-compare' }, 'Compare with'), picker),
    diffTitle, diffBox);

  // ---- read-only preview ----
  const pages = Array.isArray(doc.pages) ? doc.pages : [];
  let pageId = doc.settings?.homepageId || pages[0]?.id;
  let device = 'desktop';
  let frameReady = false;
  const view = previewCanvas({ title: `Preview of version ${n}`, device });
  const pagePick = h('select', { id: 'tm-page', onChange: () => { pageId = pagePick.value; sendRender(); } },
    pages.map((p) => h('option', { value: p.id, selected: p.id === pageId }, `${p.title}${p.status === 'published' ? '' : ` (${p.status})`}`)));
  const deviceBtns = DEVICES.map(([key, label]) => h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm se-device', 'data-device': key, 'aria-pressed': String(key === device), onClick: () => setDevice(key),
  }, label));
  function setDevice(key) {
    device = key;
    view.setDevice(key);
    for (const b of deviceBtns) b.setAttribute('aria-pressed', String(b.getAttribute('data-device') === key));
    sendRender();
  }
  function sendRender() {
    if (frameReady && view.frame.contentWindow) view.frame.contentWindow.postMessage({ type: 'render', document: doc, pageId, device }, location.origin);
  }
  // Only 'ready' and 'navigate' are acted on; 'select' (a click on editable text) means nothing here.
  function onMessage(event) {
    if (event.origin !== location.origin || event.source !== view.frame.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') { frameReady = true; sendRender(); }
    else if (msg.type === 'navigate' && typeof msg.pageId === 'string' && pages.some((p) => p.id === msg.pageId)) {
      pageId = msg.pageId;
      pagePick.value = pageId;
      sendRender();
    }
  }
  const preview = h('section', { class: 'site-editor tm-preview', 'aria-label': 'Preview' },
    h('div', { class: 'se-toolbar', role: 'toolbar', 'aria-label': 'Preview' },
      h('div', { class: 'se-tool-group' }, h('label', { for: 'tm-page', class: 'se-tool-label' }, 'Page'), pagePick),
      h('div', { class: 'se-tool-group', role: 'group', 'aria-label': 'Device' }, deviceBtns)),
    view.canvas);

  // The shell redraws the screen on every hash change, so this view lets go of the window then.
  function dispose() {
    view.dispose();
    window.removeEventListener('message', onMessage);
    window.removeEventListener('hashchange', dispose);
  }
  window.addEventListener('message', onMessage);
  window.addEventListener('hashchange', dispose);

  // ---- restore ----
  async function restoreFlow() {
    const ok = await confirmDialog({ title: `Restore version ${n} to the draft?`, message: RESTORE_MESSAGE, confirmLabel: 'Restore to draft' });
    if (ok) await restore();
  }
  async function restore() {
    try {
      const draft = await get('/api/m/site/draft');
      const r = await post(`${API}/${meta.RevisionId}/restore`, { baseVersion: draft.version, confirm: true });
      const names = Array.isArray(r.archivedNames) ? r.archivedNames : [];
      if (names.length) {
        // Publishing refuses archived media: name it and offer the library, where it can be un-archived.
        toast([
          `Version ${n} is now the draft. Archived media in it: ${names.map((x) => `"${x}"`).join(', ')}. Un-archive ${names.length === 1 ? 'it' : 'them'} or choose other media before you publish. `,
          h('a', { href: '#/media?archived=1', class: 'toast-link' }, 'Open the media library'),
        ], 'error');
      } else toast(`Version ${n} is now the draft`);
      location.hash = '#/website';
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT') conflictDialog();
      else toastError(e);
    }
  }
  function conflictDialog() {
    openDialog({
      title: 'The draft changed elsewhere',
      body: [
        h('p', null, 'Someone saved the draft (perhaps in the Website editor in another tab) while this version was being restored, so nothing was replaced.'),
        h('p', null, `Try again to replace that newer draft with version ${n}, or cancel to keep it.`),
      ],
      actions: [{ label: 'Cancel' }, { label: 'Try again', kind: 'btn-primary', onClick: () => restore() }],
    });
  }

  compare();
  return h('div', { class: 'tm tm-detail' }, head,
    h('div', { class: 'tm-body' }, h('div', { class: 'tm-side' }, details, comparePanel), preview));
}
