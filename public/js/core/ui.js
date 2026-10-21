import { h, mount, clear, append, debounce } from './dom.js';
import { describeError } from './api.js';

// ---- Toasts (polite live region) ----
let toastHost;
export function toast(message, kind = 'ok') {
  if (!toastHost) { toastHost = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }); document.body.append(toastHost); }
  const t = h('div', { class: `toast toast-${kind}` }, message);
  toastHost.append(t);
  setTimeout(() => { t.classList.add('toast-out'); setTimeout(() => t.remove(), 250); }, kind === 'error' ? 6500 : 3500);
}
export const toastError = (e) => toast(describeError(e), 'error');

// ---- Dialogs (native <dialog>: focus trap, Esc to close, labelled) ----
export function openDialog({ title, body, actions = [], wide = false, onClose }) {
  const dlg = h('dialog', { class: `dlg${wide ? ' dlg-wide' : ''}`, 'aria-labelledby': 'dlg-title' });
  const close = (v) => { dlg.close(); dlg.remove(); if (onClose) onClose(v); };
  append(dlg, [
    h('header', { class: 'dlg-head' }, h('h2', { id: 'dlg-title' }, title), h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Close', onClick: () => close() }, '\u00D7')),
    h('div', { class: 'dlg-body' }, body),
    actions.length ? h('footer', { class: 'dlg-foot' }, actions.map((a) => h('button', { type: 'button', class: `btn ${a.kind || 'btn-ghost'}`, onClick: async (ev) => { const b = ev.currentTarget; b.disabled = true; try { const keep = await a.onClick?.(close); if (keep !== false && a.close !== false) close(a.value); } catch (e) { toastError(e); } finally { b.disabled = false; } } }, a.label))) : null,
  ]);
  dlg.addEventListener('cancel', () => { dlg.remove(); if (onClose) onClose(); });
  document.body.append(dlg);
  dlg.showModal();
  return { close, el: dlg };
}
export function confirmDialog({ title, message, confirmLabel = 'Confirm', danger = false, extra = null }) {
  return new Promise((resolve) => {
    let done = false; const finish = (v) => { if (!done) { done = true; resolve(v); } };
    openDialog({ title, body: [h('p', null, message), extra], onClose: () => finish(false), actions: [
      { label: 'Cancel', onClick: () => { finish(false); } },
      { label: confirmLabel, kind: danger ? 'btn-danger' : 'btn-primary', onClick: () => { finish(true); } },
    ] });
  });
}

// ---- Small components ----
export const spinner = (text = 'Loading\u2026') => h('div', { class: 'loading', role: 'status' }, h('span', { class: 'spin', 'aria-hidden': 'true' }), text);
export const empty = (text) => h('div', { class: 'empty' }, text);
export const errorBox = (e) => h('div', { class: 'alert alert-error', role: 'alert' }, describeError(e));
export const badge = (text, kind) => h('span', { class: `badge${kind ? ` badge-${kind}` : ''}` }, text);
export const STATUS_KIND = { Pending: 'gray', Confirmed: 'blue', Preparing: 'amber', Packed: 'amber', 'Out for Delivery': 'blue', Delivered: 'green', Paid: 'green', Cancelled: 'red', Refunded: 'amber', Unpaid: 'red', 'Partially paid': 'amber', 'Paid in full': 'green', Received: 'green', Ordered: 'blue' };
export const statusBadge = (s) => badge(s, STATUS_KIND[s]);

export function pager({ page, pageSize, total, onPage }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  return h('nav', { class: 'pager', 'aria-label': 'Pagination' },
    h('span', { class: 'muted' }, total ? `${(page - 1) * pageSize + 1}\u2013${Math.min(total, page * pageSize)} of ${total}` : '0 results'),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: page <= 1, onClick: () => onPage(page - 1) }, 'Previous'),
    h('span', null, `Page ${page} of ${pages}`),
    h('button', { class: 'btn btn-ghost btn-sm', type: 'button', disabled: page >= pages, onClick: () => onPage(page + 1) }, 'Next'));
}

/** columns: [{ key, label, render?(row), sortKey?, num? }] */
export function dataTable({ columns, rows, rowKey, onRow, sort, onSort, caption }) {
  const head = h('tr', null, columns.map((c) => {
    const active = sort && c.sortKey && sort.key === c.sortKey;
    return h('th', { scope: 'col', class: c.num ? 'num' : '', 'aria-sort': active ? (sort.dir === 'desc' ? 'descending' : 'ascending') : null },
      c.sortKey && onSort ? h('button', { class: 'th-btn', type: 'button', onClick: () => onSort(c.sortKey, active && sort.dir === 'asc' ? 'desc' : 'asc') }, c.label, active ? (sort.dir === 'desc' ? ' \u25BE' : ' \u25B4') : '') : c.label);
  }));
  const body = rows.map((r) => h('tr', { class: onRow ? 'clickable' : '', tabindex: onRow ? 0 : null, onClick: onRow ? () => onRow(r) : null, onKeydown: onRow ? (e) => { if (e.key === 'Enter') onRow(r); } : null },
    columns.map((c) => h('td', { class: c.num ? 'num' : '', 'data-label': c.label }, c.render ? c.render(r) : r[c.key] ?? ''))));
  return h('div', { class: 'table-wrap' }, h('table', { class: 'tbl' }, caption ? h('caption', { class: 'sr-only' }, caption) : null, h('thead', null, head), h('tbody', null, body)));
}

export function stepper({ value, min = 1, max = 1000, label, onChange }) {
  const input = h('input', { class: 'step-input', type: 'number', inputmode: 'numeric', min, max, value, 'aria-label': label });
  const set = (n) => { n = Math.max(min, Math.min(max, Math.round(Number(n) || min))); input.value = n; onChange(n); };
  input.addEventListener('change', () => set(input.value));
  return h('div', { class: 'stepper' },
    h('button', { type: 'button', class: 'step-btn', 'aria-label': `Decrease ${label}`, onClick: () => set(Number(input.value) - 1) }, '\u2212'), input,
    h('button', { type: 'button', class: 'step-btn', 'aria-label': `Increase ${label}`, onClick: () => set(Number(input.value) + 1) }, '+'));
}


// ---- Search-as-you-type picker ----
let comboSeq = 0;
/**
 * A picker over a record set too large to preload. `search(term)` is called as the person
 * types and resolves to [{ value, label }]; nothing is fetched up front beyond the first page.
 *
 * Built on a native <datalist> so the keyboard, touch and screen-reader behaviour comes from
 * the browser instead of hand-rolled ARIA, and so it needs no new CSS.
 *
 * The chosen id lives in input.dataset.lookupValue, which is how buildForm reads it: the
 * visible text is a label, never the value sent to the server. Text that matches no record
 * leaves that empty, so a half-typed name cannot be submitted as an id.
 *
 * `resolve(value)` is optional and supplies the label for a value the form already holds
 * (editing an existing record). That pair is remembered permanently, so a later search that
 * does not happen to include it cannot silently clear a valid selection.
 */
export function combobox({ id, placeholder = 'Type to search…', search, initialValue = null, initialLabel = null, resolve, onChange }) {
  const listId = `cb${++comboSeq}`;
  const input = h('input', { id, type: 'text', list: listId, placeholder, autocomplete: 'off' });
  const list = h('datalist', { id: listId });
  const note = h('div', { class: 'hint' });
  let matches = new Map();
  const sticky = new Map();

  const has = (text) => matches.has(text) || sticky.has(text);
  const idOf = (text) => (matches.has(text) ? matches.get(text) : sticky.get(text));

  const settle = () => {
    const picked = input.value && has(input.value) ? idOf(input.value) : null;
    // Remember every label that resolved. Choosing an option puts its full label in the box,
    // and searching for that whole label usually matches nothing on the server, so without this
    // the next search would quietly clear a selection the person had just made.
    if (picked !== null && picked !== undefined) sticky.set(input.value, picked);
    input.dataset.lookupValue = picked === null || picked === undefined ? '' : String(picked);
    input.setAttribute('aria-invalid', input.value && !input.dataset.lookupValue ? 'true' : 'false');
    if (onChange) onChange(input.dataset.lookupValue ? Number(input.dataset.lookupValue) : null);
  };

  input.dataset.lookupValue = initialValue === null || initialValue === undefined ? '' : String(initialValue);
  if (initialLabel) { sticky.set(initialLabel, initialValue); input.value = initialLabel; }
  else if (input.dataset.lookupValue && resolve) {
    resolve(initialValue).then((label) => { if (label) { sticky.set(label, initialValue); input.value = label; } }).catch(() => { /* leave the box empty; the person can search */ });
  }

  const run = debounce(async () => {
    try {
      const rows = await search(input.value.trim());
      matches = new Map(rows.map((r) => [r.label, r.value]));
      mount(list, rows.map((r) => h('option', { value: r.label })));
      note.textContent = rows.length ? '' : 'No matches — try fewer words.';
      settle();
    } catch { note.textContent = 'Could not load matches.'; }
  }, 250);

  // Only search while the text does not already identify a record: once something is chosen,
  // re-querying with its full label is a wasted round trip that can return nothing.
  input.addEventListener('input', () => { settle(); if (!input.dataset.lookupValue) run(); });
  input.addEventListener('focus', () => { if (!matches.size) run(); });
  return { el: h('div', null, input, list, note), input };
}

// ---- Schema-driven form ----
let uid = 0;
export function buildForm(fields, { values = {}, lookups = {}, partial = false, labels = {}, hints = {}, skip = [] } = {}) {
  const inputs = {}; const errEls = {};
  const rows = fields.filter((f) => !skip.includes(f.name)).map((f) => {
    const id = `f${++uid}`; let input; let control = null;
    const v = values[f.name];
    if (f.type === 'bool') input = h('input', { type: 'checkbox', id, checked: v === undefined ? f.default === true : !!v });
    else if (f.type === 'enum' || lookups[f.name]) {
      const lk = lookups[f.name];
      if (lk && !Array.isArray(lk) && typeof lk.search === 'function') {
        // A lookup over a table too large to preload: search the server as the person types.
        const c = combobox({ id, search: lk.search, resolve: lk.resolve, initialValue: v ?? null, initialLabel: lk.initialLabel || null, placeholder: lk.placeholder });
        input = c.input; control = c.el;
      } else {
        const opts = Array.isArray(lk) ? lk : f.values.map((x) => ({ value: x, label: x }));
        input = h('select', { id }, !f.required || partial ? h('option', { value: '' }, '\u2014') : h('option', { value: '' }, 'Select\u2026'), opts.map((o) => h('option', { value: String(o.value), selected: v !== undefined && String(v) === String(o.value) }, o.label)));
      }
    } else if (f.type === 'text') input = h('textarea', { id, rows: 3, maxlength: f.max || null }, v ?? '');
    else {
      const t = { int: 'number', decimal: 'number', date: 'date', datetime: 'datetime-local', email: 'email' }[f.type] || 'text';
      input = h('input', { id, type: t, step: f.type === 'decimal' ? 'any' : f.type === 'int' ? '1' : null, min: f.min ?? null, max: f.type === 'string' ? null : f.max ?? null, maxlength: f.type === 'string' ? f.max || null : null, value: v === undefined || v === null ? '' : f.type === 'date' && String(v).length > 10 ? String(v).slice(0, 10) : v });
    }
    inputs[f.name] = { el: input, f };
    const err = h('div', { class: 'field-error', id: `${id}-err`, role: 'alert' }); errEls[f.name] = err;
    input.setAttribute('aria-describedby', `${id}-err`);
    return h('div', { class: f.type === 'bool' ? 'field field-check' : 'field' },
      h('label', { for: id }, labels[f.name] || f.name.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()), f.required && !partial ? h('span', { class: 'req', 'aria-hidden': 'true' }, ' *') : null), control || input, hints[f.name] ? h('div', { class: 'hint' }, hints[f.name]) : null, err);
  });
  const read = () => {
    const out = {};
    for (const [name, { el, f }] of Object.entries(inputs)) {
      // A combobox shows a label but submits the id it resolved to; unmatched text stays empty
      // so a half-typed name is never sent as a record id.
      let raw = el.dataset && el.dataset.lookupValue !== undefined ? el.dataset.lookupValue
        : f.type === 'bool' ? el.checked : el.value;
      if (f.type !== 'bool' && raw === '') { if (f.nullable && partial) out[name] = null; continue; }
      if (partial && values[name] !== undefined && String(values[name] ?? '') === String(raw) && f.type !== 'bool') continue;
      if (partial && f.type === 'bool' && !!values[name] === raw) continue;
      if (f.type === 'int' || f.type === 'decimal' || (lookups[name] && f.type === 'int')) raw = Number(raw);
      else if (f.type === 'datetime') raw = new Date(raw).toISOString();
      out[name] = raw;
    }
    return out;
  };
  const showErrors = (details) => {
    for (const e of Object.values(errEls)) e.textContent = '';
    for (const [k, msg] of Object.entries(details || {})) if (errEls[k] && typeof msg === 'string') errEls[k].textContent = msg;
  };
  return { el: h('div', { class: 'form-grid' }, rows), read, showErrors, inputs };
}
export { h, mount, clear, append };
