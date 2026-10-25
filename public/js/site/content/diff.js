// Comparing two site documents. Pure ES module.

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const keysDiffering = (a = {}, b = {}) => [...new Set([...Object.keys(a || {}), ...Object.keys(b || {})])].filter((k) => !same((a || {})[k], (b || {})[k]));
const brief = (p) => ({ id: p.id, title: p.title });
const briefSection = (s) => ({ id: s.id, type: s.type });

function diffSections(a = [], b = []) {
  const ai = new Map(a.map((s, i) => [s.id, i]));
  const bi = new Map(b.map((s, i) => [s.id, i]));
  const out = { added: [], removed: [], moved: [], changed: [] };
  for (const s of a) if (!bi.has(s.id)) out.removed.push(briefSection(s));
  for (const s of b) if (!ai.has(s.id)) out.added.push(briefSection(s));
  b.forEach((s, j) => {
    if (!ai.has(s.id)) return;
    const i = ai.get(s.id);
    const before = a[i];
    const fields = [...keysDiffering(before.settings, s.settings)];
    if (!same(before.style, s.style)) fields.push('style');
    if (before.hidden !== s.hidden) fields.push('hidden');
    if (before.type !== s.type) fields.push('type');
    if (fields.length) out.changed.push({ id: s.id, type: s.type, fields });
    const neighbours = (list, k) => [list[k - 1] && list[k - 1].id, list[k + 1] && list[k + 1].id];
    if (i !== j && !same(neighbours(a, i), neighbours(b, j))) out.moved.push(briefSection(s));
  });
  return out;
}

/** What changed from document `a` to document `b`. */
export function siteDiff(a, b) {
  const pa = (a && a.pages) || [];
  const pb = (b && b.pages) || [];
  const byA = new Map(pa.map((p) => [p.id, p]));
  const byB = new Map(pb.map((p) => [p.id, p]));
  const pages = {
    added: pb.filter((p) => !byA.has(p.id)).map(brief),
    removed: pa.filter((p) => !byB.has(p.id)).map(brief),
    changed: [],
  };
  for (const p of pb) {
    const before = byA.get(p.id);
    if (!before || same(before, p)) continue;
    const meta = ['title', 'slug', 'status', 'seo', 'kind', 'systemKey'].filter((k) => !same(before[k], p[k]));
    const sections = diffSections(before.sections, p.sections);
    if (meta.length || sections.added.length || sections.removed.length || sections.moved.length || sections.changed.length) {
      pages.changed.push({ id: p.id, title: p.title, sections, meta });
    }
  }
  const colors = keysDiffering(a && a.theme && a.theme.colors, b && b.theme && b.theme.colors).map((k) => `colors.${k}`);
  const theme = [...keysDiffering({ ...(a && a.theme), colors: 0 }, { ...(b && b.theme), colors: 0 }).filter((k) => k !== 'colors'), ...colors];
  const diff = {
    pages,
    settings: keysDiffering(a && a.settings, b && b.settings),
    theme,
    navigation: !same(a && a.navigation, b && b.navigation),
    copy: keysDiffering(a && a.copy, b && b.copy),
    checkout: !same(a && a.checkout, b && b.checkout),
    isEmpty: false,
  };
  diff.isEmpty = !pages.added.length && !pages.removed.length && !pages.changed.length && !diff.settings.length && !diff.theme.length && !diff.navigation && !diff.copy.length && !diff.checkout;
  return diff;
}

/** A short human-readable account of a diff, at most 2,000 characters. */
export function diffSummary(diff) {
  if (!diff || diff.isEmpty) return 'No changes';
  const parts = [];
  for (const p of diff.pages.changed) {
    const bits = [];
    const s = p.sections;
    for (const c of s.changed) bits.push(`changed ${c.type} (${c.fields.join(', ')})`);
    for (const x of s.added) bits.push(`added ${x.type}`);
    for (const x of s.removed) bits.push(`removed ${x.type}`);
    for (const x of s.moved) bits.push(`moved ${x.type}`);
    if (p.meta.length) bits.push(`page details (${p.meta.join(', ')})`);
    parts.push(`${p.title}: ${bits.join(', ')}`);
  }
  for (const p of diff.pages.added) parts.push(`added page ${p.title}`);
  for (const p of diff.pages.removed) parts.push(`removed page ${p.title}`);
  if (diff.settings.length) parts.push(`settings (${diff.settings.join(', ')})`);
  if (diff.theme.length) parts.push(`theme (${diff.theme.join(', ')})`);
  if (diff.navigation) parts.push('navigation');
  if (diff.copy.length) parts.push(`wording (${diff.copy.length} ${diff.copy.length === 1 ? 'text' : 'texts'})`);
  if (diff.checkout) parts.push('checkout');
  const text = parts.join('; ');
  return text.length <= 2000 ? text : `${text.slice(0, 1997)}...`;
}
