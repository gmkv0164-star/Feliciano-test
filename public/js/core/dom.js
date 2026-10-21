// Safe DOM construction. Text is always inserted as text nodes (never parsed as HTML), so API data cannot inject markup.
const BOOL_PROPS = new Set(['disabled', 'checked', 'selected', 'required', 'readOnly', 'hidden', 'multiple', 'open']);
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style') throw new Error('Inline styles are blocked by the CSP; use a class.');
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'for') el.htmlFor = v;
    else if (k === 'value') el.value = v;
    else if (BOOL_PROPS.has(k)) el[k] = !!v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  append(el, children);
  return el;
}
export function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}
export const clear = (el) => { while (el.firstChild) el.removeChild(el.firstChild); return el; };
export const mount = (el, ...children) => append(clear(el), children);

const peso = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
export const money = (n) => peso.format(Number(n) || 0);
const peso0f = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP', maximumFractionDigits: 0 });
/** Whole pesos when the amount is a whole number (matches the printed menu); otherwise two decimals. */
export const peso0 = (n) => (Number.isInteger(Number(n)) ? peso0f.format(Number(n)) : peso.format(Number(n) || 0));
export const num = (n, max = 3) => (n === null || n === undefined ? '' : new Intl.NumberFormat('en-PH', { maximumFractionDigits: max }).format(Number(n)));
export const fmtDateTime = (iso) => (iso ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Manila' }).format(new Date(iso)) : '');
export const fmtDate = (iso) => (iso ? new Intl.DateTimeFormat('en-PH', { dateStyle: 'medium', timeZone: 'Asia/Manila' }).format(new Date(iso)) : '');
export const todayKey = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
export const debounce = (fn, ms = 300) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
export const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
