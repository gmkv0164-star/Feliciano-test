// Words for a siteDiff result (./diff.js). The single source of the labels an owner reads: the
// revision summary (diffSummary) and the console's grouped diff view (diffGroups) both come from
// describeDiff, so neither shows raw keys such as "headingLine1". Pure ES module: no DOM.

import { SECTION_TYPES, COPY_KEYS, settingsSpec } from './registry.js';

const PAGE_META = { title: 'Title', slug: 'Address', status: 'Status', seo: 'Search listing', kind: 'Kind', systemKey: 'System page' };
const SECTION_EXTRA = { style: 'Style', hidden: 'Shown or hidden', type: 'Section type' };

/** "homepageId" -> "Homepage id" */
export function humanize(key) {
  const words = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}
export const sectionTypeLabel = (type) => SECTION_TYPES[type]?.label || humanize(type);
export const sectionFieldLabel = (type, field) => SECTION_EXTRA[field] || settingsSpec(type)?.fields?.[field]?.label || humanize(field);
export const pageMetaLabel = (key) => PAGE_META[key] || humanize(key);
export const themeLabel = (key) => (String(key).startsWith('colors.') ? `Colour: ${humanize(key.slice(7)).toLowerCase()}` : humanize(key));
export const copyLabel = (key) => COPY_KEYS[key]?.label || String(key);
const pageTitle = (title) => (typeof title === 'string' && title ? title : 'Untitled');

/**
 * The diff in labelled form:
 * { addedPages: [title], removedPages: [title],
 *   changedPages: [{ title, changes: [{ verb: 'added'|'removed'|'moved'|'changed'|'details', what, fields? }] }],
 *   settings: [label], theme: [label], navigation: bool, copy: [label], checkout: bool, isEmpty }
 */
export function describeDiff(diff) {
  const empty = { addedPages: [], removedPages: [], changedPages: [], settings: [], theme: [], navigation: false, copy: [], checkout: false, isEmpty: true };
  if (!diff || diff.isEmpty) return empty;
  const pages = diff.pages || {};
  return {
    addedPages: (pages.added || []).map((p) => pageTitle(p.title)),
    removedPages: (pages.removed || []).map((p) => pageTitle(p.title)),
    changedPages: (pages.changed || []).map((p) => {
      const s = p.sections || {};
      const changes = [
        ...(s.changed || []).map((x) => ({ verb: 'changed', what: sectionTypeLabel(x.type), fields: (x.fields || []).map((f) => sectionFieldLabel(x.type, f)) })),
        ...(s.added || []).map((x) => ({ verb: 'added', what: sectionTypeLabel(x.type) })),
        ...(s.removed || []).map((x) => ({ verb: 'removed', what: sectionTypeLabel(x.type) })),
        ...(s.moved || []).map((x) => ({ verb: 'moved', what: sectionTypeLabel(x.type) })),
      ];
      if (p.meta && p.meta.length) changes.push({ verb: 'details', what: 'page details', fields: p.meta.map(pageMetaLabel) });
      return { title: pageTitle(p.title), changes };
    }),
    settings: (diff.settings || []).map(humanize),
    theme: (diff.theme || []).map(themeLabel),
    navigation: !!diff.navigation,
    copy: (diff.copy || []).map(copyLabel),
    checkout: !!diff.checkout,
    isEmpty: false,
  };
}

const changeText = (c) => (c.verb === 'details' ? `${c.what} (${c.fields.join(', ')})`
  : c.fields ? `${c.verb} ${c.what} (${c.fields.join(', ')})` : `${c.verb} ${c.what}`);
const capital = (t) => t[0].toUpperCase() + t.slice(1);

/** Grouped for display: [{ title, items: [{ text, items?: string[] }] }], empty when nothing differs. */
export function diffGroups(diff) {
  const d = describeDiff(diff);
  if (d.isEmpty) return [];
  const groups = [];
  const q = (t) => `“${t}”`;
  const pageItems = [
    ...d.addedPages.map((t) => ({ text: `Added page ${q(t)}` })),
    ...d.removedPages.map((t) => ({ text: `Removed page ${q(t)}` })),
    ...d.changedPages.map((p) => ({ text: `Changed page ${q(p.title)}`, items: p.changes.map((c) => capital(changeText(c))) })),
  ];
  if (pageItems.length) groups.push({ title: 'Pages', items: pageItems });
  if (d.settings.length) groups.push({ title: 'Site settings', items: d.settings.map((text) => ({ text })) });
  if (d.theme.length) groups.push({ title: 'Theme', items: d.theme.map((text) => ({ text })) });
  if (d.navigation) groups.push({ title: 'Navigation', items: [{ text: 'The header or footer links changed' }] });
  if (d.copy.length) groups.push({ title: 'Wording', items: d.copy.map((text) => ({ text })) });
  if (d.checkout) groups.push({ title: 'Checkout', items: [{ text: 'The checkout options changed' }] });
  return groups;
}

/** A short human-readable account of a diff, at most 2,000 characters. */
export function diffSummary(diff) {
  const d = describeDiff(diff);
  if (d.isEmpty) return 'No changes';
  const parts = [];
  for (const p of d.changedPages) parts.push(`${p.title}: ${p.changes.map(changeText).join(', ')}`);
  for (const t of d.addedPages) parts.push(`added page ${t}`);
  for (const t of d.removedPages) parts.push(`removed page ${t}`);
  if (d.settings.length) parts.push(`settings (${d.settings.join(', ')})`);
  if (d.theme.length) parts.push(`theme (${d.theme.join(', ')})`);
  if (d.navigation) parts.push('navigation');
  if (d.copy.length) parts.push(`wording (${d.copy.length} ${d.copy.length === 1 ? 'text' : 'texts'})`);
  if (d.checkout) parts.push('checkout');
  const text = parts.join('; ');
  return text.length <= 2000 ? text : `${text.slice(0, 1997)}...`;
}
