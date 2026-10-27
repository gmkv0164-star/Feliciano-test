// Website: the live visual editor (superadmin). Ties together the preview frame (/site/preview.html,
// driven only by postMessage), the document model (site/model.js), the settings panels
// (site/panel.js) and the draft / publish API (site/persist.js, shared with the other site screens).
// The draft lives only on the server: it is saved explicitly or 3 s after the last change, and
// nothing is ever overwritten silently.
//
// Panels read section and page indexes when they are built, so the open panel is rebuilt after
// every structural change (insert, move, duplicate, remove, hide, page operations, undo, redo,
// reload), but not after plain field edits, which would lose the focus.
//
// `#/website?page=<id>&select=<sectionId>|<path>` opens that page and selects that field (see parseTarget).

import { h, mount, clear } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { openDialog, confirmDialog, toast } from '../../core/ui.js';
import { SECTION_TYPES, SYSTEM_PAGES } from '../../site/content/index.js';
import { createEditor } from '../site/model.js';
import { sectionPanel, pagePanel, sitePanel } from '../site/panel.js';
import { pickMedia } from '../site/mediaPicker.js';
import { DEVICES, previewCanvas } from '../site/canvas.js';
import { createPersistence, persistControls, watchLeave, settled } from '../site/persist.js';

const RENDER_MS = 150;
const CATEGORIES = [['content', 'Content'], ['media', 'Pictures and video'], ['social', 'People and proof'], ['commerce', 'Menu and prices']];
const FIXED_TYPES = new Set(Object.values(SYSTEM_PAGES).map((p) => p.fixed).filter(Boolean));

const typeLabel = (s) => SECTION_TYPES[s.type]?.label || s.type;
function rowLabel(s) {
  const head = s.settings?.heading || s.settings?.headingLine1 || s.settings?.text || '';
  return typeof head === 'string' && head ? `${typeLabel(s)} — ${head}` : typeLabel(s);
}
const isTextTarget = (el) => el instanceof Element && (el.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]') !== null);

export default {
  id: 'website', title: 'Website', requires: ['site', 'view'],
  async render({ can }) {
    await settled(); // a save sent by the screen just left lands before the draft is read
    const first = await get('/api/m/site/draft');
    return buildEditor(first, { canEdit: can('site', 'update'), target: parseTarget(location.hash) });
  },
};

function buildEditor(first, { canEdit, target }) {
  let device = 'desktop';
  let pageId = null;
  let selected = null; // { sectionId, path } shown in the frame
  let panelMode = { kind: 'none' }; // section | page | site | none
  let renderTimer = null;
  let frameReady = false;
  let dragId = null;

  const editor = createEditor(first.document, { onChange: () => changed() });
  const persist = createPersistence(editor, {
    version: first.version, publishedRevisionId: first.publishedRevisionId, canEdit,
    onState: (state) => controls.setState(state),
    onLoaded: () => { if (!page()) pageId = homeId(); openPanel(panelMode); sendRender(); },
  });
  const controls = persistControls(persist);

  // ---------- elements ----------
  const root = h('div', { class: 'site-editor se-editor' });
  const pagePick = h('select', { id: 'se-page', class: 'se-page-pick', onChange: () => showPage(pagePick.value) });
  const undoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: 'Undo (Ctrl+Z)', onClick: () => undo() }, 'Undo');
  const redoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', title: 'Redo (Ctrl+Shift+Z)', onClick: () => redo() }, 'Redo');
  const deviceBtns = DEVICES.map(([key, label]) => h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm se-device', 'data-device': key, 'aria-pressed': String(key === device), onClick: () => setDevice(key),
  }, label));
  const previewBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'aria-pressed': 'false', onClick: () => togglePreview() }, 'Preview');

  const toolbar = h('div', { class: 'se-toolbar', role: 'toolbar', 'aria-label': 'Website editor' },
    h('div', { class: 'se-tool-group' }, h('label', { for: 'se-page', class: 'se-tool-label' }, 'Page'), pagePick),
    h('div', { class: 'se-tool-group', role: 'group', 'aria-label': 'Device' }, deviceBtns),
    h('div', { class: 'se-tool-group' }, undoBtn, redoBtn),
    h('div', { class: 'se-tool-group se-tool-end' }, controls.statusEl, controls.saveBtn, previewBtn, controls.publishBtn, controls.discardBtn));

  const structure = h('ol', { class: 'se-structure', 'aria-label': 'Sections of this page' });
  const left = h('aside', { class: 'se-left', 'aria-label': 'Page structure' },
    h('h2', { class: 'se-title' }, 'Page structure'),
    structure,
    h('div', { class: 'se-left-foot' },
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => openPanel({ kind: 'page' }) }, 'Page settings'),
      h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => openPanel({ kind: 'site' }) }, 'Site settings')));

  // The frame keeps the true device width and is scaled down to fit the canvas (site/canvas.js).
  const view = previewCanvas({ title: 'Website preview', device });
  const { frame, canvas } = view;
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
    persist.autosave();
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

  /** Opens what a `#/website?page=…&select=…` link names (from the Content screen). Unknown ids are ignored. */
  function openTarget({ pageId: pid, sectionId, path }) {
    const owner = sectionId ? editor.doc.pages.find((p) => p.sections.some((s) => s.id === sectionId)) : null;
    const pageAt = sectionId === '' && /^pages\.\d+(\.|$)/.test(path) ? editor.doc.pages[Number(path.split('.')[1])] : null;
    const show = owner || pageAt || editor.page(pid);
    if (show) showPage(show.id);
    if (owner) { if (path) selectFromFrame(sectionId, path); else selectRow(sectionId); }
    else if (pageAt) openPanel({ kind: 'page' }, path);
    else if (sectionId === '' && path) selectFromFrame('', path);
  }

  // ---------- panels ----------
  function openPanel(mode, focusPath) {
    panelMode = mode;
    let el;
    if (mode.kind === 'section' && page()?.sections.some((s) => s.id === mode.sectionId)) {
      el = sectionPanel(editor, pageId, mode.sectionId, { focusPath, pickMedia });
    } else if (mode.kind === 'page' && page()) {
      el = pagePanel(editor, pageId, { focusPath, pickMedia });
    } else if (mode.kind === 'site') {
      el = sitePanel(editor, { focusPath, pickMedia });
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
    view.setDevice(key);
    for (const b of deviceBtns) b.setAttribute('aria-pressed', String(b.getAttribute('data-device') === key));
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

  // ---------- window listeners (removed when the editor leaves the page) ----------
  function onKey(e) {
    if (!root.isConnected) return;
    if (!(e.ctrlKey || e.metaKey) || e.altKey || isTextTarget(e.target) || document.querySelector('dialog[open]')) return;
    const k = e.key.toLowerCase();
    if (k === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
    else if ((k === 'z' && e.shiftKey) || k === 'y') { e.preventDefault(); redo(); }
  }
  // Leaving for another console screen (or the same one again): persist sends pending edits once and
  // schedules nothing more; the beforeunload prompt is persist's too.
  watchLeave(root, persist, 'website', () => {
    clearTimeout(renderTimer);
    view.dispose();
    window.removeEventListener('message', onMessage);
    window.removeEventListener('keydown', onKey);
  });
  window.addEventListener('message', onMessage);
  window.addEventListener('keydown', onKey);

  // ---------- start ----------
  pageId = homeId();
  refreshPagePicker();
  renderStructure();
  refreshTools();
  openPanel({ kind: 'none' });
  if (!canEdit) controls.setState('saved');
  if (target) openTarget(target);
  return root;
}

/**
 * `#/website?page=<pageId>&select=<sectionId>|<path>`: the page to open and the field to select.
 * `path` is relative to the section's settings (or starts with `style.`), as the preview frame names
 * fields; with an empty sectionId it is a full document path (site settings, or `pages.N.…` page settings).
 */
export function parseTarget(hash) {
  const q = String(hash || '').split('?')[1];
  if (!q) return null;
  const params = new URLSearchParams(q);
  const pageId = params.get('page') || '';
  const select = params.get('select');
  let sectionId = null; let path = '';
  if (select !== null) {
    const bar = select.indexOf('|');
    sectionId = bar < 0 ? select : select.slice(0, bar);
    path = bar < 0 ? '' : select.slice(bar + 1);
  }
  if (!pageId && sectionId === null) return null;
  return { pageId, sectionId, path };
}
