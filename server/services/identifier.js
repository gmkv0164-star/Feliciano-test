'use strict';
/**
 * Account LOGIN IDENTIFIER generation.
 *
 * IMPORTANT: a generated identifier is NOT a real mailbox and is NEVER used for authorization.
 * Gmail cannot be provisioned by this application. Strategies are swappable so a real
 * provisioning integration (e.g. Google Workspace Admin SDK on a company domain) can be added later.
 */
const crypto = require('node:crypto');
const { ROLE_LIST } = require('../core/constants');

function normalizeName(name) {
  const s = String(name || '').normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  return s || 'user';
}

class GmailStyleStrategy {
  constructor() { this.domain = 'gmail.com'; this.kind = 'generated-gmail-style'; this.maxLocal = 30; }
  localPart(prefix, slug, suffix) {
    const room = this.maxLocal - prefix.length - 1 - suffix.length;
    return `${prefix}.${slug.slice(0, Math.max(1, room))}${suffix}`;
  }
}
class WorkspaceDomainStrategy {
  constructor(domain) {
    if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(domain || '')) throw new Error('IDENTIFIER_DOMAIN is not a valid domain.');
    this.domain = domain.toLowerCase(); this.kind = 'workspace-domain-unprovisioned'; this.maxLocal = 64;
  }
  localPart(prefix, slug, suffix) { return `${prefix}.${slug.slice(0, this.maxLocal - prefix.length - 1 - suffix.length)}${suffix}`; }
}

function strategyFromConfig({ strategy, domain }) {
  if (strategy === 'workspace') return new WorkspaceDomainStrategy(domain);
  if (strategy === 'gmail_style' || !strategy) return new GmailStyleStrategy();
  throw new Error(`Unknown IDENTIFIER_STRATEGY "${strategy}".`);
}

class IdentifierGenerator {
  constructor(strategy, randomInt = crypto.randomInt) { this.strategy = strategy; this.randomInt = randomInt; }
  /** attempt grows the suffix length so retries after a unique-constraint hit converge quickly. */
  generate(role, displayName, attempt = 0) {
    if (!ROLE_LIST.includes(role)) throw new Error('Unknown role for identifier generation.');
    const digits = 4 + Math.min(attempt, 4);
    const suffix = String(this.randomInt(10 ** (digits - 1), 10 ** digits));
    const local = this.strategy.localPart(role, normalizeName(displayName), suffix);
    return { loginId: `${local}@${this.strategy.domain}`, kind: this.strategy.kind };
  }
}
module.exports = { normalizeName, GmailStyleStrategy, WorkspaceDomainStrategy, IdentifierGenerator, strategyFromConfig };
