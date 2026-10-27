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
//                    (held while a conflict stands, the publish dialog is open or the screen has left,
//                    and after a refusal that retrying cannot fix: a 4xx other than 409/429, or a
//                    document over the size limit; then it waits for the next edit or Save draft).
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
import { siteDiff, diffSummary, documentBytes, LIMITS } from '../../site/content/index.js';

export const AUTOSAVE_MS = 3000;
export const STATUS = { saved: 'Saved', dirty: 'Unsaved changes', saving: 'Saving…', conflict: 'Conflict' };

const inflight = new Set();
const track = (promise) => { inflight.add(promise); promise.finally(() => inflight.delete(promise)); return promise; };

/**
 * Resolves when every save running in any screen has finished, whatever its outcome. It first lets one
 * macrotask pass, so a save started by a hashchange listener in the same event is already counted.
 */
export function settled() {
  return new Promise((resolve) => { setTimeout(resolve, 0); })
    .then(() => Promise.allSettled([...inflight]))
    .then(() => undefined);
}

// Every persistence whose screen is on the page. The console shell draws a new screen on every hash
// change (its listener is added after this module is imported, so this one runs first): each live
// screen starts its leave-save here, synchronously, before the next screen can read the draft.
const live = new Set();
/** Starts the leave-save of every screen on the page (what a hash change does). */
export function leaveAll() { for (const p of [...live]) p.leave(); }
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') window.addEventListener('hashchange', leaveAll);

// A save sent while its screen was leaving that the server refused (a conflict) or that failed. The
// next screen to open takes it over (resumeCarried), so those edits are shown again, never dropped.
let carried = null;
/** Test hook: what a leaving screen could not save, if anything. */
export const carriedSave = () => carried;

const REAL_IO = { get, put, post, openDialog, confirmDialog, toast, toastError };

export const summaryList = (diff) => {
  const text = diffSummary(diff);
  return h('ul', { class: 'se-change-list' }, text.split('; ').map((t) => h('li', null, t)));
};

/** A save refusal that the same document cannot get past by being sent again: a 4xx other than 409 and 429. */
const isFinalRefusal = (e) => e instanceof ApiError && e.status >= 400 && e.status < 500 && e.status !== 409 && e.status !== 429;

/** What to say when the draft is over the size limit, with its size. */
function tooLargeMessage(doc) {
  const mb = (n) => (n / 1000000).toFixed(2);
  return `The site is too large to save: ${mb(documentBytes(doc))} MB, and a draft can be at most ${mb(LIMITS.docBytes).replace(/.00$/, '')} MB. Remove some text, sections or pages, then save again.`;
}

export function createPersistence(editor, { version: v0, publishedRevisionId: r0, canEdit = true, onState = () => {}, onLoaded = () => {}, io: ioIn } = {}) {
  const io = { ...REAL_IO, ...(ioIn || {}) }; // `io` lets the unit tests stand in for the API and the dialogs
  let version = v0;
  let publishedRevisionId = r0;
  let conflict = false;
  let saving = null; // the running save, a Promise<boolean>
  let autoTimer = null;
  let publishing = false; // the publish dialog is open: autosave waits, so the reviewed version cannot move
  let forcePending = false; // "Keep my version" chosen: the next save sends the document even when it is not dirty
  let disposed = false; // the screen has left the page: nothing is scheduled any more
  let conflictInfo = null; // { details, dialog } of the conflict shown last, so leaving can carry it on
  let held = null; // the document a refusal that retrying cannot fix was about: autosave waits until it changes

  const unsaved = () => editor.dirty || forcePending;
  const currentStatus = () => (conflict ? 'conflict' : saving ? 'saving' : unsaved() ? 'dirty' : 'saved');
  const setStatus = (state) => onState(state);
  const refresh = () => setStatus(currentStatus());

  /** Autosave 3 s after the last change, unless a conflict, the publish dialog or leaving the page holds it. */
  function scheduleAutosave() {
    clearTimeout(autoTimer);
    if (disposed || publishing || conflict || !canEdit || !unsaved()) return;
    if (held !== null && JSON.stringify(editor.doc) === held) return;
    autoTimer = setTimeout(() => { save(); }, AUTOSAVE_MS);
  }

  function autosave() { refresh(); scheduleAutosave(); }

  function save({ force = false } = {}) {
    clearTimeout(autoTimer);
    if (!canEdit || conflict) return Promise.resolve(false);
    if (saving) return track(saving.then(() => (unsaved() || force ? save({ force }) : true)));
    const push = force || forcePending;
    if (!editor.dirty && !push) { refresh(); return Promise.resolve(true); }
    const snapshot = JSON.stringify(editor.doc);
    const sentVersion = version;
    // The server would refuse it (400 or 413): say so here, once per version of the document, and send nothing.
    if (documentBytes(editor.doc) > LIMITS.docBytes) {
      if (held !== snapshot) io.toast(tooLargeMessage(editor.doc), 'error');
      held = snapshot;
      if (disposed) carried = { document: JSON.parse(snapshot), baseVersion: version, conflict: false, details: null };
      refresh();
      return Promise.resolve(false);
    }
    saving = (async () => {
      setStatus('saving');
      try {
        const r = await io.put('/api/m/site/draft', { document: JSON.parse(snapshot), baseVersion: version });
        version = r.version;
        forcePending = false;
        held = null;
        // Edits made while the request ran stay unsaved; the next autosave sends them.
        if (JSON.stringify(editor.doc) === snapshot) editor.markSaved();
        return true;
      } catch (e) {
        const isConflict = e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT';
        if (disposed) {
          // The screen is gone: the next one shows these edits again (see resumeCarried).
          carried = { document: JSON.parse(snapshot), baseVersion: sentVersion, conflict: isConflict, details: isConflict ? e.details : null };
          if (isConflict) conflict = true;
          if (!isConflict) io.toastError(e);
        } else if (isConflict) { conflict = true; conflictDialog(e.details, 'save'); }
        else {
          // A refusal that sending the same document again cannot fix is shown once and not retried.
          if (isFinalRefusal(e)) held = snapshot;
          io.toastError(e);
        }
        return false;
      } finally {
        saving = null;
        refresh();
        scheduleAutosave();
      }
    })();
    return track(saving);
  }

  async function saveNow() {
    if (publishing) { io.toast('Finish or cancel publishing first: the draft under review cannot change.', 'error'); return; }
    conflict = false; // an explicit save tries again, and shows the conflict again if it still stands
    held = null; // and sends a refused document once more
    const ok = await save();
    if (ok && !unsaved()) io.toast('Draft saved');
  }

  async function loadDraft() {
    const d = await io.get('/api/m/site/draft');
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
    conflictInfo = { details, dialog: null };
    const when = details?.updatedAt ? ` on ${fmtDateTime(details.updatedAt)}` : '';
    const newer = `Someone saved a newer draft${when} (version ${details?.version ?? '?'}), perhaps in another tab.`;
    const intro = source === 'discard' ? `Nothing was discarded. ${newer}` : `${newer} Your changes here were not saved.`;
    const advice = source === 'discard'
      ? 'Load the newer draft to look at it before you discard anything, or keep the version shown in this tab and save it over the newer one after you have seen what differs.'
      : 'Load the newer draft to continue from it, or keep your version and save it over the newer one after you have seen what differs.';
    conflictInfo.dialog = io.openDialog({
      title: 'The draft was changed elsewhere',
      body: [h('p', null, intro), h('p', null, advice)],
      actions: [
        { label: 'Load the newer draft', onClick: async () => {
          const ok = await io.confirmDialog({ title: 'Load the newer draft?', message: 'What this tab shows now, and any unsaved changes in it, will be replaced.', confirmLabel: 'Load it', danger: true });
          if (!ok) return false;
          await loadDraft();
          io.toast('The newer draft is loaded');
          return true;
        } },
        { label: 'Keep my version', kind: 'btn-primary', onClick: async () => {
          const server = await io.get('/api/m/site/draft');
          const diff = siteDiff(server.document, editor.doc);
          const ok = await io.confirmDialog({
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
    if (conflict) { io.toast('Resolve the draft conflict first.', 'error'); return false; }
    if (unsaved() && !(await save())) return false;
    if (unsaved()) { io.toast('Some changes are still being saved. Try publishing again in a moment.', 'error'); return false; }
    return true;
  }

  async function publish() {
    if (publishing) return;
    publishing = true; // holds autosave from here until the dialog closes
    let opened = false;
    try {
      if (!(await flush())) return;
      // Exactly the draft the summary describes: taken before it loads, so a save that lands meanwhile
      // stops the review here; if the draft moves later, the server answers DRAFT_CHANGED.
      const reviewedVersion = version;
      const expectedRevisionId = publishedRevisionId;
      let changes; let check;
      try { [changes, check] = await Promise.all([io.get('/api/m/site/changes'), io.get('/api/m/site/validate')]); } catch (e) { io.toastError(e); return; }
      if (unsaved() || version !== reviewedVersion || saving) { io.toast('The draft changed while the summary loaded. Open Publish again to review it.', 'error'); return; }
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
        h('ul', null, errors.map(([path, msg]) => h('li', null, `${path === '_' || path.startsWith('media.') ? '' : `${path}: `}${msg}`))),
        errors.some(([path]) => path === 'media.archived') ? h('p', null, h('a', { href: '#/media?archived=1' }, 'Open the media library to un-archive')) : null) : null,
      warnings.length ? h('div', { class: 'alert alert-warn' },
        h('strong', null, 'Worth checking:'),
        h('ul', null, warnings.map((w) => h('li', null, w.message))),
        h('div', { class: 'field field-check' }, anyway, h('label', { for: anywayId }, 'Publish anyway'))) : null,
      h('div', { class: 'field' }, h('label', { for: 'se-publish-note' }, 'Note (optional)'), note),
      problem);

    const dlg = io.openDialog({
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
            const r = await io.post('/api/m/site/publish', { draftVersion: reviewedVersion, expectedRevisionId, confirm: true, note: note.value.trim() || undefined });
            // Publishing rebases the draft in the same transaction: its version moves on by exactly one
            // and it now rests on the new revision. Both follow from the 200, so no second request
            // (which could fail and leave a stale version behind) is needed.
            if (version === reviewedVersion) version = reviewedVersion + 1;
            publishedRevisionId = r.revisionId;
            io.toast(`Published version ${r.versionNo}`);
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
      const ok = !unsaved() || await io.confirmDialog({ title: 'Reload the draft?', message: 'Unsaved changes in this tab will be lost.', confirmLabel: 'Reload', danger: true });
      if (!ok) return;
      try { await loadDraft(); dlg.close(); } catch (x) { io.toastError(x); }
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
    const ok = await io.confirmDialog({
      title: 'Discard the draft?', message: 'Every change since the last publish is thrown away and the draft goes back to the live website. This cannot be undone.',
      confirmLabel: 'Discard changes', danger: true,
    });
    if (!ok) { scheduleAutosave(); return; }
    try {
      clearTimeout(autoTimer);
      await io.post('/api/m/site/draft/discard', { baseVersion: version, confirm: true });
      await loadDraft();
      io.toast('The draft now matches the live website');
    } catch (e) {
      if (e instanceof ApiError && e.status === 409 && e.code === 'DRAFT_CONFLICT') { conflict = true; conflictDialog(e.details, 'discard'); } else { io.toastError(e); scheduleAutosave(); }
    }
  }

  /**
   * The screen is leaving the page: send pending edits once, then schedule nothing more. The save is
   * registered with settled(), so the next screen loads the draft only after it.
   */
  function leave() {
    if (disposed) return;
    disposed = true;
    live.delete(api);
    clearTimeout(autoTimer);
    if (!canEdit) return;
    if (conflict && (unsaved() || editor.dirty)) {
      // Left with a conflict still open (or taken over and not yet answered): the next screen asks again.
      carried = { document: JSON.parse(JSON.stringify(editor.doc)), baseVersion: version, conflict: true, details: conflictInfo?.details || null };
      conflictInfo?.dialog?.close?.();
    } else if (unsaved() && !conflict) save();
  }

  /**
   * Called by the host once it is drawn: if the screen left before this one could not save its edits,
   * they become this screen's document again. After a conflict the same dialog opens (Load the newer
   * draft / Keep my version); after another failure they are simply unsaved and autosave retries.
   * Until then, Save draft re-sends them on the base they were made on, so it conflicts again rather
   * than overwriting the newer draft.
   */
  function resumeCarried() {
    if (!carried || disposed) return false;
    const c = carried;
    carried = null;
    editor.replaceDocument(c.document);
    version = c.baseVersion;
    forcePending = true;
    onLoaded();
    if (c.conflict) {
      conflict = true;
      conflictDialog(c.details || {}, 'save');
    } else {
      io.toast('Your last changes were not saved. They are shown here and will be saved again.', 'error');
    }
    autosave();
    return true;
  }

  const api = {
    save, saveNow, autosave, flush, publish, discard, loadDraft, leave, resumeCarried,
    get state() { return currentStatus(); },
    get unsaved() { return unsaved(); },
    get busy() { return !!saving; },
    get version() { return version; },
    get publishedRevisionId() { return publishedRevisionId; },
    get canEdit() { return canEdit; },
  };
  live.add(api);
  return api;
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
