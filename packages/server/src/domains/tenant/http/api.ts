import { Hono } from "hono";
import type { TenantSettingsService } from "../../../kernel/documents/ports";
import type { CatalogBundleStorage } from "../adapters/r2";
import type { ClientBundleResolver, TenantCatalogService } from "../ports";
import { registerTenantBootstrapRoutes } from "./routes/bootstrap";
import { registerTenantComponentRoutes } from "./routes/components";
import type { TenantRouteDeps } from "./routes/deps";
import { registerTenantPublishableKeyRoutes } from "./routes/publishable-key";
import { registerTenantResolveRoutes } from "./routes/resolve";

export function createTenantRoutes(
  service: TenantCatalogService,
  tenantSettings?: TenantSettingsService,
  clientBundle?: ClientBundleResolver,
  bundleStorage?: CatalogBundleStorage,
) {
  const routes = new Hono();
  const deps: TenantRouteDeps = { service, tenantSettings, clientBundle, bundleStorage };

  registerTenantResolveRoutes(routes, deps);
  registerTenantBootstrapRoutes(routes, deps);
  registerTenantComponentRoutes(routes, deps);
  registerTenantPublishableKeyRoutes(routes, deps);

  return routes;
}
