# Feliciano's Trays & Coffee Bar — ordering website and management system

A customer-facing food-ordering website plus staff, admin and superadmin consoles.

- **Frontend:** plain HTML, CSS and JavaScript (ES modules). No build step, no framework.
- **Backend:** Node.js (20+) with a small router on Node's built-in `http` module.
- **Database:** Microsoft SQL Server (T-SQL migrations, parameterised queries via the `mssql` driver).
- **Dependencies:** only `mssql` and `argon2` at runtime.

> **New here? Read [HANDOVER.md](HANDOVER.md) first.** It has the shortest path from a fresh copy to a
> running system, plus the things to keep in mind before changing anything.
>
> **Verification status.** The schema, the seeds and real Argon2 sign-in have been run against a real SQL
> Server instance, and the system has been used end to end: orders placed, confirmed, prepared with
> automatic stock deduction, and cancelled. Migrations `001`–`006` have been applied to a live database, and
> `007` (website management) is applied on the owner's database too. Apply any outstanding ones with
> `npm run migrate`, then work through the [first-run checklist](#first-run-checklist) on your own machine
> before trusting the SQL layer with real data. The 446 automated tests pass and need no database, no
> network and no `npm install`.

![Customer home](docs/screenshots/customer-home.png)

## Contents

1. [Quick start](#quick-start) · [First-run checklist](#first-run-checklist)
2. [The four roles](#the-four-roles)
3. [Login identifiers and the Gmail limitation](#login-identifiers-and-the-gmail-limitation)
4. [Features by module](#features-by-module) · [Website management](#website-management)
5. [Architecture](#architecture)
6. [Security design](#security-design)
7. [Configuration](#configuration) · [Migrations and seeding](#migrations-and-seeding)
8. [Testing](#testing) · [Verification](#verification-what-was-and-was-not-tested)
9. [Deployment](#deployment)
10. [Limitations and assumptions](#limitations-and-assumptions)

---

## Quick start

```bash
# 1. Install (needs Node 20+; argon2 ships prebuilt binaries for common platforms)
npm install

# 2. Configure
cp .env.example .env          # Windows: copy .env.example .env
#    edit .env: SQL Server connection, PUBLIC_ORIGIN, SUPERADMIN_NAME / SUPERADMIN_PASSWORD

# 3. Create an EMPTY database in SQL Server first (e.g. FelicianoTrays), then:
npm run migrate               # applies db/migrations/*.sql once each
npm run seed                  # real menu from your menu images (idempotent)
npm run seed:demo             # suppliers, ingredients, recipes, stock, purchase orders (idempotent)
npm run create-superadmin     # first superadmin, from SUPERADMIN_* in .env
npm run seed:site             # loads the starting website content as the first published version (idempotent)

# 4. Run
npm start                     # http://localhost:3000
```

| URL | Who |
|---|---|
| `/` | Public website and customer accounts |
| `/staff/` | Staff console (read-only) |
| `/admin/` | Admin console (add and view) |
| `/superadmin/` | Superadmin console (full control) |

**Try the UI without SQL Server:** `npm run preview` starts the real HTTP layer, route table, authorization guard,
CSP and CSRF against small in-memory fake data on `http://localhost:3100`. Demo logins (password
`demo-password-123`): `customer.demo@gmail.com`, `staff.demo@gmail.com`, `admin.demo@gmail.com`,
`superadmin.demo@gmail.com`. Data is fake and resets on restart. Never deploy it.

### First-run checklist

Do these once, in order, on a **non-production** database:

1. `npm run migrate` completes with `applied 001_schema.sql` **and** `applied 002_cancellation_and_durable_goods.sql`.
2. `npm run seed` prints `menu: 5 categories, 29 products`.
3. `npm run seed:demo` ends with `every active product has a recipe`.
4. `npm run create-superadmin` prints a login ID; sign in at `/superadmin/` with it.
5. Create a staff and an admin account (Accounts & roles), then sign in as each at `/staff/` and `/admin/`
   **in separate browser profiles** — all four areas share one origin, so one profile holds only one session
   and signing in as staff would replace your superadmin session.
6. Register a customer on the public site; place an order; as admin confirm it (Orders → *Mark as Confirmed*).
7. Mark the order *Preparing*, then check Inventory → Movements: each ingredient should show a `used` entry
   tagged to the order number. Try an order larger than stock to see the shortage refusal.
8. Cancel an order and confirm it keeps its history — once leaving the stock consumed, once returning it.
9. Try to demote or disable the only superadmin: the app and the database trigger must both refuse.
10. `npm test` — 446 tests, no database needed.

## The four roles

The role is a column in the database (`Accounts.Role`). It is the **only** input to authorization.
All rules live in one file, [`server/core/permissions.js`](server/core/permissions.js), and are enforced on the
backend by one guard in [`server/app.js`](server/app.js). Hidden buttons are cosmetic.

| Capability | Customer | Staff | Admin | Superadmin |
|---|---|---|---|---|
| Public website | ✔ | ✔ | ✔ | ✔ |
| Own orders, profile, cart (`/api/me/*`) | ✔ | – | – | – |
| View management records | – | Orders (no money/phone), Production, Inventory levels, Products, Categories | All business records except accounts, settings, audit | Everything |
| Add records | – | – | ✔ | ✔ |
| Edit existing records | own profile only | – | – | ✔ |
| Delete records | – | – | – | ✔ |
| Accounts, roles, settings, audit log | – | – | – | ✔ |

**How Admin works without editing records.** Business life is a stream of new facts, so these are modelled as
*append-only events* that Admin may add: order status steps, payments, stock movements and purchase receipts.
Current status, balance and stock are derived from them. Correcting or deleting a mistake is Superadmin-only.

Other rules: nobody can change their own role; creating/demoting/disabling/deleting a superadmin requires re-entering
your own password; the last active superadmin cannot be removed (application check **and** a database trigger);
role changes bump a token version and revoke the person's sessions immediately.

## Login identifiers and the Gmail limitation

Accounts get a system-generated **login ID** such as `customer.ana1234@gmail.com`, `staff.juan4821@gmail.com`,
`admin.maria3377@gmail.com`, `superadmin.owner9102@gmail.com` (role prefix + normalised name + random digits,
unique by database constraint, retried on collision, Gmail-compatible length).

**This application cannot create real Gmail mailboxes.** Gmail offers no way to mint arbitrary
`@gmail.com` addresses, and an address that merely *looks* valid may belong to a stranger. Therefore:

- A generated ID is an **identifier, not a mailbox**. It is labelled that way in the UI and stored with
  `IdentifierKind` (`generated-gmail-style` or `workspace-domain-unprovisioned`). Nothing is ever emailed to it.
- It **never decides permissions.** Role comes from the database. Editing, spoofing or choosing an ID changes nothing.
- It is **stable.** When a role changes the ID is kept (no renames, no broken logins); the role column changes.
- A real, optional `ContactEmail` can be stored separately and is marked unverified.

Strategy is chosen in `.env` (see [`server/services/identifier.js`](server/services/identifier.js)):

| `IDENTIFIER_STRATEGY` | `IDENTIFIER_DOMAIN` | Result |
|---|---|---|
| `gmail_style` (default) | ignored (`gmail.com`) | `role.name1234@gmail.com` login IDs, unverified |
| `workspace` | your company domain, e.g. `felicianos.ph` | `role.name1234@felicianos.ph`; **you** must create mailboxes in Google Workspace if you want real inboxes |

To integrate real provisioning later, keep the generator for naming and add a provisioning call right after
`accounts.insert` in `AccountService.insertAccount` (a single, documented extension point).
Because there is no email service, **passwords are never emailed**: a superadmin creates accounts and password
resets, and the one-time temporary password is shown once on screen (customers who forget a password call the shop).

## Features by module

| Module (requirements §) | What it does |
|---|---|
| Orders (§1) | Customer, contact, order/delivery date-time, items and quantities, meal-pack vs party-tray type, customizations, instructions, delivery address, payment method, payment status, total and balance, status flow, repeat-customer notes |
| Recipe & costing (§2) | Recipes per product, ingredient unit costs, cost per serving and per pack/tray, packaging, labor, overhead, gross profit, food-cost %, margin %, low-margin flags |
| Inventory (§3) | Ingredients and packaging, current stock, par levels, stock received/used/adjusted, waste and spoilage, expiry tracking, automatic deduction when an order starts *Preparing* |
| Production (§4) | One consolidated sheet per delivery day: cooking list, prep list, rice, sauces and sides, packaging, packing list per order, order notes, ingredient needs vs stock |
| Purchasing & suppliers (§5) | Suppliers, supplied ingredients and prices, purchase orders, receiving into stock, purchase history, **suggested purchasing** from upcoming orders + par − stock, printable shopping list |
| Sales & profit (§6) | Daily/weekly/monthly sales, food, packaging, labor, overhead, gross profit, net profit estimate, best sellers, low-margin items |
| Customers (§7) | Customer database with company, address, notes, corporate/recurring details, order history, favourites, average order value, last order |
| Customer website | Menu from your price sheets, tier pills, cart (synced to your account), checkout, order history, account |
| Website management (superadmin) | Edit the live site in place, build pages from sections, keep drafts, preview before going live, publish, and go back to any earlier version (Time Machine). Media library, branding, pages and navigation, SEO, payment wording. See [Website management](#website-management) |

**Deliberately not built** (per your instructions): outstanding supplier balance, supplier price comparison, delivery
tracking (no riders, pickup times, proof of delivery, delivery fees or collection tracking). Delivery address and
date/time remain as order fields, and *Out for Delivery* / *Delivered* remain as plain order statuses, because §1 needs them.
Automated tests assert none of these features exists in code, schema or UI.

## Website management

Only the **superadmin** can change the public website. It is a set of screens in the superadmin console:
**Website** (the live editor), **Pages & navigation**, **Content** (every editable piece of text, searchable),
**Media library**, **Appearance**, **SEO** and **Time Machine**.

**What the superadmin can do**

- Click straight into the real site and edit text, images and sections where they appear.
- Build pages from sections: add, remove, reorder, hide or duplicate them; add pages and set up the menu links.
- Change branding (colours, fonts, logo), search settings (titles, descriptions, preview images) and the wording
  around payment. Payment wording is presentation only: nothing is charged online.
- Keep a **draft** that visitors never see. Changes save as the draft while you work. The whole site can be up to
  1 MB (1,000,000 bytes as saved); the editor says so instead of saving when it is larger. A save the server refuses
  for a reason that retrying cannot fix is shown once and retried only after the next edit or **Save draft**.
- **Preview** the draft exactly as visitors would see it, then **publish** when happy. A list of warnings (missing
  alt text, broken links, empty pages) is shown before publishing.
- **Time Machine:** every publish is kept as a version. Compare any two versions, or restore an old one;
  restoring becomes a new draft, so nothing is lost and nothing goes live until you publish.

**Media library.** Upload images (PNG, JPEG, WebP, GIF, up to 5 MB each) and short MP4 videos (up to 25 MB), sort them
into folders, give them alt text, replace a file in place, and see where each one is used. Replacing a file asks first,
saying where the item is used: the new file shows everywhere at once and this cannot be undone from the screen (when
earlier published versions used the item, the old file is kept in `storage/media` and logged, for recovery by hand).
A file that is still in use cannot be deleted; one used only by old versions is archived instead, and **Un-archive**
brings it back (needed before publishing a restored version that uses it; the publish dialog and the restore message
name such items). Videos from YouTube or Vimeo show as link cards, because the site's security policy blocks
third-party frames.

**Security notes**

- Superadmin only, enforced on the server; staff and admin hold none of these permissions. Every change needs the CSRF token.
- Content is plain text. There is no way to put HTML or scripts into the site: the page is built with text nodes only,
  colours and sizes are set as CSS variables, and automated guard tests fail the build if an HTML-injection sink
  or inline style is ever added.
- Uploads are checked by their actual content, not by file name or the type the browser claims, and stored outside
  `public/` in `storage/media` (or `MEDIA_DIR`). SVG is refused.
- Draft saves, publishes and restores are written to the audit log.

## Architecture

```
public/                    static HTML/CSS/JS (served by the same Node process)
  index.html               customer site            js/site/*     (hash-routed SPA)
  staff|admin|superadmin/  console entry pages      js/console/*  (shell + one module per screen)
  js/core/                 dom (safe builder), api (fetch + CSRF), ui (dialogs, tables, forms)
  js/site/content/         the website document: schema, defaults, registry of editable text, diff, warnings
  js/site/render/          turns the document into DOM (theme, parts, one file per kind of section)
  js/console/site/         the live editor: canvas, panel, field kit, media picker, draft saving, status
server/
  app.js                   request pipeline: security headers → rate limit → route → Origin → session →
                           authorize → CSRF → body parse → handler → JSON
  routes/index.js          the whole API; every route declares its required permission
  core/                    permissions (matrix), policy (can/assert/redact), validate, errors, money, dates, resources
  services/                business logic (orders, inventory, accounts, auth, purchasing, reports ...)
                           + pure calculators: costing, productionPlanner, purchasingPlanner, reportMath, identifier
  repositories/            SQL access (accounts, sessions, customers, orders, recipes, audit, site, media)
  infra/                   mssql wrapper (typed params, transactions, error mapping), Argon2 hasher, sanitizer
                           site: siteService (draft, publish, revisions); media: mediaService + mediaFormat (upload checks)
  container.js             composition root (the only place concrete classes are wired)
db/migrations/001_schema.sql   normalised schema, constraints, trigger, sequences
db/migrations/002_*.sql        Cancelled/Refunded statuses, refunds as negative payments, durable goods
db/migrations/007_site_content.sql  website draft, published version, revisions, media assets and usage
db/menuData.js                 menu transcribed from your images
storage/media/                 uploaded images and videos (outside public/; ignored by git; back it up)
scripts/                       migrate, seed, seed-demo-data, seed-site, create-superadmin, preview-server, check-syntax
tests/  e2e/                   automated tests; optional Playwright browser tests
```

SOLID in practice: routes → services → repositories → `db`; pure calculators have no I/O; the identifier strategy,
password hasher and rate limiter are injectable; one permission matrix; generic CRUD is *declared* in
`core/resources.js` instead of copy-pasted.

## Security design

- **Passwords:** Argon2id (OWASP minimum parameters). Policy: 12–128 chars, must not contain the login ID.
- **Sessions:** random 256-bit token in an `HttpOnly`, `SameSite=Strict` cookie (`Secure` and `__Host-` prefixed in
  production); only its SHA-256 is stored. 12-hour absolute and 2-hour idle limits. Token version invalidates all
  sessions on role change, disable, password change or reset.
- **CSRF:** per-session token required on every authenticated unsafe request, plus `Origin` validation.
- **Brute force:** per-IP and per-login-ID throttling, 5-failure account lockout (15 min), identical generic error and
  equalised timing for unknown/disabled/locked/wrong-password (no account enumeration). Sign-up is rate limited.
- **Authorization:** deny by default, centralised, server-side; ownership enforced in SQL for customers
  (`WHERE CustomerId = @own`); staff responses are field-redacted (no prices, payments or phone numbers).
- **Injection/XSS:** every value is a bound parameter; the only text interpolated into SQL is code constants, validated
  column lists and generated placeholders (an automated test pins an allowlist and fails on anything new). The UI builds the
  DOM with text nodes only and a strict CSP (`script-src 'self'`, no inline scripts or styles).
- **Mass assignment:** validators reject unknown fields, so `role`, `loginId`, `total`, `price`, `status` etc. in a payload
  are refused. Prices and totals are always recomputed from database rows in integer centavos.
- **Data:** CHECK/UNIQUE/FK constraints; transactions with `UPDLOCK, HOLDLOCK` for stock and payments.
- **Audit:** every account, role, record, setting and status change is logged (sanitiser strips passwords, tokens, hashes).
- **Secrets:** only in environment variables; `.env.example` holds placeholders; stored hashes are never selected by list queries.

## Configuration

All settings are environment variables (see `.env.example`). Business settings (minimum notice hours, low-margin
threshold, public phone and address) are editable by the superadmin under **Settings**.

**Sign in with Google (optional, off by default).** Customers only. It stays off, and the button never appears, until
`GOOGLE_CLIENT_ID` is set. To turn it on: run `npm run migrate` (migration `008_google_sign_in.sql` adds
`dbo.AccountIdentities` and `dbo.OAuthAttempts`), create a *Web application* OAuth client in Google Cloud Console, register
`GOOGLE_REDIRECT_URI` there exactly (`http://localhost:3000/api/auth/google/callback` locally, `https://your-domain/...`
in production), and put `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` and `GOOGLE_REDIRECT_URI` in `.env`. A half-filled set
stops the server at start-up. Accounts are matched by Google's permanent `sub` id, never by email; a new Google user
becomes a customer after adding a phone number; an existing customer links Google from **My account** while signed in.
Staff, admin and superadmin cannot use Google sign-in.

## Migrations and seeding

- `npm run migrate` applies `db/migrations/*.sql` in order, each once, inside a transaction, recorded in `dbo.SchemaMigrations`.
  Add future changes as `003_*.sql`, `004_*.sql` — **never edit an applied file**: the runner will not run it again, so
  editing it changes nothing on a database that already has it, and the only way back is a database backup.
  Take one before every migration.
- `npm run seed` loads the menu (7 trays × 4 sizes, 8 bento, corporate meals, merienda, add-ons) and default settings.
- `npm run seed:demo` loads a complete working dataset: 5 suppliers, 55 ingredients at realistic Metro Manila wholesale
  costs, a recipe for every product, opening stock, two purchase orders, expenses and three corporate customers. It is
  idempotent and refuses to run when `NODE_ENV=production`. **The costs are realistic placeholders, not the shop's real
  figures** — every recipe's notes say so. Without it, products have no recipes and nothing is deducted from stock.
- The older `SEED_DEMO_DATA=true npm run seed` path still exists and loads a much smaller sample (7 ingredients,
  2 recipes) plus demo accounts. `seed:demo` supersedes it for everything except the demo accounts.
- `npm run create-superadmin` creates the first superadmin from `SUPERADMIN_NAME` / `SUPERADMIN_PASSWORD`.

## Testing

```bash
npm test          # 446 tests, no database or network needed
npm run check     # syntax-check every JS file
npm run preview   # in one terminal, then:
npm i -D playwright && npx playwright install chromium && npm run e2e   # browser suites (Playwright's Chromium, or Edge)
```

What the tests cover: every route × every role against the permission matrix over real HTTP; CSRF, Origin, rate
limiting, headers, traversal, error leakage; role-injection at registration; last-superadmin protection; step-up
confirmation; session revocation; server-side pricing and tamper rejection; order status flow; costing, production,
purchasing and report maths; identifier uniqueness and format; menu prices vs your images; absence of excluded features;
SQL-interpolation allowlist; no secrets in code; website content, publish and restore rules; upload checks; and guards that fail the build if an HTML-injection sink or inline style appears in browser code.

## Verification: what was and was not tested

**Run and passing in the build environment:** 446 Node tests; all JavaScript parses; three Playwright browser suites
(customer journey incl. mobile layout; staff/admin/superadmin UI boundaries and direct-API 403 probes; the website
editor, publish and Time Machine) against the
preview server; zero console errors or CSP violations.

**Since exercised on a real SQL Server (14 October 2026):** `001_schema.sql`, both seeds, real Argon2id sign-in for
all four roles, order placement and confirmation, automatic stock deduction at *Preparing* including the shortage
refusal, availability on the public menu, and the cancellation path.

**Also exercised on a real SQL Server since:** `002` through `005` applied in order, lot-level stock
deduction and write-offs, the per-pax labour rate and per-order helper recording, the supplier requote
preview, and the shared rate limiter.

**Still unverified — check on your machine:**

- `npm run seed:team-menu` and `npm run seed:site`, if you have not run them against your database yet.
- Transaction/locking behaviour under concurrent load; the `TR_Accounts_KeepSuperadmin` trigger.
- Production deployment, TLS, and a reverse proxy.

Expect small first-run fixes (driver quirks, environment differences) — that is what the first-run checklist is for.

## Deployment

1. **Server:** Windows or Linux with Node.js 20+ LTS. Run `npm ci --omit=dev`.
2. **Database:** SQL Server 2019+ (Express is fine to start). Create the database; run `npm run migrate` with a login that
   can create objects. Then create a **least-privilege application login** for runtime:
   ```sql
   CREATE USER felicianos_app FOR LOGIN felicianos_app;
   ALTER ROLE db_datareader ADD MEMBER felicianos_app;
   ALTER ROLE db_datawriter ADD MEMBER felicianos_app;
   GRANT UPDATE ON OBJECT::dbo.OrderNumberSeq TO felicianos_app;    -- needed for NEXT VALUE FOR
   GRANT UPDATE ON OBJECT::dbo.PurchaseOrderSeq TO felicianos_app;
   -- The audit log is append-only (trigger TR_AuditLog_AppendOnly, migration 007). Deny it at the
   -- permission level too, so the runtime login cannot change history even if the trigger is dropped.
   DENY UPDATE, DELETE, ALTER ON OBJECT::dbo.AuditLog TO felicianos_app;
   ```
   and put that login in `MSSQL_USER` / `MSSQL_PASSWORD` for `npm start` (keep the DDL-capable login only for migrations).
3. **Environment:** `NODE_ENV=production`, `PUBLIC_ORIGIN=https://your-domain` (required; must be https), `TRUST_PROXY=true`
   only behind a proxy you control (set `TRUSTED_PROXY_HOPS` to the number of proxies if there is more than one), `MSSQL_ENCRYPT=true`.
4. **TLS and proxy:** terminate HTTPS in nginx, IIS (ARR) or Caddy and forward to `http://127.0.0.1:3000`. Cookies are `Secure`
   in production, so the site only works over HTTPS.
5. **Keep it running:** systemd, PM2 or a Windows service (e.g. NSSM). The process shuts down cleanly on SIGTERM.
6. **Backups:** schedule SQL Server full + log backups; the audit log lives in the same database.
7. Multiple instances? Rate limits are already shared: they are counted in `dbo.RateLimits` (migration 005,
   `RATE_LIMIT_STORE=sql`, the default), so every instance draws on one allowance. Each instance falls back to its
   own in-memory limiter only while the database is unreachable.

## Limitations and assumptions

- **No real Gmail mailboxes, no email, no SMS.** Login IDs must be saved by customers; password resets are done by a superadmin.
- **No online payments.** Payment method and payments are recorded manually (no gateway was specified; nothing is simulated).
- **"Pending" status added** for online orders awaiting confirmation (your list starts at *Confirmed*). Status moves one step at a
  time; *Paid* requires the balance to be zero. **Cancelled** and **Refunded** were added in migration `002`:
  they are terminal states off to the side of the flow, so clearing an order no longer means deleting it.
  Cancelled and Refunded orders are excluded from sales and profit.
- **3 Sets Meal / 100 of a Kind minimum of 30** is an assumption (the menu image does not state one). Change it under Products.
- **Costing numbers shipped by the demo seed are invented placeholders.** Enter real ingredient costs and recipes.
  Reports count items without a recipe as zero cost and say so.
- **Labor/overhead:** recipes allocate per serving; the Expenses screen is for costs not allocated there (rent, salaried labor).
  Logging the same cost in both places double-counts it.
- **Preferred supplier:** if several suppliers are marked preferred for an ingredient, the most recently added one is used.
- **Expiry tracking** is per received lot, but lot-level consumption is not tracked, so "Check expiry" is a prompt, not a guarantee.
- Pick-lists for customers, ingredients, products and supplier items search the server as you type, so they
  are not limited by list size. One exception remains: the product list when **creating** a recipe is still
  preloaded (capped at 100), because it filters out products that already have a recipe.
- Fonts use robust system stacks (Poppins / Libre Baskerville if installed) because web fonts cannot load under the strict CSP
  without self-hosting; drop `.woff2` files in `public/assets/fonts/` and add `@font-face` to adopt them.
- The photo for "Sweet and Spicy Pork" appears in the hero only (it has no price on your menu).
- Menu product images are still chosen by path (`/assets/...`); the media library is for website content.
- A replaced media file can look unchanged to visitors for up to 5 minutes, because browsers keep a copy.
- Public media (`/media/:id`) has its own allowance of 3,000 requests a minute per address (`mediaRateLimit`), apart
  from the API's 600.
- Unsaved edits carried across a screen change live in the browser's memory only; closing the tab loses them.
