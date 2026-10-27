// The editor's document model. Pure ES module, no DOM: a versioned site document plus undo/redo,
// structural operations and dirty tracking. Every public operation is one undo step (except `set`
// on the same path inside COALESCE_MS, which merges), fires `onChange(doc)` and leaves a document
// that the content validator accepts. `doc` and `page()` return the live objects: callers must not mutate them. A failed operation throws and leaves the document untouched.

import {
  SECTION_TYPES, SYSTEM_PAGES, LIMITS, RESERVED_SLUGS, SLUG_RE, ID_RE, newId, settingsSpec,
} from '../../site/content/index.js';

const MAX_HISTORY = 100;
const COALESCE_MS = 600;
const STATUSES = ['published', 'hidden', 'archived'];
const FIXED_TYPES = new Set(Object.values(SYSTEM_PAGES).map((p) => p.fixed).filter(Boolean));
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

const isObj = (v) => v !== null && typeof v === 'object';
const clone = (v) => structuredClone(v);

function segments(path) {
  const parts = String(path).split('.');
  if (!parts.length || parts.some((p) => p === '' || UNSAFE.has(p))) throw new Error(`Invalid path: ${path}`);
  return parts.map((p) => (/^\d+$/.test(p) ? Number(p) : p));
}

function collectIds(node, out = new Set()) {
  if (Array.isArray(node)) node.forEach((n) => collectIds(n, out));
  else if (isObj(node)) {
    if (typeof node.id === 'string') out.add(node.id);
    Object.values(node).forEach((v) => collectIds(v, out));
  }
  return out;
}

/** The field spec of the value at `segs` (document-root path), or null when it is not inside section settings. */
function specAt(doc, segs) {
  if (segs[0] !== 'pages' || segs[2] !== 'sections' || segs[4] !== 'settings') return null;
  const section = doc.pages?.[segs[1]]?.sections?.[segs[3]];
  let spec = section ? settingsSpec(section.type) : null;
  for (const seg of segs.slice(5)) {
    if (!spec) return null;
    if (typeof seg === 'number') spec = spec.type === 'list' ? spec.of : null;
    else spec = spec.type === 'object' ? spec.fields?.[seg] : null;
  }
  return spec || null;
}

const paragraph = (t) => [{ type: 'p', children: [{ text: t }] }];

/** A new empty value for a field spec: its `default`, else a placeholder that satisfies `required`. */
function blank(spec) {
  if (!spec) return undefined;
  if (spec.default !== undefined) return clone(spec.default);
  switch (spec.type) {
    case 'object': {
      const o = {};
      for (const [k, f] of Object.entries(spec.fields || {})) {
        if (!f.required) continue;
        const v = blank(f);
        if (v !== undefined) o[k] = v;
      }
      return o;
    }
    case 'list': return [];
    case 'string': case 'text': return spec.required ? 'New item' : '';
    case 'richtext': return paragraph('Write something here.');
    case 'int': return spec.min ?? 0;
    case 'bool': return false;
    case 'enum': return spec.values?.[0];
    default: return undefined; // media, link: left unset (optional) until the editor picks one
  }
}

export function createEditor(document, { onChange, now = () => Date.now() } = {}) {
  let doc = clone(document);
  let past = [];
  let future = [];
  let saved = JSON.stringify(doc);
  let last = { key: null, time: 0 }; // the most recent coalescable `set`

  const fire = () => { if (typeof onChange === 'function') onChange(doc); };
  const find = (list, id, what) => {
    const i = (list || []).findIndex((x) => x.id === id);
    if (i < 0) throw new Error(`${what} not found.`);
    return i;
  };
  const pageOf = (id) => {
    const p = doc.pages.find((x) => x.id === id);
    if (!p) throw new Error('Page not found.');
    return p;
  };
  const clampIndex = (i, len) => Math.max(0, Math.min(len, Number.isInteger(i) ? i : len));
  const freshId = () => {
    const used = collectIds(doc);
    let id = newId();
    while (used.has(id)) id = newId();
    return id;
  };

  /** Give a detached copy of a section or page, and every id-bearing array element inside it, fresh unique ids. */
  function reidUnique(copy) {
    const seen = new Set();
    const walk = (n, root, inArr) => {
      if (Array.isArray(n)) return n.forEach((x) => walk(x, false, true));
      if (!isObj(n)) return;
      if ((root || inArr) && typeof n.id === 'string' && ID_RE.test(n.id)) {
        let id = freshId();
        while (seen.has(id)) id = freshId();
        seen.add(id);
        n.id = id;
      }
      Object.values(n).forEach((v) => walk(v, false, false));
    };
    walk(copy, true, false);
  }

  /** Run `fn` as one undoable change. On a throw the document is restored and history untouched. */
  function change(fn, coalesceKey = null) {
    const before = clone(doc);
    let result;
    try { result = fn(); } catch (e) { doc = before; throw e; }
    const t = now();
    const merge = coalesceKey !== null && last.key === coalesceKey && t - last.time <= COALESCE_MS && past.length > 0;
    if (!merge) {
      past.push(before);
      if (past.length > MAX_HISTORY) past.shift();
    }
    last = { key: coalesceKey, time: t };
    future = [];
    fire();
    return result;
  }

  function parent(segs) {
    let node = doc;
    for (const seg of segs.slice(0, -1)) {
      node = isObj(node) ? node[seg] : undefined;
      if (!isObj(node)) throw new Error(`Nothing to change at ${segs.join('.')}.`);
    }
    return node;
  }

  function listAt(path) {
    const segs = segments(path);
    const arr = segs.reduce((n, s) => (isObj(n) ? n[s] : undefined), doc);
    if (!Array.isArray(arr)) throw new Error('That is not a list.');
    return { arr, segs };
  }

  const api = {
    get doc() { return doc; },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; },
    get dirty() { return JSON.stringify(doc) !== saved; },

    page(id) { return doc.pages.find((p) => p.id === id); },

    get(path) {
      return segments(path).reduce((n, s) => (isObj(n) ? n[s] : undefined), doc);
    },

    set(path, value) {
      const segs = segments(path);
      return change(() => {
        const p = parent(segs);
        const key = segs[segs.length - 1];
        if (Array.isArray(p) && (typeof key !== 'number' || key > p.length)) throw new Error(`Nothing to change at ${path}.`);
        p[key] = clone(value);
      }, `set:${path}`);
    },

    // ----- sections -----
    insertSection(pageId, index, type) {
      const def = SECTION_TYPES[type];
      if (!def) throw new Error(`Unknown section type: ${type}`);
      if (FIXED_TYPES.has(type)) throw new Error('That section belongs to a system page.');
      return change(() => {
        const page = pageOf(pageId);
        if (page.sections.length >= LIMITS.sectionsPerPage) throw new Error(`A page can have at most ${LIMITS.sectionsPerPage} sections.`);
        const id = freshId();
        // Same style shape defaultSite() gives its sections.
        const style = { background: 'none', align: 'left', spacing: 'medium', width: 'normal', tone: 'light' };
        page.sections.splice(clampIndex(index, page.sections.length), 0, { id, type, hidden: false, settings: def.defaults(), style });
        return id;
      });
    },

    duplicateSection(pageId, sectionId) {
      return change(() => {
        const page = pageOf(pageId);
        const i = find(page.sections, sectionId, 'Section');
        if (FIXED_TYPES.has(page.sections[i].type)) throw new Error('This section is part of a system page.');
        if (page.sections.length >= LIMITS.sectionsPerPage) throw new Error(`A page can have at most ${LIMITS.sectionsPerPage} sections.`);
        const copy = clone(page.sections[i]);
        reidUnique(copy);
        page.sections.splice(i + 1, 0, copy);
        return copy.id;
      });
    },

    moveSection(pageId, sectionId, toIndex) {
      return change(() => {
        const page = pageOf(pageId);
        const i = find(page.sections, sectionId, 'Section');
        const [s] = page.sections.splice(i, 1);
        page.sections.splice(clampIndex(toIndex, page.sections.length), 0, s);
      });
    },

    removeSection(pageId, sectionId) {
      return change(() => {
        const page = pageOf(pageId);
        const i = find(page.sections, sectionId, 'Section');
        if (FIXED_TYPES.has(page.sections[i].type)) throw new Error('This section is part of a system page.');
        page.sections.splice(i, 1);
      });
    },

    toggleHidden(pageId, sectionId) {
      return change(() => {
        const page = pageOf(pageId);
        const s = page.sections[find(page.sections, sectionId, 'Section')];
        if (FIXED_TYPES.has(s.type)) throw new Error('This section is part of a system page.');
        s.hidden = !s.hidden;
      });
    },

    // ----- lists -----
    /**
     * Without `item`, the new entry is built from the field spec of the list at `path` (inside a section's
     * settings): each field's `default`, or a placeholder for required text, so the document stays valid.
     * When no spec can be found the entry is `{}`.
     */
    addItem(path, item) {
      return change(() => {
        const { arr, segs } = listAt(path);
        const spec = specAt(doc, segs);
        const max = Math.min(spec?.maxItems ?? LIMITS.listItems, LIMITS.listItems);
        if (arr.length >= max) throw new Error(`This list can have at most ${max} items.`);
        let value;
        if (item !== undefined) value = clone(item);
        else {
          const built = spec?.type === 'list' ? blank(spec.of) : undefined;
          value = built === undefined ? {} : built;
        }
        arr.push(value);
        return arr.length - 1;
      });
    },

    removeItem(path, index) {
      return change(() => {
        const { arr } = listAt(path);
        if (!Number.isInteger(index) || index < 0 || index >= arr.length) throw new Error('No such item.');
        arr.splice(index, 1);
      });
    },

    moveItem(path, from, to) {
      return change(() => {
        const { arr } = listAt(path);
        if (!Number.isInteger(from) || from < 0 || from >= arr.length) throw new Error('No such item.');
        const [it] = arr.splice(from, 1);
        arr.splice(clampIndex(to, arr.length), 0, it);
      });
    },

    // ----- pages -----
    addPage({ title, slug } = {}) {
      return change(() => {
        if (typeof title !== 'string' || !title.trim()) throw new Error('Give the page a title.');
        checkSlug(slug);
        if (doc.pages.length >= LIMITS.pages) throw new Error(`A site can have at most ${LIMITS.pages} pages.`);
        const id = freshId();
        doc.pages.push({
          id, slug, title: title.trim(), kind: 'content', status: 'hidden',
          seo: { title: title.trim(), description: '', image: null, noindex: false }, sections: [],
        });
        return id;
      });
    },

    duplicatePage(id) {
      return change(() => {
        const src = pageOf(id);
        if (src.kind === 'system') throw new Error('A system page cannot be duplicated.');
        if (doc.pages.length >= LIMITS.pages) throw new Error(`A site can have at most ${LIMITS.pages} pages.`);
        const copy = clone(src);
        reidUnique(copy);
        copy.title = `${src.title} (copy)`;
        const taken = new Set(doc.pages.map((p) => p.slug));
        let slug = `${src.slug}-copy`;
        for (let n = 2; taken.has(slug); n++) slug = `${src.slug}-copy-${n}`;
        copy.slug = slug;
        copy.status = 'hidden';
        doc.pages.splice(doc.pages.indexOf(src) + 1, 0, copy);
        return copy.id;
      });
    },

    setPageStatus(id, status) {
      return change(() => {
        const page = pageOf(id);
        if (!STATUSES.includes(status)) throw new Error('Unknown page status.');
        if (status !== 'published') {
          if (page.kind === 'system') throw new Error('A system page cannot be hidden or archived.');
          if (doc.settings.homepageId === id) throw new Error('The homepage must stay published. Choose another homepage first.');
        }
        page.status = status;
      });
    },

    /**
     * Deletes a content page. System pages and the homepage stay; so does a page that something else
     * still links to (a page link to it, or an anchor to one of its sections from elsewhere), since
     * the document would no longer be valid. The message says which.
     */
    removePage(id) {
      return change(() => {
        const i = find(doc.pages, id, 'Page');
        const page = doc.pages[i];
        if (page.kind === 'system') throw new Error('A system page cannot be deleted.');
        if (doc.settings.homepageId === id) throw new Error('The homepage cannot be deleted. Choose another homepage first.');
        const own = new Set(page.sections.map((s) => s.id));
        const uses = [];
        const walk = (n, where) => {
          if (Array.isArray(n)) { n.forEach((x) => walk(x, where)); return; }
          if (!isObj(n)) return;
          if ((n.kind === 'page' && n.pageId === id) || (n.kind === 'anchor' && own.has(n.sectionId))) uses.push(where);
          Object.values(n).forEach((v) => walk(v, where));
        };
        walk(doc.navigation, 'the navigation');
        walk(doc.settings, 'the site settings');
        for (const p of doc.pages) if (p !== page) walk(p, `the ${p.title} page`);
        if (uses.length) {
          const named = [...new Set(uses)];
          throw new Error(`${named.join(', ').replace(/^./, (c) => c.toUpperCase())} ${named.length === 1 ? 'links' : 'link'} to this page. Remove those links first, or archive the page instead.`);
        }
        doc.pages.splice(i, 1);
      });
    },

    movePage(id, toIndex) {
      return change(() => {
        const i = find(doc.pages, id, 'Page');
        const [p] = doc.pages.splice(i, 1);
        doc.pages.splice(clampIndex(toIndex, doc.pages.length), 0, p);
      });
    },

    // ----- history -----
    undo() {
      if (!past.length) return;
      future.push(clone(doc));
      doc = past.pop();
      last = { key: null, time: 0 };
      fire();
    },
    redo() {
      if (!future.length) return;
      past.push(clone(doc));
      doc = future.pop();
      last = { key: null, time: 0 };
      fire();
    },

    /** Saving also ends any coalescing run, so the saved state is always reachable by undo. */
    markSaved() { saved = JSON.stringify(doc); last = { key: null, time: 0 }; },

    /** Swap in a newer server draft: history and the saved snapshot restart from it. */
    replaceDocument(next) {
      doc = clone(next);
      past = [];
      future = [];
      last = { key: null, time: 0 };
      saved = JSON.stringify(doc);
      fire();
    },
  };

  function checkSlug(slug) {
    if (typeof slug !== 'string' || !SLUG_RE.test(slug)) throw new Error('The page address may use lowercase letters, numbers and single hyphens only.');
    if (RESERVED_SLUGS.includes(slug)) throw new Error('That page address is reserved. Choose another.');
    if (doc.pages.some((p) => p.slug === slug)) throw new Error('Another page already uses this address.');
  }

  return api;
}
