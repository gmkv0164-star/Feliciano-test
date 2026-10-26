// A readable account of a siteDiff result (site/content/diff.js), grouped the way a person thinks
// about the site: pages, then site settings, theme, navigation, wording and checkout. Field names
// are shown with the labels the settings panel uses. diffGroups is pure data; renderDiff draws it.

import { h } from '../../core/dom.js';
import { SECTION_TYPES, COPY_KEYS, settingsSpec } from '../../site/content/index.js';

const PAGE_META = { title: 'Title', slug: 'Address', status: 'Status', seo: 'Search listing', kind: 'Kind', systemKey: 'System page' };
const SECTION_EXTRA = { style: 'Style', hidden: 'Shown or hidden', type: 'Section type' };

/** "homepageId" -> "Homepage id" */
export function humanize(key) {
  const words = String(key).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[._-]+/g, ' ').trim().toLowerCase();
  return words ? words[0].toUpperCase() + words.slice(1) : '';
}
const typeLabel = (type) => SECTION_TYPES[type]?.label || humanize(type);
const fieldLabel = (type, field) => SECTION_EXTRA[field] || settingsSpec(type)?.fields?.[field]?.label || humanize(field);
const themeLabel = (key) => (key.startsWith('colors.') ? `Colour: ${humanize(key.slice(7)).toLowerCase()}` : humanize(key));
const copyLabel = (key) => COPY_KEYS[key]?.label || key;
const quoted = (title) => `“${typeof title === 'string' && title ? title : 'Untitled'}”`;

/** [{ title, items: [{ text, items?: string[] }] }], empty when nothing differs. */
export function diffGroups(diff) {
  if (!diff || diff.isEmpty) return [];
  const groups = [];
  const pages = diff.pages || { added: [], removed: [], changed: [] };
  const pageItems = [
    ...(pages.added || []).map((p) => ({ text: `Added page ${quoted(p.title)}` })),
    ...(pages.removed || []).map((p) => ({ text: `Removed page ${quoted(p.title)}` })),
    ...(pages.changed || []).map((p) => {
      const s = p.sections || {};
      const items = [
        ...(s.added || []).map((x) => `Added ${typeLabel(x.type)}`),
        ...(s.removed || []).map((x) => `Removed ${typeLabel(x.type)}`),
        ...(s.moved || []).map((x) => `Moved ${typeLabel(x.type)}`),
        ...(s.changed || []).map((x) => `Changed ${typeLabel(x.type)} (${x.fields.map((f) => fieldLabel(x.type, f)).join(', ')})`),
      ];
      if (p.meta && p.meta.length) items.push(`Page details (${p.meta.map((k) => PAGE_META[k] || humanize(k)).join(', ')})`);
      return { text: `Changed page ${quoted(p.title)}`, items };
    }),
  ];
  if (pageItems.length) groups.push({ title: 'Pages', items: pageItems });
  if (diff.settings && diff.settings.length) groups.push({ title: 'Site settings', items: diff.settings.map((k) => ({ text: humanize(k) })) });
  if (diff.theme && diff.theme.length) groups.push({ title: 'Theme', items: diff.theme.map((k) => ({ text: themeLabel(k) })) });
  if (diff.navigation) groups.push({ title: 'Navigation', items: [{ text: 'The header or footer links changed' }] });
  if (diff.copy && diff.copy.length) groups.push({ title: 'Wording', items: diff.copy.map((k) => ({ text: copyLabel(k) })) });
  if (diff.checkout) groups.push({ title: 'Checkout', items: [{ text: 'The checkout options changed' }] });
  return groups;
}

/** The grouped list as DOM, or "No differences." */
export function renderDiff(diff) {
  const groups = diffGroups(diff);
  if (!groups.length) return h('div', { class: 'tm-diff' }, h('p', { class: 'tm-diff-none' }, 'No differences.'));
  return h('div', { class: 'tm-diff' }, groups.map((g) => h('section', { class: 'tm-diff-group' },
    h('h4', null, g.title),
    h('ul', null, g.items.map((it) => h('li', null, it.text,
      it.items && it.items.length ? h('ul', null, it.items.map((t) => h('li', null, t))) : null))))));
}
