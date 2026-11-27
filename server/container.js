'use strict';
// Composition root: the only place concrete classes are wired together.
const { db } = require('./infra/db');
const { Argon2Hasher } = require('./infra/passwordHasher');
const { RateLimiter } = require('./http/rateLimit');
const { SqlRateLimiter } = require('./http/sqlRateLimiter');
const { AuditService } = require('./repositories/auditRepo');
const { AccountRepo } = require('./repositories/accountRepo');
const { SessionRepo } = require('./repositories/sessionRepo');
const { CustomerRepo } = require('./repositories/customerRepo');
const { RecipeRepo } = require('./repositories/recipeRepo');
const { LotRepo } = require('./repositories/lotRepo');
const { OrderRepo } = require('./repositories/orderRepo');
const { IdentifierGenerator, strategyFromConfig } = require('./services/identifier');
const { AccountService } = require('./services/accountService');
const { AuthService } = require('./services/authService');
const { ResourceService } = require('./services/resourceService');
const { CatalogService } = require('./services/catalogService');
const { SettingsService } = require('./services/settingsService');
const { RecipeService } = require('./services/recipeService');
const { InventoryService } = require('./services/inventoryService');
const { IngredientUnitService } = require('./services/ingredientUnitService');
const { OrderService } = require('./services/orderService');
const { ProductionService } = require('./services/productionService');
const { PurchasingService } = require('./services/purchasingService');
const { CustomerPortalService } = require('./services/customerPortalService');
const { ReportService } = require('./services/reportService');
const { SupplierSyncService } = require('./services/supplierSyncService');
const { WeeklyMenuService } = require('./services/weeklyMenuService');
const { TeamOrderService } = require('./services/teamOrderService');
const { ScheduleService } = require('./services/scheduleService');
const { FoodVarianceService } = require('./services/foodVarianceService');
const { SiteService } = require('./services/siteService');
const { siteRepo } = require('./repositories/siteRepo');
const { MediaService } = require('./services/mediaService');
const { mediaRepo } = require('./repositories/mediaRepo');
const { createDiskStore } = require('./infra/mediaStore');
const { GoogleAuthService } = require('./services/googleAuthService');
const { createGoogleOidc } = require('./integrations/googleOidc');

function buildContainer(config) {
  const hasher = new Argon2Hasher();
  // Brute-force counters belong in the one place every instance can see. Each limiter gets its
  // own prefix so an API throttle and a failed-login count can never land in the same bucket.
  const shared = (prefix, windowMs, max) => (config.rateLimitStore === 'memory'
    ? new RateLimiter({ windowMs, max })
    : new SqlRateLimiter({ db, prefix, windowMs, max }));
  const limiters = {
    api: shared('api:', 60000, config.apiRateLimit || 600),
    media: shared('media:', 60000, config.mediaRateLimit || 3000),
    ipFails: shared('lf:', 15 * 60000, 20),
    idFails: shared('lid:', 15 * 60000, 8),
    registrations: shared('reg:', 3600000, 10),
  };
  const audit = new AuditService(db);
  const accounts = new AccountRepo(db); const sessions = new SessionRepo(db);
  const customers = new CustomerRepo(db); const recipeRepo = new RecipeRepo(db); const orderRepo = new OrderRepo(db);
  const lotRepo = new LotRepo(db);
  const identifiers = new IdentifierGenerator(strategyFromConfig(config.identifier));
  const settings = new SettingsService({ db, audit });
  const accountService = new AccountService({ db, accounts, customers, sessions, audit, hasher, identifiers });
  const auth = new AuthService({ db, accounts, customers, sessions, audit, hasher, accountService, limiters });
  const recipes = new RecipeService({ db, recipes: recipeRepo, lots: lotRepo, audit, settings });
  const inventory = new InventoryService({ db, recipes: recipeRepo, lots: lotRepo, audit });
  // The schedule reads the daily tray limit, and the order service asks it whether a day has room.
  const schedule = new ScheduleService({ db, settings });
  const orders = new OrderService({ db, orders: orderRepo, inventory, settings, audit, schedule });
  // A team order books ordinary orders through the order service, so it is built after it and
  // handed to the portal: a coordinator submits their own week, the office submits one for them.
  const team = new TeamOrderService({ db, orders: orderRepo, orderService: orders, audit });
  const site = new SiteService({ db, repo: siteRepo, audit });
  const media = new MediaService({ db, repo: mediaRepo, store: createDiskStore(config.mediaDir), audit, site: siteRepo });
  const services = {
    auth, accounts: accountService, customers, audit, settings, recipes, inventory, orders,
    ingredientUnits: new IngredientUnitService({ db, audit }),
    catalog: new CatalogService({ db, audit, recipes: recipeRepo, lots: lotRepo }),
    resourcesSvc: new ResourceService({ db, audit }),
    production: new ProductionService({ db, recipes: recipeRepo, lots: lotRepo }),
    purchasing: new PurchasingService({ db, recipes: recipeRepo, lots: lotRepo, audit }),
    team,
    schedule,
    variance: new FoodVarianceService({ db }),
    weeklyMenu: new WeeklyMenuService({ db, audit }),
    site,
    media,
    portal: new CustomerPortalService({ db, customers, orderService: orders, team, site }),
    reports: new ReportService({ db, recipeService: recipes, settings }),
    supplierSync: new SupplierSyncService({ db, recipes: recipeRepo, settings, audit }),
    // Sign in with Google: built only when GOOGLE_CLIENT_ID is set, so it is OFF by default.
    // Customers only; Accounts.Role stays the only source of permissions.
    googleAuth: config.google && config.google.clientId
      ? new GoogleAuthService({
        db, accounts, customers, sessions, audit, hasher, accountService, authService: auth,
        oidc: createGoogleOidc(config.google),
        secureCookies: config.secureCookies,
        loginRoles: ['customer'],
        limiters: { signups: shared('gsu:', 3600000, 10), starts: shared('gst:', 60000, 20) },
      })
      : null,
  };
  return { services, sessions, hasher, accountService, accounts, customers, audit, identifiers, limiters };
}
module.exports = { buildContainer };
