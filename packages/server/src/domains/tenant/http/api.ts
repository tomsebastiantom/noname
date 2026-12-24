import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { PublicSiteReadiness } from "../../tenant-registry/ports";
import type { CatalogBundleStorage } from "../adapters/r2";
import type { ClientBundleResolver, TenantCatalogService } from "../ports";
import type { SiteDomainService } from "../site-domain";
import { registerTenantBootstrapRoutes } from "./routes/bootstrap";
import { registerTenantComponentRoutes } from "./routes/components";
import type { TenantRouteDeps } from "./routes/deps";
import { registerTenantPublishableKeyRoutes } from "./routes/publishable-key";
import { registerTenantResolveRoutes } from "./routes/resolve";
import { registerTenantDomainRoutes } from "./routes/site-domain";

export function createTenantRoutes(
  service: TenantCatalogService,
  tenantSettings?: TenantSettingsService,
  clientBundle?: ClientBundleResolver,
  bundleStorage?: CatalogBundleStorage,
  siteDomain?: SiteDomainService,
  readiness?: PublicSiteReadiness,
) {
  const routes = new Hono();
  const deps: TenantRouteDeps = {
    service,
    tenantSettings,
    clientBundle,
    bundleStorage,
    siteDomain,
    readiness,
  };

  registerTenantResolveRoutes(routes, deps);
  registerTenantBootstrapRoutes(routes, deps);
  registerTenantComponentRoutes(routes, deps);
  registerTenantPublishableKeyRoutes(routes, deps);
  registerTenantDomainRoutes(routes, deps);

  return routes;
}
