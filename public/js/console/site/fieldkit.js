// Pure helpers for the editor's settings panel: dotted paths, the rich text <-> textarea mapping,
// colour and number parsing. No DOM, so Node tests can import it.

import { SYSTEM_LINK_KEYS, validateValue } from '../../site/content/schema.js';

const LIST_BLOCKS = new Set(['ul', 'ol']);

/** `base.key`, or just `key` when there is no base. */
export const joinPath = (base, key) => (base === '' || base === undefined || base === null ? String(key) : `${base}.${key}`);

const isAncestor = (a, b) => b.startsWith(`${a}.`);

/**
 * The path among `paths` that best matches `target`: the exact path, else the deepest ancestor of it,
 * else the first descendant of it (a link field is reached through its `kind` select), else null.
 */
export function nearestPath(paths, target) {
  if (!target) return null;
  const list = [...paths];
  if (list.includes(target)) return target;
  let best = null;
  for (const p of list) if (isAncestor(p, target) && (!best || p.length > best.length)) best = p;
  if (best) return best;
  return list.find((p) => isAncestor(target, p)) || null;
}

const runsOf = (block) => {
  const kids = Array.isArray(block?.children) ? block.children : [];
  return LIST_BLOCKS.has(block?.type) ? kids.flatMap((k) => (Array.isArray(k) ? k : [])) : kids.filter((k) => k && !Array.isArray(k));
};

/**
 * One rich text block as the panel edits it: `{ type, text, bold, italic, link }`. Formatting applies
 * to the block's whole inline run, so a flag is on only when every run has it. List items become lines.
 */
export function blockToEditable(block) {
  const type = block?.type || 'p';
  const runs = runsOf(block);
  const kids = Array.isArray(block?.children) ? block.children : [];
  const text = LIST_BLOCKS.has(type)
    ? kids.map((item) => (Array.isArray(item) ? item.map((r) => r?.text ?? '').join('') : '')).join('\n')
    : runs.map((r) => r.text ?? '').join('');
  const all = (flag) => runs.length > 0 && runs.every((r) => r[flag] === true);
  const linked = runs.find((r) => r.link);
  return { type, text, bold: all('bold'), italic: all('italic'), link: linked ? linked.link : null };
}

/** The model block for an edited block. In a list each non-blank line is one item. */
export function editableToBlock({ type, text, bold, italic, link }) {
  const run = (t) => {
    const r = { text: t };
    if (bold) r.bold = true;
    if (italic) r.italic = true;
    if (link) r.link = link;
    return r;
  };
  const value = String(text ?? '');
  if (LIST_BLOCKS.has(type)) {
    const lines = value.split(/\r?\n/).filter((l) => l.trim() !== '');
    return { type, children: lines.map((l) => [run(l)]) };
  }
  return { type, children: [run(value)] };
}

/** `#rrggbb` in lowercase from `#rgb`, `#rrggbb` or the same without `#`; null when it is not a colour. */
export function normalizeHex(input) {
  if (typeof input !== 'string') return null;
  let v = input.trim().toLowerCase();
  if (!v.startsWith('#')) v = `#${v}`;
  if (/^#[0-9a-f]{3}$/.test(v)) v = `#${v[1]}${v[1]}${v[2]}${v[2]}${v[3]}${v[3]}`;
  return /^#[0-9a-f]{6}$/.test(v) ? v : null;
}

/** `{ value }` for a whole number inside the spec's bounds, else `{ error }` worded like the validator. */
export function parseIntField(raw, spec = {}) {
  const s = String(raw ?? '').trim();
  if (!/^-?\d+$/.test(s)) return { error: 'Must be a whole number.' };
  const n = Number(s);
  if (spec.min !== undefined && n < spec.min) return { error: `Must be at least ${spec.min}.` };
  if (spec.max !== undefined && n > spec.max) return { error: `Must be at most ${spec.max}.` };
  return { value: n };
}

export const counterText = (value, max) => `${String(value ?? '').length}/${max}`;

/** A starting link of `kind`, aimed at the first available target; null when there is none. */
export function linkDefault(kind, targets = {}) {
  switch (kind) {
    case 'page': return targets.pages?.length ? { kind, pageId: targets.pages[0].id } : null;
    case 'system': return { kind, key: SYSTEM_LINK_KEYS[0] };
    case 'url': return { kind, href: '' };
    case 'anchor': return targets.sections?.length ? { kind, sectionId: targets.sections[0].id } : null;
    default: return null;
  }
}

/**
 * A new value for a field the person adds (an optional button, a list item): the spec's default,
 * else a placeholder that satisfies `required`. Media and optional links stay unset (undefined).
 */
export function starterValue(spec) {
  if (!spec) return undefined;
  if (spec.default !== undefined) return structuredClone(spec.default);
  switch (spec.type) {
    case 'object': {
      const out = {};
      for (const [k, f] of Object.entries(spec.fields || {})) {
        if (!f.required && f.default === undefined) continue;
        const v = starterValue(f);
        if (v !== undefined) out[k] = v;
      }
      return out;
    }
    case 'string': case 'text': return spec.required ? 'New item' : '';
    case 'richtext': return [{ type: 'p', children: [{ text: '' }] }];
    case 'link': return spec.required ? { kind: 'system', key: SYSTEM_LINK_KEYS[0] } : undefined;
    case 'int': return spec.min ?? 0;
    case 'bool': return false;
    case 'enum': return spec.values?.[0];
    case 'list': return [];
    default: return undefined;
  }
}

/** True when two media values point at the same file (the same library item, or the same bundled asset). */
export function sameMedia(a, b) {
  if (!a || !b) return false;
  if (a.mediaId !== undefined || b.mediaId !== undefined) return a.mediaId === b.mediaId;
  return typeof a.asset === 'string' && a.asset === b.asset;
}

/**
 * The value a media field takes after the picker returned `picked`. Re-picking the same file keeps the
 * alt text written for it here; a different file brings its own alt text (from the library), or none,
 * so the description of the previous image never stays on a new one.
 */
export function pickedMedia(prev, picked) {
  const next = { ...picked };
  if (sameMedia(prev, picked) && prev.alt) next.alt = prev.alt;
  else if (!next.alt) delete next.alt;
  return next;
}

/** The validator's message for `path` or a value inside it ('' when the value is fine). Never throws. */
export function fieldWarning(spec, value, path) {
  const errors = {};
  validateValue(spec, value, path, errors);
  const key = Object.keys(errors).find((k) => k === path || k.startsWith(`${path}.`));
  return key ? errors[key] : '';
}

export const STALE_SECTION = 'This panel is out of date — reselect the section.';
export const STALE_PAGE = 'This panel is out of date — reselect the page.';

/**
 * Wraps an editor for a panel that addresses the document by index. Before every write it checks each
 * `[path, id]` anchor (for example `pages.0.sections.2.id` must still be the panel's section id) and throws
 * `message` when one no longer matches, so a stale panel can never edit a different section or page.
 */
export function guardedEditor(editor, anchors, message = STALE_SECTION) {
  const check = () => {
    for (const [path, id] of anchors) if (editor.get(path) !== id) throw new Error(message);
  };
  const write = (name) => (...args) => { check(); return editor[name](...args); };
  return {
    get doc() { return editor.doc; },
    get: (path) => editor.get(path),
    page: (id) => editor.page(id),
    set: write('set'),
    addItem: write('addItem'),
    removeItem: write('removeItem'),
    moveItem: write('moveItem'),
    toggleHidden: write('toggleHidden'),
    setPageStatus: write('setPageStatus'),
  };
}
