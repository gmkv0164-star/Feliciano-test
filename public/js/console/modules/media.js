// Media library (superadmin): the images and MP4 videos the website uses. A grid of cards with the
// thumbnail, name, type, size, dimensions, alt text, folder and where each item is used. Upload,
// edit details (name, alt text, folder, tags), replace the file in place (same id, so every page
// that uses it shows the new file at once; asked first, because it cannot be undone) and delete under
// the server's rules: refused while the draft or the live site uses the item, archived when only old
// published versions use it, deleted otherwise. Archived items can be un-archived (so a restored
// version that uses them can be published). #/media?archived=1 opens with archived items shown.

import { h, mount, debounce } from '../../core/dom.js';
import { get, patch, del, uploadReplace, ApiError, describeError } from '../../core/api.js';
import { openDialog, confirmDialog, toast, toastError, spinner, empty, errorBox, pager } from '../../core/ui.js';
import {
  MEDIA_API, ACCEPT, ACCEPT_ALL, familyOf, typeLabel, formatBytes, dimensions, mediaThumb, usageBadges,
  uploadFiles, showUploadErrors, fileButton, uploadMessage, replaceWarning,
} from '../site/mediaPicker.js';

const PAGE_SIZE = 24;

export default {
  id: 'media', title: 'Media library', requires: ['media', 'view'],
  async render({ can }) {
    return libraryView({ canCreate: can('media', 'create'), canUpdate: can('media', 'update'), canDelete: can('media', 'delete') });
  },
};

/** "used by the draft and the live site" and the like, for the delete dialogs. */
function whereUsed(u) {
  if (u.draft && u.live) return 'used by the draft and the live site';
  if (u.draft) return 'used by the draft';
  if (u.live) return 'used by the live site';
  if (u.revisions) return `used only by ${u.revisions} old published version${u.revisions === 1 ? '' : 's'}`;
  return 'not used anywhere';
}

function info(title, ...paragraphs) {
  openDialog({ title, body: paragraphs.map((p) => h('p', null, p)), actions: [{ label: 'OK', kind: 'btn-primary' }] });
}

function libraryView(perm) {
  const fromLink = new URLSearchParams(location.hash.split('?')[1] || '').get('archived') === '1';
  const state = { q: '', folder: '', type: '', archived: fromLink, page: 1 };
  const folders = new Set();

  const search = h('input', { type: 'search', class: 'search', placeholder: 'Search name, alt text or tags', 'aria-label': 'Search media' });
  search.addEventListener('input', debounce(() => { state.q = search.value.trim(); state.page = 1; load(); }, 300));
  const folderSel = h('select', { 'aria-label': 'Folder', onChange: () => { state.folder = folderSel.value; state.page = 1; load(); } });
  const typeSel = h('select', { 'aria-label': 'Type', onChange: () => { state.type = typeSel.value; state.page = 1; load(); } },
    h('option', { value: '' }, 'All types'), h('option', { value: 'image' }, 'Images'), h('option', { value: 'video' }, 'Videos'));
  const archivedBox = h('input', { type: 'checkbox', id: 'media-archived', checked: state.archived, onChange: () => { state.archived = archivedBox.checked; state.page = 1; load(); } });
  const status = h('span', { class: 'muted', role: 'status' });
  const errors = h('div', { class: 'media-upload-errors', role: 'alert' });
  const up = fileButton({
    label: 'Upload', accept: ACCEPT_ALL, multiple: true, className: 'btn btn-primary', disabled: !perm.canCreate,
    onFiles: async (files) => {
      up.button.disabled = true;
      const { uploaded, failed } = await uploadFiles(files, { folder: state.folder, onProgress: (i, n) => { status.textContent = `Uploading ${i} of ${n}…`; } });
      up.button.disabled = false;
      status.textContent = '';
      showUploadErrors(errors, failed);
      if (uploaded.length) {
        toast(uploaded.length === 1 ? `Uploaded ${uploaded[0].DisplayName}.` : `Uploaded ${uploaded.length} files.`);
        state.page = 1; load();
      }
    },
  });
  const body = h('div', { class: 'media-body' });

  function fillFolders() {
    if (state.folder) folders.add(state.folder);
    mount(folderSel, h('option', { value: '' }, 'All folders'),
      [...folders].sort((a, b) => a.localeCompare(b)).map((f) => h('option', { value: f, selected: f === state.folder }, f)));
    folderSel.value = state.folder;
  }

  async function load() {
    mount(body, spinner());
    let r;
    try {
      r = await get(MEDIA_API, { q: state.q, folder: state.folder, type: state.type, archived: state.archived ? '1' : '', page: state.page, pageSize: PAGE_SIZE });
    } catch (e) { mount(body, errorBox(e)); return; }
    for (const row of r.rows) if (row.Folder) folders.add(row.Folder);
    fillFolders();
    if (!r.rows.length) {
      const filtered = state.q || state.folder || state.type;
      mount(body, empty(filtered ? 'Nothing matches these filters.' : 'No media yet. Upload images (PNG, JPEG, WebP, GIF) or MP4 videos to use them on the website.'));
      return;
    }
    mount(body,
      h('ul', { class: 'media-grid', 'aria-label': 'Media items' }, r.rows.map((row) => card(row))),
      pager({ page: r.page, pageSize: r.pageSize, total: r.total, onPage: (p) => { state.page = p; load(); } }));
  }

  function card(row) {
    const family = familyOf(row.Mime);
    const facts = [typeLabel(row.Mime), formatBytes(row.Bytes)];
    const replace = fileButton({
      label: 'Replace file', accept: ACCEPT[family], disabled: !perm.canUpdate || !!row.ArchivedAt,
      onFiles: async ([file]) => {
        const ok = await confirmDialog({
          title: `Replace the file of ${row.DisplayName}?`, message: replaceWarning(row.usage),
          confirmLabel: 'Replace file', danger: true,
          extra: h('p', { class: 'muted' }, `New file: ${file.name}. The item keeps its name, alt text and id.`),
        });
        if (!ok) return;
        replace.button.disabled = true;
        try {
          const next = await uploadReplace(`${MEDIA_API}/${row.MediaId}/file`, file);
          toast(`Replaced the file of ${next.DisplayName}. Pages that use it now show the new file.`);
          load();
        } catch (e) {
          replace.button.disabled = false;
          toast(`${file.name}: ${uploadMessage(e)}`, 'error');
        }
      },
    });
    return h('li', { class: `media-card${row.ArchivedAt ? ' is-archived' : ''}`, 'data-media-id': row.MediaId },
      mediaThumb(row),
      h('div', { class: 'media-meta' },
        h('h2', { class: 'media-name' }, row.DisplayName),
        h('div', { class: 'media-facts muted' }, facts.join(' · '), dimensions(row) ? [' · ', h('span', { class: 'media-dims' }, dimensions(row))] : null),
        row.AltText
          ? h('p', { class: 'media-alt' }, h('span', { class: 'sr-only' }, 'Alt text: '), row.AltText)
          : (family === 'image' ? h('p', { class: 'media-noalt' }, 'Add alt text') : null),
        row.Folder ? h('div', { class: 'media-folder muted' }, `Folder: ${row.Folder}`) : null,
        row.Tags ? h('div', { class: 'media-tags muted' }, `Tags: ${row.Tags}`) : null,
        h('div', { class: 'media-badges' }, usageBadges(row))),
      h('div', { class: 'media-actions' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: !perm.canUpdate, onClick: () => editDetails(row) }, 'Edit details'),
        row.ArchivedAt
          ? h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: !perm.canUpdate, onClick: (e) => unarchive(row, e.currentTarget) }, 'Un-archive')
          : replace.el,
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm btn-danger-text', disabled: !perm.canDelete, onClick: () => remove(row) }, 'Delete')));
  }

  async function unarchive(row, button) {
    button.disabled = true;
    try { await patch(`${MEDIA_API}/${row.MediaId}`, { Archived: false }); }
    catch (e) { button.disabled = false; toastError(e); return; }
    toast(`${row.DisplayName} is back in the library and can be published again.`);
    load();
  }

  function editDetails(row) {
    const field = (id, label, value, attrs = {}, hint = null) => {
      const input = h('input', { id, type: 'text', value: value ?? '', ...attrs });
      return { input, el: h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('div', { class: 'hint' }, hint) : null) };
    };
    const name = field('md-name', 'Name', row.DisplayName, { maxlength: 120, required: true });
    const alt = field('md-alt', 'Alt text', row.AltText, { maxlength: 300 }, 'Describes the image for people who cannot see it. Pages use it unless they set their own.');
    const folder = field('md-folder', 'Folder', row.Folder, { maxlength: 60, list: 'md-folders' });
    const tags = field('md-tags', 'Tags', row.Tags, { maxlength: 300 }, 'Separate tags with commas. Search finds them.');
    const datalist = h('datalist', { id: 'md-folders' }, [...folders].map((f) => h('option', { value: f })));
    const err = h('div', { class: 'field-error', role: 'alert' });
    openDialog({
      title: 'Edit details',
      body: h('form', { class: 'media-details', onSubmit: (e) => e.preventDefault() }, name.el, alt.el, folder.el, datalist, tags.el, err),
      actions: [
        { label: 'Cancel' },
        {
          label: 'Save', kind: 'btn-primary',
          onClick: async () => {
            const changes = {};
            const nameV = name.input.value.trim();
            if (!nameV) { err.textContent = 'Give the item a name.'; name.input.focus(); return false; }
            if (nameV !== row.DisplayName) changes.DisplayName = nameV;
            for (const [key, input] of [['AltText', alt.input], ['Folder', folder.input], ['Tags', tags.input]]) {
              const v = input.value.trim() || null;
              if (v !== (row[key] ?? null)) changes[key] = v;
            }
            if (!Object.keys(changes).length) return true;
            try { await patch(`${MEDIA_API}/${row.MediaId}`, changes); }
            catch (e) { err.textContent = describeError(e); return false; }
            toast('Details saved.');
            load();
            return true;
          },
        },
      ],
    });
  }

  async function remove(row) {
    const u = row.usage || {};
    const inUse = u.draft || u.live;
    const extra = inUse
      ? h('p', { class: 'muted' }, 'It cannot be deleted while it is in use. Remove it from the draft (and publish) first.')
      : (u.revisions
        ? h('p', { class: 'muted' }, 'Old published versions still use it, so it will be archived instead: hidden here and in the picker, but kept so those versions still show correctly if restored.')
        : h('p', { class: 'muted' }, 'It will be deleted permanently.'));
    const ok = await confirmDialog({ title: `Delete ${row.DisplayName}?`, message: `This item is ${whereUsed(u)}.`, confirmLabel: 'Delete', danger: true, extra });
    if (!ok) return;
    let res;
    try { res = await del(`${MEDIA_API}/${row.MediaId}`, { confirm: true }); }
    catch (e) {
      if (e instanceof ApiError && e.code === 'MEDIA_IN_USE') {
        const d = e.details || {};
        const where = d.draft && d.live ? 'the draft and the live site' : d.draft ? 'the draft' : 'the live site';
        info('Still in use', `${row.DisplayName} is in use by ${where}, so it was not deleted.`, d.draft
          ? 'Remove it from the draft in the Website editor, publish, and then delete it here.'
          : 'Publish a version of the website that no longer uses it, and then delete it here.');
        load();
        return;
      }
      toastError(e);
      return;
    }
    if (res && res.archived) {
      info('Archived', `${row.DisplayName} was archived instead of deleted, because old published versions of the website still use it.`,
        'It is hidden from the library and the picker. Turn on "Show archived" to see it.');
    } else {
      toast(`Deleted ${row.DisplayName}.`);
    }
    load();
  }

  fillFolders();
  load();
  return h('div', { class: 'media-lib' },
    h('p', { class: 'muted media-intro' }, 'Images (PNG, JPEG, WebP, GIF, up to 5 MB) and MP4 videos (up to 25 MB) for the website. Choose them in the Website editor.'),
    h('div', { class: 'toolbar media-toolbar' },
      search, folderSel, typeSel,
      h('label', { class: 'tb-label', for: 'media-archived' }, archivedBox, 'Show archived'),
      up.el, status),
    errors,
    body);
}
