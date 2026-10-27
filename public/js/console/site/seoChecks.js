// The SEO screen's checks on one page's search listing. Pure: no DOM, so Node tests import it.

export const TITLE_MAX = 70;
export const DESC_MAX = 160;
/** Search results show roughly this much; longer text is cut off there. */
export const TITLE_SHOWN = 60;
export const DESC_SHOWN = 155;

/** Warnings for a page's search title and description ([] when both look fine). */
export function seoWarnings(page) {
  const t = typeof page?.seo?.title === 'string' ? page.seo.title : '';
  const d = typeof page?.seo?.description === 'string' ? page.seo.description : '';
  const out = [];
  if (!t.trim()) out.push('No search title: the page title is used.');
  else if (t.length > TITLE_SHOWN) out.push(`The search title is long: search results show about ${TITLE_SHOWN} characters.`);
  if (!d.trim()) out.push('No description: search engines pick their own text from the page.');
  else if (d.length > DESC_SHOWN) out.push(`The description is long: search results show about ${DESC_SHOWN} characters.`);
  return out;
}
