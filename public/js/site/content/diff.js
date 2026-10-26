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

// The words for a diff (diffSummary, diffGroups) live in ./diffText.js.
