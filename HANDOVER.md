# Handover — Feliciano's Trays & Coffee Bar

An ordering website plus staff, admin and superadmin consoles for a catering business in
Novaliches, Quezon City. Node.js + Microsoft SQL Server, vanilla JavaScript on the front end.
No framework, no build step, no ORM.

This file is for whoever picks the project up next. **Start here, not with `README.md`** — the
README is the full reference and it is long. Read sections 1–3 to get it running, section 5
before you change anything, section 8 for what to read in the code, and section 10 for what to
work on first. Section 11 is the list of things that will waste your afternoon.

**Before you install anything, do this.** It takes ten seconds and needs no database, no
`npm install` and no configuration at all:

```bash
npm test
```

Expect `# pass 446` and `# fail 0`. The whole suite runs on fakes, so a green run tells you the
code you were handed is intact — anything that breaks later is something you changed. If this is
red on a fresh copy, stop and say so before touching anything else.

---

## 1. What you need installed

| | |
|---|---|
| Node.js | 20 or newer (`node -v`) |
| SQL Server | 2019 or newer. Express edition is fine |
| SSMS or Azure Data Studio | optional, but useful for looking at the data |

The project has only two runtime dependencies, `mssql` and `argon2`. Both install from npm.

## 2. First run

```bash
npm install
```

**Create your own `.env`.** It is deliberately not included in this folder, because it holds
database credentials. Copy the template and fill it in:

```bash
copy .env.example .env     # Windows
```

You must set `MSSQL_SERVER`, `MSSQL_DATABASE`, `MSSQL_USER`, `MSSQL_PASSWORD`, and
`SUPERADMIN_NAME` / `SUPERADMIN_PASSWORD` (the password must be at least 12 characters).

**`.env` is ignored by git and must stay that way.** `.gitignore` blocks it, and the first line of
that file explains why. Your own database password goes in `.env` and nowhere else — not in a
commit, not in a message, not in a screenshot.

**This folder is a git repository with one commit in it**, made at handover. So before you change
anything you can see exactly what you changed (`git diff`), undo it (`git restore <file>`), or work
on a branch (`git switch -c my-change`). There is no remote; add one if you want a backup off your
machine. If you would rather not use git at all, `rm -rf .git` and nothing else is affected.

**Create an empty database** in SQL Server first — call it `FelicianoTrays` — then:

```bash
npm run migrate            # applies 001 through 007 in order; each prints "applied <file>"
npm run seed               # the real menu: 5 categories, 29 products
npm run seed:demo          # suppliers, ingredients, recipes, stock, purchase orders, customers
npm run seed:team-menu     # the 15 weekly team meals and the Mon-Fri menu they sit on
npm run create-superadmin  # prints your login ID — write it down
npm run seed:site          # website management: the starting site as version 1 (idempotent)
npm start                  # http://localhost:3000
```

**Back up `storage/media` together with the database.** Uploaded images and videos live as files in
`storage/media` (or the folder named by `MEDIA_DIR` in `.env`), not in SQL Server. The database knows
which file belongs to which library entry, so restoring one without the other leaves broken pictures.

`npm run seed:team-menu` ends by listing the weekly dishes that have no recipe yet. That list is
expected on a fresh database — see section 6.

Then sign in at `/superadmin/` with the login ID that was printed and the password from `.env`.

## 3. The four areas

| URL | Who |
|---|---|
| `http://localhost:3000/` | Public website and customer accounts |
| `http://localhost:3000/staff/` | Staff console (read-only) |
| `http://localhost:3000/admin/` | Admin console (view and add) |
| `http://localhost:3000/superadmin/` | Superadmin console (full control) |

**The trailing slash matters** on the three consoles.

Each console shows only the screens its role may view, from one list in
`public/js/console/modules/index.js` filtered by the permission matrix. So a screen "missing" is
usually the matrix doing its job, not a bug. **Weekly orders** (admin and above) and **Weekly
menu** (everyone, but only superadmin can change it) came before the website screens, which are
superadmin only: **Website**, **Pages & navigation**, **Content**, **Media library**, **Appearance**,
**SEO** and **Time Machine**.

**One browser profile holds one session.** All four URLs are the same origin, so signing in as
staff in the same browser signs you out of superadmin. To have several roles open at once, use
separate profiles — for example Chrome, a Chrome incognito window, and Edge.

**Login IDs are generated, not mailboxes.** An account gets something like
`admin.maria3377@gmail.com`. It is an identifier only: nothing is ever emailed to it, and it
never decides permissions — the `Role` column in `dbo.Accounts` does, and nothing else.

To create staff and admin accounts: superadmin → Accounts & roles → New account. The temporary
password is shown **once**; copy it. Sign in as that account once to replace it, otherwise the
first sign-in lands on a forced password-change screen.

## 4. What the demo data contains

`npm run seed:demo` loads 5 suppliers, 55 ingredients, a recipe for every one of the 29 products,
opening stock, two purchase orders (one received, one still open), four operating expenses and
three corporate customers. It is idempotent — running it twice changes nothing — and it refuses
to run when `NODE_ENV=production`.

**The ingredient costs are realistic placeholders, not the shop's real figures.** Every recipe's
notes field says so. Replace them with actual supplier prices before anyone makes a pricing
decision from the profit reports.

## 5. Things to keep in mind before you change anything

**Never edit a migration that has already been applied.** `scripts/migrate.js` records each file
in `dbo.SchemaMigrations` and never runs it again, so editing `001` or `007` does nothing to a
database that already has them. **`001` through `007` are applied and frozen.** Schema changes go
in a new file, and the next one is `008_whatever.sql`. If an applied migration turns out to be
wrong, the only way back is restoring a database backup.

Every batch in one migration file runs inside **one transaction**, split on lines containing only
`GO`. Either the whole file lands or none of it does, which is why a migration can safely check
its own work at the end and `THROW` — `003` does exactly that.

**Back up the database before applying a migration.** SSMS → right-click the database → Tasks →
Back Up. That `.bak` is your only undo.

**Run `npm test` after every change.** There are 446 tests and they need no database and no
network. They cover every route against every role, CSRF, rate limiting, the order status flow,
lot picking, costing maths, weekly orders, and an audit that fails the build if anyone
interpolates a new value into a SQL string. If a test breaks, that is the point of it.

Three of those tests will stop you doing something that looks reasonable, so know about them now:

- `tests/authz-matrix.test.js` generates a test for **every route × every role** from
  `buildRoutes()` and the permission matrix. Add a route and it is covered automatically. It also
  catches route shadowing — the router is first-match-wins, so a literal path such as
  `/api/m/orders/labor-pending` must be registered **before** `/api/m/orders/:id`.
- `tests/data-integrity.test.js` holds an **allowlist of every `${}` interpolated into a SQL
  string**. A new one fails the build until it is reviewed and added. That is deliberate: it is
  the last line of defence against SQL injection in a codebase with no ORM.
- The same file **bans the out-of-scope features by regex** (payment gateways, delivery tracking,
  riders, supplier balances, price comparison). Adding one means retiring that test on purpose,
  not by accident.

**Hard-refresh the browser (Ctrl+Shift+R) after changing anything under `public/js/`.** The
console JavaScript is cached, and you will otherwise spend an hour debugging code that is not
running.

**Restart the server after changing anything under `server/`.** Node loads modules once at
startup; editing a file on disk does nothing until you restart.

**Do not open the HTML files directly or use Live Server.** The app is served by the Node process.
Opened any other way, the module imports resolve wrongly, the API calls go nowhere, and the Origin
check and strict CSP reject the rest.

**Other behaviour that is intentional, not broken:**

- **No email is ever sent.** There is no mail service. Login IDs and temporary passwords are shown
  once on screen and handed over in person. Password resets are done by a superadmin.
- **No online payments.** Payment method and payments are recorded by hand.
- **Stock is deducted automatically when an order moves to *Preparing*,** not when it is placed.
  If stock is short, the status change is refused and the shortfall is named per ingredient. That
  is the guard working.
- **Cancelling an order keeps it.** Cancelled and Refunded are recorded statuses. Deleting an
  order is superadmin-only and destroys its history — cancel instead.
- **A refund is a negative row** in `dbo.OrderPayments`, never an edit or a deletion of the
  original payment.
- **Durable items** (chafing dishes, urns, tongs) carry `IsDurable = 1`. They are stocked and
  purchased, but cannot be added to a recipe and are never deducted by an order.
- **Cancelled and Refunded orders do not count as sales** in Sales & profit.
- **Labour is one rate per pax, not a recipe column.** Settings → `labor.cost_per_pax` (₱14,
  superadmin only). The rate is **stamped onto each order when it is placed**, so raising it
  reprices new orders without restating old ones. `Recipes.LaborCostPerServing` still exists in
  the schema but is no longer read by the costing — `tests/planning.test.js` has a test that
  proves it. Helpers recorded against an order **replace** that order's estimate, never add to it.
- **Overhead** is still either allocated per serving in a recipe or booked in Expenses. Putting
  the same cost in both double-counts it. Sales & profit shows the split and warns when both are
  present; it does not guess which is right.
- **Purchases are not an expense.** Money paid to suppliers shows in Sales & profit *beside*
  profit and is never subtracted from it, because the food is already charged as cost of goods
  sold when it is cooked. Booking a purchase order as an expense too would count it twice.

## 6. Known gaps still open

| Gap | What it needs |
|---|---|
| Payment gateway, delivery tracking | Excluded from the agreed scope. **The test suite actively asserts they do not exist**, so adding them means retiring those tests and updating `docs/REQUIREMENTS_TRACEABILITY.md` |
| Supplier price comparison | Also excluded by scope. `tests/data-integrity.test.js` bans it by regex, alongside supplier balances and delivery tracking |
| The estimate assumes one helper | Labour is costed at the rate per pax, which prices a tray as though one person made it. An order recorded with three helpers costs three times that. Sales & profit reports the gap; closing it would mean an "expected helpers" setting feeding the estimate |
| Recipe versions | Requirements are calculated when stock is consumed, so an order keeps what it drew. Nothing records **which** version of a recipe an old order was costed against, which makes a months-old profit report hard to explain |
| The weekly dishes have no recipes yet | `npm run seed:team-menu` creates the fifteen meals as products with per-head prices and puts them on the week, but it deliberately invents no recipes. Until each has one it deducts nothing from stock and costs nothing, so its margin reads as 100%. The Weekly menu screen lists the ones still missing |
| A weekly order is one week | Submitting books one week. Repeating is a separate action on the week, which keeps the coordinator confirming a headcount before each one. The form's "subscription schedule" wording is not implemented as a standing order |
| Replaced media files stay cached | Replacing a file in the media library keeps its address, so visitors may see the old one for up to 5 minutes (`Cache-Control: public, max-age=300`). Waiting is enough; nothing is broken |
| Replacing a media file is final | The library asks first and says where the item is used; there is no undo on screen. When earlier published versions used it, the old file stays in `storage/media` (logged as "kept the old file …", and named in the `media.replace` audit entry as `keptOldFile`), so it can be put back by hand. Archived items can be un-archived (`media.unarchive` in the audit log) |
| The site document is capped at 1 MB | 1,000,000 bytes of UTF-8 as saved; `PUT /api/m/site/draft` alone accepts JSON bodies up to 4 MiB (every other JSON route 256 KB). The editor refuses to send a larger document and says how large it is |
| Carried unsaved edits live in memory only | If a draft save is refused (for example, another tab saved first) the editor keeps your edits in the browser's memory and offers them again on the next screen. Closing or reloading the tab loses them |
| YouTube and Vimeo videos are link cards | The strict CSP (`default-src 'self'`, no frame source) blocks third-party frames, so those videos show as a card that opens the video in a new tab. Uploaded MP4s play in the page |
| Opening lots carry no expiry | Migration `003` created one `OPENING` lot per ingredient with `ExpiresOn` NULL, because any date it invented would have been wrong. Review expiry on the inventory screen; every lot received since carries its own |

## 7. What was closed, and where to look

| Was | Now |
|---|---|
| Durable goods depleted like food | `IsDurable` keeps them out of recipes and automatic deduction (`002`) |
| No unit standardisation | `dbo.IngredientUnits`: one row per pack size. Quantities may be entered in the base unit or any purchase unit, converted before storage (`003`) |
| No lot-level consumption | `dbo.IngredientLots`. Stock is drawn oldest **received** first; expired lots are excluded and leave only by a write-off (`003`) |
| Labour double-counted | One rate per pax in Settings, stamped on each order when placed. Actual helpers recorded per order **replace** the estimate, never add to it (`004`) |
| Supplier prices stranded | Requote from Supplier items: preview every margin, then apply. Only the preferred supplier sets an ingredient's cost (no migration) |
| Purchases confused with expenses | Sales & profit shows cash paid to suppliers **beside** profit, never deducted from it: food is already charged as cost of goods sold |
| Product changes did not cascade | Recipes & costing → edit → Preview impact: four variant costs, four margins, how many the kitchen can make, and whether it stays on the customer menu |
| Menu offered expired stock | Availability reads usable stock from the lots, not the raw ledger |
| The weekly order form was a Google Form | `dbo.WeeklyMenuOptions` is the week, and Chef Bryan edits it on **Weekly menu** (superadmin). The customer form is `#/weekly` on the site: it reads the live menu, totals the week on screen, and submits real orders at Pending. Reviewing them is **Weekly orders** in the console (`006`) |
| The weekly total was promised, not shown | The form could not add up its own options, so its payment page said the total "will be confirmed by Feliciano's". Prices now come from product variants, so the coordinator sees the week's total before submitting |
| A weekly submission went nowhere | One order per chosen day, created at Pending so the kitchen and purchasing can see it coming. Pending is not counted in Sales & profit, so a week never paid for never reaches revenue. Confirming advances each order one step; declining cancels and keeps them |
| Website text lived in code | Superadmin → **Website** edits the live site in place; changes are a draft until published, previewed first, and every publish is a version that **Time Machine** can compare and restore. Pictures and videos come from the **Media library** (`007`, `storage/media`) |
| Rate limiting per process | `dbo.RateLimits` is shared by every instance, counted on the database clock, falling back to in-process counting if the database is away (`005`) |

## 8. Where things live

```
public/            the browser side — no build step, edit and refresh
  js/site/         customer website
  js/console/      the three consoles; one module per screen
  js/core/         dom (safe element builder), api (fetch + CSRF), ui (dialogs, tables, forms)
  js/site/content/ the website document: schema, defaults, editable-text registry, diff, warnings
  js/site/render/  document to DOM, one file per kind of section
  js/console/site/ the live editor (canvas, panel, fields, media picker, draft saving)
server/
  app.js           request pipeline: headers → rate limit → route → Origin → session →
                   authorize → CSRF → body → handler
  routes/index.js  every route and the permission it requires
  core/            permissions (the role matrix), policy, validate, money, dates, resources
  services/        business logic, plus pure calculators (costing, planners, report maths);
                   siteService (draft, publish, revisions) and mediaService/mediaFormat (uploads)
  repositories/    all SQL access (siteRepo, mediaRepo, and in-memory twins for tests and preview)
  infra/           mssql wrapper, Argon2 hasher, sanitiser
db/
  migrations/      001 schema · 002 cancellation + durable goods · 003 units + lots ·
                   004 labour costing · 005 shared rate limits · 006 weekly team orders ·
                   007 website content, revisions and media
  menuData.js      the shop's real menu, transcribed
  weeklyMenuData.js  the 15 weekly team meals, transcribed from the old Google Form
scripts/           migrate, seed, seed-demo-data, seed-team-menu, seed-site, create-superadmin, check-syntax
storage/media/     uploaded website images and videos (git-ignored; back up with the database)
tests/             446 tests — run with npm test
e2e/               Playwright walkthroughs (npm run e2e)
```

**Read these four files first, in this order.** They are where the design actually lives:

1. `server/core/permissions.js` — the entire authorisation model in about forty lines. One frozen
   matrix, deny by default. Every role question is answered here and nowhere else.
2. `server/routes/index.js` — every route beside the permission it needs. The fastest map of what
   the system can do.
3. `server/services/inventoryService.js` — the hardest code in the project. It shows how stock is
   drawn lot by lot, how rows are locked, and how a shortage is refused rather than fudged.
4. `tests/data-integrity.test.js` — the rules the build enforces on you. Worth knowing before you
   write SQL rather than after.

A fifth, if you are touching money: `server/services/reportMath.js` is pure arithmetic with no
database, so you can reason about the profit figures without running anything.

**Running the browser tests.** `npm run e2e` needs `npm run preview` running in another terminal, and a
browser for Playwright: install its Chromium once with `npx playwright install chromium`. (The suites
call `chromium.launch()` with no channel; to use an installed Microsoft Edge instead you would have to
change those calls to `chromium.launch({ channel: 'msedge' })`.) It runs three suites: customer, console
and site editor, and each prints `… E2E PASSED` at the end.

## 9. Check that it works

1. Place an order on the public site, then confirm it in the admin console.
2. Note an ingredient's level in Inventory.
3. Mark the order *Preparing*. That ingredient should drop, and Inventory → Movements should show
   each deduction tagged to the order number.
4. Open Production → *Per order* and find the order with its status trail.
5. Open the staff console and look at the same order: no prices, no payments, no phone number.
   That redaction happens on the server, not by hiding buttons.
6. Cancel an order and watch it keep its history.

If step 3 deducts nothing, the products have no recipes — run `npm run seed:demo`.

Website management: sign in as superadmin, open **Website**, change a heading, and see the status
say there are unpublished changes. Use **Preview**, then **Publish**, and reload the public site.
Open **Time Machine**, compare the two versions and restore the first; it becomes a draft until published.

Then the weekly orders:

7. Superadmin → **Weekly menu**. Each weekday should show three dishes. Change one day and save.
8. Public site → **Weekly meals**. The day you changed should show the new dish. Fill in two days,
   watch the week total add up, and submit (you will be asked to sign in as a customer).
9. Admin → **Weekly orders**. The submission is there with its days, each already a Pending order.
   Confirm it and watch those orders move to Confirmed.
10. Sales & profit for that period should **not** include the week while it is Pending. That is
    `NON_SALES_STATUSES` doing its job, and the whole reason orders can be created at submission.

## 10. Where to pick up

In the order I would do it:

1. **Recipes for the 15 weekly dishes.** Nothing else is blocked by it, but every margin that
   includes one of them currently reads as 100%. The Weekly menu screen lists the ones missing.
   This needs Chef Bryan, not a developer — it is quantities, not code.
2. **Replace the placeholder ingredient costs** from `npm run seed:demo` with real supplier
   prices, through Supplier items so the requote preview shows what each change does to margins.
3. **Decide whether weekly submission should be open to anyone**, as the Google Form was. Right
   now it needs a customer account, because an open endpoint that creates Customers and Orders is
   a spam surface. The menu itself is already public. If it should be open, it needs its own rate
   limit and a confirmation step, not just the permission removed.
4. **An "expected helpers" setting**, which is the last real gap in labour costing — see section 6.

Two things that are explicitly *not* next, and should not be started by accident: online payments
and delivery tracking. They are out of scope and the test suite asserts they do not exist.

## 11. If you get stuck

| Symptom | Almost always |
|---|---|
| A console screen returns 500 after pulling new code | A migration has not been applied. Run `npm run migrate` |
| A screen is missing from a console | The permission matrix — check `server/core/permissions.js` for that role |
| Changes to `public/js/` do nothing | Browser cache. Ctrl+Shift+R |
| Changes to `server/` do nothing | Node loads modules once. Restart `npm start` |
| `npm test` fails on a route you just added | Read the failure: the authz matrix is telling you the route's permission disagrees with the matrix, or a literal path is shadowed by `:id` |
| A new SQL query fails the build | The interpolation allowlist in `tests/data-integrity.test.js`. Use a parameter if you can; add it to the allowlist only if it genuinely cannot be one |
| Pictures are broken after a restore | `storage/media` was not restored with the database, or `MEDIA_DIR` points somewhere else now |
| Login fails with a correct password | The account may be locked after repeated failures, or `MustChangePassword` is set. Check `dbo.Accounts` |
