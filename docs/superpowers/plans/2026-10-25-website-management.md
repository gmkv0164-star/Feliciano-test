# Superadmin Website Management Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task by task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let the superadmin edit, build, preview, publish and restore the public website from the console, using one versioned site document.

**Architecture:**
- The site document's types, validation, section registry, diff and media references are pure ES modules under `public/js/site/content/`. The browser imports them, and the server loads the same files through a cached `import()`.
- SQL Server stores one draft row, one published pointer and immutable revisions.
- One DOM renderer (`public/js/site/render/`) draws the public site, the editor's preview iframe, and the previews of past revisions.

**Tech Stack:** Node 20+ (CommonJS server, built-in `http`), `mssql`, vanilla ES modules (no build step), `node:test`, Playwright e2e against `scripts/preview-server.js`.

**Spec:** `docs/superpowers/specs/2026-10-25-website-management-design.md`. Read it before starting any task. Section references below (§n) point into it.

## Global Constraints

- No new runtime dependencies. `package.json` `dependencies` stay `argon2` and `mssql`.
- Never edit migrations `001`–`006`. All schema goes in `db/migrations/007_site_content.sql`, additive only.
- Every SQL value is a bound parameter. The `${}` allowlist in `tests/data-integrity.test.js` must not grow.
- The UI builds DOM only with `h()` from `public/js/core/dom.js`. Never use `innerHTML`, `outerHTML`, `insertAdjacentHTML`, `document.write` or inline `style` attributes. Theme values are applied only through `element.style.setProperty('--token', value)`.
- The words banned by `tests/data-integrity.test.js` must not appear in new code, copy or comments (for example "outstanding", "delivery fee", "payment collection", "rider").
- Errors use `server/core/errors.js`:
  - validation is `validation(details)`, which gives 400 `VALIDATION_FAILED` with `details` keyed by dotted path (`pages.0.sections.2.settings.heading`);
  - conflicts are `new AppError(409, CODE, message, details)` with `CODE` ∈ `DRAFT_CONFLICT | DRAFT_CHANGED | PUBLISH_CONFLICT | MEDIA_IN_USE`.
- Limits come from §3:
  - document ≤ 1 MB serialised, ≤ 50 pages, ≤ 40 sections per page, ≤ 24 items per list;
  - string ≤ 4,000 characters, rich text ≤ 20,000 per section;
  - nav ≤ 8 top-level items, depth ≤ 2;
  - upload ≤ 5 MB (images) or ≤ 25 MB (MP4).
- Reserved slugs: `menu weekly weekly-orders checkout orders account login register staff-redirect p admin staff superadmin api media site`.
- Ids are `[a-z0-9]{8}`. Slugs match `^[a-z0-9]+(?:-[a-z0-9]+)*$`. Colours match `^#[0-9a-f]{6}$` (lowercase).
- The new matrix resources `site`, `siteRevisions` and `media` are added to `ALL_RESOURCES` only, so superadmin is the sole holder.
- Mutating routes that the spec marks "confirm" require `confirm: true` in the body, otherwise a 400 validation error `{ confirm: 'Confirm this action.' }`.
- Literal routes are registered before `:id` routes, and every new `/api/m/...` route goes before the generic `/api/m/:resource` block.
- Run `npm test` after every task. All tests must pass, and the existing 241 must not change except where a task says so.
- Commit after every task on branch `feature/site-management`, ending messages with the co-author trailer used in the repo's latest commit.

## Review Focus

1. **A pasted `<script>` or `<img onerror>` in any text field** must render as literal text in the public site and in preview. This is pinned in Task 9 (e2e) and Task 1 (the validator keeps the text verbatim).
2. **The editor left open in two tabs**, or left open across a restore, must never overwrite silently. Saving from the stale tab must show the conflict choice. This is pinned in Task 5 (409) and Task 15 (e2e conflict UI).
3. **Deleting an image the live site shows** must be refused with "in use". An image only old revisions use is archived and still restorable. This is pinned in Task 19.
4. **A visitor loading the site while a publish fails mid-transaction** must keep seeing the old version. This is pinned in Task 6 (failure injection) and Task 7 (the public route reads only the pointer).
5. **An old draft created before a new section type or copy key existed** must still load. Missing copy keys fall back to defaults and unknown section types are a validation error, not a crash. This is pinned in Task 2 and Task 8.

---

## Milestone 1: Content core

### Task 1: Field-type validator

**Files:**
- Create: `public/js/site/content/schema.js`
- Test: `tests/site-schema.test.js`

**Interfaces:**
- Produces: `validateValue(spec, value, path, errors) -> cleanValue`.
  - `spec.type` ∈ `string text richtext media link color enum bool int list object`.
  - `spec` options are `required`, `max`, `min`, `values`, `pattern`, `fields` (for object), `of`/`maxItems` (for list), and `default`.
  - Errors are pushed as `errors[path] = message`, and the function never throws.
- Produces: `newId() -> string` (`[a-z0-9]{8}`, using `crypto.getRandomValues`), `ID_RE`, `SLUG_RE`, `COLOR_RE`, `LIMITS` (the Global Constraints values).
- Value shapes (from §3):
  - `media` is `{ mediaId: int>0, alt?: string≤300 }` or `{ asset: '/assets/…' matching ^/assets/[A-Za-z0-9_./-]+$, alt? }` or `null` when not required.
  - `link` is one of `{kind:'page',pageId}`, `{kind:'system',key}` (key from `SYSTEM_LINK_KEYS = home menu weekly login register orders account cart`), `{kind:'url',href}` (only `https://`, `tel:` or `mailto:`, ≤ 500), or `{kind:'anchor',sectionId}`.
  - `richtext` is the block and inline model from §3.

- [ ] **Step 1: Write the failing tests** in `tests/site-schema.test.js`. Load the module with `const S = await import('../public/js/site/content/schema.js')` inside each test.
  - `string rejects control characters and over-length, trims`: `{type:'string',max:5}` on `' ab '` returns `'ab'`, and on `'abcdefg'` it records an error at the path.
  - `unknown object keys are rejected` (mass assignment): `{type:'object',fields:{a:{type:'string'}}}` given `{a:'x', role:'admin'}` gives `errors['p.role'] === 'Unknown field.'`.
  - `link refuses javascript:, data:, http:`: each href gives an error at `p.href`. `https://x.ph`, `tel:+639`, and `mailto:a@b.ph` all pass.
  - `color accepts only #rrggbb lowercase`: `'#3f5b40'` passes, while `'red'`, `'#FFF'` and `'#3f5b40;background:url(x)'` all fail.
  - `richtext keeps markup-looking text verbatim`: `[{type:'p',children:[{text:'<img src=x onerror=alert(1)>'}]}]` comes back identical with no errors. Block type `'script'` gives an error.
  - `list enforces maxItems and validates each item with indexed paths`: an error appears at `p.3.title`.
  - `newId matches ID_RE` across 100 calls, with no duplicates.
- [ ] **Step 2: Run** `node --test tests/site-schema.test.js`. Expected: FAIL (module not found).
- [ ] **Step 3: Implement `schema.js`.** Use a single `switch (spec.type)`. `object` and `list` recurse with `${path}.${key}` and `${path}.${i}`. Measure string length after trimming, matching `server/core/validate.js` semantics.
- [ ] **Step 4: Run** `node --test tests/site-schema.test.js`. Expected: PASS. Then run `npm test`. Expected: 241 + new tests all pass.
- [ ] **Step 5: Commit** with the message `feat(site): shared field-type validator for the site document`.

### Task 2: Section registry and `validateDocument`

**Files:**
- Create: `public/js/site/content/registry.js`, `public/js/site/content/document.js`
- Test: `tests/site-document.test.js`

**Interfaces:**
- Consumes: Task 1's `validateValue`, `LIMITS`, `SLUG_RE`, `ID_RE`.
- Produces from `registry.js`:
  - `SECTION_TYPES`: an object keyed by type id. Each entry is `{ type, label, category: 'content'|'media'|'social'|'commerce'|'system', fields, items?: { fields, max }, styleOptions: string[], defaults(): settings, system?: 'fixed'|'data' }`. The entries are all the types in the §3 table (`hero banner richText textImage cards gallery testimonials stats faq video cta pricing announcement contact team logos steps infoBand menuHighlight menuFull weeklyForm checkoutForm accountArea`).
  - `STYLE_FIELDS`: the `Section.style` schema from §3.
  - `COPY_KEYS`: `{ [key]: { label, page, default } }`. These are every literal string in `views.js`, `weekly.js` and `components.js` that a customer reads on the menu, checkout, cart, orders, account and login pages, for example `menu.title`, `menu.trayNote`, `checkout.title`, `checkout.paymentHint`, `cart.empty` and `orders.empty`. Keys are dotted lowercase words.
  - `SYSTEM_PAGES`: `{ home: {slug:'', fixed:null}, menu: {slug:'menu', fixed:'menuFull'}, weekly: {slug:'weekly', fixed:'weeklyForm'}, checkout: {slug:'checkout', fixed:'checkoutForm'}, account: {slug:'account', fixed:'accountArea'} }`.
- Produces from `document.js`: `validateDocument(doc) -> { ok: boolean, errors: {[path]: string}, value }`. It applies the §3 top-level shape, the limits (including `JSON.stringify(doc).length ≤ 1_000_000`) and these invariants:
  - unique page ids, slugs and section ids;
  - reserved slugs refused for content pages;
  - every system page present exactly once and never archived;
  - a system page's fixed section present exactly once;
  - `settings.homepageId` names a published page;
  - `checkout.methods` is exactly the four `PAYMENT_METHODS` (passed in as `validateDocument(doc, { paymentMethods })`, so the browser does not import server code) with at least one enabled;
  - every `link.kind==='page'` targets an existing page id;
  - every `anchor` targets a section on the same page.

  `copy` may omit keys. Unknown copy keys are errors.

- [ ] **Step 1: Write failing tests** in `tests/site-document.test.js`:
  - `every section type's defaults() validates` (loop over `SECTION_TYPES`).
  - `unknown section type is a validation error, not a throw`: `pages.0.sections.0.type` gets an error.
  - `system pages cannot be removed, archived or lose their fixed section` (three separate assertions).
  - `reserved and duplicate slugs are refused`.
  - `homepageId must point to a published page`.
  - `at least one payment method must stay enabled`.
  - `document over 1 MB is refused` (one rich-text block of 1.1 M characters, which also trips the 20 k rule; assert the size error key `_`).
  - `copy may be partial but unknown keys are refused`.
- [ ] **Step 2: Run** `node --test tests/site-document.test.js`. Expected: FAIL.
- [ ] **Step 3: Implement `registry.js` and `document.js`.**
  - The `cards` items are `{ image: media?, title: string≤80 required, text: text≤400, link: link? }`. Other item shapes follow the §3 table with the same ≤80 for titles and ≤400 for short text.
  - `video.settings.source` is `{ kind:'media', media }` or `{ kind:'youtube'|'vimeo', id }`, with youtube ids matching `^[A-Za-z0-9_-]{11}$` and vimeo ids matching `^\d{6,12}$`.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): section registry and whole-document validation`.

### Task 3: Default site, diff, media refs, warnings

**Files:**
- Create: `public/js/site/content/defaultSite.js`, `diff.js`, `media.js`, `warnings.js`
- Test: `tests/site-content.test.js`

**Interfaces:**
- Produces: `defaultSite() -> document`, a fresh object on every call.
  - The `home` page holds sections reproducing today's `homeView()` in order: `hero` (eyebrow, the "Good Foods!" / "Great Moments!" heading lines, the lead, "Order now" to the `menu` system link, "How it works" as an anchor to the steps section, and the four `/assets/dish-*.jpg` images with today's alt texts), `infoBand`, `menuHighlight` ("What are you feeding?" category cards), `menuHighlight` ("Crowd-pleasing trays", 3 from the tray category), `steps` ("How ordering works", with today's 3 steps), and `contact` ("Find us").
  - The header nav is Menu, Weekly meals, How it works, Contact. The footer tagline is today's.
  - The theme colours are today's `brand.css` values (`primary #3f5b40`, `primaryDark #2b4130`, `accent #f5a01a`, `background #fdf4e3`, `surface #fffcf6`, `text #1f2a21`, `muted #67716a`).
  - Checkout lists all four methods enabled, with today's hint as `checkout.note`.
- Produces: `siteDiff(a, b) -> { pages: { added: [{id,title}], removed: [...], changed: [{ id, title, sections: { added, removed, moved, changed: [{ id, type, fields: string[] }] }, meta: string[] }] }, settings: string[], theme: string[], navigation: boolean, copy: string[], checkout: boolean, isEmpty: boolean }`.
- Produces: `diffSummary(diff) -> string` (≤ 2,000 characters, human readable, for example "Home: changed hero (heading); added page About").
- Produces: `collectMediaRefs(doc) -> number[]`, the sorted unique `mediaId`s found anywhere in the document.
- Produces: `documentWarnings(doc) -> [{ path, message, level: 'warning' }]`. It warns on: media without alt text; an empty heading where a heading field exists; a page link to a hidden page; a text-to-background contrast ratio below 4.5 for `theme.colors.text` on `background` and `surface` (WCAG relative-luminance formula); a section with every item removed; and a homepage with all sections hidden.

- [ ] **Step 1: Write failing tests:**
  - `default site validates`.
  - `default home copy matches today's homepage`: read `public/js/site/views.js` as text and assert that each of `'Good Foods!'`, `'Great Moments!'`, `'How ordering works'`, `'What are you feeding?'`, `'Crowd-pleasing trays'` and `'Find us'` appears in both the file and `JSON.stringify(defaultSite())`.
  - `siteDiff of identical documents is empty`.
  - `siteDiff reports a changed field, an added page, a moved section`.
  - `collectMediaRefs finds ids in nested lists, style backgrounds, settings.logo, seo.image`.
  - `contrast warning fires for #777777 on #888888 and not for defaults`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.** `siteDiff` compares sections by `id`. A section counts as "moved" when its index differs and its neighbours changed. `fields` are the top-level settings keys whose `JSON.stringify` differs.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): default document, diff, media references and warnings`.

### Task 4: Migration 007

**Files:**
- Create: `db/migrations/007_site_content.sql`
- Modify: `.gitignore` (add `storage/`)
- Test: `tests/site-migration.test.js`

**Interfaces:**
- Produces: the tables and triggers exactly as in spec §4 (`SiteDraft` including `RestoredFromRevisionId`, `SiteRevisions`, `SitePublished`, `MediaAssets`, `SiteMediaUsage`, `TR_SiteRevisions_Immutable`, `TR_AuditLog_AppendOnly`).
  - Triggers are `INSTEAD OF UPDATE, DELETE` and `THROW 51000` with messages beginning `Rule:`, matching `001`'s style, so that `mapSqlError` turns them into 409s.
  - Batches are separated by `GO`. The file ends with a self-check that `THROW`s if any object is missing, like `003`.

- [ ] **Step 1: Write failing tests** that read the SQL text:
  - `007 creates exactly the site tables`: the regex list of `CREATE TABLE dbo.(\w+)` equals `['MediaAssets','SiteDraft','SiteMediaUsage','SitePublished','SiteRevisions']` (sorted).
  - `007 makes revisions and the audit log append-only`: it matches `/TR_SiteRevisions_Immutable[\s\S]*INSTEAD OF UPDATE, DELETE/` and `/TR_AuditLog_AppendOnly[\s\S]*INSTEAD OF UPDATE, DELETE/`.
  - `007 only allows the safe media types`: the CHECK lists exactly the five MIME types and not `svg`.
  - `007 is additive`: no `DROP `, `ALTER TABLE dbo.(Accounts|Orders|OrderPayments)`, or `DELETE FROM`.
  - `storage/ is gitignored`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Write the migration.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS. The existing `001` table-list test is unchanged and still passes.
- [ ] **Step 5: Commit** with `feat(db): migration 007 for site content and media`.

### Task 5: Site repository, content loader, draft service

**Files:**
- Create: `server/services/siteContent.js`, `server/repositories/siteRepo.js`, `server/repositories/memorySiteRepo.js`, `server/services/siteService.js`
- Test: `tests/site-service.test.js`

**Interfaces:**
- Produces: `loadContent() -> Promise<{ validateDocument, siteDiff, diffSummary, collectMediaRefs, documentWarnings, defaultSite, SECTION_TYPES, COPY_KEYS }>`. It is cached, and uses `import(pathToFileURL(path.join(__dirname,'../../public/js/site/content/index.js')))`. Create `content/index.js` re-exporting the content modules.
- `siteRepo` (SQL, every method takes `exec` first). The `UPDLOCK, HOLDLOCK` hint is a literal SQL string, not interpolated.
  - `getDraft(exec, {lock})` returns `{ DocumentJson, Version, BaseRevisionId, RestoredFromRevisionId, UpdatedByAccountId, UpdatedAt } | null`.
  - `updateDraft(exec, { json, baseVersion, baseRevisionId, restoredFrom, actorId }) -> rowsAffected`.
  - `insertDraft(exec, …)`.
  - `getPointer(exec, {lock}) -> CurrentRevisionId|null`, `setPointer(exec, id)`, `insertPointer(exec, id)`.
  - `insertRevision(exec, { json, summary, kind, sourceRevisionId, actorId }) -> { RevisionId, VersionNo }`.
  - `getRevision(exec, id)`, `listRevisions(exec, { page, pageSize })` (no `DocumentJson`).
  - `replaceUsage(exec, scope, revisionId, mediaIds)`.
  - `mediaStatus(exec, ids) -> [{ MediaId, ArchivedAt }]`.
- `memorySiteRepo` implements the same interface on plain objects for tests and the preview server. `createMemoryDb()` returns `{ tx(fn) }`, which snapshots the repo state and restores it if `fn` throws.
- `SiteService({ db, repo, audit, content = loadContent })`:
  - `ensureInitialized(actor?)`;
  - `getDraft()` returns `{ document, version, baseRevisionId, publishedRevisionId, restoredFromRevisionId, updatedAt, updatedBy }`;
  - `saveDraft(actor, { document, baseVersion }, ip)` returns `{ version }`;
  - `discardDraft(actor, { baseVersion, confirm }, ip)`;
  - `publicSite()` returns `{ document, revisionId, versionNo }`, with hidden or archived pages removed and `{mediaId}` media turned into `{ src: '/media/<id>', alt }` while `{asset}` becomes `{ src: asset, alt }`;
  - `validateDraft()` returns `{ errors, warnings }`;
  - `changes()` returns the `siteDiff` result.

- [ ] **Step 1: Write failing tests** against `memorySiteRepo` with a recording audit fake:
  - `ensureInitialized creates revision 1, pointer, draft copy, idempotent` (two calls give one revision).
  - `saveDraft with stale baseVersion → 409 DRAFT_CONFLICT carrying current version`.
  - `saveDraft validates server-side and returns path-keyed errors` (heading over 80 characters).
  - `saveDraft records usage and audits a summary, never the document` (the audit summary length is under 2,000 and contains no `"sections"`).
  - `discardDraft requires confirm and resets to published`.
  - `publicSite never contains draft edits` (save a draft with a new heading, and `publicSite()` still has the old one).
  - `publicSite omits hidden pages and resolves media to /media/<id>`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.** Use `db.tx` for every write. `saveDraft` throws `new AppError(409,'DRAFT_CONFLICT','The draft was changed somewhere else.',{ version, updatedAt })` when `updateDraft` returns 0.
- [ ] **Step 4: Run** `npm test`. Expected: PASS, and the SQL allowlist test still passes.
- [ ] **Step 5: Commit** with `feat(site): draft storage and service with version checks`.

### Task 6: Publish, revisions, compare, restore

**Files:**
- Modify: `server/services/siteService.js`
- Test: `tests/site-publish.test.js`

**Interfaces:**
- Produces:
  - `publish(actor, { draftVersion, expectedRevisionId, confirm, note }, ip) -> { revisionId, versionNo }`, following the 11 steps of §6 in order inside one `db.tx`;
  - `listRevisions({ page, pageSize }) -> { rows: [{ RevisionId, VersionNo, Kind, Summary, SourceRevisionId, PublishedByAccountId, PublishedAt, isCurrent }], total, page, pageSize }`;
  - `getRevision(id) -> { meta, document }`;
  - `compare(id, to: 'current'|'draft'|number) -> siteDiff result`;
  - `restore(actor, id, { baseVersion, confirm }, ip) -> { version, archivedMedia: number[] }`.
- Audit actions: `site.draft.save`, `site.draft.discard`, `site.publish`, `site.restore`.

- [ ] **Step 1: Write failing tests:**
  - `publish creates revision 2, moves pointer, rebases draft, audits`.
  - `publish with stale draftVersion → 409 DRAFT_CHANGED; nothing written`.
  - `publish with stale expectedRevisionId → 409 PUBLISH_CONFLICT`.
  - `publish of an invalid draft → 400 VALIDATION_FAILED; pointer unchanged`.
  - `failure after revision insert rolls back everything`: wrap the repo so `setPointer` throws, then assert that the revision count, pointer and draft version are all unchanged.
  - `publish refuses archived or missing media`.
  - `restore copies the revision into the draft, never changes revisions, next publish is Kind restore with SourceRevisionId`.
  - `restore reports archived media but succeeds`.
  - `compare to current lists the changed field`.
  - `restore and publish require confirm:true`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): atomic publish, revision history and restore-to-draft`.

### Task 7: Permissions, routes, wiring

**Files:**
- Modify: `server/core/permissions.js` (append `'site', 'siteRevisions', 'media'` to `ALL_RESOURCES`), `server/routes/index.js`, `server/container.js`, `scripts/preview-server.js` (wire a real `SiteService` on `memorySiteRepo`), `package.json` (`"seed:site": "node scripts/seed-site.js"`)
- Create: `scripts/seed-site.js`
- Test: `tests/site-http.test.js`

**Interfaces:**
- Routes exactly as in the §5 table for `site` and `siteRevisions` (media routes come in Task 19). Handlers call `s.site.*` from Tasks 5 and 6.
- `GET /api/public/site` returns `s.site.publicSite()`.

- [ ] **Step 1: Write failing tests** using `startServer({ services })` with a real `SiteService` on `memorySiteRepo`:
  - `public site route serves published only`: as superadmin, PUT a draft with a changed heading, then check that anonymous `GET /api/public/site` still has the old heading.
  - `staff, admin, customer get 403 on every /api/m/site route`. The existing `tests/authz-matrix.test.js` also covers this automatically, so just run it.
  - `PUT draft without CSRF → 403`.
  - `publish then public site shows the change`.
  - `/api/public/site has Cache-Control no-store`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement** the routes, container wiring (`site: new SiteService({ db, repo: new SiteRepo(), audit })`) and `seed-site.js` (connect, `ensureInitialized`, print `site: revision N live`).
- [ ] **Step 4: Run** `npm test`. Expected: PASS, and the authz matrix test includes the new routes and passes.
- [ ] **Step 5: Commit** with `feat(site): superadmin-only site API and public published endpoint`.

### Task 8: Renderer and theme

**Files:**
- Create: `public/js/site/render/index.js`, `public/js/site/render/sections/*.js` (one file per section category: `content.js`, `media.js`, `social.js`, `commerce.js`, `system.js`), `public/js/site/render/theme.js`, `public/js/site/render/links.js`, `public/css/sections.css`
- Modify: `public/css/brand.css` (tokens read `var(--brand-primary, #3f5b40)` and so on), `public/index.html` (add the `sections.css` link)
- Test: `tests/site-render-pure.test.js`

**Interfaces:**
- Produces:
  - `renderPage(doc, page, env) -> HTMLElement`, where `env = { mode: 'public'|'preview', menu, site, navigate, mountSystem(key) -> Node }`;
  - `renderHeader(doc, env)`, `renderFooter(doc, env)`, `renderAnnouncement(doc, env)`;
  - `applyTheme(theme, root = document.documentElement)`;
  - `linkHref(link, doc) -> string` (`#/p/<slug>` for pages, `#/`, `#/menu` and so on for system keys, `#<sectionId>` for anchors, the href for URLs);
  - `copyText(doc, key) -> string` (the document value, else `COPY_KEYS[key].default`);
  - `editAttr(env, sectionId, path) -> { 'data-edit': string } | {}` (empty in public mode).
- An unknown section type renders nothing and logs one `console.warn`.
- `youtube` and `vimeo` videos render as a link card to `https://www.youtube.com/watch?v=<id>` or `https://vimeo.com/<id>` with `rel="noopener"`.

- [ ] **Step 1: Write failing tests** for the DOM-free helpers:
  - `linkHref maps every link kind`.
  - `copyText falls back to the registry default for a missing key`.
  - `theme tokens map to CSS custom property names` (export `themeVars(theme) -> [[name, value]]` and test that).
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement** the helpers, then the DOM renderers with `h()`, reusing the existing classes (`hero`, `hero-grid`, `band`, `section-title`, `grid grid-3`, `card`, `steps`, `contact`) so the default site renders as today. Put new styles in `sections.css`.
- [ ] **Step 4: Run** `npm test` and `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): shared section renderer and theme tokens`.

### Task 9: Public site renders from the published document

**Files:**
- Modify: `public/js/site/app.js` (header with `settings.logo`, footer, announcement, `<title>`, meta description, `og:` tags, and the favicon `<link>` from `settings.favicon`; `#/` and `#/p/<slug>` from the document), `public/js/site/state.js` (`loadSite()` puts the result in `state.doc`), `public/js/site/views.js` (`homeView` deleted, the system views read `copyText`, the checkout lists only enabled methods with their instructions), `public/js/site/components.js` and `weekly.js` (`copyText` for literals)
- Create: `e2e/site.e2e.js`; modify the `package.json` `e2e` script to append `&& node e2e/site.e2e.js`
- Test: the existing `e2e/customer.e2e.js` must still pass unchanged. New `e2e/site.e2e.js` part 1 covers the public site.

**Interfaces:**
- Consumes: Task 8's `renderPage`, `renderHeader`, `renderFooter`, `applyTheme` and `copyText`, and Task 7's `/api/public/site`.

- [ ] **Step 1: Write the failing e2e** (`e2e/site.e2e.js`, structured like `customer.e2e.js`):
  - The home page shows "Good Foods!", "How ordering works" and "Find us".
  - The nav has Menu, Weekly meals, How it works and Contact.
  - `#/p/does-not-exist` shows "Page not found".
  - Checkout lists four payment methods.
  - Security check: through the preview server as superadmin, save and publish a draft whose hero lead is `<img src=x onerror="window.__xss=1">`. On the public page that text is visible and `window.__xss` is undefined.
- [ ] **Step 2: Run** `npm run preview` in one terminal and `node e2e/site.e2e.js` in another. Expected: FAIL on the XSS publish (the site doesn't read the document yet).
- [ ] **Step 3: Implement** the changes. Each previous literal maps to its `COPY_KEYS` entry.
- [ ] **Step 4: Run** `npm test`, `npm run check` and the e2e suite (`npm run preview` plus `npm run e2e`). Expected: everything passes with zero console errors and no CSP violations, and `customer.e2e.js` is unchanged.
- [ ] **Step 5: Commit** with `feat(site): public website renders from the published site document`.

### Task 10: Checkout honours the payment methods that are switched off

**Files:**
- Modify: `server/services/customerPortalService.js` (`placeOrder` checks `site.publicSite().document.checkout.methods`), `server/container.js` (pass `site` to the portal)
- Test: add to `tests/site-service.test.js`

**Interfaces:**
- Consumes: `SiteService.publicSite()`.
- Produces: `placeOrder` throws `validation({ paymentMethod: 'This payment method is not offered right now.' })` before calling `orderService` when the method is switched off. `placeManual` (admin) is untouched.

- [ ] **Step 1: Write failing tests:**
  - `customer cannot use a switched-off method`.
  - `admin manual order with the same method still works` (call `OrderService.placeManual` with the fakes from `tests/services.test.js`).
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): checkout honours the payment methods the superadmin offers`.

## Milestone 2: Live editor and section builder

### Task 11: Preview page and its frame exception

**Files:**
- Create: `public/site/preview.html` (loads `/css/brand.css`, `/css/site.css`, `/css/sections.css` and `/js/site/preview.js`; `noindex`)
- Modify: `server/http/security.js` (export `PREVIEW_PATH = '/site/preview.html'` and `applySecurityHeaders(res, { secure, framable })`; when `framable`, use `frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`), `server/app.js` (pass `framable: url.pathname === PREVIEW_PATH`)
- Test: add to `tests/http-security.test.js`

- [ ] **Step 1: Write failing tests:**
  - `preview page may be framed by same origin only`.
  - `every other page still refuses framing` (check `/`, `/superadmin/` and `/api/health` for `frame-ancestors 'none'` and `DENY`).
  - `preview page contains no draft data`: GET it and assert the HTML has no `"sections"`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(editor): framable preview page with same-origin-only exception`.

### Task 12: Preview runtime

**Files:**
- Create: `public/js/site/preview.js`
- Modify: `public/js/core/api.js` (add `setReadOnly(true)`, after which every non-GET call rejects with `ApiError(0, {error:{message:'Preview mode: nothing is saved or sent.'}})`)

**Interfaces:**
- Message protocol (§8), always checking `event.origin === location.origin` and `event.source === window.parent`:
  - parent to frame: `{ type: 'render', document, pageId, device, selected?: { sectionId, path } }` and `{ type: 'highlight', sectionId, path }`;
  - frame to parent: `{ type: 'ready' }`, `{ type: 'select', sectionId, path }` and `{ type: 'navigate', pageId }`.
- In preview mode, clicks on `a[href]` call `preventDefault`. Internal page links post `navigate`. Clicks on `[data-edit]` post `select` and add the class `edit-selected`. The `Preview` ribbon is a fixed `div.preview-ribbon`.
- System sections render with `env.mountSystem`, which in preview shows the real menu cards (from `/api/public/menu`) with cart buttons disabled, and shows the checkout, weekly and account areas as labelled placeholders.

- [ ] **Step 1: Write the failing e2e** (`e2e/site.e2e.js` part 2): open `/site/preview.html` in a page and post a render message from a same-origin opener page. The heading appears and the cart button is disabled. Then post a message from a page on a different origin (a second preview server port, or `data:` iframe) and check it's ignored.
- [ ] **Step 2: Run** the e2e. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** the e2e and `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(editor): sandboxed preview runtime driven by postMessage`.

### Task 13: Editor document model (pure)

**Files:**
- Create: `public/js/console/site/model.js`
- Test: `tests/editor-model.test.js`

**Interfaces:**
- Produces `createEditor(document, { onChange })`, returning:
  - `doc` (getter);
  - `page(id)`;
  - `insertSection(pageId, index, type) -> sectionId` (uses `SECTION_TYPES[type].defaults()` and `newId()`);
  - `duplicateSection(pageId, sectionId) -> newId`;
  - `moveSection(pageId, sectionId, toIndex)`;
  - `removeSection(pageId, sectionId)`, which refuses fixed system sections by throwing `Error('This section is part of a system page.')`;
  - `toggleHidden(pageId, sectionId)`;
  - `get(path)` and `set(path, value)` (dotted paths from the document root);
  - `addItem(path, item?)`, `removeItem(path, index)`, `moveItem(path, from, to)`;
  - `addPage({ title, slug }) -> id`, `duplicatePage(id) -> id`, `setPageStatus(id, status)`, `movePage(id, toIndex)`;
  - `undo()`, `redo()`, `canUndo`, `canRedo`;
  - `dirty` (whether it differs from the last `markSaved()`), `markSaved()`.
- History keeps at most 100 snapshots. Calls to `set` on the same path within 600 ms merge into one step.

- [ ] **Step 1: Write failing tests:**
  - `insert, move, duplicate, hide, remove a section`, with ids staying unique.
  - `fixed system sections cannot be removed`.
  - `undo and redo restore exact documents`.
  - `typing on one field coalesces into one undo step` (inject a clock).
  - `dirty tracks markSaved`.
  - `every operation's result passes validateDocument`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement** with `structuredClone` snapshots.
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(editor): pure document model with undo/redo`.

### Task 14: Schema-driven settings panel

**Files:**
- Create: `public/js/console/site/fields.js`, `public/js/console/site/panel.js`

**Interfaces:**
- Produces `fieldControl(spec, value, { label, path, onChange, pickMedia }) -> HTMLElement` for each Task 1 type:
  - `richtext` is a block list editor (block type select, textarea per block, bold/italic/link toggles on whole inline runs, which keeps the model simple);
  - `link` is a kind select plus a page select, system select or URL input;
  - `color` is `<input type=color>` plus a hex text field;
  - `media` is a thumbnail plus "Choose…" calling `pickMedia() -> Promise<Media|null>` (until Task 20 this offers only `/assets/` paths);
  - `list` shows items with add, remove and ↑ ↓.
- Produces `sectionPanel(editor, pageId, sectionId, { focusPath, pickMedia })` and `pagePanel(editor, pageId)` (title, slug, status, SEO) and `sitePanel(editor)` (settings, navigation, footer, announcement, checkout methods, theme). Every input gets `data-path`, and `focusPath` scrolls to and focuses the matching input.

- [ ] **Step 1: Write the failing e2e** (part 3): in the editor, selecting the hero section shows a "Heading line 1" input whose value is "Good Foods!".
- [ ] **Step 2: Run** it. Expected: FAIL (it's exercised through Task 15's UI, so write it now and run it after Task 15).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm run check`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(editor): schema-driven settings panel and field controls`.

### Task 15: Website editor module

**Files:**
- Create: `public/js/console/modules/website.js`, `public/css/editor.css` (linked from the three console HTML files; selectors scoped under `.site-editor`)
- Modify: `public/js/console/modules/index.js` (insert `website` after `dashboard`, `requires: ['site','view']`), `e2e/console.e2e.js` (`NAV.superadmin.has` gains 'Website'; staff and admin `lacks` gain 'Website')

**Interfaces:**
- Consumes: Tasks 12, 13 and 14 and the Task 7 API.
- Layout and behaviour as in spec §8:
  - Autosave runs 3 s after the last change.
  - Save states are `Saved | Unsaved changes | Saving… | Conflict`.
  - `beforeunload` asks for confirmation while the draft is dirty.
  - Device widths are 1280, 820 and 390 px. The iframe width is set through a class (`device-desktop|tablet|mobile`), not a style.
  - The publish dialog saves first, then calls `/api/m/site/changes` and `/api/m/site/validate`, shows errors (which block publishing) and warnings (which need an extra checkbox "Publish anyway"), then POSTs publish and shows "Published version N" only on 200.
  - On a 409 save, a dialog offers "Load the newer draft" (with a confirm) or "Keep my version" (shows `siteDiff(server, mine)`, then re-saves with the new `baseVersion`).
  - The structure list supports drag-and-drop through native DnD, and every row also has ↑ ↓, Duplicate, Hide/Show and Delete (with `confirmDialog`).
  - "+ Add section" opens the library grouped by `category`, and inserts at the position the user chose.

- [ ] **Step 1: Write the failing e2e** (part 3, superadmin):
  1. Open `#/website`, click the hero heading in the iframe, and check that the settings panel focuses the "Heading line 1" input.
  2. Type a new heading. The status shows "Unsaved changes", then "Saved".
  3. Reload the page. The new heading is in the iframe.
  4. Open the public site in a second context. It still shows the old heading.
  5. Add an FAQ section between the hero and the band, move it down, duplicate it, hide one, and delete one. The structure list order matches each step.
  6. Switch to mobile and check the iframe width is 390.
  7. Publish (confirm), and the public site shows the new heading on reload.
  8. Stale tab: save in tab A, then save in tab B with the old version. The conflict dialog appears.
  9. Staff and admin don't see "Website", and `PUT /api/m/site/draft` gives 403 for them.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`, `npm run check` and the full e2e. Expected: PASS with no console errors.
- [ ] **Step 5: Commit** with `feat(editor): live website editor with section builder and publish flow`.

## Milestone 3: Time Machine

### Task 16: Time Machine module

**Files:**
- Create: `public/js/console/modules/timeMachine.js` (`id: 'history'`, title "Time Machine", `requires: ['siteRevisions','view']`), `public/js/console/site/diffView.js` (`renderDiff(diff) -> HTMLElement`)
- Modify: `modules/index.js`, and `e2e/console.e2e.js` NAV lists

**Interfaces:**
- Consumes: the Task 6 routes, the Task 12 preview iframe (read-only: messages are sent without the parent handling `select`), and Task 3's `siteDiff` result shape.
- The list shows version, kind, when, who and summary, plus a "Live" badge on the current revision. Detail shows the metadata, a diff against the live version or the draft (picker), and the preview with page and device switches. Restore uses `confirmDialog` ("This replaces your current draft. Published history is kept."), POSTs restore, then navigates to `#/website`.

- [ ] **Step 1: Write the failing e2e** (part 4):
  1. After Task 15's publish, Time Machine lists v1 and v2, with v2 marked Live.
  2. Comparing v1 with Live lists "hero (heading)".
  3. Restoring v1 opens the editor with the old heading, and the public site is still v2.
  4. Publishing makes v3 (kind "restore", source v1). The list now has 3 entries, and v1 and v2 are unchanged.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the e2e. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): Time Machine history, compare, preview and restore`.

## Milestone 4: Media library

### Task 17: Raw-body routes

**Files:**
- Modify: `server/http/router.js` (`add(method, pattern, auth, handler, opts = {})`, storing `opts`), `server/app.js` (pass `r.opts`; when `route.opts.rawBody` is set, check `Content-Type` against `opts.rawBody.types`, refuse `Content-Length` over `maxBytes` with 413 before reading, stream with the same cap, and set `ctx.rawBody: Buffer`; JSON parsing is skipped for these routes), `server/routes/index.js` (the `add` helper forwards `opts`)
- Test: `tests/raw-body.test.js`

- [ ] **Step 1: Write failing tests** with a test-only route `POST /api/m/media` registered through `startServer({ routes })`:
  - `anonymous raw upload is 401 and the body is never read`: the handler spy isn't called, and the request with a 10 MB body completes quickly with 401.
  - `missing CSRF is 403`.
  - `declared size over the cap is 413`.
  - `streamed size over the cap is 413` (no `Content-Length`, chunked).
  - `wrong content type is 415`.
  - `existing JSON routes unchanged`: a 256 KB+ JSON body is still 413.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS, including all of `tests/http-security.test.js`.
- [ ] **Step 5: Commit** with `feat(http): opt-in raw-body routes with pre-auth size and type checks`.

### Task 18: File sniffing (pure)

**Files:**
- Create: `server/services/mediaFormat.js`
- Test: `tests/media-format.test.js` (fixtures built in the test from byte arrays, with no binary files committed)

**Interfaces:**
- Produces: `sniff(buffer) -> { mime, ext, width, height } | null`.
  - PNG: signature `89 50 4E 47 0D 0A 1A 0A`, IHDR dimensions.
  - JPEG: `FF D8 FF`, first SOF0/1/2 dimensions.
  - WebP: `RIFF....WEBP`, VP8/VP8L/VP8X dimensions.
  - GIF: `GIF87a`/`GIF89a`, logical screen size.
  - MP4: `ftyp` at offset 4 with brands `isom|mp41|mp42|avc1|M4V `, and width/height `null`.
- Produces: `MEDIA_LIMITS = { image: 5 * 1024 * 1024, video: 25 * 1024 * 1024 }`.

- [ ] **Step 1: Write failing tests:**
  - `detects each allowed type and its dimensions`.
  - `rejects SVG even when declared as image/png` (`<svg …>` bytes give `null`).
  - `rejects HTML, PDF, EXE (MZ) and truncated headers`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(media): magic-byte file type and dimension detection`.

### Task 19: Media service, storage, routes

**Files:**
- Create: `server/repositories/mediaRepo.js`, `server/repositories/memoryMediaRepo.js`, `server/services/mediaService.js`, `server/infra/mediaStore.js` (`put(storedName, buffer)`, `stream(storedName)`, `remove(storedName)`, with the root `config.mediaDir` defaulting to `<repo>/storage/media`, created on first write; a memory store for tests and preview)
- Modify: `server/config.js` (`mediaDir: env.MEDIA_DIR || path.join(__dirname,'..','storage','media')`), `.env.example` (`MEDIA_DIR=` with a comment), `server/routes/index.js` (the §5 media rows), `server/app.js` (`GET /media/:id` handled before static: `/^\/media\/(\d{1,9})$/`), `server/container.js`, `scripts/preview-server.js`
- Test: `tests/media-service.test.js`

**Interfaces:**
- `MediaService({ db, repo, store, audit, site })`:
  - `list(query)` returns rows with `usage: { draft: bool, live: bool, revisions: number }`;
  - `upload(actor, { buffer, declaredType, name, folder, alt }, ip)` refuses when `sniff` is null, when the sniffed MIME isn't in the same family as the declared type, or when the per-type limit is exceeded, and stores `<32 hex>.<ext>`;
  - `update(actor, id, { DisplayName, AltText, Folder, Tags }, ip)` validates with `validateObject` and rejects unknown fields;
  - `replace(actor, id, { buffer, declaredType }, ip)` keeps the id and requires the same family (image or video);
  - `remove(actor, id, { confirm }, ip)` throws 409 `MEDIA_IN_USE` with `{ draft, live }` when used by the draft or live site; archives (sets `ArchivedAt`, keeps the file) when used only by past revisions; and otherwise deletes the row and file;
  - `open(id) -> { mime, stream, bytes } | null`.
- Usage is read from `SiteMediaUsage`. Task 5's `saveDraft` and Task 6's `publish` already keep it current.
- `GET /media/:id` sends `Content-Type` = stored MIME, `X-Content-Type-Options: nosniff`, `Cache-Control: public, max-age=300` and `Content-Disposition: inline`. An unknown id gives 404 as text.

- [ ] **Step 1: Write failing tests:**
  - `upload stores a random name and records dimensions`.
  - `SVG and mismatched types are refused`.
  - `delete is refused while the draft or live site uses the asset`.
  - `asset used only by an old revision is archived, file kept, restore still reports it`.
  - `unused asset is deleted with its file`.
  - `replace keeps the id so references remain valid`.
  - `/media/:id serves with nosniff and stored type; unknown → 404` over HTTP.
  - `rename/alt update rejects unknown fields`.
- [ ] **Step 2: Run** the tests. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test`. Expected: PASS, and the SQL allowlist is unchanged.
- [ ] **Step 5: Commit** with `feat(media): media library service, storage and routes`.

### Task 20: Media library module and picker

**Files:**
- Create: `public/js/console/modules/media.js` (`id: 'media'`, title "Media library", `requires: ['media','view']`), `public/js/console/site/mediaPicker.js` (`pickMedia({ accept: 'image'|'video' }) -> Promise<Media|null>`)
- Modify: `public/js/console/site/fields.js` (use `pickMedia`), `modules/index.js`, and the NAV lists in `e2e/console.e2e.js`

**Interfaces:**
- Upload uses `fetch` with the raw `File` body, `Content-Type: file.type` and the CSRF header (add `upload(path, file, query)` to `public/js/core/api.js`).
- The grid shows a thumbnail, name, size, dimensions, alt text and usage badges. There's search, a folder filter, rename and alt text editing, and replace. Delete shows usage and the server's answer.

- [ ] **Step 1: Write the failing e2e** (part 5):
  1. Upload a PNG generated in the test.
  2. Set its alt text.
  3. Pick it as the hero image in the editor, save and publish. The public page shows `/media/<id>`.
  4. Deleting it is refused with "in use".
  5. Replacing the image makes the public page show the new file (same id).
  6. Uploading `.svg` is refused with a message.
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the e2e. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(media): media library screen and editor picker`.

## Milestone 5: Site management screens, docs, verification

### Task 21: Appearance, Pages & navigation, SEO, Content search, dashboard card

**Files:**
- Create: `public/js/console/modules/siteScreens.js`, exporting `appearance` (`id:'appearance'`), `pages` (`id:'pages'`), `seo` (`id:'seo'`) and `content` (`id:'content'`), all `requires: ['site','view']`
- Modify: `modules/index.js` (order: `dashboard, website, pages, content, media, appearance, seo, history, …existing`), `public/js/console/modules/dashboard.js` (a website card when `can('site','view')`, from `GET /api/m/site/draft` plus the first revision row: live version, published at, "Unpublished changes" when `changes().isEmpty === false`), and the NAV lists in `e2e/console.e2e.js`

**Interfaces:**
- Each screen loads the draft with `createEditor` (Task 13), renders `sitePanel` or `pagePanel` (Task 14) full width, and saves through the same `PUT /api/m/site/draft` with the same conflict handling. Extract the save and conflict logic from `website.js` into `public/js/console/site/persist.js` (`createPersistence(editor, { onState }) -> { save(), autosave(), state }`) and use it in all five modules.
- **Pages:** list, add, duplicate, reorder (↑ ↓), publish/hide/archive, set as homepage, edit slug, title and SEO. System pages show a lock badge and no delete or archive. Navigation lets you edit header items with one level of children, and the footer columns.
- **Content:** a search box over every string and rich-text value in the draft, giving rows of page, section, field label and value, plus "Edit" (navigates to `#/website?page=<id>&select=<sectionId>|<path>`, which `website.js` honours).
- **SEO:** a table of pages with title and description length counters (70 and 160) and missing-description warnings.

- [ ] **Step 1: Write the failing e2e** (part 6):
  1. Create an "About" page with a `richText` section, add it to the header nav, and publish. The public `#/p/about` renders it, and the nav shows "About".
  2. Pages has no delete for "Menu".
  3. In Appearance, setting the primary colour to `#1f4e79` and publishing makes the public `getComputedStyle(document.documentElement).getPropertyValue('--brand-primary')` equal `#1f4e79`.
  4. Content search for "Find us" lists the contact section heading.
  5. Turning off "Bank Transfer" in Site settings → Checkout and publishing removes Bank Transfer from the public checkout.
  6. The dashboard shows "Live version".
- [ ] **Step 2: Run** it. Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** `npm test` and the full e2e. Expected: PASS.
- [ ] **Step 5: Commit** with `feat(site): appearance, pages and navigation, SEO and content search screens`.

### Task 22: XSS guard, docs, full regression

**Files:**
- Create: `tests/site-guards.test.js`
- Modify: `README.md` (feature table row, Architecture tree, "Website management" section, the stale "006 not applied" sentence corrected to "applied"), `HANDOVER.md` (§2 commands: `npm run migrate` now includes 007, then `npm run seed:site`; §6 and §7 rows; §8 tree; the test count updated to the actual number), `docs/REQUIREMENTS_TRACEABILITY.md` (new rows for website management)

- [ ] **Step 1: Write failing tests:**
  - `no HTML-injection sinks in public/js`: walk `public/js` and assert none of `/\.innerHTML\s*=|outerHTML|insertAdjacentHTML|document\.write/` appear.
  - `no inline style attributes are set from content`: `/setAttribute\(\s*['"]style/` is absent, and `style.setProperty` appears only in `render/theme.js`.
  - `only superadmin holds site, siteRevisions and media` (iterate `MATRIX`).
- [ ] **Step 2: Run** the tests. They should pass if earlier tasks complied. If one fails, fix the offending code, not the test.
- [ ] **Step 3: Update the docs.**
- [ ] **Step 4: Full verification:** run `npm test`, `npm run check`, and `npm run preview` plus `npm run e2e`. Record the actual pass counts in the commit message body.
- [ ] **Step 5: Commit** with `docs: website management; add content-safety guard tests`.

### Task 23: Real SQL Server verification (needs the user's permission first)

- [ ] **Step 1: Ask the user** before touching SQL Server. Propose creating `FelicianoTrays_SiteTest`, restored from a fresh backup of the live database (or created empty and migrated 001–007 plus seeds), and never changing the live `FelicianoTrays`.
- [ ] **Step 2:** On the test database:
  1. Run `npm run migrate` and check it prints `applied 007_site_content.sql`.
  2. Run `npm run seed:site` and check it prints `site: revision 1 live`.
  3. Run `npm start` with `MSSQL_DATABASE` pointing at the test database.
  4. Save a draft, publish twice and restore v1 through the API.
  5. In SQL, check that `UPDATE dbo.SiteRevisions SET Summary='x'` and `DELETE FROM dbo.AuditLog` both fail with the `Rule:` message.
  6. Upload, publish and serve one image from `storage/media`.
- [ ] **Step 3:** Record the commands and outputs in the final report. If anything fails, use superpowers:systematic-debugging, fix it test-first, and repeat.
