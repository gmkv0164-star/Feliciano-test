// Content sections: hero, banner, richText, cards, cta, announcement, contact, steps, infoBand, faq.
// The hero, info band, steps and contact sections reproduce today's home page markup exactly
// (the hand-written homeView and contactBlock that this renderer replaced).

import { h } from '../../../core/dom.js';
import { telHref } from '../links.js';
import { tx, has, items, ed, linkEl, buttonEl, imgEl, boxed, titleEl, richEl, styleMods, styleImage, applyBackgroundImage, sectionAttrs } from '../parts.js';

const DISH_CLASSES = ['dish-a', 'dish-b', 'dish-c', 'dish-d'];

function hero(ctx) {
  const s = ctx.section.settings || {};
  const dark = ctx.section.style?.tone !== 'light';
  const images = (Array.isArray(s.images) ? s.images : []).slice(0, 4);
  const art = images.map((m, i) => imgEl(ctx, m, `images.${i}`, { class: `dish ${DISH_CLASSES[i]}`, width: 460, height: 330, loading: i === 0 ? 'eager' : 'lazy' })).filter(Boolean);
  const buttons = (Array.isArray(s.buttons) ? s.buttons : []).map((b, i) => buttonEl(ctx, b, `buttons.${i}`, { large: true, dark })).filter(Boolean);
  const el = h('section', { class: ['hero', ...styleMods(ctx.section)].join(' '), id: ctx.anchor, ...sectionAttrs(ctx) },
    h('div', { class: art.length ? 'wrap hero-grid' : 'wrap hero-grid hero-solo' },
      h('div', { class: 'hero-copy' },
        has(s.eyebrow) ? h('p', { class: 'eyebrow', ...ed(ctx, 'eyebrow') }, tx(ctx.env, s.eyebrow)) : null,
        h('h1', null,
          h('span', { class: 'h1-a', ...ed(ctx, 'headingLine1') }, tx(ctx.env, s.headingLine1)),
          has(s.headingLine2) ? h('span', { class: 'h1-b', ...ed(ctx, 'headingLine2') }, tx(ctx.env, s.headingLine2)) : null),
        has(s.lead) ? h('p', { class: 'lead', ...ed(ctx, 'lead') }, tx(ctx.env, s.lead)) : null,
        buttons.length ? h('div', { class: 'hero-cta' }, buttons) : null),
      art.length ? h('div', { class: 'hero-art', 'aria-hidden': 'false' }, art) : null));
  return applyBackgroundImage(el, styleImage(ctx.section) || (art.length ? null : s.backgroundImage));
}

function infoBand(ctx) {
  const row = items(ctx.section).map((it, i) => {
    const lead = has(it.lead) ? h('strong', ed(ctx, `items.${i}.lead`), tx(ctx.env, it.lead)) : null;
    if (it.kind === 'phone') {
      const phone = ctx.env.site?.phone;
      if (!has(phone)) return null;
      return h('div', null, lead, lead ? ' ' : null, h('a', { href: telHref(phone) }, phone));
    }
    // Today: <strong>lead</strong> then " text" as a plain text node. In the preview the text is
    // wrapped in a span so it can carry its edit marker.
    const text = has(it.text) ? tx(ctx.env, it.text) : null;
    const textNode = text && ctx.env.mode === 'preview' ? h('span', ed(ctx, `items.${i}.text`), text) : text;
    if (!lead && !textNode) return null;
    return h('div', null, lead, lead && textNode ? ' ' : null, textNode);
  }).filter(Boolean);
  return h('section', { class: ['band', ...styleMods(ctx.section)].join(' '), id: ctx.anchor, ...sectionAttrs(ctx) }, h('div', { class: 'wrap band-row' }, row));
}

function steps(ctx) {
  const s = ctx.section.settings || {};
  const el = h('section', { class: ['how', ...styleMods(ctx.section)].join(' '), id: ctx.anchor, ...sectionAttrs(ctx) }, h('div', { class: 'wrap' },
    titleEl(ctx, s.heading),
    h('ol', { class: 'steps' }, items(ctx.section).map((it, i) => h('li', null,
      h('strong', ed(ctx, `items.${i}.title`), tx(ctx.env, it.title)),
      has(it.text) ? h('span', ed(ctx, `items.${i}.text`), tx(ctx.env, it.text)) : null)))));
  return applyBackgroundImage(el, styleImage(ctx.section));
}

function contact(ctx) {
  const s = ctx.section.settings || {};
  const site = ctx.env.site || {};
  return boxed(ctx, 'contact', [
    titleEl(ctx, s.heading),
    h('div', { class: 'grid grid-3' },
      has(site.phone) ? h('div', { class: 'card' }, h('h3', null, 'Call or text'), h('p', null, h('a', { href: telHref(site.phone) }, site.phone))) : null,
      has(site.address) ? h('div', { class: 'card' }, h('h3', null, 'Kitchen'), h('p', null, site.address)) : null,
      items(ctx.section).map((it, i) => h('div', { class: 'card' },
        h('h3', ed(ctx, `items.${i}.title`), tx(ctx.env, it.title)),
        has(it.text) ? h('p', ed(ctx, `items.${i}.text`), tx(ctx.env, it.text)) : null))),
  ]);
}

function cards(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'cards', [
    titleEl(ctx, s.heading),
    has(s.intro) ? h('p', { class: 'section-intro', ...ed(ctx, 'intro') }, tx(ctx.env, s.intro)) : null,
    h('div', { class: 'grid grid-3' }, items(ctx.section).map((it, i) => {
      const body = [
        imgEl(ctx, it.image, `items.${i}.image`, { class: 'card-icon', width: 64, height: 64 }),
        h('h3', ed(ctx, `items.${i}.title`), tx(ctx.env, it.title)),
        has(it.text) ? h('p', ed(ctx, `items.${i}.text`), tx(ctx.env, it.text)) : null,
      ];
      return it.link ? linkEl(ctx, it.link, { class: 'card cat-card' }, body) : h('div', { class: 'card info-card' }, body);
    })),
  ]);
}

function banner(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'banner', h('div', { class: 'banner-box' },
    has(s.heading) ? h('h2', ed(ctx, 'heading'), tx(ctx.env, s.heading)) : null,
    has(s.text) ? h('p', ed(ctx, 'text'), tx(ctx.env, s.text)) : null,
    buttonEl(ctx, s.button, 'button', { dark: ctx.section.style?.tone === 'dark' })));
}

function richText(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'rich-section', [titleEl(ctx, s.heading), richEl(ctx, s.body, 'body')]);
}

function cta(ctx) {
  const s = ctx.section.settings || {};
  const dark = ctx.section.style?.tone === 'dark';
  const buttons = (Array.isArray(s.buttons) ? s.buttons : []).map((b, i) => buttonEl(ctx, b, `buttons.${i}`, { large: true, dark })).filter(Boolean);
  return boxed(ctx, 'cta', [
    titleEl(ctx, s.heading),
    has(s.text) ? h('p', { class: 'cta-text', ...ed(ctx, 'text') }, tx(ctx.env, s.text)) : null,
    buttons.length ? h('div', { class: 'hero-cta' }, buttons) : null,
  ]);
}

const TONES = ['info', 'promo', 'warning'];
/** The strip itself, shared by the in-page section and the site-wide announcement. */
export function announcementStrip(ctx, { text, link, tone }, attrs = {}, textPath = 'text') {
  if (!has(text)) return null;
  const body = h('span', ed(ctx, textPath), tx(ctx.env, text));
  return h('div', { ...attrs, class: [`announce announce-${TONES.includes(tone) ? tone : 'info'}`, attrs.class].filter(Boolean).join(' ') },
    h('div', { class: 'wrap announce-row' }, link ? linkEl(ctx, link, { class: 'announce-link' }, body) : body));
}

function announcement(ctx) {
  const s = ctx.section.settings || {};
  return announcementStrip(ctx, s, { id: ctx.anchor, class: styleMods(ctx.section).join(' ') || undefined, ...sectionAttrs(ctx) });
}

function faq(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'faq', [
    titleEl(ctx, s.heading),
    h('div', { class: 'faq-list' }, items(ctx.section).map((it, i) => h('details', { class: 'faq-item' },
      h('summary', ed(ctx, `items.${i}.question`), tx(ctx.env, it.question)),
      richEl(ctx, it.answer, `items.${i}.answer`)))),
  ]);
}

export default { hero, banner, richText, cards, cta, announcement, contact, steps, infoBand, faq };
