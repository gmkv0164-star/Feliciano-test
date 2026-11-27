// Sidebar navigation: Dashboard pinned on top, everything else in collapsible groups.
// Groups are sorted A–Z by label, and links are sorted A–Z inside each group.
//
// RBAC note: `available` is ALREADY filtered by role in shell.js (MODULES -> can(...)).
// This file only arranges what the role may see; it never adds a link. A group whose
// links were all filtered out is not drawn at all. The server still checks every
// permission on its own, so hiding a link is about clarity, never about security.
import { h } from '../core/dom.js';

const PINNED = new Set(['dashboard']);

// Module ids come from each module's `id` (see modules/index.js).
const GROUPS = [
  { id: 'admin', label: 'Administration', modules: ['accounts', 'audit', 'settings'] },
  { id: 'stock', label: 'Inventory & purchasing', modules: ['ingredients', 'inventory', 'ingredient-units', 'purchasing', 'suppliers', 'supplier-items'] },
  { id: 'kitchen', label: 'Kitchen & orders', modules: ['customers', 'kitchen-board', 'order-calendar', 'orders', 'production', 'team-orders'] },
  { id: 'menu', label: 'Menu & products', modules: ['categories', 'products', 'recipes', 'weekly-menu'] },
  { id: 'sales', label: 'Sales & finance', modules: ['expenses', 'food-variance', 'reports'] },
  { id: 'website', label: 'Website', modules: ['appearance', 'content', 'history', 'media', 'pages', 'seo', 'website'] },
];
// A module that someone adds later but forgets to place still shows up, under "Other".
const OTHER = { id: 'other', label: 'Other', modules: [] };
const KNOWN_GROUP_IDS = new Set([...GROUPS, OTHER].map((g) => g.id));

const GROUP_OF = new Map();
for (const g of GROUPS) for (const id of g.modules) GROUP_OF.set(id, g.id);

const collator = new Intl.Collator('en', { sensitivity: 'base', numeric: true });

// localStorage can throw (private mode, storage disabled) — the menu must still work.
export const store = {
  get(key) { try { return localStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { localStorage.setItem(key, value); } catch { /* just don't remember */ } },
};

// Anything read back from localStorage is untrusted input: the user (or an extension)
// can edit it. Accept only an array of group ids we actually know.
function readOpenGroups(key) {
  try {
    const parsed = JSON.parse(store.get(key) || '[]');
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((v) => typeof v === 'string' && KNOWN_GROUP_IDS.has(v)));
  } catch {
    return new Set();
  }
}

const link = (m) => h('a', { class: 'side-link', href: `#/${m.id}` }, m.title);

/** Returns the nodes to mount inside <nav>. */
export function buildNav(available, role) {
  const key = `ftcb.nav.openGroups.${role}`;
  const open = readOpenGroups(key);

  const pinned = available.filter((m) => PINNED.has(m.id));
  const buckets = new Map();
  for (const m of available) {
    if (PINNED.has(m.id)) continue;
    const gid = GROUP_OF.get(m.id) || OTHER.id;
    if (!buckets.has(gid)) buckets.set(gid, []);
    buckets.get(gid).push(m);
  }

  const groups = [...GROUPS, OTHER]
    .filter((g) => buckets.has(g.id))
    .sort((a, b) => collator.compare(a.label, b.label))
    .map((g) => {
      const items = buckets.get(g.id).sort((a, b) => collator.compare(a.title, b.title));
      const details = h('details', { class: 'nav-group', open: open.has(g.id), dataset: { group: g.id } },
        h('summary', { class: 'nav-group-label' },
          h('span', null, g.label),
          h('span', { class: 'nav-count', 'aria-hidden': 'true' }, String(items.length))),
        h('div', { class: 'nav-group-links' }, items.map(link)));
      details.addEventListener('toggle', () => {
        if (details.open) open.add(g.id); else open.delete(g.id);
        store.set(key, JSON.stringify([...open]));
      });
      return details;
    });

  return [...pinned.map(link), ...groups];
}

/** Mark the current link, open its group, and highlight that group's label. */
export function markCurrent(nav, moduleId) {
  let current = null;
  nav.querySelectorAll('a.side-link').forEach((a) => {
    if (a.getAttribute('href') === `#/${moduleId}`) { a.setAttribute('aria-current', 'page'); current = a; } else a.removeAttribute('aria-current');
  });
  nav.querySelectorAll('details.nav-group').forEach((d) => d.classList.toggle('has-current', !!current && d.contains(current)));
  const group = current?.closest('details.nav-group');
  if (group && !group.open) group.open = true;
}
