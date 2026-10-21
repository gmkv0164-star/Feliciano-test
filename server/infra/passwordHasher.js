'use strict';
const crypto = require('node:crypto');
const { validation } = require('../core/errors');

/** Argon2id with OWASP-recommended minimum parameters. The `argon2` package is loaded lazily. */
class Argon2Hasher {
  constructor() { this.argon2 = null; this.opts = { type: 2, memoryCost: 19456, timeCost: 2, parallelism: 1 }; }
  _lib() { if (!this.argon2) this.argon2 = require('argon2'); return this.argon2; }
  hash(password) { return this._lib().hash(password, this.opts); }
  async verify(hash, password) { try { return await this._lib().verify(hash, password); } catch { return false; } }
}

function validatePassword(password, { loginId = '' } = {}) {
  const errors = [];
  if (typeof password !== 'string') errors.push('Password must be text.');
  else {
    if (password.length < 12) errors.push('Use at least 12 characters.');
    if (password.length > 128) errors.push('Use at most 128 characters.');
    if (loginId && password.toLowerCase().includes(String(loginId).split('@')[0].toLowerCase()) && loginId.length > 3) errors.push('Password must not contain your login ID.');
    if (/^(.)\1+$/.test(password)) errors.push('Password is too repetitive.');
  }
  if (errors.length) throw validation({ password: errors.join(' ') });
}

/** Generated once-only temporary password (shown a single time, never stored in plaintext). */
function generateTempPassword() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 16; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return `${s.slice(0, 5)}-${s.slice(5, 10)}-${s.slice(10)}`;
}
module.exports = { Argon2Hasher, validatePassword, generateTempPassword };
