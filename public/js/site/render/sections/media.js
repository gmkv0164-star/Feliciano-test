// Media sections: textImage, gallery, video.
// Third-party frames are blocked by the CSP, so YouTube and Vimeo videos render as a link card.

import { h } from '../../../core/dom.js';
import { mediaSrc } from '../links.js';
import { tx, has, items, ed, buttonEl, imgEl, boxed, titleEl, richEl } from '../parts.js';

function textImage(ctx) {
  const s = ctx.section.settings || {};
  const img = imgEl(ctx, s.image, 'image', { class: 'ti-img', width: 640, height: 480 });
  return boxed(ctx, 'text-image', h('div', { class: `ti-grid ${s.imageSide === 'left' ? 'ti-left' : 'ti-right'}${img ? '' : ' ti-solo'}` },
    h('div', { class: 'ti-copy' },
      titleEl(ctx, s.heading),
      richEl(ctx, s.body, 'body'),
      buttonEl(ctx, s.button, 'button', { dark: ctx.section.style?.tone === 'dark' })),
    img));
}

function gallery(ctx) {
  const s = ctx.section.settings || {};
  const cols = [2, 3, 4].includes(s.columns) ? s.columns : 3;
  return boxed(ctx, 'gallery', [
    titleEl(ctx, s.heading),
    h('div', { class: `gallery-grid gallery-cols-${cols}` }, items(ctx.section).map((it, i) => {
      const img = imgEl(ctx, it.image, `items.${i}.image`, { width: 480, height: 360 });
      if (!img) return null;
      return h('figure', { class: 'gallery-item' }, img, has(it.caption) ? h('figcaption', ed(ctx, `items.${i}.caption`), tx(ctx.env, it.caption)) : null);
    })),
  ]);
}

const VIDEO_HOSTS = {
  youtube: { name: 'YouTube', url: (id) => `https://www.youtube.com/watch?v=${encodeURIComponent(id)}`, re: /^[A-Za-z0-9_-]{11}$/ },
  vimeo: { name: 'Vimeo', url: (id) => `https://vimeo.com/${encodeURIComponent(id)}`, re: /^\d{6,12}$/ },
};

function video(ctx) {
  const s = ctx.section.settings || {};
  const src = s.source || {};
  let body = null;
  if (src.kind === 'media') {
    const url = mediaSrc(src.media);
    if (url) body = h('video', { class: 'video-file', src: url, controls: true, preload: 'metadata', ...ed(ctx, 'source.media') });
  } else if (VIDEO_HOSTS[src.kind] && typeof src.id === 'string' && VIDEO_HOSTS[src.kind].re.test(src.id)) {
    const host = VIDEO_HOSTS[src.kind];
    body = h('a', { class: 'card video-card', href: host.url(src.id), target: '_blank', rel: 'noopener', ...ed(ctx, 'source.id') },
      h('span', { class: 'video-play', 'aria-hidden': 'true' }, '▶'),
      h('span', { class: 'video-label' }, has(s.heading) ? tx(ctx.env, s.heading) : 'Watch the video', h('small', null, `Opens on ${host.name}`)));
  }
  if (!body) return null;
  return boxed(ctx, 'video', [titleEl(ctx, s.heading), body]);
}

export default { textImage, gallery, video };
