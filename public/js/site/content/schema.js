// Field-type validator shared by the browser editor and the server.
// Pure ES module: no DOM and no Node-only APIs. Mirrors the semantics of
// server/core/validate.js (trim, reject control characters, reject unknown keys).

export const ID_RE = /^[a-z0-9]{8}$/;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const COLOR_RE = /^#[0-9a-f]{6}$/;
export const ASSET_RE = /^\/assets\/[A-Za-z0-9_./-]+$/;
/** Media ids are SQL Server INT values: anything larger would overflow the CAST in the usage queries. */
export const MAX_MEDIA_ID = 2147483647;

export const SYSTEM_LINK_KEYS = ['home', 'menu', 'weekly', 'login', 'register', 'orders', 'account', 'cart'];
export const RICH_BLOCKS = ['p', 'h2', 'h3', 'ul', 'ol', 'quote'];
export const RESERVED_SLUGS = ['menu', 'weekly', 'weekly-orders', 'checkout', 'orders', 'account', 'login', 'register', 'staff-redirect', 'p', 'admin', 'staff', 'superadmin', 'api', 'media', 'site'];

export const LIMITS = Object.freeze({
  docBytes: 1000000, // UTF-8 bytes of the serialised document (see documentBytes)
  pages: 50,
  sectionsPerPage: 40,
  listItems: 24,
  string: 4000,
  richtext: 20000,
  navTop: 8,
  navDepth: 2,
  alt: 300,
  href: 500,
  uploadImageBytes: 5 * 1024 * 1024,
  uploadVideoBytes: 25 * 1024 * 1024,
});

const CONTROL_LINE = /[\u0000-\u001F\u007F]/;
const CONTROL_TEXT = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const HREF_RE = /^(?:https:\/\/|tel:|mailto:)/;

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const sub = (path, key) => (path === '' || path === undefined ? String(key) : `${path}.${key}`);
const isEmpty = (v) => v === null || v === undefined || v === '';

export function newId() {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(8);
  globalThis.crypto.getRandomValues(bytes);
  let id = '';
  // 256 is not a multiple of 36, so reject the biased tail to keep ids uniform.
  for (let i = 0; i < bytes.length; i++) {
    let b = bytes[i];
    while (b >= 252) {
      const one = new Uint8Array(1);
      globalThis.crypto.getRandomValues(one);
      b = one[0];
    }
    id += alphabet[b % 36];
  }
  return id;
}

function checkUnknown(fieldNames, value, path, errors) {
  for (const key of Object.keys(value)) {
    if (!fieldNames.includes(key)) errors[sub(path, key)] = 'Unknown field.';
  }
}

function validateString(spec, raw, path, errors) {
  if (typeof raw !== 'string') { errors[path] = 'Must be text.'; return undefined; }
  const v = raw.trim();
  const max = spec.max ?? LIMITS.string;
  if ((spec.type === 'string' ? CONTROL_LINE : CONTROL_TEXT).test(v)) { errors[path] = 'Contains invalid characters.'; return undefined; }
  if (spec.required && v.length === 0) { errors[path] = 'This field is required.'; return undefined; }
  if (spec.min && v.length < spec.min) { errors[path] = `Must be at least ${spec.min} characters.`; return undefined; }
  if (v.length > max) { errors[path] = `Must be at most ${max} characters.`; return undefined; }
  if (spec.pattern && !spec.pattern.test(v)) { errors[path] = spec.patternMessage || 'Format is invalid.'; return undefined; }
  return v;
}

function validateMedia(spec, raw, path, errors) {
  if (!isPlain(raw)) { errors[path] = 'Choose an image or video.'; return undefined; }
  checkUnknown(['mediaId', 'asset', 'alt'], raw, path, errors);
  const hasId = has(raw, 'mediaId');
  const hasAsset = has(raw, 'asset');
  const out = {};
  if (hasId === hasAsset) { errors[path] = 'Use either a library item or a bundled asset.'; return undefined; }
  if (hasId) {
    if (!Number.isInteger(raw.mediaId) || raw.mediaId <= 0 || raw.mediaId > MAX_MEDIA_ID) errors[sub(path, 'mediaId')] = 'Must be a positive whole number.';
    else out.mediaId = raw.mediaId;
  } else if (typeof raw.asset !== 'string' || !ASSET_RE.test(raw.asset) || raw.asset.includes('..')) {
    errors[sub(path, 'asset')] = 'Must be a path under /assets/.';
  } else out.asset = raw.asset;
  if (has(raw, 'alt') && !isEmpty(raw.alt)) {
    const alt = validateString({ type: 'string', max: LIMITS.alt }, raw.alt, sub(path, 'alt'), errors);
    if (alt !== undefined) out.alt = alt;
  }
  return out;
}

function validateLink(spec, raw, path, errors) {
  if (!isPlain(raw)) { errors[path] = 'Choose a link.'; return undefined; }
  const kinds = ['page', 'system', 'url', 'anchor'];
  if (typeof raw.kind !== 'string' || !kinds.includes(raw.kind)) { errors[sub(path, 'kind')] = `Must be one of: ${kinds.join(', ')}.`; return undefined; }
  const field = { page: 'pageId', system: 'key', url: 'href', anchor: 'sectionId' }[raw.kind];
  checkUnknown(['kind', field], raw, path, errors);
  const v = raw[field];
  const fp = sub(path, field);
  if (raw.kind === 'system') {
    if (typeof v !== 'string' || !SYSTEM_LINK_KEYS.includes(v)) { errors[fp] = `Must be one of: ${SYSTEM_LINK_KEYS.join(', ')}.`; return undefined; }
  } else if (raw.kind === 'url') {
    if (typeof v !== 'string' || v.length > LIMITS.href || CONTROL_LINE.test(v) || !HREF_RE.test(v) || v.length <= 4) {
      errors[fp] = 'Use an https://, tel: or mailto: address (500 characters at most).';
      return undefined;
    }
  } else if (typeof v !== 'string' || !ID_RE.test(v)) {
    errors[fp] = 'Not a valid id.';
    return undefined;
  }
  return { kind: raw.kind, [field]: v };
}

function validateInline(raw, path, errors, budget) {
  if (!isPlain(raw)) { errors[path] = 'Must be an object.'; return undefined; }
  checkUnknown(['text', 'bold', 'italic', 'link'], raw, path, errors);
  const out = {};
  if (typeof raw.text !== 'string') errors[sub(path, 'text')] = 'Must be text.';
  else if (CONTROL_TEXT.test(raw.text)) errors[sub(path, 'text')] = 'Contains invalid characters.';
  else { out.text = raw.text; budget.used += raw.text.length; }
  for (const flag of ['bold', 'italic']) {
    if (!has(raw, flag)) continue;
    if (typeof raw[flag] !== 'boolean') errors[sub(path, flag)] = 'Must be true or false.';
    else out[flag] = raw[flag];
  }
  if (has(raw, 'link') && raw.link !== null && raw.link !== undefined) {
    const link = validateLink({ type: 'link' }, raw.link, sub(path, 'link'), errors);
    if (link !== undefined) out.link = link;
  }
  return out;
}

function validateRichtext(spec, raw, path, errors) {
  if (!Array.isArray(raw)) { errors[path] = 'Must be a list of blocks.'; return undefined; }
  const max = spec.max ?? LIMITS.richtext;
  const budget = { used: 0 };
  const out = [];
  raw.forEach((block, i) => {
    const bp = sub(path, i);
    if (!isPlain(block)) { errors[bp] = 'Must be an object.'; return; }
    checkUnknown(['type', 'children'], block, bp, errors);
    if (typeof block.type !== 'string' || !RICH_BLOCKS.includes(block.type)) { errors[sub(bp, 'type')] = `Must be one of: ${RICH_BLOCKS.join(', ')}.`; return; }
    if (!Array.isArray(block.children)) { errors[sub(bp, 'children')] = 'Must be a list.'; return; }
    const isList = block.type === 'ul' || block.type === 'ol';
    const children = [];
    block.children.forEach((child, j) => {
      const cp = sub(sub(bp, 'children'), j);
      if (isList) {
        if (!Array.isArray(child)) { errors[cp] = 'List items must be lists of text runs.'; return; }
        children.push(child.map((inl, k) => validateInline(inl, sub(cp, k), errors, budget)));
      } else {
        children.push(validateInline(child, cp, errors, budget));
      }
    });
    out.push({ type: block.type, children });
  });
  if (budget.used > max) { errors[path] = `Rich text must be at most ${max} characters.`; return undefined; }
  if (spec.required && budget.used === 0) { errors[path] = 'This field is required.'; return undefined; }
  return out;
}

function validateList(spec, raw, path, errors) {
  if (!Array.isArray(raw)) { errors[path] = 'Must be a list.'; return undefined; }
  const maxItems = Math.min(spec.maxItems ?? LIMITS.listItems, LIMITS.listItems);
  if (raw.length > maxItems) { errors[path] = `Must have at most ${maxItems} items.`; return undefined; }
  if (spec.required && raw.length === 0) { errors[path] = 'Add at least one item.'; return undefined; }
  if (spec.min && raw.length < spec.min) { errors[path] = `Add at least ${spec.min} items.`; return undefined; }
  if (!spec.of) { errors[path] = 'Unsupported field type.'; return undefined; }
  return raw.map((item, i) => validateValue(spec.of, item, sub(path, i), errors));
}

function validateObject(spec, raw, path, errors) {
  if (!isPlain(raw)) { errors[path] = 'Must be an object.'; return undefined; }
  const fields = spec.fields || {};
  checkUnknown(Object.keys(fields), raw, path, errors);
  const out = {};
  for (const [name, fspec] of Object.entries(fields)) {
    if (!has(raw, name) || raw[name] === undefined) {
      if (fspec.required) errors[sub(path, name)] = 'This field is required.';
      else if (fspec.default !== undefined) out[name] = fspec.default;
      continue;
    }
    const v = validateValue(fspec, raw[name], sub(path, name), errors);
    if (v !== undefined) out[name] = v;
  }
  return out;
}

/**
 * Validates `value` against `spec`. Problems are recorded as errors[path] = message.
 * Returns the cleaned value (undefined when the field is absent or invalid). Never throws.
 */
export function validateValue(spec, value, path, errors) {
  try {
    if (isEmpty(value)) {
      if (spec.required) { errors[path] = 'This field is required.'; return undefined; }
      if (spec.default !== undefined) return spec.default;
      return (spec.type === 'media' || spec.type === 'link') && value === null ? null : undefined;
    }
    switch (spec.type) {
      case 'string':
      case 'text':
        return validateString(spec, value, path, errors);
      case 'richtext':
        return validateRichtext(spec, value, path, errors);
      case 'media':
        return validateMedia(spec, value, path, errors);
      case 'link':
        return validateLink(spec, value, path, errors);
      case 'color':
        if (typeof value !== 'string' || !COLOR_RE.test(value)) { errors[path] = 'Use a colour like #3f5b40.'; return undefined; }
        return value;
      case 'enum':
        if (typeof value !== 'string' || !Array.isArray(spec.values) || !spec.values.includes(value)) {
          errors[path] = `Must be one of: ${(spec.values || []).join(', ')}.`;
          return undefined;
        }
        return value;
      case 'bool':
        if (typeof value !== 'boolean') { errors[path] = 'Must be true or false.'; return undefined; }
        return value;
      case 'int': {
        const n = typeof value === 'string' && /^-?\d+$/.test(value.trim()) ? Number(value) : value;
        if (!Number.isInteger(n)) { errors[path] = 'Must be a whole number.'; return undefined; }
        if (spec.min !== undefined && n < spec.min) { errors[path] = `Must be at least ${spec.min}.`; return undefined; }
        if (spec.max !== undefined && n > spec.max) { errors[path] = `Must be at most ${spec.max}.`; return undefined; }
        return n;
      }
      case 'list':
        return validateList(spec, value, path, errors);
      case 'object':
        return validateObject(spec, value, path, errors);
      default:
        errors[path] = 'Unsupported field type.';
        return undefined;
    }
  } catch {
    errors[path] = 'Invalid value.';
    return undefined;
  }
}
