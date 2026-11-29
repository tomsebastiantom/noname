import type { TenantSettingsService } from "../documents/ports";
import { createCatalogBuildStore } from "./adapters/build-store";
import { createCatalogBundleStorage, r2ConfigFromEnv } from "./adapters/r2";
import { createTenantRoutes } from "./api";
import type { ClientBundleResolver } from "./routes/deps";
import { createTenantCatalogService } from "./service";
import { startCatalogBuildWorker } from "./worker";

export interface TenantDomainDeps {
  tenantSettings?: TenantSettingsService;
  clientBundle?: ClientBundleResolver;
}

export function createTenantDomain(deps: TenantDomainDeps = {}) {
  const storage = createCatalogBundleStorage(r2ConfigFromEnv() ?? undefined);
  // Only build status is stored now; the manifest is composed (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
  const buildStore = createCatalogBuildStore();
  const service = createTenantCatalogService({
    buildStore,
    tenantSettings: deps.tenantSettings,
    clientBundle: deps.clientBundle,
  });
  const routes = createTenantRoutes(service, deps.tenantSettings, deps.clientBundle);
  const worker = startCatalogBuildWorker(storage, buildStore, deps.tenantSettings);

  return { service, routes, worker };
}
