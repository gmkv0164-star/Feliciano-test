// Non-blocking advice about a site document. Pure ES module. Errors are validateDocument's job.

import { SECTION_TYPES } from './registry.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const sub = (path, key) => (path === '' ? String(key) : `${path}.${key}`);
const isMedia = (v) => isPlain(v) && (v.mediaId !== undefined || typeof v.asset === 'string');
const HEX = /^#[0-9a-f]{6}$/;
/** Keys whose pictures are decoration, so they need no description. */
const NO_ALT_KEYS = new Set(['backgroundImage', 'favicon']);
/** Types whose item list is an optional extra, so an empty list is normal. */
const OPTIONAL_ITEMS = new Set(['contact']);

function luminance(hex) {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
}
/** WCAG contrast ratio of two #rrggbb colours, 1 to 21. */
export function contrastRatio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

export function documentWarnings(doc) {
  const out = [];
  const warn = (path, message) => out.push({ path, message, level: 'warning' });
  if (!isPlain(doc)) return out;
  const pages = Array.isArray(doc.pages) ? doc.pages : [];
  const notLive = new Map(pages.filter((p) => isPlain(p) && p.status !== 'published').map((p) => [p.id, p]));
  // Sections visitors never see: hidden ones, and every section of a page that is not published.
  const unseen = new Set();
  for (const p of pages) {
    if (!isPlain(p) || !Array.isArray(p.sections)) continue;
    for (const s of p.sections) if (isPlain(s) && (s.hidden === true || p.status !== 'published')) unseen.add(s.id);
  }

  const colors = doc.theme && doc.theme.colors;
  if (isPlain(colors) && HEX.test(colors.text)) {
    for (const bg of ['background', 'surface']) {
      if (!HEX.test(colors[bg])) continue;
      const r = contrastRatio(colors.text, colors[bg]);
      if (r < 4.5) warn('theme.colors.text', `Text is hard to read on the ${bg} colour (contrast ${r.toFixed(1)} to 1; aim for 4.5 or more).`);
    }
  }

  // Pictures without a description, and links to pages that are not published or to hidden sections.
  const walk = (v, path, key, parent) => {
    if (Array.isArray(v)) { v.forEach((x, i) => walk(x, sub(path, i), key, parent)); return; }
    if (!isPlain(v)) return;
    if (isMedia(v)) {
      const own = typeof v.alt === 'string' && v.alt.trim() !== '';
      const sibling = parent && typeof parent.alt === 'string' && parent.alt.trim() !== '';
      if (!own && !sibling && !NO_ALT_KEYS.has(key)) warn(path, 'This picture has no description for people who cannot see it.');
      return;
    }
    if (v.kind === 'page' && typeof v.pageId === 'string' && notLive.has(v.pageId)) {
      warn(path, `This links to "${notLive.get(v.pageId).title}", which is not published.`);
    }
    if (v.kind === 'anchor' && typeof v.sectionId === 'string' && unseen.has(v.sectionId)) {
      warn(path, 'This links to a hidden section, so the live site shows it as plain text (or leaves the menu item out).');
    }
    for (const [k, x] of Object.entries(v)) walk(x, sub(path, k), k, v);
  };
  walk(doc.settings, 'settings', '', null);
  walk(doc.navigation, 'navigation', '', null);

  pages.forEach((page, i) => {
    if (!isPlain(page)) return;
    const pp = sub('pages', i);
    const sections = Array.isArray(page.sections) ? page.sections : [];
    sections.forEach((s, j) => {
      if (!isPlain(s)) return;
      const sp = sub(sub(pp, 'sections'), j);
      walk(s.settings, sub(sp, 'settings'), '', null);
      walk(s.style, sub(sp, 'style'), '', null);
      if (s.hidden) return;
      const def = SECTION_TYPES[s.type];
      const settings = isPlain(s.settings) ? s.settings : {};
      if (def && def.fields.heading && (typeof settings.heading !== 'string' || settings.heading.trim() === '')) warn(sub(sub(sp, 'settings'), 'heading'), 'This heading is empty.');
      if (def && def.items && !OPTIONAL_ITEMS.has(s.type) && Array.isArray(settings.items) && settings.items.length === 0) warn(sub(sub(sp, 'settings'), 'items'), 'Every item has been removed, so this section shows nothing.');
    });
  });

  const homeIndex = pages.findIndex((p) => isPlain(p) && doc.settings && p.id === doc.settings.homepageId);
  if (homeIndex >= 0) {
    const home = pages[homeIndex];
    if (Array.isArray(home.sections) && home.sections.every((s) => s && s.hidden)) warn(sub(sub('pages', homeIndex), 'sections'), 'Every section on the homepage is hidden, so visitors see an empty page.');
  }
  return out;
}
