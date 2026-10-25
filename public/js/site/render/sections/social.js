// Social proof sections: testimonials, stats, team, logos.

import { h } from '../../../core/dom.js';
import { mediaAlt } from '../links.js';
import { tx, has, items, ed, linkEl, imgEl, boxed, titleEl } from '../parts.js';

function testimonials(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'testimonials', [
    titleEl(ctx, s.heading),
    h('div', { class: 'grid grid-3' }, items(ctx.section).map((it, i) => h('figure', { class: 'card quote-card' },
      h('blockquote', null, h('p', ed(ctx, `items.${i}.quote`), tx(ctx.env, it.quote))),
      h('figcaption', null,
        h('strong', ed(ctx, `items.${i}.name`), tx(ctx.env, it.name)),
        has(it.role) ? h('span', { class: 'quote-role', ...ed(ctx, `items.${i}.role`) }, tx(ctx.env, it.role)) : null)))),
  ]);
}

function stats(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'stats', [
    titleEl(ctx, s.heading),
    h('div', { class: 'stats-row' }, items(ctx.section).map((it, i) => h('div', { class: 'stat' },
      h('strong', { class: 'stat-value', ...ed(ctx, `items.${i}.value`) }, tx(ctx.env, it.value)),
      h('span', { class: 'stat-label', ...ed(ctx, `items.${i}.label`) }, tx(ctx.env, it.label))))),
  ]);
}

function team(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'team', [
    titleEl(ctx, s.heading),
    h('div', { class: 'grid grid-3' }, items(ctx.section).map((it, i) => h('div', { class: 'card team-card' },
      imgEl(ctx, it.photo, `items.${i}.photo`, { class: 'team-photo', width: 160, height: 160, alt: mediaAlt(it.photo) || it.name || '' }),
      h('h3', ed(ctx, `items.${i}.name`), tx(ctx.env, it.name)),
      has(it.role) ? h('p', { class: 'muted', ...ed(ctx, `items.${i}.role`) }, tx(ctx.env, it.role)) : null))),
  ]);
}

function logos(ctx) {
  const s = ctx.section.settings || {};
  return boxed(ctx, 'logos', [
    titleEl(ctx, s.heading),
    h('div', { class: 'logo-row' }, items(ctx.section).map((it, i) => {
      const img = imgEl(ctx, it.image, `items.${i}.image`, { class: 'logo-img', width: 160, height: 80, alt: has(it.alt) ? it.alt : mediaAlt(it.image) });
      if (!img) return null;
      return it.link ? linkEl(ctx, it.link, { class: 'logo-item' }, img) : h('span', { class: 'logo-item' }, img);
    })),
  ]);
}

export default { testimonials, stats, team, logos };
