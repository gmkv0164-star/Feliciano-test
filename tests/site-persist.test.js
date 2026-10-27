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

// ---- final review: no endless retry, an oversize document is caught here, publish reviews a fixed version ----
const drain = async () => { for (let i = 0; i < 30; i++) await null; };

test('an autosave refused with a 4xx other than 409/429 is shown once and held until the next edit or Save draft', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createPersistence, AUTOSAVE_MS } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { ApiError } = await loadA();
  const io = fakeIo(defaultSite(), 1);
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 1, io });
  ed.set('settings.tagline', 'Refused');
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS);
  assert.equal(io.puts.length, 1);
  io.puts[0].reject(new ApiError(413, { error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large.' } }));
  await drain();
  assert.equal(io.toasts.filter(([, k]) => k === 'error').length, 1, 'the error is shown');
  t.mock.timers.tick(AUTOSAVE_MS * 5);
  await drain();
  assert.equal(io.puts.length, 1, 'no retry loop');
  p.autosave(); // a refresh without an edit
  t.mock.timers.tick(AUTOSAVE_MS * 2);
  await drain();
  assert.equal(io.puts.length, 1, 'still held: nothing changed');
  assert.equal(io.toasts.filter(([, k]) => k === 'error').length, 1, 'shown once');
  assert.equal(p.state, 'dirty');

  ed.set('settings.tagline', 'Edited again');
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS);
  assert.equal(io.puts.length, 2, 'the next edit saves again');
  io.puts[1].reject(new ApiError(400, { error: { code: 'VALIDATION_FAILED', message: 'x', details: { 'settings.tagline': 'Bad.' } } }));
  await drain();
  t.mock.timers.tick(AUTOSAVE_MS * 3);
  await drain();
  assert.equal(io.puts.length, 2, 'a validation error is held too');

  const manual = p.saveNow(); // Save draft tries again
  await drain();
  assert.equal(io.puts.length, 3);
  io.puts[2].resolve({ version: 2 });
  await manual;
  assert.equal(p.state, 'saved');
  p.leave();
});

test('a 429 or a server error still retries on the autosave timer', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createPersistence, AUTOSAVE_MS } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { ApiError } = await loadA();
  const io = fakeIo(defaultSite(), 1);
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 1, io });
  ed.set('settings.tagline', 'Retry me');
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS);
  io.puts[0].reject(new ApiError(429, { error: { code: 'RATE_LIMITED', message: 'Slow down.' } }));
  await drain();
  t.mock.timers.tick(AUTOSAVE_MS);
  assert.equal(io.puts.length, 2);
  io.puts[1].reject(new ApiError(500, { error: { code: 'INTERNAL', message: 'x' } }));
  await drain();
  t.mock.timers.tick(AUTOSAVE_MS);
  assert.equal(io.puts.length, 3);
  io.puts[2].resolve({ version: 2 });
  await drain();
  assert.equal(p.state, 'saved');
  p.leave();
});

test('a document over the size limit is not sent: a clear message, once, and no retry loop', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { createPersistence, AUTOSAVE_MS } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const io = fakeIo(defaultSite(), 1);
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 1, io });
  ed.set('settings.tagline', '€'.repeat(340000)); // about 1.02 MB of UTF-8
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS);
  await drain();
  assert.equal(io.puts.length, 0, 'never sent');
  const errors = io.toasts.filter(([, k]) => k === 'error');
  assert.equal(errors.length, 1);
  assert.match(errors[0][0], /too large to save/i);
  assert.match(errors[0][0], /1 MB/);
  t.mock.timers.tick(AUTOSAVE_MS * 4);
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS * 4);
  await drain();
  assert.equal(io.toasts.filter(([, k]) => k === 'error').length, 1, 'shown once until the next edit');
  assert.equal(await p.save(), false);
  assert.equal(io.puts.length, 0);
  assert.equal(p.state, 'dirty');
  ed.set('settings.tagline', 'Short again');
  p.autosave();
  t.mock.timers.tick(AUTOSAVE_MS);
  assert.equal(io.puts.length, 1, 'a smaller document is sent');
  io.puts[0].resolve({ version: 2 });
  await drain();
  p.leave();
});

/** A fake server for publish: the changes and validate GETs wait until released. */
function publishIo(serverDoc) {
  const io = fakeIo(serverDoc, 1);
  const gets = [];
  io.get = (path) => { io.log.push(`get ${path}`); const d = deferred(); gets.push({ path, ...d }); return d.promise; };
  io.gets = gets;
  const answer = () => {
    for (const g of gets.splice(0)) g.resolve(g.path.endsWith('/changes') ? { isEmpty: true, changes: [] } : { errors: {}, warnings: [] });
  };
  return { io, answer };
}

test('Save draft is blocked while the publish dialog is being prepared or open', async () => {
  const { createPersistence } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { io, answer } = publishIo(defaultSite());
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 5, publishedRevisionId: 1, io });
  const publishing = p.publish();
  await tick();
  assert.equal(io.gets.length, 2, 'changes and validate requested');
  ed.set('settings.tagline', 'Typed while the summary loads');
  await p.saveNow();
  assert.equal(io.puts.length, 0, 'Save draft does not move the version under the review');
  assert.ok(io.toasts.some(([m]) => /publish/i.test(m)), 'the person is told why');
  answer();
  await publishing;
  assert.equal(io.dialogs.filter((d) => d.title === 'Publish the website').length, 0, 'the edit made during loading stops the review');
  p.leave();
});

test('publish aborts with a message when the version moved while the summary loaded', async () => {
  const { createPersistence } = await loadP();
  const { createEditor } = await loadM();
  const { defaultSite } = await loadC();
  const { io, answer } = publishIo(defaultSite());
  const ed = createEditor(defaultSite());
  const p = createPersistence(ed, { version: 5, publishedRevisionId: 1, io });
  const publishing = p.publish();
  await tick();
  // A save that is not the Save draft button (for example "Keep my version") lands meanwhile.
  const saving = p.save({ force: true });
  io.puts[0].resolve({ version: 6 });
  await saving;
  assert.equal(p.version, 6);
  answer();
  await publishing;
  assert.equal(io.dialogs.filter((d) => d.title === 'Publish the website').length, 0, 'no dialog for a version nobody reviewed');
  assert.ok(io.toasts.some(([m, k]) => k === 'error' && /changed while the summary loaded/.test(m)));

  // Opened again with nothing moving, the dialog reviews the current version.
  const again = p.publish();
  await tick();
  answer();
  await again;
  const dlg = io.dialogs.find((d) => d.title === 'Publish the website');
  assert.ok(dlg);
  p.leave();
});
