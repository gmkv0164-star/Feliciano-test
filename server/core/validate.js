'use strict';
const { validation } = require('./errors');

const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const EMAIL = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;

function coerce(spec, raw) {
  if (raw === null || raw === undefined || raw === '') {
    if (spec.nullable) return { value: null };
    if (spec.required) return { error: 'This field is required.' };
    return { skip: true };
  }
  switch (spec.type) {
    case 'string':
    case 'text': {
      if (typeof raw !== 'string') return { error: 'Must be text.' };
      const v = raw.trim();
      if (spec.type === 'string' ? /[\u0000-\u001F\u007F]/.test(v) : CONTROL.test(v)) return { error: 'Contains invalid characters.' };
      if (spec.required && v.length === 0) return { error: 'This field is required.' };
      if (spec.min && v.length < spec.min) return { error: `Must be at least ${spec.min} characters.` };
      if (spec.max && v.length > spec.max) return { error: `Must be at most ${spec.max} characters.` };
      if (spec.pattern && !spec.pattern.test(v)) return { error: spec.patternMessage || 'Format is invalid.' };
      return { value: v };
    }
    case 'email': {
      if (typeof raw !== 'string' || !EMAIL.test(raw.trim()) || raw.length > 254) return { error: 'Enter a valid email address.' };
      return { value: raw.trim().toLowerCase() };
    }
    case 'int': {
      const n = typeof raw === 'string' && /^-?\d+$/.test(raw.trim()) ? Number(raw) : raw;
      if (!Number.isInteger(n)) return { error: 'Must be a whole number.' };
      if (spec.min !== undefined && n < spec.min) return { error: `Must be at least ${spec.min}.` };
      if (spec.max !== undefined && n > spec.max) return { error: `Must be at most ${spec.max}.` };
      return { value: n };
    }
    case 'decimal': {
      const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
      if (typeof n !== 'number' || !Number.isFinite(n)) return { error: 'Must be a number.' };
      const scale = spec.scale ?? 2;
      if (Math.abs(n * 10 ** scale - Math.round(n * 10 ** scale)) > 1e-6) return { error: `Use at most ${scale} decimal places.` };
      if (spec.min !== undefined && n < spec.min) return { error: `Must be at least ${spec.min}.` };
      if (spec.max !== undefined && n > spec.max) return { error: `Must be at most ${spec.max}.` };
      if (spec.nonZero && n === 0) return { error: 'Cannot be zero.' };
      return { value: n };
    }
    case 'bool':
      if (typeof raw !== 'boolean') return { error: 'Must be true or false.' };
      return { value: raw };
    case 'enum':
      if (typeof raw !== 'string' || !spec.values.includes(raw)) return { error: `Must be one of: ${spec.values.join(', ')}.` };
      return { value: raw };
    case 'date': {
      if (typeof raw !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) return { error: 'Use the format YYYY-MM-DD.' };
      const d = new Date(`${raw}T00:00:00Z`);
      if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== raw) return { error: 'Not a valid date.' };
      return { value: raw };
    }
    case 'datetime': {
      if (typeof raw !== 'string') return { error: 'Not a valid date and time.' };
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return { error: 'Not a valid date and time.' };
      return { value: d.toISOString() };
    }
    default:
      return { error: 'Unsupported field type.' };
  }
}

/**
 * Validates `input` against `schema`. Unknown keys are rejected (blocks mass assignment).
 * partial=true is used for updates: required is not enforced, createOnly fields are rejected.
 */
function validateObject(schema, input, { partial = false } = {}) {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw validation({ _: 'Send a JSON object.' });
  const errors = {};
  const values = {};
  for (const key of Object.keys(input)) {
    if (!Object.prototype.hasOwnProperty.call(schema, key)) errors[key] = 'Unknown field.';
    else if (partial && schema[key].createOnly) errors[key] = 'This field cannot be changed.';
  }
  for (const [name, spec] of Object.entries(schema)) {
    if (errors[name]) continue;
    const present = Object.prototype.hasOwnProperty.call(input, name);
    if (!present) {
      if (!partial && spec.required) errors[name] = 'This field is required.';
      else if (!partial && spec.default !== undefined) values[name] = spec.default;
      continue;
    }
    const r = coerce(spec, input[name]);
    if (r.error) errors[name] = r.error;
    else if (!r.skip) values[name] = r.value;
    else if (!partial && spec.default !== undefined) values[name] = spec.default;
  }
  if (Object.keys(errors).length) throw validation(errors);
  if (partial && Object.keys(values).length === 0) throw validation({ _: 'Send at least one field to change.' });
  return values;
}

function validateId(raw, label = 'id') {
  const n = typeof raw === 'string' && /^\d{1,9}$/.test(raw) ? Number(raw) : raw;
  if (!Number.isInteger(n) || n <= 0) throw validation({ [label]: 'Must be a positive whole number.' });
  return n;
}

const PHONE = /^[0-9+()\-\s]{7,20}$/;
module.exports = { validateObject, validateId, PHONE };
