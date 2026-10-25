// Media references inside a site document. Pure ES module.

/** Sorted unique `mediaId`s found anywhere in the document (bundled `asset` paths are not counted). */
export function collectMediaRefs(doc) {
  const found = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) { v.forEach(walk); return; }
    if (v === null || typeof v !== 'object') return;
    if (Number.isInteger(v.mediaId) && v.mediaId > 0) found.add(v.mediaId);
    for (const x of Object.values(v)) walk(x);
  };
  walk(doc);
  return [...found].sort((a, b) => a - b);
}
