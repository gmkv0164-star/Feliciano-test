// Shared DOM pieces for the section renderers. Everything is built with h(): text is always a
// text node, and a section background image is the only CSSOM write (a custom property).

import { h } from '../../core/dom.js';
import { linkHref, anchorTarget, resolveTokens, mediaSrc, mediaAlt, editAttr } from './links.js';
import { styleClasses, cssUrl } from './theme.js';

/** Text from the document with {minLeadHours}, {phone} and {address} filled in. */
export const tx = (env, s) => resolveTokens(s, env.site);
export const has = (s) => typeof s === 'string' && s.trim() !== '';
export const items = (section) => (Array.isArray(section.settings?.items) ? section.settings.items : []);
/** `data-edit` for one field of a section (preview only). */
export const ed = (ctx, path) => editAttr(ctx.env, ctx.section.id, path);

const reducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
function scrollToId(id) {
  const el = document.getElementById(id);
  if (el) el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth' });
  return !!el;
}

/** An <a> for a document Link. Anchor links scroll to their section, going to its page first if needed. */
export function linkEl(ctx, link, props, ...children) {
  const href = linkHref(link, ctx.doc);
  const extra = {};
  if (link?.kind === 'anchor') {
    extra.onClick = (e) => {
      e.preventDefault();
      const target = anchorTarget(link, ctx.doc);
      if (scrollToId(target.id)) return;
      if (target.pageHref && typeof ctx.env.navigate === 'function') {
        ctx.env.navigate(target.pageHref);
        setTimeout(() => scrollToId(target.id), 50);
      }
    };
  } else if (link?.kind === 'url' && /^https:/.test(href)) {
    extra.rel = 'noopener';
  }
  return h('a', { ...props, ...extra, href }, ...children);
}

const BUTTON_CLASS = { primary: 'btn-primary', accent: 'btn-accent' };
/**
 * A document button. `dark` picks the outline variant for dark backgrounds, as today's hero does.
 * On the live site a button whose link was removed (it pointed at an unpublished page or a hidden
 * section) is left out: a button that goes nowhere is no use. The editor preview still draws it.
 */
export function buttonEl(ctx, button, path, { large = false, dark = false } = {}) {
  if (!button || !has(button.label)) return null;
  if (!button.link && ctx.env.mode !== 'preview') return null;
  const variant = BUTTON_CLASS[button.style] || (button.style === 'outline' ? (dark ? 'btn-outline-light' : 'btn-ghost') : 'btn-primary');
  return linkEl(ctx, button.link, { class: `btn ${variant}${large ? ' btn-lg' : ''}`, ...ed(ctx, `${path}.label`) }, tx(ctx.env, button.label));
}

/** An <img> for a media value, or null when it has no usable source. */
export function imgEl(ctx, media, path, props = {}) {
  const src = mediaSrc(media);
  if (!src) return null;
  // Attribute order follows today's markup: class, src, alt, sizes, loading.
  const { class: cls, alt, loading = 'lazy', ...rest } = props;
  return h('img', { class: cls, src, alt: alt ?? mediaAlt(media), ...rest, loading, ...(path ? ed(ctx, path) : {}) });
}

/** Whether a section's style asks for a background other than its type's look of today. */
export function styleMods(section) { return styleClasses(section); }
export const hasBackground = (mods) => mods.some((c) => c.startsWith('sec-background-'));

/** The style's background image when the style asks for one. */
export const styleImage = (section) => (section.style?.background === 'image' ? section.style.backgroundImage : null);

/** Sets a background image through CSSOM (a custom property, never a style attribute). */
export function applyBackgroundImage(el, media) {
  const url = cssUrl(mediaSrc(media));
  if (url) { el.classList.add('has-bg-image'); el.style.setProperty('--sec-bg-image', url); }
  return el;
}

/**
 * The outer element of a "boxed" section, the shape most sections have today:
 * `<section class="wrap section …">`. With a background the box would only colour the content
 * width, so the section becomes full-bleed with the box inside: `<section class="…"><div class="wrap section">`.
 */
export function boxed(ctx, cls, children, more = {}) {
  const mods = styleMods(ctx.section);
  const attrs = { id: ctx.anchor, ...sectionAttrs(ctx), ...more };
  const extra = cls ? ` ${cls}` : '';
  if (!hasBackground(mods)) return h('section', { class: ['wrap section', extra.trim(), ...mods].filter(Boolean).join(' '), ...attrs }, children);
  const el = h('section', { class: ['sec-full', extra.trim(), ...mods].filter(Boolean).join(' '), ...attrs }, h('div', { class: 'wrap section' }, children));
  return applyBackgroundImage(el, styleImage(ctx.section));
}

/** Attributes every section root carries: `data-section` in the editor preview. */
export function sectionAttrs(ctx) {
  return ctx.env.mode === 'preview' ? { 'data-section': ctx.section.id, 'data-type': ctx.section.type } : {};
}

/** A section title, as today: <h2 class="section-title">. */
export function titleEl(ctx, text, path = 'heading') {
  return has(text) ? h('h2', { class: 'section-title', ...ed(ctx, path) }, tx(ctx.env, text)) : null;
}

// ---------- rich text ----------
function inlineEl(ctx, run) {
  if (!run || typeof run.text !== 'string') return null;
  let node = tx(ctx.env, run.text);
  if (run.italic) node = h('em', null, node);
  if (run.bold) node = h('strong', null, node);
  if (run.link) node = linkEl(ctx, run.link, {}, node);
  return node;
}
const inlines = (ctx, runs) => (Array.isArray(runs) ? runs.map((r) => inlineEl(ctx, r)) : []);

/** RichText blocks as DOM: p, h2, h3, ul, ol and blockquote, with strong, em and a inside. */
export function richEl(ctx, blocks, path) {
  const list = Array.isArray(blocks) ? blocks : [];
  return h('div', { class: 'rich', ...(path ? ed(ctx, path) : {}) }, list.map((b) => {
    if (!b || typeof b !== 'object') return null;
    const kids = Array.isArray(b.children) ? b.children : [];
    switch (b.type) {
      case 'p': return h('p', null, inlines(ctx, kids));
      case 'h2': return h('h2', null, inlines(ctx, kids));
      case 'h3': return h('h3', null, inlines(ctx, kids));
      case 'quote': return h('blockquote', null, h('p', null, inlines(ctx, kids)));
      case 'ul':
      case 'ol': return h(b.type, null, kids.map((li) => h('li', null, inlines(ctx, Array.isArray(li) ? li : [li]))));
      default: return null;
    }
  }));
}
