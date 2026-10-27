'use strict';
// site/persist.js with a stand-in API and dialogs: the leave-save lands before the next screen reads
// the draft, and a leave-save the server refuses is carried over to the next screen, never dropped.
const test = require('node:test');
const assert = require('node:assert/strict');

// Just enough DOM for h(): the dialogs build their bodies with it.
function fakeElement(tag) {
  return {
    tag, children: [], attrs: {}, style: {}, dataset: {}, listeners: {},
    set className(v) { this.attrs.class = v; },
    setAttribute(k, v) { this.attrs[k] = v; }, getAttribute(k) { return this.attrs[k]; },
    addEventListener(k, f) { this.listeners[k] = f; },
    append(...kids) { this.children.push(...kids); },
  };
}
globalThis.document = globalThis.document || { createElement: fakeElement, createTextNode: (t) => ({ text: t }) };
globalThis.Node = globalThis.Node || Object;

const loadP = () => import('../public/js/console/site/persist.js');
const loadM = () => import('../public/js/console/site/model.js');
const loadC = () => import('../public/js/site/content/index.js');
const loadA = () => import('../public/js/core/api.js');

function deferred() { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const tick = () => new Promise((r) => setTimeout(r, 5));

/** A fake server: puts wait until released; every call is logged in order. */
function fakeIo(serverDoc, version) {
  const log = []; const puts = []; const dialogs = []; const toasts = [];
  const io = {
    log, puts, dialogs, toasts,
    get: async (path) => { log.push(`get ${path}`); return { document: structuredClone(serverDoc), version, publishedRevisionId: 1 }; },
    put: (path, body) => { log.push(`put base=${body.baseVersion}`); const d = deferred(); puts.push({ body, ...d }); return d.promise; },
    post: async () => ({}),
    openDialog: (o) => { dialogs.push(o); return { close() {}, el: { querySelector: () => null } }; },
    confirmDialog: async () => true,
    toast: (m, k) => toasts.push([m, k]),
    toastError: (e) => toasts.push([e.message, 'error']),
  };
  return io;
}

test('the leave-save is sent before the next screen reads the draft, and settled() waits for it', async () => {
  const { createPersistence, leaveAll, settled } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const io = fakeIo(defaultSite(), 1);
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 1, io });
  ed.set('settings.tagline', 'Edited on the SEO screen');
  p.autosave(); // as a host does after every change: a save in 3 s

  // The hash changes: persist's own listener runs first (leaveAll), then the shell draws the next
  // screen, which waits for settled() before reading the draft.
  leaveAll();
  const nextScreen = settled().then(() => io.get('/api/m/site/draft'));
  await tick();
  assert.deepEqual(io.log, ['put base=1'], 'the leave PUT went out at once; the next screen has not read yet');
  io.log.push('put answered');
  io.puts[0].resolve({ version: 2 });
  await nextScreen;
  assert.deepEqual(io.log, ['put base=1', 'put answered', 'get /api/m/site/draft'], 'the GET comes only after the PUT');
  assert.equal(io.puts[0].body.document.settings.tagline, 'Edited on the SEO screen');
  assert.equal(p.unsaved, false);
});

test('settled() also counts a save started later in the same event', async () => {
  const { createPersistence, leaveAll, settled } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const io = fakeIo(defaultSite(), 1);
  const ed = createEditor(defaultSite());
  createPersistence(ed, { version: 1, io });
  ed.set('settings.tagline', 'x');
  let read = false;
  const next = settled().then(() => { read = true; });
  leaveAll(); // even if the leave-save starts after settled() was called
  await tick();
  assert.equal(read, false, 'still waiting for the PUT');
  io.puts[0].resolve({ version: 2 });
  await next;
  assert.equal(read, true);
});

test('a leave-save refused with a conflict is carried to the next screen, which offers the same choice', async () => {
  const { createPersistence, leaveAll, settled, carriedSave } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { ApiError } = await loadA();
  const io = fakeIo(defaultSite(), 7);
  const ed = createEditor(defaultSite());
  createPersistence(ed, { version: 3, io });
  ed.set('settings.tagline', 'Mine, made on Pages');
  leaveAll();
  io.puts[0].reject(new ApiError(409, { error: { code: 'DRAFT_CONFLICT', message: 'x', details: { version: 7 } } }));
  await settled();
  assert.equal(carriedSave().document.settings.tagline, 'Mine, made on Pages', 'kept, not dropped');
  assert.equal(io.dialogs.length, 0, 'no dialog from the screen that left');

  // The next screen loaded the newer server draft (version 7), then takes the carried edits over.
  const ed2 = createEditor(defaultSite());
  let loaded = 0;
  const p2 = createPersistence(ed2, { version: 7, io, onLoaded: () => { loaded += 1; } });
  assert.equal(p2.resumeCarried(), true);
  assert.equal(carriedSave(), null, 'taken over once');
  assert.equal(ed2.doc.settings.tagline, 'Mine, made on Pages', 'my version is shown');
  assert.equal(loaded, 1, 'the host redraws');
  assert.equal(p2.state, 'conflict');
  assert.equal(io.dialogs.length, 1);
  const dlg = io.dialogs[0];
  assert.equal(dlg.title, 'The draft was changed elsewhere');
  assert.deepEqual(dlg.actions.map((a) => a.label), ['Load the newer draft', 'Keep my version']);

  const n = io.puts.length;
  // "Keep my version": a forced PUT of my document on the newer version.
  const kept = dlg.actions[1].onClick();
  await tick();
  assert.equal(io.puts.length, n + 1);
  assert.equal(io.puts[n].body.baseVersion, 7);
  assert.equal(io.puts[n].body.document.settings.tagline, 'Mine, made on Pages');
  io.puts[n].resolve({ version: 8 });
  assert.equal(await kept, true);
  assert.equal(p2.state, 'saved');
  assert.equal(p2.version, 8);
  p2.leave();
});

test('a leave-save that failed otherwise comes back unsaved, on its old base', async () => {
  const { createPersistence, leaveAll, settled, carriedSave } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const io = fakeIo(defaultSite(), 4);
  const ed = createEditor(defaultSite());
  createPersistence(ed, { version: 4, io });
  ed.set('settings.tagline', 'Offline edit');
  leaveAll();
  io.puts[0].reject(new Error('network down'));
  await settled();
  assert.ok(carriedSave());
  const ed2 = createEditor(defaultSite());
  const p2 = createPersistence(ed2, { version: 4, io });
  assert.equal(p2.resumeCarried(), true);
  assert.equal(ed2.doc.settings.tagline, 'Offline edit');
  assert.equal(p2.state, 'dirty', 'shown as unsaved');
  assert.ok(io.toasts.some(([m]) => /were not saved/.test(m)), 'the person is told');
  const n = io.puts.length;
  const saving = p2.save();
  assert.equal(io.puts[n].body.baseVersion, 4);
  io.puts[n].resolve({ version: 5 });
  assert.equal(await saving, true);
  assert.equal(p2.state, 'saved');
  assert.equal(createPersistence(createEditor(defaultSite()), { io }).resumeCarried(), false, 'nothing left to carry');
  leaveAll();
});

test('a conflict still unanswered when its screen is left is carried on again', async () => {
  const { createPersistence, leaveAll, settled, carriedSave } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { ApiError } = await loadA();
  const io = fakeIo(defaultSite(), 9);
  const ed = createEditor(defaultSite());
  createPersistence(ed, { version: 2, io });
  ed.set('settings.tagline', 'Still mine');
  leaveAll();
  io.puts[0].reject(new ApiError(409, { error: { code: 'DRAFT_CONFLICT', message: 'x', details: { version: 9 } } }));
  await settled();

  // Screen B takes it over, shows the dialog, and is left before anyone answers it.
  let closed = 0;
  io.openDialog = (o) => { io.dialogs.push(o); return { close() { closed += 1; }, el: { querySelector: () => null } }; };
  const p2 = createPersistence(createEditor(defaultSite()), { version: 9, io });
  p2.resumeCarried();
  assert.equal(carriedSave(), null);
  const putsBefore = io.puts.length;
  leaveAll();
  await settled();
  assert.equal(io.puts.length, putsBefore, 'nothing is sent over the newer draft');
  assert.equal(closed, 1, 'the unanswered dialog is closed with its screen');
  assert.equal(carriedSave().document.settings.tagline, 'Still mine', 'carried on again');
  assert.equal(carriedSave().baseVersion, 2, 'on its old base');
  assert.deepEqual(carriedSave().details, { version: 9 });

  // Screen C asks again.
  const p3 = createPersistence(createEditor(defaultSite()), { version: 9, io });
  assert.equal(p3.resumeCarried(), true);
  assert.equal(p3.state, 'conflict');
  assert.equal(io.dialogs.at(-1).title, 'The draft was changed elsewhere');
  p3.leave(); // the last test in this file: carrying it once more is fine
});
