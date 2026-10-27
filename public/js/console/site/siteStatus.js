// The dashboard's website card data: the live revision, whether the draft differs from it, and the
// media count. Pure apart from the `get` it is given, so Node tests can stand in for the API.

const PAGE_SIZE = 100;

/**
 * The live revision's list row (metadata only, never the document). It is the row marked isCurrent, or
 * the one the draft's publishedRevisionId names. The newest page is searched first, then older pages
 * through `fetchPage(page)`; null when no revision is live.
 */
export async function pickLiveRevision(firstPage, publishedRevisionId, fetchPage) {
  const isLive = (r) => r.isCurrent === true || (publishedRevisionId != null && r.RevisionId === publishedRevisionId);
  let found = (firstPage?.rows || []).find(isLive);
  if (found || !publishedRevisionId) return found || null;
  const size = firstPage?.pageSize || PAGE_SIZE;
  const pages = Math.ceil((firstPage?.total || 0) / size);
  for (let p = 2; p <= pages && !found; p++) found = ((await fetchPage(p))?.rows || []).find(isLive);
  return found || null;
}

/**
 * { ok: true, live, unpublished, mediaTotal } or, when a site request fails, { ok: false, error }.
 * The media count is optional (null when it is not allowed or cannot be read).
 */
export async function loadWebsiteStatus(get, { media = false } = {}) {
  try {
    const revisions = (page) => get('/api/m/site/revisions', { page, pageSize: PAGE_SIZE });
    const [draft, first, changes, lib] = await Promise.all([
      get('/api/m/site/draft'),
      revisions(1),
      get('/api/m/site/changes'),
      media ? get('/api/m/media', { pageSize: 1 }).catch(() => null) : null,
    ]);
    const live = await pickLiveRevision(first, draft.publishedRevisionId, revisions);
    return { ok: true, live, unpublished: changes.isEmpty === false, mediaTotal: lib ? lib.total : null };
  } catch (error) {
    return { ok: false, error };
  }
}
