// Draws a siteDiff result as a readable grouped list. The words come from the content layer
// (site/content/diffText.js diffGroups), the same source as the revision summaries.

import { h } from '../../core/dom.js';
import { diffGroups } from '../../site/content/index.js';

export { diffGroups };

/** The grouped list as DOM, or "No differences." */
export function renderDiff(diff) {
  const groups = diffGroups(diff);
  if (!groups.length) return h('div', { class: 'tm-diff' }, h('p', { class: 'tm-diff-none' }, 'No differences.'));
  return h('div', { class: 'tm-diff' }, groups.map((g) => h('section', { class: 'tm-diff-group' },
    h('h4', null, g.title),
    h('ul', null, g.items.map((it) => h('li', null, it.text,
      it.items && it.items.length ? h('ul', null, it.items.map((t) => h('li', null, t))) : null))))));
}
