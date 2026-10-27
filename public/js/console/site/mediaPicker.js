// The editor's media chooser, and the pieces it shares with the Media library screen.
//
// pickMedia({ accept: 'image' | 'video' }) -> Promise<Media | null>
//   A dialog with two tabs: "Media library" (search, a grid of the library's non-archived items of
//   that type, and an Upload button) and, for images, "Site photos" (the bundled files under
//   /assets, so the original defaults stay pickable). Choosing a library item resolves to
//   { mediaId, alt } (alt from the item's alt text, when it has one); a site photo resolves to
//   { asset }; closing the dialog resolves to null.
//
// DOM is built with h() only: no innerHTML, no inline styles.

import { h, mount, clear, append, debounce } from '../../core/dom.js';
import { get, upload, describeError, ApiError } from '../../core/api.js';
import { openDialog, spinner, empty, errorBox, badge, pager, toast } from '../../core/ui.js';

export const MEDIA_API = '/api/m/media';
/** What the server accepts (the file input offers only these). */
export const ACCEPT = Object.freeze({ image: 'image/png,image/jpeg,image/webp,image/gif', video: 'video/mp4' });
export const ACCEPT_ALL = `${ACCEPT.image},${ACCEPT.video}`;
export const ASSET_FILES = Object.freeze(['logo.jpg', 'dish-inasal.jpg', 'dish-spicypork.jpg', 'dish-lengua.jpg', 'dish-teriyaki.jpg']);

const TYPE_LABEL = { 'image/png': 'PNG', 'image/jpeg': 'JPEG', 'image/webp': 'WebP', 'image/gif': 'GIF', 'video/mp4': 'MP4 video' };
const PICKER_PAGE_SIZE = 24;

export const familyOf = (mime) => (mime === 'video/mp4' ? 'video' : 'image');
export const typeLabel = (mime) => TYPE_LABEL[mime] || mime;

/** 1,536 -> "1.5 KB"; 2,621,440 -> "2.5 MB". */
export function formatBytes(n) {
  const b = Number(n) || 0;
  if (b < 1024 * 1024) { const kb = b / 1024; return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`; }
  const mb = b / (1024 * 1024);
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

export const dimensions = (row) => (row.Width && row.Height ? `${row.Width} × ${row.Height}` : null);

/** The thumbnail: the image itself (with its alt text), or a labelled video tile for MP4. */
export function mediaThumb(row) {
  if (familyOf(row.Mime) === 'video') {
    return h('div', { class: 'media-thumb media-thumb-video' },
      h('span', { class: 'media-play', 'aria-hidden': 'true' }, '▶'),
      h('span', null, 'MP4 video'));
  }
  return h('div', { class: 'media-thumb' }, h('img', { src: `/media/${row.MediaId}`, alt: row.AltText || '', loading: 'lazy', decoding: 'async' }));
}

/** Where an item is used, as badges: In draft / Live / In N old versions / Archived. */
/**
 * The warning shown before a file is replaced: where the item is used, and that the change is
 * immediate (same id, so every page shows the new file at once) and cannot be undone here.
 */
export function replaceWarning(usage) {
  const u = usage || {};
  const earlier = Math.max(0, (u.revisions || 0) - (u.live ? 1 : 0));
  const places = [];
  if (u.live) places.push('on the live site');
  if (u.draft) places.push('in your draft');
  if (earlier) places.push(`in ${earlier} earlier version${earlier === 1 ? '' : 's'}`);
  if (!places.length) return 'This item is not used anywhere yet. The current file is replaced by the new one, and this cannot be undone.';
  const where = places.length === 1 ? places[0] : `${places.slice(0, -1).join(', ')} and ${places.at(-1)}`;
  return `This item is used ${where} — replacing the file changes ${places.length === 1 && !earlier ? 'it' : 'them'} immediately and cannot be undone.`;
}

export function usageBadges(row) {
  const u = row.usage || {};
  const out = [];
  if (u.draft) out.push(badge('In draft', 'amber'));
  if (u.live) out.push(badge('Live', 'green'));
  const old = Math.max(0, (u.revisions || 0) - (u.live ? 1 : 0));
  if (old) out.push(badge(`In ${old} old version${old === 1 ? '' : 's'}`, 'blue'));
  if (row.ArchivedAt) out.push(badge('Archived', 'gray'));
  return out;
}

/** The server's reason for refusing a file, without the field-name prefix. */
export function uploadMessage(e) {
  if (e instanceof ApiError && e.details && typeof e.details.file === 'string') return e.details.file;
  return describeError(e);
}

/**
 * Uploads files one at a time. Returns { uploaded: rows, failed: [{ name, message }] }.
 * `onProgress(i, total)` is called before each file.
 */
export async function uploadFiles(files, { folder, onProgress } = {}) {
  const uploaded = []; const failed = [];
  const list = [...files];
  for (let i = 0; i < list.length; i++) {
    const file = list[i];
    if (onProgress) onProgress(i + 1, list.length);
    try { uploaded.push(await upload(MEDIA_API, file, { name: file.name, folder: folder || undefined })); }
    catch (e) { failed.push({ name: file.name, message: uploadMessage(e) }); }
  }
  return { uploaded, failed };
}

/** The list of per-file refusals under an upload button (empty when there are none). */
export function showUploadErrors(host, failed) {
  clear(host);
  if (!failed.length) return;
  append(host, [
    h('p', null, failed.length === 1 ? 'This file was not uploaded:' : 'These files were not uploaded:'),
    h('ul', null, failed.map((f) => h('li', null, h('strong', null, f.name), ` — ${f.message}`))),
  ]);
}

/** A hidden file input plus the button that opens it; `onFiles(FileList)` runs after a choice. */
export function fileButton({ label, accept, multiple = false, className = 'btn btn-ghost btn-sm', disabled = false, onFiles }) {
  const input = h('input', { type: 'file', accept, multiple, hidden: true, tabindex: -1, 'aria-hidden': 'true' });
  input.addEventListener('change', () => {
    const files = [...input.files];
    input.value = '';
    if (files.length) onFiles(files);
  });
  const button = h('button', { type: 'button', class: className, disabled, onClick: () => input.click() }, label);
  return { button, input, el: h('span', { class: 'media-file-btn' }, button, input) };
}

/** The bundled site photos as a grid of choices. */
export function assetGrid(onChoose) {
  return h('ul', { class: 'se-asset-grid', 'aria-label': 'Site photos' }, ASSET_FILES.map((file) => h('li', null,
    h('button', { type: 'button', class: 'se-asset', onClick: () => onChoose({ asset: `/assets/${file}` }) },
      h('img', { src: `/assets/${file}`, alt: '', loading: 'lazy' }),
      h('span', null, file)))));
}

/** The original chooser: bundled files under /assets only. */
export function pickAssetMedia() {
  return new Promise((resolve) => {
    let picked = null;
    let dialog = null;
    dialog = openDialog({
      title: 'Choose an image',
      wide: true,
      body: h('div', { class: 'site-editor' }, assetGrid((v) => { picked = v; dialog.close(picked); })),
      actions: [{ label: 'Cancel' }],
      onClose: () => resolve(picked),
    });
  });
}

// ---------- the picker ----------

let pickerSeq = 0;

export function pickMedia({ accept = 'image' } = {}) {
  const family = accept === 'video' ? 'video' : 'image';
  return new Promise((resolve) => {
    let picked = null;
    let dialog = null;
    const choose = (v) => { picked = v; dialog.close(picked); };
    const uid = `mp${++pickerSeq}`;

    const tabsSpec = [{ id: 'library', label: 'Media library', render: () => libraryTab(family, choose) }];
    if (family === 'image') tabsSpec.push({ id: 'assets', label: 'Site photos', render: () => h('div', { class: 'media-assets' }, assetGrid(choose)) });
    const panel = h('div', { class: 'media-picker-panel', role: 'tabpanel', id: `${uid}-panel` });
    const tabButtons = tabsSpec.map((t, i) => h('button', {
      type: 'button', role: 'tab', class: 'tab', id: `${uid}-tab-${t.id}`, 'aria-controls': `${uid}-panel`, 'aria-selected': 'false',
      onClick: () => show(i),
    }, t.label));
    function show(i) {
      tabButtons.forEach((b, j) => { b.setAttribute('aria-selected', String(i === j)); b.tabIndex = i === j ? 0 : -1; });
      panel.setAttribute('aria-labelledby', tabButtons[i].id);
      mount(panel, tabsSpec[i].render());
    }
    const tabBar = h('div', { class: 'tabs tabs-inline', role: 'tablist', 'aria-label': 'Where to choose from' }, tabButtons);
    tabBar.addEventListener('keydown', (ev) => {
      if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
      const at = tabButtons.indexOf(document.activeElement);
      if (at < 0) return;
      const next = (at + (ev.key === 'ArrowRight' ? 1 : -1) + tabButtons.length) % tabButtons.length;
      show(next); tabButtons[next].focus();
    });
    show(0);

    dialog = openDialog({
      title: family === 'video' ? 'Choose a video' : 'Choose an image',
      wide: true,
      body: h('div', { class: 'site-editor media-picker' }, tabBar, panel),
      actions: [{ label: 'Cancel' }],
      onClose: () => resolve(picked),
    });
  });
}

function libraryTab(family, choose) {
  const state = { q: '', page: 1 };
  const grid = h('div', { class: 'media-picker-grid' });
  const errors = h('div', { class: 'media-upload-errors', role: 'alert' });
  const status = h('span', { class: 'muted', role: 'status' });
  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search by name, alt text or tag', 'aria-label': 'Search the media library' });
  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); state.page = 1; load(); }, 300));
  const up = fileButton({
    label: family === 'video' ? 'Upload a video' : 'Upload images', accept: ACCEPT[family], multiple: family === 'image', className: 'btn btn-primary btn-sm',
    onFiles: async (files) => {
      up.button.disabled = true;
      const { uploaded, failed } = await uploadFiles(files, { onProgress: (i, n) => { status.textContent = `Uploading ${i} of ${n}…`; } });
      up.button.disabled = false;
      status.textContent = '';
      showUploadErrors(errors, failed);
      if (uploaded.length) { toast(uploaded.length === 1 ? 'Uploaded.' : `Uploaded ${uploaded.length} files.`); state.q = ''; search.value = ''; state.page = 1; load(); }
    },
  });

  async function load() {
    mount(grid, spinner());
    let r;
    try { r = await get(MEDIA_API, { q: state.q, type: family, page: state.page, pageSize: PICKER_PAGE_SIZE }); }
    catch (e) { mount(grid, errorBox(e)); return; }
    if (!r.rows.length) {
      mount(grid, empty(state.q ? 'Nothing matches that search.' : `The library has no ${family === 'video' ? 'videos' : 'images'} yet. Upload one above.`));
      return;
    }
    mount(grid,
      h('ul', { class: 'media-grid media-grid-pick', 'aria-label': 'Library items' }, r.rows.map((row) => pickCard(row, choose))),
      r.total > r.pageSize ? pager({ page: r.page, pageSize: r.pageSize, total: r.total, onPage: (p) => { state.page = p; load(); } }) : null);
  }
  load();
  return h('div', { class: 'media-picker-lib' },
    h('div', { class: 'toolbar media-picker-toolbar' }, search, up.el, status),
    errors, grid);
}

function pickCard(row, choose) {
  const value = () => (row.AltText ? { mediaId: row.MediaId, alt: row.AltText } : { mediaId: row.MediaId });
  return h('li', { class: 'media-card', 'data-media-id': row.MediaId },
    mediaThumb(row),
    h('div', { class: 'media-meta' },
      h('div', { class: 'media-name' }, row.DisplayName),
      h('div', { class: 'media-facts muted' }, [typeLabel(row.Mime), dimensions(row)].filter(Boolean).join(' · ')),
      row.AltText ? h('div', { class: 'media-alt' }, row.AltText) : h('div', { class: 'media-noalt' }, 'No alt text')),
    h('button', { type: 'button', class: 'btn btn-ghost btn-sm media-choose', 'aria-label': `Choose ${row.DisplayName}`, onClick: () => choose(value()) }, 'Choose'));
}
