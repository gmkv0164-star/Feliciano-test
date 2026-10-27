// The frame shared by the site screens other than the editor (Pages & navigation, Content, Appearance,
// SEO): it loads the server draft into a createEditor() model, saves it through site/persist.js (the
// same save, autosave, conflict, publish and discard as the Website editor) and shows the same toolbar.
// No screen keeps a copy of the content: every change goes through `editor`.
//
// siteScreen({ moduleId, title, className, can, build }) -> Promise<HTMLElement>
//   build({ editor, persist, canEdit, body, run }) -> { rebuild(), changed?(), cleanup?() }
//     rebuild()  draw the whole screen again (first draw, undo, redo, Load the newer draft, discard)
//     changed()  after any edit; redraw what is safe to redraw without losing the focus
//     run(fn)    a model operation whose error message becomes a toast; returns fn's result

import { h, mount } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { toast } from '../../core/ui.js';
import { createEditor } from './model.js';
import { createPersistence, persistControls, watchLeave, settled } from './persist.js';

/** Runs a model operation; its user-readable error becomes a toast instead of a thrown error. */
export function run(fn) {
  try { return fn(); } catch (e) { toast(e?.message || 'That change could not be made.', 'error'); return undefined; }
}

export async function siteScreen({ moduleId, title, className = '', can, build }) {
  await settled(); // a save sent by the screen just left lands before the draft is read
  const first = await get('/api/m/site/draft');
  const canEdit = can('site', 'update');
  let view = null;

  const editor = createEditor(first.document, { onChange: () => { persist.autosave(); refreshTools(); view?.changed?.(); } });
  const persist = createPersistence(editor, {
    version: first.version, publishedRevisionId: first.publishedRevisionId, canEdit,
    onState: (state) => controls.setState(state),
    onLoaded: () => view?.rebuild(),
  });
  const controls = persistControls(persist);

  const undoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => { if (editor.canUndo) { editor.undo(); view.rebuild(); } } }, 'Undo');
  const redoBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onClick: () => { if (editor.canRedo) { editor.redo(); view.rebuild(); } } }, 'Redo');
  function refreshTools() {
    undoBtn.disabled = !editor.canUndo;
    redoBtn.disabled = !editor.canRedo;
  }

  const toolbar = h('div', { class: 'se-toolbar', role: 'toolbar', 'aria-label': title },
    h('div', { class: 'se-tool-group' }, undoBtn, redoBtn),
    h('div', { class: 'se-tool-group' }, h('a', { class: 'btn btn-ghost btn-sm', href: '#/website' }, 'Open the visual editor')),
    h('div', { class: 'se-tool-group se-tool-end' }, controls.statusEl, controls.saveBtn, controls.publishBtn, controls.discardBtn));
  const body = h('div', { class: 'ss-body' });
  const root = h('div', { class: `site-editor se-screen ${className}`.trim() });
  mount(root, toolbar, body);

  view = build({ editor, persist, canEdit, body, run });
  watchLeave(root, persist, moduleId, () => view.cleanup?.());
  view.rebuild();
  refreshTools();
  if (!canEdit) controls.setState('saved');
  persist.resumeCarried();
  return root;
}
