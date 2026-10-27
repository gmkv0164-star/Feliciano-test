// Saving the site draft: one implementation shared by the Website editor and the other site screens
// (Pages & navigation, Content, Appearance, SEO). Each screen edits its own createEditor() model of the
// server draft; this module PUTs it, autosaves, detects and resolves conflicts, publishes and discards.
// The draft lives only on the server and nothing is ever overwritten silently.
//
// createPersistence(editor, { version, publishedRevisionId, canEdit, onState, onLoaded })
//   save({ force })  PUT the document. One save at a time; a call during a save waits and then saves
//                    what is still unsaved. `force` sends the document even when nothing changed.
//   saveNow()        the "Save draft" button: retries after a conflict and toasts on success.
//   autosave()       call after every change: refreshes the state and saves 3 s after the last change
//                    (held while a conflict stands, the publish dialog is open or the screen has left).
//   publish(), discard(), loadDraft(), flush(), leave()
//   state            'saved' | 'dirty' | 'saving' | 'conflict' (also passed to onState on every change)
// onLoaded() runs after the document was replaced by the server's (Load the newer draft, reload, discard).
//
// persistControls(p) builds the status line and the Save draft / Publish / Discard buttons.
// settled() resolves once every save started by any screen has finished; screens await it before
// loading the draft, so the save a screen sends when it is left is never read back stale.

import { h, clear, mount, fmtDateTime } from '../../core/dom.js';
import { get, put, post, ApiError, describeError } from '../../core/api.js';
import { openDialog, confirmDialog, toast, toastError } from '../../core/ui.js';
import { siteDiff, diffSummary } from '../../site/content/index.js';

export const AUTOSAVE_MS = 3000;
export const STATUS = { saved: 'Saved', dirty: 'Unsaved changes', saving: 'Saving…', conflict: 'Conflict' };

const inflight = new Set();
/** Resolves when every save currently running (in any screen) has finished, whatever its outcome. */
export function settled() { return Promise.allSettled([...inflight]).then(() => undefined); }

export const summaryList = (diff) => {
  const text = diffSummary(diff);
  return h('ul', { class: 'se-change-list' }, text.split('; ').map((t) => h('li', null, t)));
};

export function createPersistence(editor, { version: v0, publishedRevisionId: r0, canEdit = true, onState = () => {}, onLoaded = () => {} } = {}) {
  let version = v0;
  let publishedRevisionId = r0;
  let conflict = false;
  let saving = null; // the running save, a Promise<boolean>
  let autoTimer = null;
  let publishing = false; // the publish dialog is open: autosave waits, so the reviewed version cannot move
  let forcePending = false; // "Keep my version" chosen: the next save sends the document even when it is not dirty
  let disposed = false; // the screen has left the page: nothing is scheduled any more

  const unsaved = () => editor.dirty || forcePending;
  const currentStatus = () => (conflict ? 'conflict' : saving ? 'saving' : unsaved() ? 'dirty' : 'saved');
  const setStatus = (state) => onState(state);
  const refresh = () => setStatus(currentStatus());

  /** Autosave 3 s after the last change, unless a conflict, the publish dialog or leaving the page holds it. */
  function scheduleAutosave() {
    clearTimeout(autoTimer);
    if (disposed || publishing || conflict || !canEdit || !unsaved()) return;
    autoTimer = setTimeout(() => { save(); }, AUTOSAVE_MS);
  }

  function autosave() { refresh(); scheduleAutosave(); }

  function save({ force = false } = {}) {
    clearTimeout(autoTimer);
    if (!canEdit || conflict) return Promise.resolve(false);
    if (saving) return saving.then(() => (unsaved() || force ? save({ force }) : true));
    const push = force || forcePending;
    if (!editor.dirty && !push) { refresh(); return Promise.resolve(true); }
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
        if (e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT') { conflict = true; if (!disposed) conflictDialog(e.details, 'save'); }
        else toastError(e);
        return false;
      } finally {
        saving = null;
        refresh();
        scheduleAutosave();
      }
    })();
    const mine = saving;
    inflight.add(mine);
    mine.finally(() => inflight.delete(mine));
    return mine;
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
    onLoaded();
    refresh();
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

  async function publish() {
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

  async function discard() {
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

  /**
   * The screen is leaving the page: send pending edits once, then schedule nothing more. The save is
   * registered with settled(), so the next screen loads the draft only after it.
   */
  function leave() {
    if (disposed) return;
    disposed = true;
    clearTimeout(autoTimer);
    if (unsaved() && !conflict && canEdit) save();
  }

  return {
    save, saveNow, autosave, flush, publish, discard, loadDraft, leave,
    get state() { return currentStatus(); },
    get unsaved() { return unsaved(); },
    get busy() { return !!saving; },
    get version() { return version; },
    get publishedRevisionId() { return publishedRevisionId; },
    get canEdit() { return canEdit; },
  };
}

/** The status line and the Save draft / Publish / Discard buttons; `setState` follows onState. */
export function persistControls(p, { canEdit = p.canEdit } = {}) {
  const statusEl = h('span', { class: 'se-status', role: 'status', 'aria-live': 'polite', 'data-state': 'saved' }, STATUS.saved);
  const saveBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: !canEdit, onClick: () => p.saveNow() }, 'Save draft');
  const publishBtn = h('button', { type: 'button', class: 'btn btn-primary btn-sm', disabled: !canEdit, onClick: () => p.publish() }, 'Publish');
  const discardBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm se-danger', disabled: !canEdit, onClick: () => p.discard() }, 'Discard');
  const setState = (state) => {
    statusEl.textContent = STATUS[state];
    statusEl.setAttribute('data-state', state);
  };
  return { statusEl, saveBtn, publishBtn, discardBtn, setState };
}

/**
 * Window listeners for a screen that edits the draft: a beforeunload prompt while anything is unsaved,
 * and leave() once the console shows another screen (the shell re-renders on every hash change, so
 * a screen whose root is no longer in the page has been replaced). `cleanup` runs once on leaving.
 */
export function watchLeave(root, p, moduleId, cleanup = () => {}) {
  const moduleOf = () => location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  function onBeforeUnload(e) {
    if (!root.isConnected) return;
    if (p.unsaved || p.busy) { e.preventDefault(); e.returnValue = ''; }
  }
  function onHash() {
    if (root.isConnected && moduleOf() === moduleId) return;
    p.leave();
    cleanup();
    window.removeEventListener('beforeunload', onBeforeUnload);
    window.removeEventListener('hashchange', onHash);
  }
  window.addEventListener('beforeunload', onBeforeUnload);
  window.addEventListener('hashchange', onHash);
}
