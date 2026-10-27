# Superadmin website management: final report

- **Branch:** `feature/site-management`. It holds 45 commits on top of `main` (782f954): 108 files changed, about 13,800 lines added and 280 removed.
- **Status:** all 23 plan tasks are built, reviewed and verified, including the real SQL Server check on a test copy.

## 1. What the project was before

The audit (Phase 0) found the following:
- **Stack:** Node.js 20+ on the built-in `http` module, Microsoft SQL Server through `mssql` with hand-written migrations 001–006, and vanilla ES-module front ends with no build step. The site has a strict CSP and a `script-src 'self'` policy.
- **Hard-coded content:** almost all public website copy lived in `public/js/site/views.js` and `app.js`. Only the phone number, address and minimum notice came from `dbo.AppSettings`.
- **Missing pieces:** there was no CMS, no drafts, no revisions, no media upload, and no online payments (methods are recorded by hand).
- **Roles:** customer, staff, admin and superadmin, enforced on the server by one permission matrix and a test that covers every route against every role.
- **Tests:** 241, all passing.

## 2. What was built

| Area | What the superadmin can now do |
|---|---|
| **Website editor** (console → Website) | See the real site in a preview with Desktop, Tablet and Mobile sizes, click any text, image, button, menu link or footer item to edit it, and use undo/redo. Autosave runs 3 s after the last edit, and the editor warns before you leave with unsaved changes. The toolbar has Save draft, Preview, Publish and Discard. |
| **Section builder** | Add from 18 content section types, insert between sections, drag or ↑ ↓ to reorder, duplicate, hide/show and delete (with a confirmation). Edit items inside a section. Each section has its own style options: background, alignment, spacing, width and tone. |
| **Preview before going live** | Drafts are stored on the server and never reach visitors. The preview page can't place orders or save anything. Before publishing you see a change summary and warnings; errors block publishing. |
| **Time Machine** | Every publish is kept as a version. You can compare two versions in plain English, preview an old one, and restore it as a new draft. Restoring never changes history. |
| **Pages & navigation** | Add, duplicate, reorder, publish, hide and archive pages. Set the homepage, edit slugs and SEO, and edit the header menu (one sub-level) and footer. The built-in pages (Home, Menu, Weekly, Checkout, Account) are protected. |
| **Content** | Search every piece of text on the site and jump straight to it in the editor. |
| **Appearance** | Change the logo, favicon, colours, fonts, corner radius, shadows, button shape and density, with a live preview. |
| **SEO** | Edit every page's search title and description, with length counters and warnings. |
| **Media library** | Upload PNG, JPEG, WebP or GIF images (up to 5 MB) and MP4 videos (up to 25 MB). Rename them, add alt text, sort them into folders and tags, replace a file (with a confirmation), and un-archive. Files in use can't be deleted. A file that only older versions use is archived, not deleted. |
| **Checkout presentation** | Choose which of the four existing payment methods customers see, with instructions for each, and edit the checkout wording. The server refuses a method that has been switched off, for customer orders only. |
| **Dashboard** | A card shows the live version, when it was published, and whether there are unpublished changes. |

## 3. How it works

- **One content system.** All website content is a single validated JSON document. There is one draft (`dbo.SiteDraft`), one published pointer (`dbo.SitePublished`), and revisions that can't be changed (`dbo.SiteRevisions`, protected by a database trigger).
- **One renderer.** The live site, the editor preview and the Time Machine preview all use the same renderer (`public/js/site/render/`). The browser and the server share the same section registry and validator (`public/js/site/content/`).
- **Publishing in one transaction.** Publishing locks the pointer and the draft, checks that nothing changed since you reviewed it, validates, records the new version, moves the pointer and writes the audit entry. If any step fails, the whole publish is undone and the old version stays live.
- **No silent overwrites.** Every save is checked against the version it started from. If someone else saved in between, you're asked whether to load the newer draft or keep yours. Edits made while switching screens are carried over, never dropped.

## 4. Security

- **Superadmin only:** only the superadmin holds the new `site`, `siteRevisions` and `media` permissions. This is enforced on the server and covered by the every-route, every-role test.
- **Request checks:** CSRF and Origin checks apply to every change, including uploads. Publish, restore, discard and delete need explicit confirmation.
- **No code from content:** content is never HTML. Every element is built as text nodes, links are limited to pages, sections, https, tel and mailto, and colours and fonts come from strict patterns or allowlists. Guard tests fail the build if `innerHTML` or inline styles appear.
- **Upload checks:**
  - uploads are refused before any bytes are read unless you're signed in as superadmin;
  - a file's type is decided from its contents, not its name, and SVG is refused;
  - files get random names and are stored outside the web folder;
  - they're served with `nosniff`, have their own rate limit, and support byte ranges so videos play on iPhones.
- **Tamper-proof history:** the activity log and saved versions can't be edited or deleted, even directly in the database.
- **Payments unchanged:** totals, payment recording and the *Paid* rule are untouched, and the scope-guard tests that ban gateways and webhooks still pass.

## 5. Database changes

**Migration `007_site_content.sql`** adds `SiteDraft`, `SitePublished`, `SiteRevisions`, `MediaAssets` and `SiteMediaUsage`. It also adds two INSTEAD OF triggers, which make revisions and the audit log append-only, and a check that the compatibility level is 130 or higher. Nothing existing is changed or dropped.

The owner applied 007 to the real database on 26 October 2026, and website versions have been published there successfully since.

## 6. Tests and verification (actual results)

- **Unit tests:** `npm test` gives **464 passed, 0 failed** (241 at the start).
- **Syntax check:** `npm run check` reports that all JavaScript parses.
- **Browser suites:** `npm run e2e` runs customer, console and site against the demo server, and **all three passed** with no console errors and no CSP violations. The site suite covers:
  - the public site staying unchanged;
  - pasted code showing as plain text;
  - the live preview and its safety rules;
  - editing by clicking, building sections, devices, autosave, publishing and conflicts;
  - the Time Machine restore flow;
  - media upload, picking, replace, delete and un-archive;
  - Pages, Content, Appearance, SEO and checkout methods.
- **Reviews:** an independent review checked every task before the next started, then a final review covered the whole branch. All Critical and Important findings were fixed and re-checked.
- **Real SQL Server (Task 23, 27 October 2026):** run on a throwaway copy, `FelicianoTrays_SiteTest`, which was deleted afterwards. The owner's `FelicianoTrays` was never queried. Every check passed, 0 failed:
  - migrations 001–007, the seed scripts, and "site: revision 1 live";
  - the schema and triggers;
  - 20 site API checks, including conflicts, publish, compare and restore;
  - 33 media checks, including upload, ranges, replace, in-use delete, archive and un-archive, and the SVG refusal;
  - 8 checks that revisions and the audit log can't be changed;
  - 18 checks on the OUTPUT and OPENJSON database paths;
  - concurrency: simultaneous publishes give one winner and no duplicate versions; the delete-versus-save race never returns a server error; first-time setup creates exactly one revision 1 even across 5 processes;
  - 2,000-character summaries.
- **Not verified:** the browser suites ran on Microsoft Edge, because Playwright's own Chromium isn't installed on this PC.
- **Pre-existing bug found (not part of this work):** the optional shared SQL rate limiter (`server/http/sqlRateLimiter.js`, from the handover, migration 005) fails with SQL error 10714 on every request. Its MERGE has two `WHEN MATCHED` clauses. It quietly falls back to per-process counting, so nothing breaks, but `RATE_LIMIT_STORE=sql` never actually takes effect.

## 7. Dependencies

**None added.** Runtime dependencies are still only `argon2` and `mssql`.

## 8. Setup and deployment

1. Back up the database.
2. Run `npm run migrate`. This applies 007; it's already done on the owner's database.
3. Run `npm run seed:site` to create version 1 from today's site.
4. `storage/media/` (or `MEDIA_DIR`) holds uploaded files. Back it up together with the database.
5. In production, set `TRUST_PROXY` correctly and consider setting the server's `requestTimeout`.

## 9. Known limitations and next steps

- **Replaced files:** a replaced file can be cached by browsers for up to 5 minutes, as the spec set.
- **Carried edits:** edits carried between screens live in memory, so reloading the browser at that moment loses them. A warning appears first.
- **Videos:** YouTube and Vimeo appear as link cards, because the security policy blocks frames from other sites.
- **Insert buttons:** "Insert here" buttons are in the section list only, not on the preview itself.
- **Media URLs:** `/media/<id>` is public by number, so a draft-only image could be guessed.
- **Other:** a few minor polish items are recorded but not blocking, such as the wording of one warning and some extra test coverage.
- **Next:** fix the pre-existing shared rate-limiter MERGE (section 6) if you plan to run more than one server instance.

## 10. Decisions made during the build

Each decision is listed with its cost if it turns out wrong.

1. All five built-in pages are part of the starting site. *Cost:* small edit to the defaults.
2. The browser keeps its own copy of the payment-method list, and a test keeps it equal to the server's. *Cost:* one import change.
3. One "menu highlight" section covers both homepage menu blocks (categories and products). *Cost:* split it later.
4. Every editor field has a human label. *Cost:* a rename.
5. Text can include `{minLeadHours}`, `{phone}` and `{address}`, filled in from Settings, so the homepage stays tied to Settings. *Cost:* a renderer change.
6. Contact and footer show phone and address from Settings, and the old `#how` and `#contact` anchors still work. *Cost:* small.
7. Migration 007 was tightened before anyone applied it. *Cost:* none.
8. Hidden sections never reach visitors. *Cost:* none.
9. Dead menu links to hidden pages are removed, the database compatibility is checked, and the test database refuses nested transactions. *Cost:* small.
10. Stronger publish tests, the draft stores exactly what was published, and very large ids are refused. *Cost:* small.
11. The homepage shows all menu categories, empty categories are skipped, and the info-band colour options were fixed. *Cost:* one condition.
12. The weekly tab title and checkout method order were kept exactly as today. *Cost:* a default edit.
13. Links in the preview can't open new tabs, and a failed preview draw is cleared. *Cost:* tiny.
14. Built-in page sections can't be hidden. *Cost:* one guard.
15. One browser test moved from Task 14 to Task 15. *Cost:* none.
16. Settings panels refuse to write when they're out of date, field warnings appear as you type, and empty image slots are prevented. *Cost:* small.
17. Menu, footer and announcement can be clicked in the preview to edit them. *Cost:* moderate.
18. "Insert here" buttons are in the section list only, not on the preview canvas. *Cost:* adding canvas buttons later.
19. Change summaries read in plain English, and the restore message about archived images was corrected. *Cost:* small.
20. Upload refusals close connections using standard Node.js features only, with per-route limits and validated settings. *Cost:* small.
21. A misconfigured upload limit fails closed. *Cost:* tiny.
22. Media hardening: a locked in-use check, video byte ranges, a rate limit, and no duplicate audit entries. *Cost:* small.
23. Switching screens saves first, and save clashes are carried to the next screen. The homepage can be reset to Home, and the dashboard shows errors. *Cost:* moderate.
