// Whole-document validation for the site document. Pure ES module, shared by the editor and the server.
// Field-level rules live in ./schema.js; this file adds the document shape and the cross-field invariants.

import { validateValue, ID_RE, SLUG_RE, RESERVED_SLUGS, LIMITS } from './schema.js';
import { SECTION_TYPES, STYLE_FIELDS, SYSTEM_PAGES, COPY_KEYS, PAYMENT_METHODS, settingsSpec } from './registry.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sub = (path, key) => (path === '' ? String(key) : `${path}.${key}`);

const label = (l) => l;
const S = (max, more = {}) => ({ type: 'string', label: label('Text'), max, ...more });
const E = (values, more = {}) => ({ type: 'enum', label: label('Choice'), values, required: true, ...more });
const M = { type: 'media', label: 'Image' };
const L = { type: 'link', label: 'Link' };
const BOOL = { type: 'bool', label: 'Yes or no', required: true };

const SETTINGS_SPEC = {
  type: 'object', label: 'Site settings', required: true,
  fields: {
    siteName: S(80, { required: true }),
    tagline: S(160),
    logo: M,
    favicon: M,
    homepageId: S(8, { required: true, pattern: ID_RE, patternMessage: 'Not a valid id.' }),
    announcement: {
      type: 'object', label: 'Announcement', required: true,
      fields: { enabled: BOOL, text: S(200), link: L, tone: E(['info', 'promo', 'warning']) },
    },
  },
};

const color = { type: 'color', label: 'Colour', required: true };
const THEME_SPEC = {
  type: 'object', label: 'Theme', required: true,
  fields: {
    colors: { type: 'object', label: 'Colours', required: true, fields: { primary: color, primaryDark: color, accent: color, background: color, surface: color, text: color, muted: color } },
    fonts: { type: 'object', label: 'Fonts', required: true, fields: { display: E(['display', 'ui', 'serif', 'sans']), ui: E(['display', 'ui', 'serif', 'sans']) } },
    radius: E(['none', 'small', 'medium', 'large']),
    shadow: E(['none', 'soft', 'strong']),
    buttonShape: E(['pill', 'rounded', 'square']),
    density: E(['compact', 'normal', 'airy']),
  },
};

const NAV_ITEM_SPEC = { type: 'object', label: 'Menu item', fields: { id: S(8, { required: true, pattern: ID_RE, patternMessage: 'Not a valid id.' }), label: S(40, { required: true }), link: { ...L, required: true } } };
const COLUMN_SPEC = { type: 'object', label: 'Footer column', fields: { id: NAV_ITEM_SPEC.fields.id, heading: S(40, { required: true }) } };
const FOOTER_SPEC = { type: 'object', label: 'Footer', required: true, fields: { text: S(300), showContact: BOOL } };

const PAGE_SHELL_SPEC = {
  type: 'object', label: 'Page',
  fields: {
    id: S(8, { required: true, pattern: ID_RE, patternMessage: 'Not a valid id.' }),
    title: S(80, { required: true }),
    kind: E(['content', 'system']),
    systemKey: E(Object.keys(SYSTEM_PAGES), { required: false }),
    status: E(['published', 'hidden', 'archived']),
    seo: { type: 'object', label: 'Search listing', required: true, fields: { title: S(70), description: S(160), image: M, noindex: { type: 'bool', label: 'Hide from search', default: false } } },
  },
};

const METHOD_SPEC = { type: 'object', label: 'Payment method', fields: { method: S(40, { required: true }), enabled: BOOL, instructions: S(500) } };
const NOTE_SPEC = S(500);

const TOP_KEYS = ['schemaVersion', 'settings', 'theme', 'navigation', 'pages', 'copy', 'checkout'];
const SECTION_KEYS = ['id', 'type', 'hidden', 'settings', 'style'];

function unknownKeys(allowed, value, path, errors) {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) errors[sub(path, key)] = 'Unknown field.';
}

/** Characters of rich text in `value`, summed across every richtext field the spec describes. */
function richLength(spec, value) {
  if (value === undefined || value === null || !spec) return 0;
  if (spec.type === 'richtext') {
    let n = 0;
    const inline = (r) => { if (isPlain(r) && typeof r.text === 'string') n += r.text.length; };
    for (const block of value) for (const child of block.children || []) { if (Array.isArray(child)) child.forEach(inline); else inline(child); }
    return n;
  }
  if (spec.type === 'object') return Object.entries(spec.fields || {}).reduce((a, [k, f]) => a + richLength(f, value[k]), 0);
  if (spec.type === 'list') return (value || []).reduce((a, item) => a + richLength(spec.of, item), 0);
  return 0;
}

function validateNavItem(raw, path, errors, allowChildren, ids) {
  if (!isPlain(raw)) { errors[path] = 'Must be an object.'; return undefined; }
  const { children, ...own } = raw;
  const out = validateValue(NAV_ITEM_SPEC, own, path, errors);
  if (out && typeof out.id === 'string') {
    if (ids.has(out.id)) errors[sub(path, 'id')] = 'This id is used more than once.';
    ids.add(out.id);
  }
  if (children !== undefined && children !== null) {
    const cp = sub(path, 'children');
    if (!allowChildren) errors[cp] = 'Menus can go two levels deep at most.';
    else if (!Array.isArray(children)) errors[cp] = 'Must be a list.';
    else if (children.length > LIMITS.listItems) errors[cp] = `Must have at most ${LIMITS.listItems} items.`;
    else if (out) out.children = children.map((c, i) => validateNavItem(c, sub(cp, i), errors, false, ids));
  }
  return out;
}

function validateNavigation(raw, errors) {
  const path = 'navigation';
  if (!isPlain(raw)) { errors[path] = 'Must be an object.'; return undefined; }
  unknownKeys(['header', 'footer'], raw, path, errors);
  const ids = new Set();
  const out = {};
  const hp = 'navigation.header';
  if (!Array.isArray(raw.header)) errors[hp] = 'Must be a list.';
  else if (raw.header.length > LIMITS.navTop) errors[hp] = `Must have at most ${LIMITS.navTop} items.`;
  else out.header = raw.header.map((it, i) => validateNavItem(it, sub(hp, i), errors, true, ids));

  const fp = 'navigation.footer';
  if (!isPlain(raw.footer)) { errors[fp] = 'Must be an object.'; return out; }
  const { columns, ...rest } = raw.footer;
  const footer = validateValue(FOOTER_SPEC, rest, fp, errors) || {};
  const cp = sub(fp, 'columns');
  if (!Array.isArray(columns)) errors[cp] = 'Must be a list.';
  else if (columns.length > 6) errors[cp] = 'Must have at most 6 columns.';
  else {
    footer.columns = columns.map((col, i) => {
      const colPath = sub(cp, i);
      if (!isPlain(col)) { errors[colPath] = 'Must be an object.'; return undefined; }
      const { links, ...own } = col;
      const c = validateValue(COLUMN_SPEC, own, colPath, errors) || {};
      const lp = sub(colPath, 'links');
      if (!Array.isArray(links)) errors[lp] = 'Must be a list.';
      else if (links.length > LIMITS.listItems) errors[lp] = `Must have at most ${LIMITS.listItems} items.`;
      else c.links = links.map((l, j) => validateNavItem(l, sub(lp, j), errors, false, ids));
      return c;
    });
  }
  out.footer = footer;
  return out;
}

function validateSection(raw, path, errors) {
  if (!isPlain(raw)) { errors[path] = 'Must be an object.'; return undefined; }
  unknownKeys(SECTION_KEYS, raw, path, errors);
  const out = {};
  const id = validateValue(S(8, { required: true, pattern: ID_RE, patternMessage: 'Not a valid id.' }), raw.id, sub(path, 'id'), errors);
  if (id !== undefined) out.id = id;
  const hidden = validateValue({ type: 'bool', label: 'Hidden', default: false }, raw.hidden, sub(path, 'hidden'), errors);
  out.hidden = hidden === undefined ? false : hidden;

  const def = typeof raw.type === 'string' && has(SECTION_TYPES, raw.type) ? SECTION_TYPES[raw.type] : null;
  if (!def) {
    errors[sub(path, 'type')] = `Unknown section type. Use one of: ${Object.keys(SECTION_TYPES).join(', ')}.`;
    return undefined;
  }
  out.type = def.type;

  const sp = sub(path, 'settings');
  const settings = validateValue(settingsSpec(def.type), raw.settings === undefined ? {} : raw.settings, sp, errors);
  if (settings !== undefined) {
    out.settings = settings;
    if (def.refine) def.refine(settings, sp, errors);
    const used = richLength(settingsSpec(def.type), settings);
    if (used > LIMITS.richtext) errors[path] = `A section holds at most ${LIMITS.richtext} characters of rich text; this one has ${used}.`;
  }

  const style = validateValue(STYLE_FIELDS, raw.style === undefined ? {} : raw.style, sub(path, 'style'), errors);
  if (style !== undefined) {
    out.style = style;
    if (style.background === 'image' && !style.backgroundImage) errors[sub(path, 'style.backgroundImage')] = 'Choose a background image.';
  }
  return out;
}

function validatePages(raw, errors, state) {
  const path = 'pages';
  if (!Array.isArray(raw)) { errors[path] = 'Must be a list of pages.'; return undefined; }
  if (raw.length > LIMITS.pages) { errors[path] = `Must have at most ${LIMITS.pages} pages.`; return undefined; }
  const ids = new Set();
  const slugs = new Set();
  const systemSeen = new Map();
  const reserved = new Set(RESERVED_SLUGS);
  const pages = raw.map((rp, i) => {
    const pp = sub(path, i);
    if (!isPlain(rp)) { errors[pp] = 'Must be an object.'; return undefined; }
    unknownKeys(['id', 'slug', 'title', 'kind', 'systemKey', 'status', 'seo', 'sections'], rp, pp, errors);
    const { sections: rawSections, slug: rawSlug, ...shell } = rp;
    delete shell.slug;
    const page = validateValue(PAGE_SHELL_SPEC, shell, pp, errors) || {};

    if (page.id !== undefined) {
      if (ids.has(page.id)) errors[sub(pp, 'id')] = 'This id is used by another page.';
      ids.add(page.id);
    }

    // slug
    const sp = sub(pp, 'slug');
    const isSystem = page.kind === 'system';
    if (isSystem) {
      const known = typeof page.systemKey === 'string' && has(SYSTEM_PAGES, page.systemKey);
      if (!known) errors[sub(pp, 'systemKey')] = 'A system page needs one of: ' + Object.keys(SYSTEM_PAGES).join(', ') + '.';
      else {
        if (rawSlug !== SYSTEM_PAGES[page.systemKey].slug) errors[sp] = 'The address of a system page cannot change.';
        else page.slug = rawSlug;
        if (systemSeen.has(page.systemKey)) errors[sub(pp, 'systemKey')] = 'This system page appears more than once.';
        systemSeen.set(page.systemKey, i);
        if (page.status === 'archived') errors[sub(pp, 'status')] = 'A system page cannot be archived.';
      }
    } else if (page.kind === 'content') {
      if (rp.systemKey !== undefined && rp.systemKey !== null) errors[sub(pp, 'systemKey')] = 'Only system pages have a system key.';
      if (typeof rawSlug !== 'string' || !SLUG_RE.test(rawSlug) || rawSlug.length > 60) errors[sp] = 'Use lowercase letters, digits and single hyphens (60 characters at most).';
      else if (reserved.has(rawSlug)) errors[sp] = `"${rawSlug}" is reserved for the site itself.`;
      else page.slug = rawSlug;
      delete page.systemKey;
    } else if (typeof rawSlug === 'string') page.slug = rawSlug;
    if (typeof rawSlug === 'string') {
      if (slugs.has(rawSlug)) errors[sp] = 'Another page already uses this address.';
      slugs.add(rawSlug);
    }

    // sections
    const secPath = sub(pp, 'sections');
    if (!Array.isArray(rawSections)) { errors[secPath] = 'Must be a list of sections.'; return page; }
    if (rawSections.length > LIMITS.sectionsPerPage) { errors[secPath] = `Must have at most ${LIMITS.sectionsPerPage} sections.`; return page; }
    const secIds = new Set();
    page.sections = rawSections.map((rs, j) => {
      const s = validateSection(rs, sub(secPath, j), errors);
      if (s && s.id !== undefined) {
        if (secIds.has(s.id)) errors[sub(sub(secPath, j), 'id')] = 'This id is used by another section on the page.';
        secIds.add(s.id);
      }
      return s;
    });
    page.__sectionIds = secIds;

    const ownFixed = isSystem && page.systemKey && has(SYSTEM_PAGES, page.systemKey) ? SYSTEM_PAGES[page.systemKey].fixed : null;
    page.sections.forEach((s, j) => {
      if (s && SECTION_TYPES[s.type].system === 'fixed' && s.type !== ownFixed) errors[sub(sub(secPath, j), 'type')] = 'This section only belongs on its own system page.';
    });
    if (ownFixed) {
      const count = page.sections.filter((s) => s && s.type === ownFixed).length;
      if (count !== 1) errors[secPath] = `This page must keep exactly one "${SECTION_TYPES[ownFixed].label}" section.`;
    }
    return page;
  });

  for (const key of Object.keys(SYSTEM_PAGES)) {
    if (!systemSeen.has(key)) errors[path] = `The "${key}" system page is missing.`;
  }
  state.pages = pages;
  return pages;
}

function checkMethods(raw, allowed, errors) {
  const path = 'checkout.methods';
  if (!Array.isArray(raw)) { errors[path] = 'Must be a list.'; return undefined; }
  const items = raw.map((m, i) => validateValue(METHOD_SPEC, m, sub(path, i), errors));
  const names = items.map((m) => m && m.method);
  const exact = names.length === allowed.length && allowed.every((a) => names.filter((n) => n === a).length === 1);
  if (!exact) errors[path] = `Must list each payment method once: ${allowed.join(', ')}.`;
  else if (!items.some((m) => m && m.enabled === true)) errors[path] = 'At least one payment method must stay enabled.';
  return items;
}

/** Cross-checks every link: pages must exist, anchors must name a section (on the same page when inside one). */
function checkLinks(value, path, pageIds, sectionIdsHere, allSectionIds, errors) {
  if (Array.isArray(value)) { value.forEach((v, i) => checkLinks(v, sub(path, i), pageIds, sectionIdsHere, allSectionIds, errors)); return; }
  if (!isPlain(value)) return;
  if (value.kind === 'page' && typeof value.pageId === 'string' && !has(value, 'systemKey')) {
    if (!pageIds.has(value.pageId)) errors[sub(path, 'pageId')] = 'This page does not exist.';
  } else if (value.kind === 'anchor' && typeof value.sectionId === 'string') {
    const pool = sectionIdsHere || allSectionIds;
    if (!pool.has(value.sectionId)) errors[sub(path, 'sectionId')] = sectionIdsHere ? 'This section is not on the same page.' : 'This section does not exist.';
  }
  for (const [k, v] of Object.entries(value)) {
    if (v !== null && typeof v === 'object') checkLinks(v, sub(path, k), pageIds, sectionIdsHere, allSectionIds, errors);
  }
}

const utf8 = new TextEncoder();
/** Size of the serialised document in UTF-8 bytes, the unit LIMITS.docBytes is counted in (what is sent and stored). */
export function documentBytes(doc) {
  return utf8.encode(JSON.stringify(doc)).length;
}

/**
 * Validates a whole site document. Never throws.
 * Returns { ok, errors: { [dottedPath]: message }, value } where `value` is the cleaned document when ok.
 * `opts.paymentMethods` is the list the document must offer (defaults to PAYMENT_METHODS).
 */
export function validateDocument(doc, opts = {}) {
  const errors = {};
  try {
    const methods = opts.paymentMethods || PAYMENT_METHODS;
    if (!isPlain(doc)) { errors._ = 'The site document must be an object.'; return { ok: false, errors, value: undefined }; }
    if (documentBytes(doc) > LIMITS.docBytes) {
      errors._ = 'The site document is larger than 1 MB.';
      return { ok: false, errors, value: undefined };
    }
    unknownKeys(TOP_KEYS, doc, '', errors);
    if (doc.schemaVersion !== 1) errors.schemaVersion = 'Must be 1.';

    const value = { schemaVersion: 1 };
    value.settings = validateValue(SETTINGS_SPEC, doc.settings, 'settings', errors);
    value.theme = validateValue(THEME_SPEC, doc.theme, 'theme', errors);
    value.navigation = validateNavigation(doc.navigation, errors);
    const state = {};
    value.pages = validatePages(doc.pages, errors, state);

    // copy
    if (doc.copy === undefined || doc.copy === null) value.copy = {};
    else if (!isPlain(doc.copy)) errors.copy = 'Must be an object.';
    else {
      value.copy = {};
      for (const [key, raw] of Object.entries(doc.copy)) {
        if (!has(COPY_KEYS, key)) { errors[`copy.${key}`] = 'Unknown wording key.'; continue; }
        const v = validateValue({ type: 'text', label: COPY_KEYS[key].label, max: 1000 }, raw, `copy.${key}`, errors);
        if (v !== undefined) value.copy[key] = v;
      }
    }

    // checkout
    const co = doc.checkout;
    if (!isPlain(co)) errors.checkout = 'Must be an object.';
    else {
      unknownKeys(['methods', 'note'], co, 'checkout', errors);
      value.checkout = { methods: checkMethods(co.methods, methods, errors) };
      const note = validateValue(NOTE_SPEC, co.note, 'checkout.note', errors);
      if (note !== undefined) value.checkout.note = note;
    }

    // invariants that need the cleaned pages
    const pages = state.pages;
    if (pages && value.settings && typeof value.settings.homepageId === 'string') {
      const home = pages.find((p) => p && p.id === value.settings.homepageId);
      if (!home || home.status !== 'published') errors['settings.homepageId'] = 'The homepage must be a published page.';
    }
    if (value.settings && value.settings.announcement && value.settings.announcement.enabled && !value.settings.announcement.text) {
      errors['settings.announcement.text'] = 'Write the announcement or turn it off.';
    }
    if (pages) {
      const pageIds = new Set(pages.filter((p) => p && p.id).map((p) => p.id));
      const allSections = new Set();
      for (const p of pages) if (p && p.__sectionIds) for (const id of p.__sectionIds) allSections.add(id);
      pages.forEach((p, i) => {
        if (!p) return;
        checkLinks(p.seo, `pages.${i}.seo`, pageIds, p.__sectionIds || null, allSections, errors);
        (p.sections || []).forEach((s, j) => { if (s) checkLinks(s, `pages.${i}.sections.${j}`, pageIds, p.__sectionIds || new Set(), allSections, errors); });
      });
      checkLinks(value.settings, 'settings', pageIds, null, allSections, errors);
      checkLinks(value.navigation, 'navigation', pageIds, null, allSections, errors);
      for (const p of pages) if (p) delete p.__sectionIds;
    }

    const ok = Object.keys(errors).length === 0;
    return { ok, errors, value: ok ? value : undefined };
  } catch {
    errors._ = 'The site document could not be checked.';
    return { ok: false, errors, value: undefined };
  }
}
