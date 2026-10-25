// Website: the live visual editor (superadmin). Ties together the preview frame (/site/preview.html,
// driven only by postMessage), the document model (site/model.js), the settings panels
// (site/panel.js) and the draft / publish API. The draft lives only on the server: it is saved
// explicitly or 3 s after the last change, and nothing is ever overwritten silently.
//
// Panels read section and page indexes when they are built, so the open panel is rebuilt after
// every structural change (insert, move, duplicate, remove, hide, page operations, undo, redo,
// reload), but not after plain field edits, which would lose the focus.

import { h, mount, clear, fmtDateTime } from '../../core/dom.js';
import { get, put, post, ApiError, describeError } from '../../core/api.js';
import { openDialog, confirmDialog, toast, toastError } from '../../core/ui.js';
import { SECTION_TYPES, SYSTEM_PAGES, siteDiff, diffSummary } from '../../site/content/index.js';
import { createEditor } from '../site/model.js';
import { sectionPanel, pagePanel, sitePanel } from '../site/panel.js';

const AUTOSAVE_MS = 3000;
const RENDER_MS = 150;
const DEVICES = [['desktop', 'Desktop'], ['tablet', 'Tablet'], ['mobile', 'Mobile']];
const STATUS = { saved: 'Saved', dirty: 'Unsaved changes', saving: 'Saving…', conflict: 'Conflict' };
const CATEGORIES = [['content', 'Content'], ['media', 'Pictures and video'], ['social', 'People and proof'], ['commerce', 'Menu and prices']];
const FIXED_TYPES = new Set(Object.values(SYSTEM_PAGES).map((p) => p.fixed).filter(Boolean));

const typeLabel = (s) => SECTION_TYPES[s.type]?.label || s.type;
function rowLabel(s) {
  const head = s.settings?.heading || s.settings?.headingLine1 || s.settings?.text || '';
  return typeof head === 'string' && head ? `${typeLabel(s)} — ${head}` : typeLabel(s);
}
const isTextTarget = (el) => el instanceof Element && (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null);
const summaryList = (diff) => {
  const text = diffSummary(diff);
  return h('ul', { class: 'se-change-list' }, text.split('; ').map((t) => h('li', null, t)));
};

export default {
  id: 'website', title: 'Website', requires: ['site', 'view'],
  async render({ can }) {
    const first = await get('/api/m/site/draft');
    return buildEditor(first, { canEdit: can('site', 'update') });
  },
};

function buildEditor(first, { canEdit }) {
  let version = first.version;
  let publishedRevisionId = first.publishedRevisionId;
  let device = 'desktop';
  let pageId = null;
  let selected = null; // { sectionId, path } shown in the frame
  let panelMode = { kind: 'none' }; // section | page | site | none
  let conflict = false;
  let saving = null; // the running save, a Promise<boolean>
  let autoTimer = null;
  let renderTimer = null;
  let frameReady = false;
  let dragId = null;
  let publishing = false; // the publish dialog is open: autosave waits, so the reviewed version cannot move
  let forcePending = false; // "Keep my version" chosen: the next save sends the document even when it is not dirty
  let disposed = false; // the editor has left the page: nothing is scheduled any more

  const editor = createEditor(first.document, { onChange: () => changed() });

  // ---------- elements ----------
  const root = h('div', { class: 'site-editor se-editor' });
  const statusEl = h('span', { class: 'se-status', role: 'status', 'aria-live': 'polite', 'data-state': 'saved' }, STATUS.saved);
  const pagePick = h('select', { id: 'se-page', class: 'se-page-pick', onChange: () => showPage(pagePick.value) });
  const undoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: 'Undo (Ctrl+Z)', onClick: () => undo() }, 'Undo');
  const redoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: 'Redo (Ctrl+Shift+Z)', onClick: () => redo() }, 'Redo');
  const deviceBtns = DEVICES.map(([key, label]) => h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm se-device', 'data-device': key, 'aria-pressed': String(key === device), onClick: () => setDevice(key),
  }, label));
  const previewBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-pressed': 'false', onClick: () => togglePreview() }, 'Preview');
  const saveBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: !canEdit, onClick: () => saveNow() }, 'Save draft');
  const publishBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: !canEdit, onClick: () => publishFlow() }, 'Publish');
  const discardBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm se-danger', disabled: !canEdit, onClick: () => discardFlow() }, 'Discard');

  const toolbar = h('div', { class: 'se-toolbar', role: 'toolbar', 'aria-label': 'Website editor' },
    h('div', { class: 'se-tool-group' }, h('label', { for: 'se-page', class: 'se-tool-label' }, 'Page'), pagePick),
    h('div', { class: 'se-tool-group', role: 'group', 'aria-label': 'Device' }, deviceBtns),
    h('div', { class: 'se-tool-group' }, undoBtn, redoBtn),
    h('div', { class: 'se-tool-group se-tool-end' }, statusEl, saveBtn, previewBtn, publishBtn, discardBtn));

  const structure = h('ol', { class: 'se-structure', 'aria-label': 'Sections of this page' });
  const left = h('aside', { class: 'se-left', 'aria-label': 'Page structure' },
    h('h2', { class: 'se-title' }, 'Page structure'),
    structure,
    h('div', { class: 'se-left-foot' },
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => openPanel({ kind: 'page' }) }, 'Page settings'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => openPanel({ kind: 'site' }) }, 'Site settings')));

  // The frame keeps the true device width (a class) and is scaled down to fit the canvas: a CSS
  // transform driven by custom properties set through CSSOM, never a style attribute.
  const frame = h('iframe', { class: 'se-frame device-desktop', src: '/site/preview.html', title: 'Website preview' });
  const stage = h('div', { class: 'se-stage' }, frame);
  const canvas = h('div', { class: 'se-canvas' }, stage);
  const right = h('aside', { class: 'se-right', 'aria-label': 'Settings' });
  const body = h('div', { class: 'se-body' }, left, canvas, right);
  mount(root, toolbar, body);

  // ---------- helpers ----------
  const homeId = () => editor.doc.settings?.homepageId || editor.doc.pages[0]?.id;
  const page = () => editor.page(pageId);
  /** Run a model operation; its user-readable error becomes a toast instead of a thrown error. */
  function run(fn) {
    try { return fn(); } catch (e) { toast(e?.message || 'That change could not be made.', 'error'); return undefined; }
  }

  function setStatus(state) {
    statusEl.textContent = STATUS[state];
    statusEl.setAttribute('data-state', state);
  }
  const unsaved = () => editor.dirty || forcePending;
  const currentStatus = () => (conflict ? 'conflict' : saving ? 'saving' : unsaved() ? 'dirty' : 'saved');

  /** Autosave 3 s after the last change, unless a conflict, the publish dialog or leaving the page holds it. */
  function scheduleAutosave() {
    clearTimeout(autoTimer);
    if (disposed || publishing || conflict || !canEdit || !unsaved()) return;
    autoTimer = setTimeout(() => { save(); }, AUTOSAVE_MS);
  }

  function fit() {
    if (!canvas.isConnected) return;
    const cs = getComputedStyle(canvas);
    const w = canvas.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
    const ht = canvas.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
    const fw = frame.offsetWidth;
    if (!(w > 0 && ht > 0 && fw > 0)) return;
    const scale = Math.min(1, w / fw);
    canvas.style.setProperty('--se-scale', String(scale));
    canvas.style.setProperty('--se-frame-h', `${Math.floor(ht / scale)}px`);
    canvas.style.setProperty('--se-stage-w', `${Math.floor(fw * scale)}px`);
    canvas.style.setProperty('--se-stage-h', `${Math.floor(ht)}px`);
  }
  const resize = typeof ResizeObserver === 'function' ? new ResizeObserver(() => fit()) : null;
  if (resize) resize.observe(canvas);

  function refreshTools() {
    undoBtn.disabled = !editor.canUndo;
    redoBtn.disabled = !editor.canRedo;
  }

  function refreshPagePicker() {
    if (document.activeElement === pagePick) return;
    mount(pagePick, editor.doc.pages.map((p) => h('option', { value: p.id, selected: p.id === pageId },
      `${p.title}${p.status === 'published' ? '' : ` (${p.status})`}`)));
    pagePick.value = pageId;
  }

  // ---------- change handling ----------
  function changed() {
    if (!page()) pageId = homeId();
    if (selected && selected.sectionId !== '' && !page()?.sections.some((s) => s.id === selected.sectionId)) selected = null;
    scheduleRender();
    renderStructure();
    refreshTools();
    refreshPagePicker();
    setStatus(currentStatus());
    scheduleAutosave();
  }

  /** A structural change: the open panel is rebuilt so its indexes are current. */
  function structural(fn, { site = false } = {}) {
    const out = run(fn);
    if (panelMode.kind === 'section' || panelMode.kind === 'page' || (site && panelMode.kind === 'site')) openPanel(panelMode);
    return out;
  }

  // ---------- preview frame ----------
  function sendRender() {
    clearTimeout(renderTimer);
    if (!frameReady || !frame.contentWindow) return;
    frame.contentWindow.postMessage({ type: 'render', document: editor.doc, pageId, device, selected: selected || undefined }, location.origin);
  }
  function scheduleRender() {
    clearTimeout(renderTimer);
    renderTimer = setTimeout(sendRender, RENDER_MS);
  }
  function highlight(sectionId, path = '') {
    if (frameReady && frame.contentWindow) frame.contentWindow.postMessage({ type: 'highlight', sectionId, path }, location.origin);
  }

  function onMessage(event) {
    if (!root.isConnected) { window.removeEventListener('message', onMessage); return; }
    if (event.origin !== location.origin || event.source !== frame.contentWindow) return;
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') { frameReady = true; sendRender(); }
    else if (msg.type === 'select' && typeof msg.sectionId === 'string' && typeof msg.path === 'string') selectFromFrame(msg.sectionId, msg.path);
    else if (msg.type === 'navigate' && typeof msg.pageId === 'string' && editor.page(msg.pageId)) showPage(msg.pageId);
  }

  function selectFromFrame(sectionId, path) {
    const p = page();
    const pi = editor.doc.pages.indexOf(p);
    const si = p ? p.sections.findIndex((s) => s.id === sectionId) : -1;
    if (si >= 0) {
      selected = { sectionId, path };
      const base = `pages.${pi}.sections.${si}`;
      // The frame names settings fields relative to settings; a style path keeps its own root.
      const focusPath = path.startsWith('style.') ? `${base}.${path}` : path ? `${base}.settings.${path}` : undefined;
      openPanel({ kind: 'section', sectionId }, focusPath);
      renderStructure();
      highlight(sectionId, path);
    } else if (sectionId === '' && path) {
      // Header, footer and announcement: a full document path, edited in Site settings.
      selected = { sectionId: '', path };
      openPanel({ kind: 'site' }, path);
      renderStructure();
      highlight('', path);
    }
  }

  // ---------- panels ----------
  function openPanel(mode, focusPath) {
    panelMode = mode;
    let el;
    if (mode.kind === 'section' && page()?.sections.some((s) => s.id === mode.sectionId)) {
      el = sectionPanel(editor, pageId, mode.sectionId, { focusPath });
    } else if (mode.kind === 'page' && page()) {
      el = pagePanel(editor, pageId, { focusPath });
    } else if (mode.kind === 'site') {
      el = sitePanel(editor, { focusPath });
    } else {
      panelMode = { kind: 'none' };
      el = h('div', { class: 'se-panel se-empty' },
        h('h2', { class: 'se-title' }, 'Settings'),
        h('p', { class: 'se-note' }, 'Click something in the preview, or choose a section on the left, to change it here.'));
    }
    mount(right, el);
  }

  function showPage(id) {
    if (!editor.page(id)) return;
    pageId = id;
    selected = null;
    refreshPagePicker();
    renderStructure();
    openPanel(panelMode.kind === 'page' || panelMode.kind === 'site' ? panelMode : { kind: 'none' });
    sendRender();
  }

  function setDevice(key) {
    device = key;
    frame.classList.remove('device-desktop', 'device-tablet', 'device-mobile');
    frame.classList.add(`device-${key}`);
    for (const b of deviceBtns) b.setAttribute('aria-pressed', String(b.getAttribute('data-device') === key));
    fit();
    sendRender();
  }

  function togglePreview() {
    const on = root.classList.toggle('se-previewing');
    previewBtn.setAttribute('aria-pressed', String(on));
    previewBtn.textContent = on ? 'Back to editing' : 'Preview';
  }

  function undo() { if (editor.canUndo) { editor.undo(); openPanel(panelMode); } }
  function redo() { if (editor.canRedo) { editor.redo(); openPanel(panelMode); } }

  // ---------- structure list ----------
  function renderStructure() {
    const p = page();
    const keep = document.activeElement instanceof Element && structure.contains(document.activeElement) ? document.activeElement.getAttribute('data-key') : null;
    clear(structure);
    if (!p) return;
    const n = p.sections.length;
    p.sections.forEach((s, i) => {
      structure.append(insertButton(i));
      structure.append(sectionRow(s, i, n));
    });
    structure.append(insertButton(n));
    if (keep) {
      const again = structure.querySelector(`[data-key="${keep}"]`);
      if (again && !again.disabled) again.focus();
    }
  }

  function insertButton(index) {
    return h('li', { class: 'se-insert-row' }, h('button', {
      type: 'button', class: 'se-insert', 'data-index': String(index), 'data-key': `insert-${index}`, disabled: !canEdit,
      'aria-label': `Add a section at position ${index + 1}`, onClick: () => openLibrary(index),
    }, '+ Add section'));
  }

  function sectionRow(s, i, n) {
    const fixed = FIXED_TYPES.has(s.type);
    const label = rowLabel(s);
    const name = typeLabel(s);
    const tool = (text, aria, key, onClick, disabled = false) => h('button', {
      type: 'button', class: 'btn btn-ghost btn-xs se-row-tool', 'aria-label': aria, title: aria, 'data-key': `${key}-${s.id}`, disabled: disabled || !canEdit, onClick,
    }, text);
    const row = h('li', {
      class: `se-row${s.hidden ? ' se-row-hidden' : ''}${selected?.sectionId === s.id ? ' se-row-selected' : ''}`,
      'data-section-id': s.id, 'data-type': s.type, 'data-hidden': String(!!s.hidden), draggable: canEdit ? 'true' : 'false',
    },
    h('span', { class: 'se-handle', 'aria-hidden': 'true', title: 'Drag to move' }, '⡇'),
    h('button', { type: 'button', class: 'se-row-label', 'data-key': `label-${s.id}`, onClick: () => selectRow(s.id) },
      label, s.hidden ? h('span', { class: 'se-row-badge' }, ' (hidden)') : null),
    h('span', { class: 'se-row-tools' },
      tool('↑', `Move ${name} up`, 'up', () => structural(() => editor.moveSection(pageId, s.id, i - 1)), i === 0),
      tool('↓', `Move ${name} down`, 'down', () => structural(() => editor.moveSection(pageId, s.id, i + 1)), i === n - 1),
      tool('Duplicate', `Duplicate ${name}`, 'dup', () => structural(() => editor.duplicateSection(pageId, s.id)), fixed),
      tool(s.hidden ? 'Show' : 'Hide', `${s.hidden ? 'Show' : 'Hide'} ${name}`, 'hide', () => structural(() => editor.toggleHidden(pageId, s.id)), fixed),
      tool('Delete', `Delete ${name}`, 'del', () => removeRow(s), fixed)));

    row.addEventListener('dragstart', (e) => {
      dragId = s.id;
      row.classList.add('se-dragging');
      if (e.dataTransfer) { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', s.id); }
    });
    row.addEventListener('dragend', () => { dragId = null; clearDropMarks(); });
    row.addEventListener('dragover', (e) => {
      if (!dragId) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
      const after = dropAfter(row, e);
      clearDropMarks();
      row.classList.add(after ? 'se-drop-after' : 'se-drop-before');
    });
    row.addEventListener('dragleave', () => row.classList.remove('se-drop-after', 'se-drop-before'));
    row.addEventListener('drop', (e) => {
      if (!dragId) return;
      e.preventDefault();
      const from = page().sections.findIndex((x) => x.id === dragId);
      let to = i + (dropAfter(row, e) ? 1 : 0);
      if (from >= 0 && from < to) to -= 1;
      const id = dragId;
      dragId = null;
      clearDropMarks();
      if (from >= 0 && from !== to) structural(() => editor.moveSection(pageId, id, to));
    });
    return row;
  }
  const dropAfter = (row, e) => { const r = row.getBoundingClientRect(); return e.clientY > r.top + r.height / 2; };
  const clearDropMarks = () => {
    for (const el of structure.querySelectorAll('.se-drop-after, .se-drop-before, .se-dragging')) el.classList.remove('se-drop-after', 'se-drop-before', 'se-dragging');
  };

  function selectRow(sectionId) {
    selected = { sectionId, path: '' };
    openPanel({ kind: 'section', sectionId });
    renderStructure();
    highlight(sectionId, '');
  }

  async function removeRow(s) {
    const ok = await confirmDialog({ title: 'Delete this section?', message: `"${rowLabel(s)}" will be removed from the page. You can undo this until you leave the editor.`, confirmLabel: 'Delete', danger: true });
    if (ok) structural(() => editor.removeSection(pageId, s.id));
  }

  function openLibrary(index) {
    let dlg = null;
    const choose = (type) => {
      const id = run(() => editor.insertSection(pageId, index, type));
      dlg.close();
      if (id) { selectRow(id); }
    };
    const groups = CATEGORIES.map(([cat, title]) => {
      const types = Object.values(SECTION_TYPES).filter((d) => d.category === cat && d.system !== 'fixed' && !FIXED_TYPES.has(d.type));
      if (!types.length) return null;
      return h('section', { class: 'se-lib-group' }, h('h3', null, title),
        h('div', { class: 'se-lib-grid' }, types.map((d) => h('button', { type: 'button', class: 'se-lib-item', onClick: () => choose(d.type) }, d.label))));
    });
    dlg = openDialog({ title: 'Add a section', wide: true, body: h('div', { class: 'site-editor se-library' }, groups), actions: [{ label: 'Cancel' }] });
  }

  // ---------- saving ----------
  /**
   * PUT the document. Only one save runs at a time. `force` (or a pending "Keep my version") sends the
   * document even when nothing changed locally, so the server copy is replaced as the person chose.
   */
  function save({ force = false } = {}) {
    clearTimeout(autoTimer);
    if (!canEdit || conflict) return Promise.resolve(false);
    if (saving) return saving.then(() => (unsaved() || force ? save({ force }) : true));
    const push = force || forcePending;
    if (!editor.dirty && !push) { setStatus(currentStatus()); return Promise.resolve(true); }
    const snapshot = JSON.stringify(editor.doc);
    saving = (async () => {
      setStatus('saving');
      try {
        const r = await put('/api/m/site/draft', { document: JSON.parse(snapshot), baseVersion: version });
        version = r.version;
        forcePending = false;
        // Edits made while the request ran stay unsaved; the next autosave sends them.
        if (JSON.stringify(editor.doc) === snapshot) editor.markSaved();
        return true;
      } catch (e) {
        if (e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT') { conflict = true; conflictDialog(e.details, 'save'); }
        else toastError(e);
        return false;
      } finally {
        saving = null;
        setStatus(currentStatus());
        scheduleAutosave();
      }
    })();
    return saving;
  }
  async function saveNow() {
    conflict = false; // an explicit save tries again, and shows the conflict again if it still stands
    const ok = await save();
    if (ok && !unsaved()) toast('Draft saved');
  }

  async function loadDraft() {
    const d = await get('/api/m/site/draft');
    version = d.version;
    publishedRevisionId = d.publishedRevisionId;
    conflict = false;
    forcePending = false;
    clearTimeout(autoTimer);
    editor.replaceDocument(d.document);
    if (!page()) pageId = homeId();
    openPanel(panelMode);
    setStatus(currentStatus());
    sendRender();
  }

  /** `source` is what the server refused: a 'save' or a 'discard'. */
  function conflictDialog(details = {}, source = 'save') {
    setStatus('conflict');
    const when = details?.updatedAt ? ` on ${fmtDateTime(details.updatedAt)}` : '';
    const newer = `Someone saved a newer draft${when} (version ${details?.version ?? '?'}), perhaps in another tab.`;
    const intro = source === 'discard' ? `Nothing was discarded. ${newer}` : `${newer} Your changes here were not saved.`;
    const advice = source === 'discard'
      ? 'Load the newer draft to look at it before you discard anything, or keep the version shown in this tab and save it over the newer one after you have seen what differs.'
      : 'Load the newer draft to continue from it, or keep your version and save it over the newer one after you have seen what differs.';
    openDialog({
      title: 'The draft was changed elsewhere',
      body: [h('p', null, intro), h('p', null, advice)],
      actions: [
        { label: 'Load the newer draft', onClick: async () => {
          const ok = await confirmDialog({ title: 'Load the newer draft?', message: 'What this tab shows now, and any unsaved changes in it, will be replaced.', confirmLabel: 'Load it', danger: true });
          if (!ok) return false;
          await loadDraft();
          toast('The newer draft is loaded');
          return true;
        } },
        { label: 'Keep my version', kind: 'btn-primary', onClick: async () => {
          const server = await get('/api/m/site/draft');
          const diff = siteDiff(server.document, editor.doc);
          const ok = await confirmDialog({
            title: 'Keep my version?',
            message: diff.isEmpty ? 'Your version matches the newer draft. Saving it records it as the latest draft.' : 'Saving your version replaces the newer draft. These are the differences it overwrites:',
            confirmLabel: 'Save my version', danger: !diff.isEmpty,
            extra: diff.isEmpty ? null : h('div', { class: 'site-editor' }, summaryList(diff)),
          });
          if (!ok) return false;
          version = server.version;
          publishedRevisionId = server.publishedRevisionId;
          conflict = false;
          forcePending = true; // shows "Unsaved changes" until the PUT succeeds
          await save({ force: true });
          return true;
        } },
      ],
    });
  }

  // ---------- publish and discard ----------
  /** Save what is pending. False when something stays unsaved (a conflict, an error, or edits during the save). */
  async function flush() {
    clearTimeout(autoTimer);
    if (saving) await saving;
    if (conflict) { toast('Resolve the draft conflict first.', 'error'); return false; }
    if (unsaved() && !(await save())) return false;
    if (unsaved()) { toast('Some changes are still being saved. Try publishing again in a moment.', 'error'); return false; }
    return true;
  }

  async function publishFlow() {
    if (publishing) return;
    publishing = true; // holds autosave from here until the dialog closes
    let opened = false;
    try {
      if (!(await flush())) return;
      let changes; let check;
      try { [changes, check] = await Promise.all([get('/api/m/site/changes'), get('/api/m/site/validate')]); } catch (e) { toastError(e); return; }
      if (unsaved()) { toast('The draft changed while the summary loaded. Open Publish again to review it.', 'error'); return; }
      // Exactly the draft the summary describes: if it moves, the server answers DRAFT_CHANGED.
      const reviewedVersion = version;
      const expectedRevisionId = publishedRevisionId;
      opened = true;
      publishDialog({ changes, check, reviewedVersion, expectedRevisionId });
    } finally {
      if (!opened) { publishing = false; scheduleAutosave(); }
    }
  }

  function publishDialog({ changes, check, reviewedVersion, expectedRevisionId }) {
    const errors = Object.entries(check.errors || {});
    const warnings = Array.isArray(check.warnings) ? check.warnings : [];
    const anywayId = 'se-publish-anyway';
    const anyway = warnings.length ? h('input', { type: 'checkbox', id: anywayId }) : null;
    const note = h('input', { type: 'text', id: 'se-publish-note', maxlength: 500 });
    const problem = h('div', { class: 'se-publish-problem', role: 'alert' });
    const bodyEl = h('div', { class: 'site-editor se-publish' },
      h('div', { class: 'se-publish-summary' },
        h('h3', null, 'What changes'),
        changes.isEmpty ? h('p', null, 'Nothing has changed since the last publish.') : summaryList(changes)),
      errors.length ? h('div', { class: 'alert alert-error' },
        h('strong', null, 'Fix these before publishing:'),
        h('ul', null, errors.map(([path, msg]) => h('li', null, `${path === '_' ? '' : `${path}: `}${msg}`)))) : null,
      warnings.length ? h('div', { class: 'alert alert-warn' },
        h('strong', null, 'Worth checking:'),
        h('ul', null, warnings.map((w) => h('li', null, w.message))),
        h('div', { class: 'field field-check' }, anyway, h('label', { for: anywayId }, 'Publish anyway'))) : null,
      h('div', { class: 'field' }, h('label', { for: 'se-publish-note' }, 'Note (optional)'), note),
      problem);

    const dlg = openDialog({
      title: 'Publish the website',
      body: bodyEl,
      onClose: () => { publishing = false; scheduleAutosave(); },
      actions: [
        { label: 'Cancel' },
        { label: 'Publish now', kind: 'btn-primary', onClick: async () => {
          clear(problem);
          if (errors.length) { problem.append(h('p', null, 'The draft has errors. Fix them, then publish.')); return false; }
          if (anyway && !anyway.checked) { problem.append(h('p', null, 'Tick "Publish anyway" to publish despite the warnings.')); return false; }
          try {
            const r = await post('/api/m/site/publish', { draftVersion: reviewedVersion, expectedRevisionId, confirm: true, note: note.value.trim() || undefined });
            // Publishing rebases the draft in the same transaction: its version moves on by exactly one
            // and it now rests on the new revision. Both follow from the 200, so no second request
            // (which could fail and leave a stale version behind) is needed.
            if (version === reviewedVersion) version = reviewedVersion + 1;
            publishedRevisionId = r.revisionId;
            toast(`Published version ${r.versionNo}`);
            return true;
          } catch (e) {
            explainPublishError(e, problem, dlg);
            return false;
          }
        } },
      ],
    });
    if (errors.length) dlg.el.querySelector('.dlg-foot .btn-primary')?.setAttribute('aria-disabled', 'true');
  }

  function explainPublishError(e, problem, dlg) {
    const reload = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: async () => {
      const ok = !unsaved() || await confirmDialog({ title: 'Reload the draft?', message: 'Unsaved changes in this tab will be lost.', confirmLabel: 'Reload', danger: true });
      if (!ok) return;
      try { await loadDraft(); dlg.close(); } catch (x) { toastError(x); }
    } }, 'Reload the draft');
    let text;
    if (e instanceof ApiError && e.code === 'DRAFT_CHANGED') text = 'The draft changed after this dialog opened (perhaps in another tab). Reload it and review the changes before publishing.';
    else if (e instanceof ApiError && e.code === 'PUBLISH_CONFLICT') text = 'Someone published a newer version since you started editing. Reload the draft to see the current state.';
    else if (e instanceof ApiError && e.status === 400) text = `The draft cannot be published: ${describeError(e)}`;
    else text = describeError(e);
    mount(problem, h('div', { class: 'alert alert-error' }, h('p', null, text), e instanceof ApiError && e.status === 409 ? reload : null));
  }

  async function discardFlow() {
    clearTimeout(autoTimer);
    if (saving) await saving;
    const ok = await confirmDialog({
      title: 'Discard the draft?', message: 'Every change since the last publish is thrown away and the draft goes back to the live website. This cannot be undone.',
      confirmLabel: 'Discard changes', danger: true,
    });
    if (!ok) { scheduleAutosave(); return; }
    try {
      clearTimeout(autoTimer);
      await post('/api/m/site/draft/discard', { baseVersion: version, confirm: true });
      await loadDraft();
      toast('The draft now matches the live website');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT') { conflict = true; conflictDialog(e.details, 'discard'); } else { toastError(e); scheduleAutosave(); }
    }
  }

  // ---------- window listeners (removed when the editor leaves the page) ----------
  function onKey(e) {
    if (!root.isConnected) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || isTextTarget(e.target) || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
  }
  function onBeforeUnload(e) {
    if (!root.isConnected) return;
    if (unsaved() || saving) { e.preventDefault(); e.returnValue = ''; }
  }
  function onHash() {
    if (location.hash.replace(/^#\/?/, '').split(/[/?]/)[0] === 'website') return;
    // Leaving for another console screen: send pending edits once, then let go of the window.
    // `disposed` stops that save (and anything else) from scheduling more work.
    disposed = true;
    clearTimeout(autoTimer);
    clearTimeout(renderTimer);
    if (unsaved() && !conflict && canEdit) save();
    if (resize) resize.disconnect();
    window.removeEventListener('message', onMessage);
    window.removeEventListener('keydown', onKey);
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('hashchange', onHash);
  }
  window.addEventListener('message', onMessage);
  window.addEventListener('keydown', onKey);
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('hashchange', onHash);

  // ---------- start ----------
  pageId = homeId();
  refreshPagePicker();
  renderStructure();
  refreshTools();
  openPanel({ kind: 'none' });
  if (!canEdit) setStatus('saved');
  return root;
}
