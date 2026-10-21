import { h, fmtDateTime } from '../../core/dom.js';
import { get } from '../../core/api.js';
import { badge } from '../../core/ui.js';
import { listView } from '../common.js';

export default {
  id: 'audit', title: 'Audit log', requires: ['audit', 'view'],
  async render() {
    const action = { name: 'action', label: 'Action starts with', el: h('input', { type: 'text', placeholder: 'e.g. account.', 'aria-label': 'Action prefix' }) };
    const l = listView({ load: (q) => get('/api/m/audit', q), filters: [action], searchPlaceholder: 'Search details', pageSize: 25, caption: 'Audit log',
      columns: [{ label: 'When', render: (r) => fmtDateTime(r.CreatedAt) }, { label: 'Who', render: (r) => (r.ActorAccountId ? `#${r.ActorAccountId}` : 'system / anonymous') }, { label: 'Role', render: (r) => (r.ActorRole ? badge(r.ActorRole) : '') }, { key: 'Action', label: 'Action', render: (r) => h('span', { class: 'mono' }, r.Action) }, { label: 'Record', render: (r) => `${r.EntityType}${r.EntityId ? ` #${r.EntityId}` : ''}` }, { label: 'Details', render: (r) => h('code', { class: 'audit-sum' }, r.Summary || '') }, { key: 'Ip', label: 'IP' }] });
    return l.el;
  },
};
