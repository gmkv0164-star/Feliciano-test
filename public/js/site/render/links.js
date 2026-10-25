// DOM-free helpers for the site renderer: links, wording, text tokens, media and edit markers.
// Pure ES module (no `document`), so Node tests can import it.

import { COPY_KEYS, SYSTEM_PAGES, TEXT_TOKENS } from '../content/registry.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const URL_RE = /^(?:https:\/\/|tel:|mailto:)/;
/**
 * A same-origin path safe for `src` or a CSS url(): one leading slash (never protocol-relative
 * `//host`), then letters, digits and _ . / - only, and no `..`. Shared by mediaSrc and cssUrl.
 */
const SAFE_PATH_RE = /^\/(?!\/)[A-Za-z0-9_./-]+$/;
export const safePath = (p) => typeof p === 'string' && SAFE_PATH_RE.test(p) && !p.includes('..');

const SYSTEM_ROUTES = Object.freeze({
  home: '#/', menu: '#/menu', weekly: '#/weekly', login: '#/login', register: '#/register',
  orders: '#/orders', account: '#/account', cart: '#/cart',
});

/** The route of a page: `#/` for the homepage, a system page's own route, `#/p/<slug>` for content pages. */
export function pageHref(page, doc) {
  if (!isPlain(page)) return '#/';
  if (doc?.settings?.homepageId === page.id) return '#/';
  if (page.kind === 'system') {
    const slug = SYSTEM_PAGES[page.systemKey]?.slug;
    return slug ? `#/${slug}` : '#/';
  }
  return typeof page.slug === 'string' && page.slug ? `#/p/${page.slug}` : '#/';
}

/**
 * The element id a section is drawn with. Today's home page links to `#how` and `#contact`, so on
 * the homepage the first `steps` and the first `contact` section keep those ids; every other
 * section uses its own section id. Used both for the `id` attribute and for anchor links, so they
 * always agree.
 */
export function sectionAnchor(section, page, doc) {
  if (!isPlain(section)) return '';
  const keep = { steps: 'how', contact: 'contact' }[section.type];
  const isHome = isPlain(page) && (page.systemKey === 'home' || (page.id !== undefined && page.id === doc?.settings?.homepageId));
  if (keep && isHome) {
    const first = (page?.sections || []).find((s) => s && s.type === section.type && s.hidden !== true);
    if (first && first.id === section.id) return keep;
  }
  return section.id;
}

function findSection(doc, sectionId) {
  for (const page of doc?.pages || []) {
    const section = (page.sections || []).find((s) => s && s.id === sectionId);
    if (section) return { page, section };
  }
  return null;
}

/** Where an anchor link points: the element id, and the route of the page that holds it (null if none does). */
export function anchorTarget(link, doc) {
  const hit = findSection(doc, link?.sectionId);
  if (!hit) return { id: String(link?.sectionId ?? ''), pageHref: null };
  return { id: sectionAnchor(hit.section, hit.page, doc), pageHref: pageHref(hit.page, doc) };
}

/** The href for a document Link. Anything unexpected becomes `#`, so no other scheme can slip through. */
export function linkHref(link, doc) {
  if (!isPlain(link)) return '#';
  switch (link.kind) {
    case 'page': return pageHref((doc?.pages || []).find((p) => p && p.id === link.pageId), doc);
    case 'system': return SYSTEM_ROUTES[link.key] || '#/';
    case 'anchor': return `#${anchorTarget(link, doc).id}`;
    case 'url': return typeof link.href === 'string' && URL_RE.test(link.href) ? link.href : '#';
    default: return '#';
  }
}

/** The wording for a system-page key: the document's value, else the registry default. */
export function copyText(doc, key) {
  const v = doc?.copy?.[key];
  if (typeof v === 'string' && v !== '') return v;
  return COPY_KEYS[key]?.default ?? '';
}

const TOKEN_RE = new RegExp(`\\{(${TEXT_TOKENS.join('|')})\\}`, 'g');
/** Replaces {minLeadHours}, {phone} and {address} with the public settings; other braces stay as typed. */
export function resolveTokens(text, site) {
  if (text === undefined || text === null) return '';
  return String(text).replace(TOKEN_RE, (_, k) => {
    const v = site?.[k];
    return v === undefined || v === null ? '' : String(v);
  });
}

/**
 * The URL of a media value. Public documents carry `{ src }` (resolved by the server); draft
 * previews carry raw `{ asset }` or `{ mediaId }`, which map to the asset path or `/media/<id>`.
 */
export function mediaSrc(media) {
  if (!isPlain(media)) return null;
  if (typeof media.src === 'string') return safePath(media.src) ? media.src : null;
  if (typeof media.asset === 'string') return safePath(media.asset) && media.asset.startsWith('/assets/') ? media.asset : null;
  if (Number.isInteger(media.mediaId) && media.mediaId > 0) return `/media/${media.mediaId}`;
  return null;
}
export const mediaAlt = (media) => (isPlain(media) && typeof media.alt === 'string' ? media.alt : '');

/** Today's phone link: `tel:` plus the number with everything but + and digits removed. */
export const telHref = (phone) => `tel:${String(phone ?? '').replace(/[^+\d]/g, '')}`;

/** `data-edit="<sectionId>|<fieldPath>"` in the editor preview; nothing on the public site. */
export function editAttr(env, sectionId, path) {
  return env?.mode === 'preview' ? { 'data-edit': `${sectionId}|${path}` } : {};
}
