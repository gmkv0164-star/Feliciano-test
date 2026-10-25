// Fixed system sections: menuFull, weeklyForm, checkoutForm, accountArea.
// The renderer never imports the views; the caller mounts them through `env.mountSystem(type)`,
// which returns a Node or a Promise of one (the checkout, account and weekly views load data first).

import { h, mount } from '../../../core/dom.js';
import { SECTION_TYPES } from '../../content/registry.js';
import { styleMods, sectionAttrs } from '../parts.js';

function addMods(node, ctx) {
  if (node instanceof Element) {
    const mods = styleMods(ctx.section);
    if (mods.length) node.classList.add(...mods);
    for (const [k, v] of Object.entries(sectionAttrs(ctx))) node.setAttribute(k, v);
  }
  return node;
}

function fixed(ctx) {
  const type = ctx.section.type;
  const result = typeof ctx.env.mountSystem === 'function' ? ctx.env.mountSystem(type) : null;
  if (result instanceof Node) return addMods(result, ctx);
  if (result && typeof result.then === 'function') {
    const holder = h('div', { class: 'sys-mount', ...sectionAttrs(ctx) });
    result.then(
      (node) => { if (node instanceof Node) mount(holder, addMods(node, ctx)); },
      (err) => {
        console.warn(`Could not mount ${type}`, err);
        mount(holder, h('div', { class: 'wrap section' }, h('div', { class: 'alert alert-error', role: 'alert' }, 'This part of the page could not be loaded. Please refresh and try again.')));
      });
    return holder;
  }
  // Nothing to mount (for example a preview without the live views): a labelled placeholder.
  return h('div', { class: 'wrap section sys-placeholder', ...sectionAttrs(ctx) }, h('p', { class: 'muted' }, `${SECTION_TYPES[type]?.label || type} appears here on the live site.`));
}

export default { menuFull: fixed, weeklyForm: fixed, checkoutForm: fixed, accountArea: fixed };
