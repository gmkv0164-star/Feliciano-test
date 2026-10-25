// Field controls for the editor's settings panel, built from the registry's field specs.
// fieldControl(spec, value, opts) returns one labelled control (or a fieldset of them) for any
// schema.js type. Every input carries data-path = its full dotted document path.
//
// opts:
//   label        visible label (defaults to spec.label)
//   path         dotted document path of the value
//   onChange(v)  apply a new value for `path`; may throw an Error whose message is shown inline
//   pickMedia()  -> Promise<Media|null>, the image chooser (defaults to pickAssetMedia)
//   ops          optional editor (get/set/addItem/removeItem/moveItem): nested fields then set their
//                own paths and lists use the model's list operations, so each change is one undo step
//   linkTargets  { pages: [{ id, title }], sections: [{ id, label }] } for link fields
//   tokens       show the text-token hint under text inputs
//   disabled     render read-only
//   counter      show "used/max" under a text input
//   help         extra hint text
//   optionLabels { value: label } for enum selects
//
// DOM is built with h() only: no innerHTML, no inline styles.

import { h, clear, append as appendAll } from '../../core/dom.js';

const append = (el, ...kids) => appendAll(el, kids);
import { openDialog, confirmDialog } from '../../core/ui.js';
import { SYSTEM_LINK_KEYS, RICH_BLOCKS, LIMITS } from '../../site/content/schema.js';
import { TEXT_TOKENS } from '../../site/content/registry.js';
import { mediaSrc } from '../../site/render/links.js';
import {
  joinPath, nearestPath, blockToEditable, editableToBlock, normalizeHex, parseIntField, counterText, linkDefault, starterValue, fieldWarning,
} from './fieldkit.js';

let seq = 0;
const uid = () => `sef${++seq}`;
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const msgOf = (e) => (e && typeof e.message === 'string' && e.message) || 'This change could not be applied.';

export const TOKEN_HELP = `Tokens: ${TEXT_TOKENS.map((t) => `{${t}}`).join(', ')} (notice hours, phone, address).`;

export const ASSET_FILES = Object.freeze(['logo.jpg', 'dish-inasal.jpg', 'dish-spicypork.jpg', 'dish-lengua.jpg', 'dish-teriyaki.jpg']);

const LINK_KINDS = [
  ['page', 'A page of this site'],
  ['system', 'A built-in page'],
  ['url', 'A web address, phone or email'],
  ['anchor', 'A section of this page'],
];
const LINK_FIELD = { page: 'pageId', system: 'key', url: 'href', anchor: 'sectionId' };
const SYSTEM_LABELS = { home: 'Home', menu: 'Menu', weekly: 'Weekly meals', login: 'Sign in', register: 'Create account', orders: 'Your orders', account: 'Your account', cart: 'Cart' };
const BLOCK_LABELS = { p: 'Paragraph', h2: 'Heading', h3: 'Small heading', ul: 'Bulleted list', ol: 'Numbered list', quote: 'Quote' };

const humanize = (v) => String(v).replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase());

/** Scrolls to and focuses the input under `root` whose data-path matches `path` (exactly, else the nearest one). */
export function focusField(root, path) {
  if (!root || !path) return null;
  const els = [...root.querySelectorAll('[data-path]')];
  const target = nearestPath(els.map((e) => e.dataset.path), path);
  if (!target) return null;
  const el = els.find((e) => e.dataset.path === target);
  if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  if (!el.disabled) el.focus({ preventScroll: true });
  return el;
}

/** The default image chooser until the media library exists: the bundled files under /assets. */
export function pickAssetMedia() {
  return new Promise((resolve) => {
    let picked = null;
    let dialog = null;
    const choose = (file) => { picked = { asset: `/assets/${file}` }; dialog.close(picked); };
    dialog = openDialog({
      title: 'Choose an image',
      wide: true,
      body: h('div', { class: 'site-editor' },
        h('ul', { class: 'se-asset-grid', 'aria-label': 'Images' }, ASSET_FILES.map((file) => h('li', null,
          h('button', { type: 'button', class: 'se-asset', onClick: () => choose(file) },
            h('img', { src: `/assets/${file}`, alt: '', loading: 'lazy' }),
            h('span', null, file)))))),
      actions: [{ label: 'Cancel' }],
      onClose: () => resolve(picked),
    });
  });
}

// ---------- shared pieces ----------

function errorEl(id) { return h('div', { class: 'field-error', id: `${id}-err`, role: 'alert' }); }

/**
 * Calls `apply(v)`; on a throw shows the message in `err` and returns false. After a successful change
 * the field is checked with the shared validator (when `spec` is given) and any problem is shown as a
 * non-blocking warning: the value stays applied, the publish check will report it too.
 */
function attempt(apply, err, v, spec, path) {
  try { apply(v); } catch (e) { err.textContent = msgOf(e); err.classList.remove('se-warn'); return false; }
  const warning = spec ? fieldWarning(spec, v, path) : '';
  err.textContent = warning;
  err.classList.toggle('se-warn', !!warning);
  return true;
}

function labelEl(id, text, spec) {
  return h('label', { for: id }, text, spec?.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null);
}

function describe(input, id, hasHelp) {
  input.setAttribute('aria-describedby', [hasHelp ? `${id}-help` : null, `${id}-err`].filter(Boolean).join(' '));
}

function hintText(spec, opts, isText) {
  return [spec.help, opts.help, isText && opts.tokens ? TOKEN_HELP : null].filter(Boolean).join(' ');
}

/** Options for nested controls: same media picker, ops and targets; own label, path and onChange. */
function childOpts(opts, label, path, onChange) {
  return { ...opts, label, path, onChange, help: undefined, counter: false, optionLabels: undefined, onRemove: undefined };
}

// ---------- entry point ----------

export function fieldControl(spec, value, opts = {}) {
  const o = { pickMedia: pickAssetMedia, ...opts, label: opts.label ?? spec.label ?? '' };
  switch (spec.type) {
    case 'string': case 'text': return textControl(spec, value, o);
    case 'richtext': return richtextControl(spec, value, o);
    case 'media': return mediaControl(spec, value, o);
    case 'link': return linkControl(spec, value, o);
    case 'color': return colorControl(spec, value, o);
    case 'enum': return enumControl(spec, value, o);
    case 'bool': return boolControl(spec, value, o);
    case 'int': return intControl(spec, value, o);
    case 'list': return listControl(spec, value, o);
    case 'object': return objectControl(spec, value, o);
    default: return h('p', { class: 'hint' }, `${o.label}: this kind of field cannot be edited here.`);
  }
}

// ---------- string / text ----------

function textControl(spec, value, opts) {
  const id = uid();
  const max = spec.max ?? LIMITS.string;
  const attrs = { id, maxlength: max, 'data-path': opts.path, disabled: opts.disabled, 'aria-required': spec.required ? 'true' : null };
  const input = spec.type === 'text'
    ? h('textarea', { ...attrs, rows: 3 }, value ?? '')
    : h('input', { ...attrs, type: 'text', value: value ?? '' });
  const help = hintText(spec, opts, true);
  const counter = opts.counter ? h('div', { class: 'hint se-counter', 'aria-live': 'polite' }, counterText(value, max)) : null;
  const err = errorEl(id);
  describe(input, id, !!help);
  input.addEventListener('input', () => {
    if (counter) counter.textContent = counterText(input.value, max);
    attempt(opts.onChange, err, input.value, spec, opts.path);
  });
  return h('div', { class: 'field se-field' }, labelEl(id, opts.label, spec), input, counter, help ? h('div', { class: 'hint', id: `${id}-help` }, help) : null, err);
}

// ---------- enum / bool / int ----------

function enumControl(spec, value, opts) {
  const id = uid();
  const current = value ?? spec.default ?? '';
  const labels = opts.optionLabels || {};
  const blank = !spec.required && spec.default === undefined;
  const select = h('select', { id, 'data-path': opts.path, disabled: opts.disabled },
    blank ? h('option', { value: '' }, '—') : null,
    (spec.values || []).map((v) => h('option', { value: v, selected: v === current }, labels[v] ?? humanize(v))));
  if (!blank && !(spec.values || []).includes(current)) select.selectedIndex = -1;
  const help = hintText(spec, opts, false);
  const err = errorEl(id);
  describe(select, id, !!help);
  let last = select.value;
  select.addEventListener('change', () => {
    const v = select.value === '' ? undefined : select.value;
    // A choice that was refused goes back, so the control never shows a value the document does not hold.
    if (attempt(opts.onChange, err, v, spec, opts.path)) last = select.value; else select.value = last;
  });
  return h('div', { class: 'field se-field' }, labelEl(id, opts.label, spec), select, help ? h('div', { class: 'hint', id: `${id}-help` }, help) : null, err);
}

function boolControl(spec, value, opts) {
  const id = uid();
  const box = h('input', { id, type: 'checkbox', 'data-path': opts.path, checked: value === undefined ? spec.default === true : !!value, disabled: opts.disabled });
  const help = hintText(spec, opts, false);
  const err = errorEl(id);
  describe(box, id, !!help);
  box.addEventListener('change', () => { if (!attempt(opts.onChange, err, box.checked, spec, opts.path)) box.checked = !box.checked; });
  return h('div', { class: 'se-field se-check' },
    h('div', { class: 'field-check' }, box, labelEl(id, opts.label, spec)),
    help ? h('div', { class: 'hint', id: `${id}-help` }, help) : null, err);
}

function intControl(spec, value, opts) {
  const id = uid();
  const input = h('input', { id, type: 'number', step: 1, inputmode: 'numeric', min: spec.min ?? null, max: spec.max ?? null, value: value ?? spec.default ?? '', 'data-path': opts.path, disabled: opts.disabled });
  const help = hintText(spec, opts, false);
  const err = errorEl(id);
  describe(input, id, !!help);
  input.addEventListener('input', () => {
    const r = parseIntField(input.value, spec);
    if (r.error) { err.textContent = r.error; return; }
    attempt(opts.onChange, err, r.value, spec, opts.path);
  });
  return h('div', { class: 'field se-field' }, labelEl(id, opts.label, spec), input, help ? h('div', { class: 'hint', id: `${id}-help` }, help) : null, err);
}

// ---------- color ----------

function colorControl(spec, value, opts) {
  const id = uid();
  const start = normalizeHex(value ?? '') || '#000000';
  const text = h('input', { id, type: 'text', class: 'se-hex', value: value ?? '', maxlength: 7, spellcheck: 'false', autocomplete: 'off', 'data-path': opts.path, disabled: opts.disabled });
  const swatch = h('input', { type: 'color', class: 'se-swatch', value: start, 'aria-label': `${opts.label}: colour picker`, 'data-path': opts.path, disabled: opts.disabled });
  const err = errorEl(id);
  describe(text, id, false);
  swatch.addEventListener('input', () => {
    const v = normalizeHex(swatch.value);
    if (!v) return;
    text.value = v;
    attempt(opts.onChange, err, v, spec, opts.path);
  });
  text.addEventListener('input', () => {
    const v = normalizeHex(text.value);
    if (!v) { err.textContent = 'Use a colour like #3f5b40.'; return; }
    swatch.value = v;
    attempt(opts.onChange, err, v, spec, opts.path);
  });
  text.addEventListener('blur', () => { const v = normalizeHex(text.value); if (v) text.value = v; });
  return h('div', { class: 'field se-field' }, labelEl(id, opts.label, spec), h('div', { class: 'se-color' }, text, swatch), err);
}

// ---------- link ----------

function linkControl(spec, value, opts) {
  const id = uid();
  const targets = opts.linkTargets || { pages: [], sections: [] };
  let link = isPlain(value) && LINK_FIELD[value.kind] ? { ...value } : null;
  const err = errorEl(id);
  const second = h('div', { class: 'se-link-target' });
  const kind = h('select', { id, 'data-path': joinPath(opts.path, 'kind'), disabled: opts.disabled },
    h('option', { value: '' }, spec.required ? 'Choose…' : 'No link'),
    LINK_KINDS.map(([k, l]) => h('option', { value: k, selected: link?.kind === k }, l)));
  describe(kind, id, false);
  const apply = (v) => { if (attempt(opts.onChange, err, v, spec, opts.path)) { link = v; return true; } return false; };

  function renderSecond() {
    clear(second);
    if (!link) return;
    const sid = uid();
    const field = LINK_FIELD[link.kind];
    const path = joinPath(opts.path, field);
    let control;
    if (link.kind === 'url') {
      control = h('input', { id: sid, type: 'text', inputmode: 'url', maxlength: LIMITS.href, value: link.href ?? '', 'data-path': path, disabled: opts.disabled, placeholder: 'https://' });
      control.addEventListener('input', () => {
        apply({ kind: 'url', href: control.value });
      });
    } else {
      const choices = link.kind === 'page' ? targets.pages.map((p) => [p.id, p.title])
        : link.kind === 'anchor' ? targets.sections.map((s) => [s.id, s.label])
          : SYSTEM_LINK_KEYS.map((k) => [k, SYSTEM_LABELS[k] || humanize(k)]);
      const cur = link[field];
      if (cur && !choices.some(([v]) => v === cur)) choices.unshift([cur, `(missing: ${cur})`]);
      control = h('select', { id: sid, 'data-path': path, disabled: opts.disabled }, choices.map(([v, l]) => h('option', { value: v, selected: v === cur }, l)));
      control.addEventListener('change', () => { const prev = link[field]; if (!apply({ kind: link.kind, [field]: control.value })) control.value = prev; });
    }
    const label = { page: 'Page', system: 'Built-in page', url: 'Address', anchor: 'Section' }[link.kind];
    append(second, h('div', { class: 'field se-field' }, h('label', { for: sid }, label), control));
  }

  kind.addEventListener('change', () => {
    const k = kind.value;
    const prev = link?.kind ?? '';
    if (!k) { if (apply(null)) renderSecond(); else kind.value = prev; return; }
    const v = linkDefault(k, targets);
    if (!v) { err.textContent = k === 'anchor' ? 'There is no section to link to.' : 'There is no page to link to.'; kind.value = prev; return; }
    if (apply(v)) renderSecond(); else kind.value = prev;
  });
  renderSecond();
  return h('fieldset', { class: 'se-group se-link' },
    h('legend', null, opts.label, spec.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    h('div', { class: 'field se-field' }, h('label', { for: id }, 'Links to'), kind),
    second, err);
}

// ---------- media ----------

function mediaControl(spec, value, opts) {
  const id = uid();
  let media = isPlain(value) ? { ...value } : null;
  const err = errorEl(id);
  const thumb = h('div', { class: 'se-thumb' });
  const altInput = h('input', { id, type: 'text', maxlength: LIMITS.alt, 'data-path': joinPath(opts.path, 'alt'), disabled: opts.disabled || !media, value: media?.alt ?? '' });
  const remove = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled || !media, onClick: () => {
    // Inside a list the item itself goes (with the list's confirm), never leaving an empty slot.
    if (typeof opts.onRemove === 'function') { opts.onRemove(); return; }
    if (attempt(opts.onChange, err, null, spec, opts.path)) { media = null; refresh(); }
  } }, 'Remove');
  const choose = h('button', {
    type: 'button', class: 'btn btn-ghost btn-sm', 'data-path': opts.path, disabled: opts.disabled,
    onClick: async () => {
      let picked;
      try { picked = await opts.pickMedia(); } catch (e) { err.textContent = msgOf(e); return; }
      if (!picked) return;
      const next = { ...picked };
      if (media?.alt && !next.alt) next.alt = media.alt;
      if (attempt(opts.onChange, err, next, spec, opts.path)) { media = next; refresh(); }
    },
  }, 'Choose…');
  describe(altInput, id, false);
  altInput.addEventListener('input', () => {
    if (!media) return;
    const next = { ...media };
    if (altInput.value) next.alt = altInput.value; else delete next.alt;
    if (attempt(opts.onChange, err, next, spec, opts.path)) media = next;
  });
  function refresh() {
    const src = mediaSrc(media);
    clear(thumb);
    append(thumb, src ? h('img', { src, alt: '' }) : h('span', { class: 'hint' }, media ? 'Preview not available' : 'No image chosen'));
    altInput.disabled = opts.disabled || !media;
    altInput.value = media?.alt ?? '';
    remove.disabled = opts.disabled || !media;
  }
  refresh();
  return h('fieldset', { class: 'se-group se-media' },
    h('legend', null, opts.label, spec.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    h('div', { class: 'se-media-row' }, thumb, h('div', { class: 'se-media-actions' }, choose, remove)),
    h('div', { class: 'field se-field' }, h('label', { for: id }, 'Alt text'), altInput, h('div', { class: 'hint' }, 'Describes the image for people who cannot see it.')),
    err);
}

// ---------- rich text ----------

function richtextControl(spec, value, opts) {
  const id = uid();
  let blocks = (Array.isArray(value) ? value : []).map(blockToEditable);
  const err = errorEl(id);
  const list = h('div', { class: 'se-blocks' });
  const emit = () => attempt(opts.onChange, err, blocks.map(editableToBlock), spec, opts.path);
  const addBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-path': opts.path, disabled: opts.disabled, onClick: () => { blocks.push({ type: 'p', text: '', bold: false, italic: false, link: null }); emit(); render(blocks.length - 1); } }, '+ Add block');

  function blockRow(b, i) {
    const bp = joinPath(opts.path, i);
    const isList = b.type === 'ul' || b.type === 'ol';
    const runPath = isList ? joinPath(bp, 'children.0.0') : joinPath(bp, 'children.0');
    const tid = uid(); const xid = uid(); const bid = uid(); const iid = uid();
    const type = h('select', { id: tid, 'data-path': joinPath(bp, 'type'), disabled: opts.disabled },
      RICH_BLOCKS.map((t) => h('option', { value: t, selected: t === b.type }, BLOCK_LABELS[t] || t)));
    type.addEventListener('change', () => { b.type = type.value; emit(); render(i, 'select'); });
    const area = h('textarea', { id: xid, rows: isList ? 4 : 3, 'data-path': joinPath(bp, 'children'), disabled: opts.disabled, maxlength: spec.max ?? LIMITS.richtext }, b.text);
    area.addEventListener('input', () => { b.text = area.value; emit(); });
    const flag = (fid, name, label) => {
      const box = h('input', { id: fid, type: 'checkbox', checked: b[name], 'data-path': joinPath(runPath, name), disabled: opts.disabled });
      box.addEventListener('change', () => { b[name] = box.checked; emit(); });
      return h('span', { class: 'field-check se-flag' }, box, h('label', { for: fid }, label));
    };
    const linkArea = h('div', { class: 'se-block-link' });
    const renderLink = () => {
      clear(linkArea);
      if (!b.link) {
        append(linkArea, h('button', { type: 'button', class: 'link-btn', disabled: opts.disabled, onClick: () => { b.link = { kind: 'system', key: SYSTEM_LINK_KEYS[0] }; emit(); renderLink(); } }, 'Make this block a link'));
        return;
      }
      append(linkArea,
        fieldControl({ type: 'link', label: 'Block link', required: true }, b.link, childOpts(opts, 'Block link', joinPath(runPath, 'link'), (v) => { b.link = v; const ok = emit(); if (!ok) throw new Error(err.textContent); })),
        h('button', { type: 'button', class: 'link-btn danger', disabled: opts.disabled, onClick: () => { b.link = null; emit(); renderLink(); } }, 'Remove link'));
    };
    renderLink();
    const move = (to) => { const [x] = blocks.splice(i, 1); blocks.splice(to, 0, x); emit(); render(to); };
    return h('fieldset', { class: 'se-item se-block' },
      h('legend', null, `Block ${i + 1}`),
      h('div', { class: 'field se-field' }, h('label', { for: tid }, 'Block type'), type),
      h('div', { class: 'field se-field' }, h('label', { for: xid }, isList ? 'List items, one per line' : 'Text'), area),
      h('div', { class: 'se-flags', role: 'group', 'aria-label': 'Formatting for the whole block' }, flag(bid, 'bold', 'Bold'), flag(iid, 'italic', 'Italic')),
      linkArea,
      h('div', { class: 'se-item-tools' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled || i === 0, 'aria-label': `Move block ${i + 1} up`, onClick: () => move(i - 1) }, '↑'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled || i === blocks.length - 1, 'aria-label': `Move block ${i + 1} down`, onClick: () => move(i + 1) }, '↓'),
        h('button', {
          type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled, 'aria-label': `Remove block ${i + 1}`,
          onClick: async () => {
            if (b.text.trim() && !(await confirmDialog({ title: 'Remove this block?', message: 'Its text will be removed. You can undo this.', confirmLabel: 'Remove', danger: true }))) return;
            blocks.splice(i, 1); emit(); render(Math.min(i, blocks.length - 1));
          },
        }, 'Remove')));
  }

  function render(focusIndex, focusSel = 'textarea') {
    clear(list);
    append(list, blocks.length ? blocks.map(blockRow) : h('p', { class: 'hint' }, 'No text yet.'));
    if (Number.isInteger(focusIndex) && focusIndex >= 0) list.querySelectorAll('.se-block')[focusIndex]?.querySelector(focusSel)?.focus();
  }
  render();
  const help = hintText(spec, opts, true);
  return h('fieldset', { class: 'se-group se-rich' },
    h('legend', null, opts.label, spec.required ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null),
    help ? h('div', { class: 'hint' }, help) : null,
    list, addBtn, err);
}

// ---------- object ----------

function objectFields(spec, current, opts, onField) {
  return Object.entries(spec.fields || {}).map(([k, f]) => fieldControl(f, current?.[k], childOpts(opts, f.label ?? humanize(k), joinPath(opts.path, k), (v) => onField(k, v))));
}

function objectControl(spec, value, opts) {
  let current = isPlain(value) ? { ...value } : undefined;
  const body = h('div', { class: 'se-group-body' });
  const err = errorEl(uid());
  const onField = (k, v) => {
    if (opts.ops && current !== undefined) opts.ops.set(joinPath(opts.path, k), v);
    else {
      const next = { ...(current || {}) };
      if (v === undefined) delete next[k]; else next[k] = v;
      opts.onChange(next);
    }
    if (current === undefined) current = {};
    if (v === undefined) delete current[k]; else current[k] = v;
  };
  function render() {
    clear(body);
    if (current === undefined && !spec.required) {
      append(body, h('button', {
        type: 'button', class: 'btn btn-ghost btn-sm', 'data-path': opts.path, disabled: opts.disabled,
        onClick: () => { const v = starterValue(spec); if (attempt(opts.onChange, err, v, spec, opts.path)) { current = v; render(); } },
      }, `+ Add ${String(opts.label).toLowerCase()}`));
      return;
    }
    append(body, objectFields(spec, current, opts, onField));
    if (!spec.required && !opts.bare) {
      append(body, h('button', {
        type: 'button', class: 'link-btn danger', disabled: opts.disabled,
        onClick: () => { if (attempt(opts.onChange, err, undefined, spec, opts.path)) { current = undefined; render(); } },
      }, `Remove ${String(opts.label).toLowerCase()}`));
    }
  }
  render();
  if (opts.bare) return h('div', { class: 'se-object' }, body, err);
  return h('fieldset', { class: 'se-group' }, h('legend', null, opts.label), body, err);
}

// ---------- list ----------

const itemTitle = (item) => {
  if (!isPlain(item)) return '';
  const t = item.title ?? item.label ?? item.heading ?? item.name ?? item.question ?? item.value ?? item.caption ?? '';
  return typeof t === 'string' ? t : '';
};

function listControl(spec, value, opts) {
  const max = Math.min(spec.maxItems ?? LIMITS.listItems, LIMITS.listItems);
  const itemLabel = spec.of?.label || 'Item';
  let items = Array.isArray(value) ? value.slice() : [];
  const err = errorEl(uid());
  const body = h('div', { class: 'se-items' });
  const count = h('span', { class: 'hint se-count' });
  const ops = opts.ops;
  const listed = () => ops && Array.isArray(ops.get(opts.path));
  const reread = () => { if (listed()) items = ops.get(opts.path).slice(); };

  const addBtn = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', 'data-path': opts.path, onClick: () => add() }, `+ Add ${itemLabel.toLowerCase()}`);

  async function add() {
    if (items.length >= max) { err.textContent = `This list can have at most ${max} items.`; return; }
    let item;
    if (typeof spec.make === 'function') item = spec.make();
    else if (spec.of?.type === 'media') {
      try { item = await opts.pickMedia(); } catch (e) { err.textContent = msgOf(e); return; }
      if (!item) return;
    } else item = starterValue(spec.of);
    const ok = attempt(() => {
      if (listed()) ops.addItem(opts.path, item);
      else opts.onChange([...items, item]);
    }, err);
    if (!ok) return;
    if (listed()) reread(); else items = [...items, item];
    render(items.length - 1);
  }

  function move(i, to) {
    const ok = attempt(() => {
      if (listed()) ops.moveItem(opts.path, i, to);
      else { const next = items.slice(); const [x] = next.splice(i, 1); next.splice(to, 0, x); opts.onChange(next); }
    }, err);
    if (!ok) return;
    if (listed()) reread(); else { const [x] = items.splice(i, 1); items.splice(to, 0, x); }
    render(to);
  }

  async function remove(i) {
    const name = itemTitle(items[i]) || `${itemLabel} ${i + 1}`;
    if (!(await confirmDialog({ title: `Remove ${itemLabel.toLowerCase()}?`, message: `Remove “${name}”? You can undo this.`, confirmLabel: 'Remove', danger: true }))) return;
    const ok = attempt(() => {
      if (listed()) ops.removeItem(opts.path, i);
      else opts.onChange(items.filter((_, j) => j !== i));
    }, err);
    if (!ok) return;
    if (listed()) reread(); else items = items.filter((_, j) => j !== i);
    render(Math.min(i, items.length - 1));
  }

  function itemRow(item, i) {
    const ip = joinPath(opts.path, i);
    const setItem = (v) => {
      if (listed()) ops.set(ip, v);
      else { const next = items.slice(); next[i] = v; opts.onChange(next); }
      items[i] = v;
    };
    const label = `${itemLabel} ${i + 1}`;
    const content = spec.of?.type === 'object'
      ? objectControl(spec.of, item, { ...childOpts(opts, label, ip, setItem), bare: true })
      : fieldControl(spec.of || {}, item, { ...childOpts(opts, label, ip, setItem), onRemove: () => remove(i) });
    return h('fieldset', { class: 'se-item', 'data-item': String(i) },
      h('legend', null, label, itemTitle(item) ? h('span', { class: 'se-item-name' }, ` — ${itemTitle(item)}`) : null),
      content,
      h('div', { class: 'se-item-tools' },
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled || i === 0, 'aria-label': `Move ${label} up`, onClick: () => move(i, i - 1) }, '↑'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled || i === items.length - 1, 'aria-label': `Move ${label} down`, onClick: () => move(i, i + 1) }, '↓'),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', disabled: opts.disabled, 'aria-label': `Remove ${label}`, onClick: () => remove(i) }, 'Remove')));
  }

  function render(focusIndex) {
    clear(body);
    append(body, items.length ? items.map(itemRow) : h('p', { class: 'hint' }, 'Nothing here yet.'));
    count.textContent = `${items.length} of ${max}`;
    addBtn.disabled = opts.disabled || items.length >= max;
    if (Number.isInteger(focusIndex) && focusIndex >= 0) {
      const row = body.querySelector(`[data-item="${focusIndex}"]`);
      row?.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled])')?.focus();
    }
  }
  render();
  return h('fieldset', { class: 'se-group se-list' },
    h('legend', null, opts.label, ' ', count),
    spec.help ? h('div', { class: 'hint' }, spec.help) : null,
    body, h('div', { class: 'se-list-foot' }, addBtn), err);
}
