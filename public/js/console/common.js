import { h, mount, debounce } from '../core/dom.js';
import { get } from '../core/api.js';
import { buildForm, openDialog, dataTable, pager, spinner, empty, errorBox, toast, toastError, combobox } from '../core/ui.js';

/** Searchable, sortable, paginated list. `load(query)` must resolve to { rows, total, page, pageSize }. */
export function listView({ load, columns, filters = [], searchPlaceholder = 'Search', onRow, pageSize = 20, initialSort, extras = [], emptyText = 'Nothing here yet.', caption }) {
  const s = { page: 1, q: '', sort: initialSort || null };
  const tableHost = h('div', { class: 'list-body' });
  const search = searchPlaceholder === null ? null : h('input', { class: 'search', type: 'search', placeholder: searchPlaceholder, 'aria-label': searchPlaceholder, onInput: debounce((e) => { s.q = e.target.value.trim(); s.page = 1; reload(); }) });
  for (const f of filters) f.el.addEventListener('change', () => { s.page = 1; reload(); });
  async function reload() {
    mount(tableHost, spinner());
    try {
      const q = { q: s.q || undefined, page: s.page, pageSize, sort: s.sort?.key, dir: s.sort?.dir };
      for (const f of filters) q[f.name] = f.el.value || undefined;
      const data = await load(q);
      if (!data.rows.length && s.page > 1) { s.page = 1; return reload(); }
      mount(tableHost,
        data.rows.length ? dataTable({ columns, rows: data.rows, onRow, sort: s.sort, caption, onSort: (key, dir) => { s.sort = { key, dir }; reload(); } }) : empty(emptyText),
        data.total > pageSize ? pager({ page: data.page, pageSize: data.pageSize, total: data.total, onPage: (p) => { s.page = p; reload(); } }) : null);
    } catch (e) { mount(tableHost, errorBox(e)); }
  }
  const toolbar = h('div', { class: 'toolbar' }, search, ...filters.map((f) => f.label ? h('label', { class: 'tb-label' }, f.label, f.el) : f.el), h('span', { class: 'spacer' }), ...extras);
  reload();
  return { el: h('div', null, toolbar, tableHost), reload };
}
export const selectEl = (name, label, options, { all = 'All' } = {}) => ({ name, label, el: h('select', { 'aria-label': label }, h('option', { value: '' }, all), options.map((o) => (typeof o === 'string' ? h('option', { value: o }, o) : h('option', { value: o.value }, o.label)))) });

/** Schema-driven create/edit dialog. */
export function formDialog({ title, fields, values = {}, lookups = {}, partial = false, labels, hints, skip, submitLabel = 'Save', onSubmit, wide, after }) {
  const f = buildForm(fields, { values, lookups, partial, labels, hints, skip });
  const err = h('div', { class: 'alert alert-error', role: 'alert', hidden: true });
  openDialog({ title, wide, body: [err, f.el, after ? after(f) : null], actions: [
    { label: 'Cancel' },
    { label: submitLabel, kind: 'btn-primary', onClick: async () => {
      f.showErrors({}); err.hidden = true;
      try { await onSubmit(f.read(), f); } catch (e) { if (e.details && typeof e.details === 'object') f.showErrors(e.details); err.textContent = e.message; err.hidden = false; throw e; }
    } },
  ] });
  return f;
}
export async function options(endpoint, label, { value = (r) => r.id, q = {} } = {}) {
  const d = await get(endpoint, { pageSize: 100, ...q });
  return d.rows.map((r) => ({ value: value(r), label: label(r) }));
}

/**
 * A lookup that queries the server as the person types, for tables that outgrow a dropdown.
 *
 * Preloading the first hundred rows works until the hundred-and-first customer is added, and
 * then it fails quietly: the record exists, the picker simply never offers it. This asks the
 * server for matches instead, so the size of the table stops mattering. Every endpoint used
 * here declares searchable columns in server/core/resources.js, so `q` is already handled.
 *
 * Pass the result as a form lookup (buildForm renders a combobox for it), or to picker() below.
 */
export function remoteLookup({ endpoint, label, value = (r) => r.id, query = {}, pageSize = 20, initialLabel, placeholder }) {
  return {
    initialLabel,
    placeholder,
    search: async (term) => {
      const d = await get(endpoint, { ...query, q: term || undefined, pageSize });
      return (d.rows || []).map((r) => ({ value: value(r), label: label(r) }));
    },
    // Supplies the label for an id a form already holds; one request, and only when editing.
    resolve: async (id) => { try { const r = await get(`${endpoint}/${id}`); return r ? label(r) : null; } catch { return null; } },
  };
}

/** A standalone search-as-you-type picker, for the repeated line rows that are not form fields. */
export function picker({ endpoint, label, value, query, ariaLabel, placeholder, initialValue = null, onChange }) {
  const lk = remoteLookup({ endpoint, label, value, query });
  const c = combobox({ search: lk.search, resolve: lk.resolve, initialValue, placeholder, onChange });
  if (ariaLabel) c.input.setAttribute('aria-label', ariaLabel);
  return c;
}
export const copyButton = (text, label = 'Copy') => h('button', { class: 'btn btn-ghost btn-sm', type: 'button', onClick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Copy failed. Select the text and copy it manually.', 'error'); } } }, label);
export const row2 = (pairs) => h('dl', { class: 'dl' }, pairs.filter(Boolean).flatMap(([k, v]) => [h('dt', null, k), h('dd', null, v ?? '\u2014')]));
export const section = (title, ...kids) => h('section', { class: 'panel' }, title ? h('h2', null, title) : null, ...kids);
export const kpi = (label, value, sub) => h('div', { class: 'kpi' }, h('div', { class: 'kpi-label' }, label), h('div', { class: 'kpi-value' }, value), sub ? h('div', { class: 'kpi-sub' }, sub) : null);
export function tabs(items, initial = 0) {
  const host = h('div', { class: 'tab-panel' }); const bar = h('div', { class: 'tabs tabs-inline', role: 'tablist' });
  const btns = items.map((it, i) => h('button', { type: 'button', role: 'tab', class: 'tab', 'aria-selected': 'false', onClick: () => show(i) }, it.label));
  const show = (i) => { btns.forEach((b, j) => b.setAttribute('aria-selected', String(i === j))); mount(host, spinner()); Promise.resolve().then(() => items[i].render()).then((n) => mount(host, n)).catch((e) => mount(host, errorBox(e))); };
  bar.append(...btns); show(initial);
  return h('div', null, bar, host);
}
export { h, mount, toast, toastError };
