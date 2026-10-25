// Theme tokens and section style classes. `themeVars`, `themeClasses`, `styleClasses` and `cssUrl`
// are pure; `applyTheme` touches only the element it is given (CSSOM setProperty and body classes),
// never a style attribute, so the CSP `style-src 'self'` holds.

import { SECTION_TYPES } from '../content/registry.js';
import { SAFE_PATH_RE } from './links.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const COLOR_RE = /^#[0-9a-f]{6}$/;

/** Today's colours (brand.css). The default theme carries exactly these. */
const DEFAULT_COLORS = Object.freeze({
  primary: '#3f5b40', primaryDark: '#2b4130', accent: '#f5a01a', background: '#fdf4e3', surface: '#fffcf6', text: '#1f2a21', muted: '#67716a',
});

const COLOR_VARS = Object.freeze({
  primary: '--brand-primary', primaryDark: '--brand-primary-dark', accent: '--brand-accent',
  background: '--brand-background', surface: '--brand-surface', text: '--brand-text', muted: '--brand-muted',
});

const WHITE = '#ffffff';
const BLACK = '#000000';
/**
 * Shades brand.css uses besides the base colours. Each is a mix of a base colour with another
 * colour; when the bases are today's colours the hand-tuned shade of today is used instead, so
 * the default theme renders exactly as before.
 */
const SHADES = Object.freeze([
  { name: '--brand-primary-800', from: 'primary', to: 'primaryDark', t: 0.5, keep: '#35503a' },
  { name: '--brand-primary-600', from: 'primary', to: WHITE, t: 0.1, keep: '#4d6e4e' },
  { name: '--brand-primary-200', from: 'primary', to: WHITE, t: 0.72, keep: '#c9d8c6' },
  { name: '--brand-primary-100', from: 'primary', to: WHITE, t: 0.85, keep: '#e3ebe1' },
  { name: '--brand-primary-50', from: 'primary', to: WHITE, t: 0.92, keep: '#f1f5ef' },
  { name: '--brand-accent-300', from: 'accent', to: WHITE, t: 0.3, keep: '#f8c15d' },
  { name: '--brand-accent-100', from: 'accent', to: WHITE, t: 0.78, keep: '#fdeccb' },
  { name: '--brand-accent-ink', from: 'accent', to: BLACK, t: 0.5, keep: '#7a4a00' },
]);

/** Font choices are an allowlist of stacks; nothing typed by a person reaches CSS. */
export const FONT_STACKS = Object.freeze({
  display: '"Libre Baskerville", Baskerville, "Baskerville Old Face", "Palatino Linotype", Palatino, Georgia, serif',
  ui: 'Poppins, "Segoe UI", system-ui, -apple-system, Roboto, "Helvetica Neue", Arial, sans-serif',
  serif: 'Georgia, Cambria, "Times New Roman", Times, serif',
  sans: 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif',
});
const FONT_VARS = Object.freeze({ display: '--brand-font-display', ui: '--brand-font-ui' });

export const ALL_THEME_VARS = Object.freeze([...Object.values(COLOR_VARS), ...SHADES.map((s) => s.name), ...Object.values(FONT_VARS)]);

function mix(a, b, t) {
  const ch = (hex, i) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  let out = '#';
  for (let i = 0; i < 3; i++) out += Math.round(ch(a, i) * (1 - t) + ch(b, i) * t).toString(16).padStart(2, '0');
  return out;
}

/** The CSS custom properties for a theme, as [name, value] pairs. Invalid colours and fonts are left out. */
export function themeVars(theme) {
  if (!isPlain(theme)) return [];
  const colors = isPlain(theme.colors) ? theme.colors : {};
  const valid = (k) => (typeof colors[k] === 'string' && COLOR_RE.test(colors[k]) ? colors[k] : null);
  const out = [];
  for (const [key, name] of Object.entries(COLOR_VARS)) if (valid(key)) out.push([name, colors[key]]);
  for (const s of SHADES) {
    const from = valid(s.from);
    const to = s.to.startsWith('#') ? s.to : valid(s.to);
    if (!from || !to) continue;
    const isDefault = from === DEFAULT_COLORS[s.from] && (s.to.startsWith('#') || to === DEFAULT_COLORS[s.to]);
    out.push([s.name, isDefault ? s.keep : mix(from, to, s.t)]);
  }
  const fonts = isPlain(theme.fonts) ? theme.fonts : {};
  for (const [key, name] of Object.entries(FONT_VARS)) {
    if (Object.prototype.hasOwnProperty.call(FONT_STACKS, fonts[key])) out.push([name, FONT_STACKS[fonts[key]]]);
  }
  return out;
}

const THEME_ENUMS = Object.freeze({
  radius: { prefix: 'radius-', values: ['none', 'small', 'medium', 'large'] },
  buttonShape: { prefix: 'btn-', values: ['pill', 'rounded', 'square'] },
  density: { prefix: 'density-', values: ['compact', 'normal', 'airy'] },
  shadow: { prefix: 'shadow-', values: ['none', 'soft', 'strong'] },
});
export const THEME_CLASS_PREFIXES = Object.freeze(Object.values(THEME_ENUMS).map((e) => e.prefix));
const ALL_THEME_CLASSES = Object.values(THEME_ENUMS).flatMap((e) => e.values.map((v) => e.prefix + v));

/** Body classes for the theme's enum choices (`radius-large`, `btn-square`, `density-airy`, `shadow-none`). */
export function themeClasses(theme) {
  if (!isPlain(theme)) return [];
  const out = [];
  for (const [key, { prefix, values }] of Object.entries(THEME_ENUMS)) if (values.includes(theme[key])) out.push(prefix + theme[key]);
  return out;
}

/**
 * Sets the theme on `root` (custom properties) and on its document's body (enum classes).
 * Properties and classes from an earlier call are cleared first, so re-applying a theme in the
 * editor preview never leaves stale values behind.
 */
export function applyTheme(theme, root = document.documentElement) {
  for (const name of ALL_THEME_VARS) root.style.removeProperty(name);
  for (const [name, value] of themeVars(theme)) root.style.setProperty(name, value);
  const body = root.ownerDocument?.body;
  if (body) {
    body.classList.remove(...ALL_THEME_CLASSES);
    body.classList.add(...themeClasses(theme));
  }
}

// ---------- section style ----------
const STYLE_DEFAULTS = Object.freeze({ background: 'none', align: 'left', spacing: 'medium', width: 'normal', tone: 'light' });
/**
 * The look each type has today, expressed in style values (as the default document stores them).
 * Only values that differ from this produce a class, so the default site keeps today's markup.
 * The info band is stored with background 'primary' but is amber today; its baseline is that look.
 */
const TYPE_BASELINE = Object.freeze({
  hero: { background: 'primary', tone: 'dark', spacing: 'large' },
  infoBand: { background: 'primary', tone: 'dark', spacing: 'small' },
  steps: { background: 'surface' },
});
const STYLE_VALUES = Object.freeze({
  background: ['none', 'surface', 'primary', 'accent', 'image'],
  align: ['left', 'center'], spacing: ['small', 'medium', 'large'], width: ['narrow', 'normal', 'wide'], tone: ['light', 'dark'],
});

/** Modifier classes (`sec-<key>-<value>`) for a section's style, limited to the keys its type offers. */
export function styleClasses(section) {
  const def = SECTION_TYPES[section?.type];
  if (!def || !isPlain(section.style)) return [];
  const base = { ...STYLE_DEFAULTS, ...(TYPE_BASELINE[section.type] || {}) };
  const out = [];
  for (const key of Object.keys(STYLE_VALUES)) {
    if (!def.styleOptions.includes(key)) continue;
    const v = section.style[key];
    if (v === undefined || v === base[key] || !STYLE_VALUES[key].includes(v)) continue;
    out.push(`sec-${key}-${v}`);
  }
  return out;
}

/** A CSS url() for a same-origin path, or null. Only safe path characters are allowed, so no quoting can break out. */
export function cssUrl(src) {
  return typeof src === 'string' && SAFE_PATH_RE.test(src) && !src.includes('..') ? `url("${src}")` : null;
}
