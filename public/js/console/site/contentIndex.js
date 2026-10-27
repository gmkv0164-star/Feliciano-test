// The Content screen's index: every piece of text in a site document (section fields, rich text,
// alt text, page titles and search listings, site settings, navigation, checkout and the system-page
// wording), each with where it lives and the editor link that opens it. Pure: no DOM.
//
// An entry is { pageId, pageTitle, sectionId, sectionLabel, fieldLabel, path, value, href }:
//   path   the full dotted document path of the value
//   href   `#/website?page=<pageId>&select=<sectionId>|<path>`; inside a section the path is relative
//          to its settings (as the preview frame names fields), otherwise it is the full document path
//          and sectionId is empty.

import { SECTION_TYPES, COPY_KEYS, settingsSpec } from '../../site/content/index.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** The plain text of a rich text value: blocks on their own lines, list items on their own lines. */
export function richTextPlain(blocks) {
  if (!Array.isArray(blocks)) return '';
  const runs = (kids) => (Array.isArray(kids) ? kids.map((r) => (isPlain(r) && typeof r.text === 'string' ? r.text : '')).join('') : '');
  return blocks.map((b) => {
    if (!isPlain(b) || !Array.isArray(b.children)) return '';
    return b.type === 'ul' || b.type === 'ol' ? b.children.map(runs).join('\n') : runs(b.children);
  }).filter(Boolean).join('\n');
}

export function editHref(pageId, sectionId, path) {
  const q = new URLSearchParams();
  if (pageId) q.set('page', pageId);
  q.set('select', `${sectionId}|${path}`);
  return `#/website?${q.toString()}`;
}

/** Text values under `value` per field spec `spec`, as [relativePath, label, text]. */
function textsOf(spec, value, rel, label, out) {
  if (!spec) return out;
  switch (spec.type) {
    case 'string': case 'text':
      if (typeof value === 'string' && value.trim()) out.push([rel, label, value]);
      break;
    case 'richtext': {
      const t = richTextPlain(value);
      if (t.trim()) out.push([rel, label, t]);
      break;
    }
    case 'media':
      if (isPlain(value) && typeof value.alt === 'string' && value.alt.trim()) out.push([`${rel}.alt`, `${label}: alt text`, value.alt]);
      break;
    case 'object':
      if (isPlain(value)) {
        for (const [k, f] of Object.entries(spec.fields || {})) textsOf(f, value[k], rel ? `${rel}.${k}` : k, rel ? `${label} › ${f.label || k}` : f.label || k, out);
      }
      break;
    case 'list':
      if (Array.isArray(value)) value.forEach((item, i) => textsOf(spec.of, item, `${rel}.${i}`, `${label} ${i + 1}`, out));
      break;
    default: break;
  }
  return out;
}

const sectionTitle = (s) => SECTION_TYPES[s.type]?.label || s.type;

/** Every text in `doc`, in reading order: pages and their sections, then the site-wide texts. */
export function contentEntries(doc) {
  const out = [];
  if (!isPlain(doc)) return out;
  const pages = Array.isArray(doc.pages) ? doc.pages : [];
  const add = (page, sectionId, sectionLabel, fieldLabel, path, value, select) => out.push({
    pageId: page?.id || '', pageTitle: page?.title || 'Whole site', sectionId, sectionLabel, fieldLabel, path, value,
    href: editHref(page?.id || '', sectionId, select ?? path),
  });

  pages.forEach((page, pi) => {
    const base = `pages.${pi}`;
    for (const [k, label] of [['title', 'Page title'], ['seo.title', 'Search title'], ['seo.description', 'Search description']]) {
      const v = k === 'title' ? page.title : page.seo?.[k.slice(4)];
      if (typeof v === 'string' && v.trim()) add(page, '', 'Page settings', label, `${base}.${k}`, v);
    }
    if (typeof page.seo?.image?.alt === 'string' && page.seo.image.alt.trim()) add(page, '', 'Page settings', 'Share image: alt text', `${base}.seo.image.alt`, page.seo.image.alt);
    (page.sections || []).forEach((s, si) => {
      const spec = settingsSpec(s.type);
      if (!spec) return;
      for (const [rel, label, text] of textsOf(spec, s.settings, '', '', [])) {
        add(page, s.id, sectionTitle(s), label, `${base}.sections.${si}.settings.${rel}`, text, rel);
      }
    });
  });

  const site = (group, label, path, value) => { if (typeof value === 'string' && value.trim()) add(null, '', group, label, path, value); };
  const st = isPlain(doc.settings) ? doc.settings : {};
  site('Site settings', 'Site name', 'settings.siteName', st.siteName);
  site('Site settings', 'Tagline', 'settings.tagline', st.tagline);
  site('Site settings', 'Logo: alt text', 'settings.logo.alt', st.logo?.alt);
  site('Site settings', 'Browser tab icon: alt text', 'settings.favicon.alt', st.favicon?.alt);
  site('Announcement', 'Announcement', 'settings.announcement.text', st.announcement?.text);

  const nav = isPlain(doc.navigation) ? doc.navigation : {};
  (Array.isArray(nav.header) ? nav.header : []).forEach((item, i) => {
    site('Navigation', `Header menu item ${i + 1}`, `navigation.header.${i}.label`, item?.label);
    (Array.isArray(item?.children) ? item.children : []).forEach((c, j) => site('Navigation', `Header menu item ${i + 1} › sub-menu item ${j + 1}`, `navigation.header.${i}.children.${j}.label`, c?.label));
  });
  const footer = isPlain(nav.footer) ? nav.footer : {};
  (Array.isArray(footer.columns) ? footer.columns : []).forEach((col, i) => {
    site('Navigation', `Footer column ${i + 1}: heading`, `navigation.footer.columns.${i}.heading`, col?.heading);
    (Array.isArray(col?.links) ? col.links : []).forEach((l, j) => site('Navigation', `Footer column ${i + 1} › link ${j + 1}`, `navigation.footer.columns.${i}.links.${j}.label`, l?.label));
  });
  site('Navigation', 'Footer text', 'navigation.footer.text', footer.text);

  const co = isPlain(doc.checkout) ? doc.checkout : {};
  (Array.isArray(co.methods) ? co.methods : []).forEach((m, i) => site('Checkout', `${m?.method}: instructions`, `checkout.methods.${i}.instructions`, m?.instructions));
  site('Checkout', 'Checkout note', 'checkout.note', co.note);

  const copy = isPlain(doc.copy) ? doc.copy : {};
  for (const [key, def] of Object.entries(COPY_KEYS)) {
    const own = copy[key];
    site('Wording', def.label, `copy.${key}`, typeof own === 'string' && own !== '' ? own : def.default);
  }
  return out;
}

/** The entries whose text, field, section or page contains every word of `query` (any case). */
export function searchContent(entries, query) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries.filter((e) => {
    const hay = `${e.value}\n${e.fieldLabel}\n${e.sectionLabel}\n${e.pageTitle}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** Up to `width` characters of `text` around the first match of `query`, with … where it was cut. */
export function snippet(text, query, width = 90) {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (t.length <= width) return t;
  const first = String(query || '').toLowerCase().split(/\s+/).find(Boolean) || '';
  const at = Math.max(0, first ? t.toLowerCase().indexOf(first) : 0);
  let start = Math.max(0, at - Math.floor(width / 3));
  start = Math.min(start, t.length - width);
  return `${start > 0 ? '…' : ''}${t.slice(start, start + width)}${start + width < t.length ? '…' : ''}`;
}
