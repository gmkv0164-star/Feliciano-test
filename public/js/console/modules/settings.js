import { h, mount } from '../../core/dom.js';
import { get, put } from '../../core/api.js';
import { toast, toastError } from '../../core/ui.js';
import { section } from '../common.js';

const LABELS = {
  'orders.min_lead_hours': ['Minimum notice for online orders (hours)', 'number'],
  // 0 = no limit. Also editable from the Order calendar, next to the days it affects.
  'orders.max_trays_per_day': ['Max party trays per delivery day (0 = no limit)', 'number'],
  'reports.low_margin_percent': ['Low-margin threshold (%)', 'number'],
  // One rate for every product. It is stamped onto each order when it is placed, so
  // changing it reprices new orders without restating any that already exist.
  'labor.cost_per_pax': ['Labour cost per pax (\u20b1)', 'number'],
  'business.contact_phone': ['Public contact phone', 'text'],
  'business.address': ['Public address', 'text'],
};
export default {
  id: 'settings', title: 'Settings', requires: ['settings', 'view'],
  async render() {
    const s = await get('/api/m/settings');
    return h('div', { class: 'stack' }, section('Application settings', h('div', { class: 'stack' }, Object.entries(LABELS).map(([key, [label, type]], i) => {
      const input = h('input', { id: `s${i}`, type, value: s[key], min: type === 'number' ? 0 : null });
      return h('div', { class: 'field field-inline' }, h('label', { for: `s${i}` }, label), input, h('button', { class: 'btn btn-primary btn-sm', type: 'button', onClick: async (e) => { e.currentTarget.disabled = true; try { await put(`/api/m/settings/${key}`, { value: type === 'number' ? Number(input.value) : input.value }); toast('Setting saved'); } catch (x) { toastError(x); } finally { e.currentTarget.disabled = false; } } }, 'Save'));
    }))), section('Login identifiers', h('p', null, 'Identifier format is configured on the server (IDENTIFIER_STRATEGY and IDENTIFIER_DOMAIN in the environment) so it cannot be changed from the browser. See the README for the Gmail / Google Workspace limitation.')));
  },
};
