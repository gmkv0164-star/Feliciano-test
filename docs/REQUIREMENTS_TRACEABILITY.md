# Requirements traceability

Legend — **Impl**: where it is built. **Verified**: how it was checked.
`T` = automated Node test (`npm test`), `E` = browser E2E against the preview server (`npm run e2e`),
`SQL?` = **SQL path written but never executed** (no SQL Server in the build sandbox) — covered by the first-run checklist in the README.

## 1. Excluded features (per instructions)

| Excluded | Status | Evidence |
|---|---|---|
| Outstanding supplier balance | Absent | No column/table/route/UI. `tests/data-integrity.test.js` scans code, schema and UI for it and asserts the exact table list. |
| Price comparison between suppliers | Absent | `SupplierIngredients` stores one price per supplier-ingredient record; no comparison view or API. Suggested purchasing uses the *preferred* flag only. |
| Delivery tracking (§8 entire) | Absent | No rider, pickup time, delivery fee, proof of delivery, payment-collection or dispatch module/table/route/page. |

**Judgement call:** §1 *Orders* still requires delivery address, delivery date/time and the statuses *Out for Delivery* and *Delivered*.
These are treated as order fields and plain statuses, not delivery tracking, so they remain.

## 2. Retained requirements

### §1 Orders
| Requirement | Impl | Verified |
|---|---|---|
| Customer name and contact number | `Customers`, `Orders.CustomerId`; order screens | T (fakes), SQL? |
| Order date; delivery date/time | `Orders.OrderDate`, `DeliveryAt` (lead-time rule from Settings) | T lead-time test |
| Food items and quantities | `OrderItems` (name/price/pax snapshot) | T pricing tests |
| Meal-pack or party-tray type | `Categories.Kind` → derived `OrderType` (Meal Pack / Party Tray / Mixed) | SQL? |
| Customizations and special instructions | `OrderItems.Customization`, `Orders.SpecialInstructions` | E (cart notes, order page) |
| Delivery address | `Orders.DeliveryAddress` | E |
| Payment method and status | `PaymentMethod`; payments ledger → derived *Unpaid / Partially paid / Paid in full* | T status+payment flow, SQL? |
| Order total and balance | server-computed `Total`; `Balance = Total − payments` | T tamper/pricing, SQL? |
| Status: Confirmed, Preparing, Packed, Out for Delivery, Delivered, Paid | `OrderStatusEvents` + `CurrentStatus`; one step at a time; *Paid* needs zero balance. Added **Pending** for online orders. | T flow test, E |
| Notes for repeat/special customers | `Customers.Notes` | E (customers) |

### §2 Recipe and food costing
| Requirement | Impl | Verified |
|---|---|---|
| Ingredient list, standard quantity, yield | `Recipes`, `RecipeLines` (batch / per-unit basis) | T costing |
| Unit cost (per g / ml / pc) | `Ingredients.UnitCost`, `BaseUnit` | T |
| Cost per serving or pack; packaging; labor; overhead (gas, electricity…) | `services/costing.js` | T (worked example: tray, bento, zero-price) |
| Total cost, selling price, gross profit, food-cost %, margin %, monitoring | Costing & margins tab; low-margin report with threshold setting | T, E |

### §3 Inventory
| Requirement | Impl | Verified |
|---|---|---|
| Ingredients and packaging; stock quantity; par level | `Ingredients` (category incl. *packaging*), derived stock from ledger | SQL? |
| Received / used / adjustment / waste / spoilage | `StockMovements` (signed ledger with DB sign CHECK) | T sign rules via validation, SQL? |
| Expiry / best-before | `IngredientLots` (migration 003): each receipt is a lot with `ExpiresOn` and its own remaining quantity; stock is used oldest-received first, and the inventory list shows usable, expired and next-expiry quantities per ingredient | SQL? |
| Automatic deduction | `InventoryService.consumeForOrder` on *Preparing*; refuses with a shortage list; locks ingredient rows | T (called on Preparing), **SQL? concurrency unverified** |

### §4 Production and kitchen
| Requirement | Impl | Verified |
|---|---|---|
| Daily schedule; meals and trays count; prep, cooking, packing lists | `ProductionService` + `productionPlanner.js` | T consolidation test, E |
| Required ingredient quantities; rice; sauces/sides | grouped by ingredient category | T |
| Order-specific notes; consolidate many orders | notes tab; packing list per order | T, E |
| Staff may view, never edit | resource `production` is view-only for staff | T matrix, E |

### §5 Purchasing and suppliers (trimmed)
| Requirement | Impl | Verified |
|---|---|---|
| Supplier name/contact; ingredient supplied; supplier price | `Suppliers`, `SupplierIngredients` | T matrix, E |
| Purchase quantity/date; purchase history | `PurchaseOrders` + lines; list with filters | SQL? |
| Automatic suggested purchasing | `purchasingPlanner.js`: upcoming confirmed orders + par − stock | T |
| Purchase order / shopping list | PO create (from suggestions or manual), receive into stock, print list | E (UI), SQL? |

### §6 Sales and profit dashboard
Daily/weekly/monthly sales, food, packaging, labor, overhead, gross profit, net profit estimate, best sellers, low-margin items —
`reportService.js` + `reportMath.js`. **Verified:** T (grouping in Philippine time, gross/net arithmetic), E (rendering and chart).

### §7 Customer database
Name, contact, company, delivery address, previous orders, favourites, average order value, last order date, notes, corporate and recurring
details — `Customers` + `CustomerRepo.profile`. **Verified:** E (UI), SQL?

### §9 Business workflow (steps 1–12)
1 inquiry/order → customer checkout or admin *New order*; 2 confirm → *Pending → Confirmed*; 3 record order/payment → orders + payments;
4 production quantities → Production sheet; 5 check inventory → shortage flags; 6 purchasing list → Suggested purchasing;
7 cook per sheet → Production; 8 pack/verify → *Packed* + packing list; 9 dispatch → *Out for Delivery* (status only);
10 delivered/paid → *Delivered*, *Paid*; 11 record actual sales, costs, wastage → reports, expenses, stock movements; 12 review profit → Sales & profit.

## 3. Master-prompt requirements

| Area | Status | Verified |
|---|---|---|
| Four roles with the exact permissions | Implemented (`permissions.js`, one guard) | T: every route × every role + 30 hand-written expectations; E: UI and direct-API probes |
| Staff read-only, least privilege | Implemented, field-redacted orders | T, E |
| Admin add/view, no edit/delete, cannot touch superadmin things | Implemented via append-only events | T, E |
| Superadmin full CRUD, accounts, roles, settings, audit | Implemented with step-up password for superadmin changes | T (services), E |
| Last-superadmin safeguard | App check + DB trigger | T app check; **trigger SQL?** |
| Role-prefixed unique login identifiers; never authoritative | `identifier.js`; DB unique index + lowercase CHECK | T (format, uniqueness, policy ignores IDs) |
| Honest Gmail handling; modular strategy | Documented in README; labelled "unverified" in UI/DB | n/a |
| Public registration = customer only | Role not in schema → role injection rejected | T |
| Argon2id; sessions; rate limit; lockout; CSRF; headers; no enumeration | Implemented | T (Argon2 itself not run — injected fake), E |
| Server-side price/total/ownership validation | Implemented | T tamper tests; ownership SQL? |
| Audit logging without secrets | `auditRepo` + sanitizer | T sanitizer, services |
| SQL injection / XSS / mass assignment protection | Parameterised SQL; allowlisted interpolation; safe DOM builder; strict CSP | T allowlist audit, mass-assignment tests; E (no CSP violations) |
| Brand: logo untouched, green/white/amber palette, responsive, accessible, reduced motion | Logo file copied byte-for-byte; tokens sampled from artwork; dialogs, focus, skip links, live regions | E (mobile overflow caught and fixed), visual review |
| Real database-backed operations, no fake success | All buttons call the API; preview server is clearly labelled and never used in production | E |
| Tests and honest results | `npm test`, `npm run e2e` | See README "Verification" |

## 3a. Website management (superadmin)

| Capability | Impl | Verified |
|---|---|---|
| Live editor: edit the real site in place | `public/js/console/site/` (canvas, panel, fields, persist), `modules/website.js`, `site/preview.js` | T editor-model, editor-fields, site-persist; E site |
| Section builder: add, reorder, hide, duplicate sections and pages | `site/content/document.js`, `registry.js`, `render/sections/*`, `modules/siteScreens.js` (Pages & navigation) | T site-document, site-schema, site-render-pure; E site |
| Preview before going live; drafts never reach visitors | `siteService.getDraft/saveDraft`, `GET /api/public/site` returns published only | T site-service, site-http, site-status; E site |
| Publish with warnings, one version per publish | `siteService.publish`, `content/warnings.js`, `SiteRevisions`, `SitePublished` (`007`) | T site-publish, site-service |
| Time Machine: compare and restore any version | `modules/timeMachine.js`, `console/site/diffView.js`, `content/diff.js`, `siteService.compare/restore` | T diff-view, site-service; E site |
| Unified content and publishing (every editable text in one place, searchable) | `site/content/registry.js`, `console/site/contentIndex.js`, Content screen | T site-content, site-content-index; E site |
| Media library: upload, folders, alt text, replace, usage, safe delete | `mediaService.js`, `mediaFormat.js`, `mediaRepo.js`, `modules/media.js`, `console/site/mediaPicker.js`, `storage/media` | T media-format, media-service, site-http |
| Branding (colours, fonts, logo) | `render/theme.js`, Appearance screen | T site-render-pure, site-schema |
| Pages and navigation | `modules/siteScreens.js`, `render/links.js` | T site-document, site-render-pure |
| SEO (titles, descriptions, share images) | SEO screen, `console/site/seoChecks.js` | T site-schema, site-content |
| Payment presentation (wording only; nothing charged online) | `checkout.*` / `order.*` entries in `content/registry.js`, payment methods from the server | T site-content, data-integrity (no gateway) |
| Security: superadmin only, CSRF, no HTML in content, uploads checked by content and kept outside `public/`, SVG refused | `permissions.js` (`site`, `siteRevisions`, `media`), `routes/index.js`, `mediaFormat.sniff`, `http/security.js` | T authz-matrix (every site/media route x role), http-security, media-format, **site-guards** (no HTML sinks, no inline styles, `style.setProperty` for `--` variables in four allowlisted files, superadmin-only grants) |

## 4. Open items and external dependencies

1. Run the first-run checklist on SQL Server (SQL, trigger, transactions, Argon2).
2. Replace sample costing values with real supplier prices and recipes before relying on profit figures.
3. Decide on email/SMS if self-service password reset is wanted (needs an external provider).
4. Decide on a payment gateway if online payment is wanted (none was specified).
5. Confirm the assumed minimum of 30 for *3 Sets Meal* and *100 of a Kind*.
6. Back up `storage/media` along with the database; replaced media can look unchanged for up to 5 minutes; YouTube/Vimeo videos are link cards because the CSP blocks third-party frames.
