# Superadmin website management: design spec

- **Status:** approved direction (approach A, "one versioned site document"), 25 October 2026
- **Audit it builds on:** Phase 0 audit of this repository. All 241 tests were green and migrations 001 to 006 were applied on the local SQL Express instance.

## 1. Goal and understanding

**From the brief:** the superadmin runs the public website from the console without editing code. That covers visual editing, page building from sections, previewing before going live, atomic publishing, and inspecting and restoring past versions. Everything sits on one content system and one renderer, is enforced on the server, and is audited.

**From the user's answers:**
- Exactly one person edits the website.
- Payments are presentation only.
- Approach A for storage.

**Assumptions taken from the codebase:**
- The marketing and content layer becomes editable: header and navigation, footer, homepage, new content pages, branding and theme, SEO, announcements, and the wording on functional pages.
- The functional parts keep their code and logic: the menu grid, cart, checkout, weekly order form, sign-in and register, customer orders and account. They can be placed into pages as *system sections*, and their visible wording comes from the document.
- **Payments are presentation only.** The superadmin chooses which of the four existing `PAYMENT_METHODS` are offered at online checkout, plus their instructions and the checkout wording. The server refuses a method that is switched off, for customer self-service orders only. Payment recording, totals, refunds and the *Paid* rule are unchanged. There is no gateway, webhook or secret, and the scope-guard test in `tests/data-integrity.test.js` stays.
- **Not built:**
  - Separate Transactions, Integrations and Backup modules. Orders, Payments and Reports already cover transactions, there are no integrations, and database backup stays an SSMS task per HANDOVER §5.
  - Multi-editor collaboration.
  - Per-page publishing.
  - Scheduled publishing.

**Success:** the brief's 20 acceptance tests, exercised through automated tests over real HTTP, the Playwright e2e suite against the preview server, and one real-SQL run on a database copy.

## 2. Architecture overview

```
              ┌──────────────── public/js/site/content/  (pure ES modules, no DOM, no I/O) ───────────────┐
              │ schema.js   field types + validateDocument()     registry.js  section types + defaults     │
              │ defaultSite.js  revision-1 document              diff.js      siteDiff(a, b)                │
              │ links.js    link model + resolve                 media.js     collectMediaRefs(doc)         │
              └───────────────┬──────────────────────────────────────────────┬────────────────────────────┘
                              │ import (browser)                              │ await import() (server, cached)
   public/js/site/render/  (DOM via h())                       server/services/siteService.js, mediaService.js
   renderPage(doc, page, env) ← used by:                       server/repositories/siteRepo.js, mediaRepo.js
     • public site   (published, GET /api/public/site)         routes: /api/public/site, /api/m/site/*, /api/m/media*, /media/:id
     • preview iframe (draft or revision via postMessage)      db: SiteDraft · SitePublished · SiteRevisions · MediaAssets · SiteMediaUsage
```

One module tree defines what content is, and both the browser and the server use it. The server never trusts the browser's validation. It runs the same `validateDocument` itself.

`public/package.json` already declares `"type": "module"`, so Node can `import()` these files directly. Node 20 or newer is required, as today.

## 3. The site document

A single JSON object (`schemaVersion: 1`). Its limits are enforced by `validateDocument`:
- at most 1 MB serialised;
- at most 50 pages;
- at most 40 sections per page;
- at most 24 items in any list;
- strings at most 4,000 characters (rich text at most 20,000 per section).

Unknown keys are rejected at every level, the same mass-assignment rule as `core/validate.js`.

```js
{
  schemaVersion: 1,
  settings: {
    siteName, tagline,                       // string ≤ 80 / ≤ 160
    logo: Media, favicon: Media,             // Media = { mediaId } | { asset: '/assets/…' }  (+ alt where shown)
    homepageId,                              // must name a page with status 'published'
    announcement: { enabled, text, link: Link|null, tone: 'info'|'promo'|'warning' },
  },
  theme: {
    colors: { primary, primaryDark, accent, background, surface, text, muted },  // #rrggbb only
    fonts: { display, ui },                  // enum of system stacks already in brand.css + 'serif' | 'sans'
    radius: 'none'|'small'|'medium'|'large', shadow: 'none'|'soft'|'strong',
    buttonShape: 'pill'|'rounded'|'square', density: 'compact'|'normal'|'airy',
  },
  navigation: {
    header: [NavItem],                       // NavItem = { id, label ≤ 40, link: Link, children?: [NavItem] }  depth ≤ 2, ≤ 8 top-level
    footer: { columns: [{ id, heading, links: [NavItem] }], text, showContact: bool },
  },
  pages: [Page],
  copy: { [textKey]: string },               // wording of system pages; keys come from registry COPY_KEYS, each with a default
  checkout: {
    methods: [{ method: one of PAYMENT_METHODS, enabled: bool, instructions: string ≤ 500 }],  // ≥ 1 enabled
    note: string ≤ 500,
  },
}
Page    = { id, slug, title, kind: 'content'|'system', systemKey?, status: 'published'|'hidden'|'archived',
            seo: { title ≤ 70, description ≤ 160, image: Media|null, noindex: bool }, sections: [Section] }
Section = { id, type, hidden: bool, settings: {…per type schema…},
            style: { background: 'none'|'surface'|'primary'|'accent'|'image', backgroundImage: Media|null,
                     align: 'left'|'center', spacing: 'small'|'medium'|'large', width: 'narrow'|'normal'|'wide', tone: 'light'|'dark' } }
Link    = { kind: 'page', pageId } | { kind: 'system', key: 'home'|'menu'|'weekly'|'login'|'register'|'orders'|'account'|'cart' }
        | { kind: 'url', href }                // https://, tel:, mailto: only, ≤ 500
        | { kind: 'anchor', sectionId }
RichText = [{ type: 'p'|'h2'|'h3'|'ul'|'ol'|'quote', children: [Inline] | [[Inline]] /* list items */ }]
Inline   = { text, bold?, italic?, link?: Link }
```

**Ids** are short random strings (`[a-z0-9]{8}`) created by the editor and checked for uniqueness within their scope.

**Slugs** match `^[a-z0-9]+(?:-[a-z0-9]+)*$`. The reserved words are `menu`, `weekly`, `weekly-orders`, `checkout`, `orders`, `account`, `login`, `register`, `staff-redirect`, `p`, `admin`, `staff`, `superadmin`, `api`, `media` and `site`.

**System pages** have `kind: 'system'` and a `systemKey` of `home`, `menu`, `weekly`, `checkout` or `account`. They cannot be deleted, archived, re-slugged, or given a different `systemKey`. Their sections can still be edited. The `home` page may contain any sections. The other system pages always keep their one fixed system section, which can't be removed (validated), and may add content sections above and below it.

**Rich text** is structured data, never HTML. It is rendered with `h()` as text nodes, so markup in text shows literally. Links go through the `Link` model, so `javascript:` and `data:` URLs can't be expressed at all.

### Section registry (`content/registry.js`)

Each entry has the form `{ type, label, category, defaults(), fields, items?: { fields, min, max }, options }`.
- `fields` uses the shared field types: `string`, `text`, `richtext`, `media`, `link`, `color`, `enum`, `bool`, `int` and `list`.
- `options` lists which `style` keys the type supports, so the editor shows only meaningful controls.

| Type | Content |
|---|---|
| `hero` | eyebrow, two-line heading, lead, up to 2 buttons, up to 4 images (collage) or background image |
| `banner` | heading, text, button, background |
| `richText` | heading, body (RichText) |
| `textImage` | heading, body, image, image side left/right, button |
| `cards` | heading, intro, items {icon image, title, text, link} — features / services / "What are you feeding?" |
| `gallery` | heading, items {image, caption}, columns 2–4 |
| `testimonials` | heading, items {quote, name, role} |
| `stats` | heading, items {value, label} |
| `faq` | heading, items {question, answer RichText} — native `<details>` |
| `video` | heading, source: media (MP4) or `youtube`/`vimeo` id (pattern-validated; rendered as a link card, because the CSP forbids third-party frames) |
| `cta` | heading, text, buttons |
| `pricing` | heading, items {name, price text, features list, button} — display only, never feeds order pricing |
| `announcement` | text, link, tone (in-page strip) |
| `contact` | heading, shows phone/address from Settings + optional extra cards |
| `team` | heading, items {photo, name, role} |
| `logos` | heading, items {image, alt, link} |
| `steps` | heading, items {title, text} — "How ordering works" |
| `infoBand` | up to 3 short facts (the existing green band) |
| `menuHighlight` (system-data) | category picker + count; renders live product cards from `/api/public/menu` |
| `menuFull` / `weeklyForm` / `checkoutForm` / `accountArea` (fixed system) | placeholders that mount the existing views |

Adding a new kind of section means a developer adds a registry entry plus a renderer. Routine page building never does.

## 4. Storage (migration `007_site_content.sql`, additive only)

```sql
dbo.SiteDraft      (Id TINYINT PK CHECK (Id=1), DocumentJson NVARCHAR(MAX) NOT NULL, Version INT NOT NULL,
                    BaseRevisionId INT NULL, RestoredFromRevisionId INT NULL,   -- set by restore, cleared by publish/discard
                    UpdatedByAccountId INT NULL, UpdatedAt DATETIME2 NOT NULL)
dbo.SiteRevisions  (RevisionId INT IDENTITY PK, VersionNo INT NOT NULL UNIQUE, DocumentJson NVARCHAR(MAX) NOT NULL,
                    Summary NVARCHAR(2000) NOT NULL, SourceRevisionId INT NULL REFERENCES SiteRevisions,
                    Kind VARCHAR(10) NOT NULL CHECK (Kind IN ('initial','publish','restore')),
                    PublishedByAccountId INT NULL, PublishedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME())
                    + TR_SiteRevisions_Immutable: INSTEAD OF UPDATE, DELETE → THROW 51000
dbo.SitePublished  (Id TINYINT PK CHECK (Id=1), CurrentRevisionId INT NOT NULL REFERENCES SiteRevisions, UpdatedAt)
dbo.MediaAssets    (MediaId INT IDENTITY PK, StoredName VARCHAR(80) UNIQUE, OriginalName NVARCHAR(200), DisplayName NVARCHAR(120),
                    Mime VARCHAR(40) CHECK IN ('image/png','image/jpeg','image/webp','image/gif','video/mp4'),
                    Bytes INT, Width INT NULL, Height INT NULL, AltText NVARCHAR(300) NULL, Folder NVARCHAR(60) NULL,
                    Tags NVARCHAR(300) NULL, Sha256 CHAR(64), UploadedByAccountId INT, CreatedAt, UpdatedAt, ArchivedAt NULL)
dbo.SiteMediaUsage (Scope VARCHAR(8) CHECK IN ('draft','revision'), RevisionId INT NULL, MediaId INT REFERENCES MediaAssets,
                    UNIQUE (Scope, RevisionId, MediaId))   -- maintained on every draft save and publish
dbo.AuditLog       + TR_AuditLog_AppendOnly: INSTEAD OF UPDATE, DELETE → THROW 51000   (verified: no code updates or deletes it)
```

**Initialisation.** The migration creates schema only. `SiteService.ensureInitialized()` runs in a transaction, idempotently (protected by the `Id = 1` keys). It inserts revision 1 (`Kind = 'initial'`) from `content/defaultSite.js`, sets the pointer to it, and creates the draft as a copy. It runs from a new `npm run seed:site` and lazily on the first site read.

`defaultSite.js` reproduces today's hard-coded homepage, header, footer and checkout wording exactly, so the public site is visually identical on day one. A test compares the key strings against today's `views.js`.

**Media files** live in `storage/media/<StoredName>`, outside `public/`. `storage/` is added to `.gitignore`. `StoredName` is `<32 hex random>.<ext>` and never comes from the user.

## 5. API (all `/api/m/*` require superadmin through the matrix)

New matrix resources are `site`, `siteRevisions` and `media`. They are added to `ALL_RESOURCES` only, so superadmin gets them automatically and no other role is granted anything. `tests/authz-matrix.test.js` covers every new route for every role without extra work.

| Method & path | Permission | Behaviour |
|---|---|---|
| `GET /api/public/site` | public | Published document only, plus `revisionId`, `versionNo`. Media resolved to `/media/<id>` URLs; archived media and hidden/archived pages omitted. `no-store`. |
| `GET /api/m/site/draft` | site.view | `{ document, version, baseRevisionId, publishedRevisionId, updatedAt, updatedBy }` |
| `PUT /api/m/site/draft` | site.update | Body `{ document, baseVersion }`. Validates, then `UPDATE … SET Version = Version + 1 … WHERE Id = 1 AND Version = @baseVersion`. 0 rows → **409 `DRAFT_CONFLICT`** with the current version and who saved it. Refreshes `SiteMediaUsage(draft)`. Audited `site.draft.save` (summary from `siteDiff`, never the document). |
| `POST /api/m/site/draft/discard` | site.update | Body `{ baseVersion, confirm: true }`. Resets the draft to the published document. |
| `GET /api/m/site/validate` | site.view | Errors (block publish) and warnings (missing alt text, missing images, broken internal links, empty headings, low contrast between text and background colours, hidden homepage sections only). |
| `GET /api/m/site/changes` | site.view | `siteDiff(published, draft)`: pages/sections/settings added, removed, changed. |
| `POST /api/m/site/publish` | site.update | Body `{ draftVersion, expectedRevisionId, confirm: true, note? }`. See §6. |
| `GET /api/m/site/revisions` | siteRevisions.view | Paged list (no document) with current marker. |
| `GET /api/m/site/revisions/:id` | siteRevisions.view | Document + metadata. |
| `GET /api/m/site/revisions/:id/compare?to=current\|draft\|<id>` | siteRevisions.view | `siteDiff` result. |
| `POST /api/m/site/revisions/:id/restore` | siteRevisions.update | Body `{ baseVersion, confirm: true }`. Checks media in the revision still exist (archived is OK and is reported). Writes the revision's document into the draft (version check as above), sets `BaseRevisionId` to the current published id, records `restoredFrom` for the next publish. Audited `site.restore`. Never touches revisions. |
| `GET /api/m/media` | media.view | Search `q`, folder, type, paged. Includes `usage: { draft, live, revisions }`. |
| `POST /api/m/media` | media.create | **Raw body** (`Content-Type` image/* or video/mp4), `?name=&folder=&alt=`. The only route with a raw body; limit 5 MB images / 25 MB MP4. Magic bytes must match the declared type; SVG and anything else refused; dimensions read from headers. |
| `PATCH /api/m/media/:id` | media.update | Display name, alt text, folder, tags. |
| `PUT /api/m/media/:id/file` | media.update | Replace the file in place (same id, so references stay valid). Type family must match. Audited. |
| `DELETE /api/m/media/:id` | media.delete | Body `{ confirm: true }`. Refused (409 `MEDIA_IN_USE`) if used by draft or live. Used only by past revisions → archived (file kept). Unused → row and file removed. |
| `GET /media/:id` | public (non-API) | Streams the file with stored MIME, `nosniff`, `Cache-Control: public, max-age=300`. Unknown id → 404. |

**Router change.** `router.add` takes an optional `opts` (`{ rawBody: { maxBytes, types } }`). `app.js` reads a raw buffer for such routes instead of JSON. All existing routes behave exactly as before. The Origin, CSRF and authorize steps run before the body is read, so an unauthenticated upload is refused before any bytes are buffered.

**Payment presentation.** `CustomerPortalService.placeOrder` rejects a `paymentMethod` that the published `checkout.methods` marks as disabled (400 `VALIDATION_FAILED`, a field error on `paymentMethod`). A coordinator's weekly submission carries no payment method (the office sets it at confirmation), so it is unaffected. Admin manual orders are unaffected. `GET /api/public/menu` keeps its shape. The checkout reads its method list and instructions from the site document.

## 6. Publishing, restoring, concurrency

**Publish** runs as one `db.tx` at `READ COMMITTED` with `UPDLOCK, HOLDLOCK` on `SitePublished` and `SiteDraft`:
1. Lock and read the pointer and the draft.
2. `draft.Version ≠ draftVersion` → 409 `DRAFT_CHANGED` (you must publish what you previewed).
3. `pointer ≠ expectedRevisionId` → 409 `PUBLISH_CONFLICT` (someone or something published since editing began).
4. `validateDocument(draft)` → 400 `VALIDATION_FAILED` with all errors.
5. Every referenced media id exists and is not archived → otherwise 400 `VALIDATION_FAILED`.
6. `INSERT SiteRevisions` (`VersionNo = max + 1`, `Kind` = `restore` when the draft came from a restore and is otherwise `publish`, `SourceRevisionId`, `Summary` = `siteDiff` text ≤ 2,000).
7. `UPDATE SitePublished SET CurrentRevisionId`.
8. `UPDATE SiteDraft SET BaseRevisionId = new, Version = Version + 1`.
9. Refresh `SiteMediaUsage(revision)`.
10. `audit.record` (`site.publish`).
11. Commit, then reply.

Any exception rolls back the whole transaction, so the old pointer and old revision stay live. Revision rows are immutable through the trigger.

**Caching.** Content is served from `/api` with `no-store` (the existing behaviour), and the site fetches it on every page load. So the next visitor load after the commit sees the new version, and never a mixture, because the whole site is one document. Media URLs are id-based, and a replaced file is served with a 5-minute max-age. The e2e suite checks that a publish appears on reload against the real HTTP server.

**Single editor, still safe.** A second tab, or a stale editor after a restore, gets 409 on save or publish. The editor then offers "Load the newer draft" (losing local changes, after confirmation) or "Keep mine and overwrite", which re-sends with the new `baseVersion` only after showing the diff. Nothing is overwritten silently.

## 7. Rendering

- `render/renderPage(doc, page, env)` returns DOM. `env = { mode: 'public'|'preview', menu, site, navigate }`. Section renderers live in `render/sections/*.js` and use only `h()` and CSS classes from `site.css` plus a new `sections.css`.
- **Editable markers.** In `preview` mode, editable elements get `data-edit="<sectionId>|<fieldPath>"`, for example `ab12cd34|items.2.title`, and sections get `data-section`. These are ignored in public mode.
- **Theme.** `applyTheme(theme)` sets CSS custom properties on `:root` through CSSOM `style.setProperty`. The CSP `style-src 'self'` does not block CSSOM, and `h()` still forbids `style` props. `brand.css` reads `--brand-primary` and similar, falling back to today's values. Enum choices map to classes on `<body>`, such as `radius-large` and `btn-square`.
- **Public site** (`public/js/site/app.js`):
  - `loadSite()` fetches `/api/public/site` alongside the menu.
  - The header, footer, announcement and `<title>` / meta description come from the document.
  - The `#/` route renders the homepage. `#/p/<slug>` renders content pages. Unknown slugs and hidden or archived pages get the existing "Page not found".
  - System routes keep their views and read wording from `doc.copy` (each key has a default, so a missing key never breaks a page).
  - Meta description and `og:` tags are set client-side, since there is no server rendering.

## 8. Live editor (console module "Website")

**Layout.**
- Top toolbar: page picker, device (desktop 1280 / tablet 820 / mobile 390), undo, redo, save state ("Saved", "Unsaved changes", "Saving…", "Conflict"), Save draft, Preview, Publish, Discard.
- Left: page structure (sections in order with hide, duplicate, delete, ↑ ↓, drag handle) and a "+ Add section" library grouped by category.
- Centre: canvas.
- Right: the settings panel generated from the registry schema, with fields, item lists (add, remove, reorder) and style options. "Page settings" holds title, slug, status and SEO. "Site settings" holds navigation, footer, announcement and checkout.

**Canvas.**
- The canvas is an iframe of `/site/preview.html`. That page's response alone gets `Content-Security-Policy … frame-ancestors 'self'` and `X-Frame-Options: SAMEORIGIN`. Every other response keeps `'none'` and `DENY`.
- The page loads the same site modules and waits for `postMessage({ type: 'render', document, pageId, device })` from `window.parent`, checked by `event.origin === location.origin`. It never fetches drafts, so there is no draft URL.
- In preview mode, cart, checkout and every non-GET API call are disabled with a visible "Preview" ribbon. Links don't navigate away. Internal page links switch the previewed page.
- Clicking an element posts `{ type: 'select', sectionId, fieldPath }` to the parent. The parent selects that field, focuses its input and outlines the element through a class on the element.

**Inserting sections.** "Insert here" buttons appear between sections in the structure list and in the canvas. Drag-and-drop uses native HTML5 DnD in the structure list, with ↑ ↓ buttons as the accessible equivalent. Delete asks for confirmation. Hide toggles `hidden`.

**Undo and redo.** These keep in-memory snapshots of the document (up to 100). Edits are debounced so typing produces one step per pause.

**Persistence.**
- The draft lives only on the server. Save draft is explicit, plus an autosave 3 seconds after the last edit.
- A `beforeunload` prompt appears while there are unsaved changes.
- Reopening the editor loads `GET /api/m/site/draft`, so a draft survives refreshes and new sessions.

**Publish dialog.**
1. Saves first.
2. Shows the `changes` summary and the `validate` errors and warnings.
3. Requires an explicit confirm, plus a second confirm when there are warnings.
4. On 409, explains the conflict and offers to reload.
5. Says "Published" only after a 200.

**Other new console modules** (registered in `modules/index.js`, superadmin only through `requires`):
- **Time Machine.** A list of revisions with the current one marked, detail (metadata and summary), compare (current, draft or another revision, showing added, removed and changed), preview (the same iframe and renderer, read-only), and Restore to draft with confirmation, which then opens the editor.
- **Media library.** Grid, search, folder filter, upload, rename, alt text, tags, replace file, delete with usage warnings. The same picker is used from the editor's `media` fields.
- **Content.** A searchable list of every text field in the draft (page → section → field) with a "jump to editor" link. Covers the brief's "search and page-based organisation".
- **Appearance**, **Pages & navigation** and **SEO** are views onto the same draft and the same save, opening the editor's site and page settings panels as full-width screens. They don't keep a second copy.
- The **dashboard** gets a website card for superadmin: live version, last published, whether there are unpublished draft changes, and media count.

## 9. Security

- Superadmin only, enforced server-side for every route through the matrix. Hidden UI is cosmetic.
- CSRF and Origin checks apply to all writes, including the raw upload. `confirm: true` is required by the server for publish, restore, discard and media delete.
- **XSS.**
  - Content renders only through `h()`. No `innerHTML` is introduced anywhere, and a new test fails if `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `document.write` appears under `public/js`.
  - Links are typed (https, tel, mailto, internal).
  - Colours match `#rrggbb` and fonts and enums are allowlisted, so nothing user-typed ever reaches CSS text.
- **Uploads.** Type allowlist plus magic-byte check, no SVG, random stored names, stored outside the static root, `nosniff`, size caps, and refused before buffering when unauthorised.
- **SQL.** Only bound parameters. The interpolation allowlist in `tests/data-integrity.test.js` stays unchanged.
- **Audit.** Every save, discard, publish, restore, upload, edit, replace and delete is written in the same transaction. A new trigger makes `AuditLog` append-only.
- **Separation.** Website revisions contain only website content. They hold no orders, payments, accounts or secrets. The document schema has no place to put them.
- **Preview.** No draft URL. The iframe accepts messages only from its same-origin parent, and API writes are disabled.

## 10. Errors

- **Validation:** 400 `VALIDATION_FAILED` (the existing `validation()` helper) with `details` keyed by JSON path, for example `pages.2.sections.0.settings.heading`. The editor maps these to fields and to an error list in the publish dialog.
- **Conflicts:** 409 with a `code` (`DRAFT_CONFLICT`, `DRAFT_CHANGED`, `PUBLISH_CONFLICT` or `MEDIA_IN_USE`) plus data the UI needs to explain it.
- **Failures:** a public site whose `/api/public/site` request fails shows the existing error box, as the menu does today. A failed save leaves "Unsaved changes" showing and never clears local state.

## 11. Testing

Test-driven throughout with node:test, using no database for the unit and HTTP layers, following the existing fakes pattern.

- **content/**: the validator (every field type, unknown keys, limits, XSS strings kept as text, `javascript:` refused, reserved slugs, system-page invariants), registry defaults pass validation, `siteDiff`, `collectMediaRefs`, and that `defaultSite` matches today's copy.
- **siteService** with a fake db:
  - a draft save version mismatch gives 409;
  - publish happy path;
  - publish with a failure injected after the revision insert rolls back, and the pointer is unchanged;
  - a stale `expectedRevisionId` gives 409;
  - restore creates a draft, revision count is unchanged, and the next publish has `Kind = 'restore'` with its source;
  - a missing media reference blocks publish.
- **mediaService**: magic bytes, SVG refused, size caps, the in-use, archive and delete rules, and replace keeping the id.
- **HTTP**:
  - the authz matrix (automatic);
  - raw upload refused without session or CSRF and before buffering;
  - `/site/preview.html` has `frame-ancestors 'self'` while `/` keeps `'none'`;
  - `/api/public/site` never returns the draft;
  - `/media/:id` headers.
- **Regression:** all 241 existing tests stay green, with only the intended edits (the menu test is untouched, and the new tables don't affect the 001 table-list test).
- **E2E (Playwright against the preview server with in-memory site and media fakes):**
  - edit the hero heading by clicking it, save, reload and see the draft persist;
  - check the public tab is unchanged;
  - add, duplicate, move, hide and delete a section;
  - switch devices;
  - publish and see it appear on reload;
  - restore revision 1 and publish;
  - as a second "tab", save a stale draft and see the conflict UI;
  - as admin and staff, get 403 on the site APIs and see no modules.
- **Real SQL:** apply `007` to a restored copy of the database, run `seed:site`, publish twice, restore, and check that the triggers refuse UPDATE and DELETE. I'll ask before running anything against the live database.

## 12. Build order (milestones)

Each milestone ends with the full suite green.

1. **Content core:** `content/*` modules, migration 007, repositories, `SiteService`, the public and draft, publish and revision APIs, permissions, the public site rendering from the published document (with no visual change), and the payment-method enforcement.
2. **Live editor and section builder:** the preview iframe and CSP exception, editor UI, registry editor controls, undo and redo, autosave, conflicts, and the publish dialog.
3. **Time Machine:** list, detail, compare, preview and restore.
4. **Media library:** raw upload path, storage, `/media/:id`, picker, and usage rules.
5. **Appearance, Pages & navigation, SEO, Content search, checkout presentation, and the dashboard card**, then docs (README, HANDOVER, traceability) and the full e2e run.

## 13. Deployment notes

- Back up the database, then run `npm run migrate` (applies `007`) and `npm run seed:site`.
- Create `storage/media/` on the server, writable by the app account and backed up with the database.
- Nothing changes for TLS or the proxy. The new runtime has no new dependencies.
