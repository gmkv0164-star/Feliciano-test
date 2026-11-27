'use strict';
const { SETTING_KEYS } = require('../core/constants');
const { validation, notFound } = require('../core/errors');
const { validateObject } = require('../core/validate');

class SettingsService {
  constructor({ db, audit }) { this.db = db; this.audit = audit; }
  async all() {
    const rows = await this.db.query('SELECT SettingKey, SettingValue FROM dbo.AppSettings');
    const out = Object.fromEntries(Object.entries(SETTING_KEYS).map(([k, s]) => [k, s.default]));
    for (const r of rows) if (Object.hasOwn(SETTING_KEYS, r.SettingKey)) out[r.SettingKey] = r.SettingValue;
    return out;
  }
  async getInt(key) { return parseInt((await this.all())[key], 10); }
  /**
   * Settings are stored as text, so a money rate needs parsing rather than casting.
   * Falls back to the declared default when the stored value is unreadable: a corrupted row
   * should make costing fall back to a known number, not produce NaN and silently zero every
   * labour figure in the system.
   */
  async getDecimal(key) {
    const raw = (await this.all())[key];
    const n = Number(raw);
    return Number.isFinite(n) ? n : Number(Object.hasOwn(SETTING_KEYS, key) ? SETTING_KEYS[key].default ?? 0 : 0);
  }
  /** Safe subset for the public site. */
  async publicInfo() { const a = await this.all(); return { phone: a['business.contact_phone'], address: a['business.address'], minLeadHours: parseInt(a['orders.min_lead_hours'], 10) }; }
  async set(actor, key, input, ip) {
    const spec = Object.hasOwn(SETTING_KEYS, key) ? SETTING_KEYS[key] : null;
    if (!spec) throw notFound('Unknown setting.');
    const v = validateObject({ value: { ...spec, required: true } }, input);
    const value = String(v.value);
    await this.db.tx(async (t) => {
      await t.query(`MERGE dbo.AppSettings AS tgt USING (SELECT @k AS K) AS src ON tgt.SettingKey = src.K
                     WHEN MATCHED THEN UPDATE SET SettingValue = @v, UpdatedByAccountId = @a, UpdatedAt = SYSUTCDATETIME()
                     WHEN NOT MATCHED THEN INSERT (SettingKey, SettingValue, UpdatedByAccountId) VALUES (@k, @v, @a);`, { k: key, v: value, a: actor.AccountId });
      await this.audit.record(t, { actor, action: 'settings.update', entityType: 'settings', entityId: key, summary: { value }, ip });
    });
    return this.all();
  }
}
module.exports = { SettingsService };
