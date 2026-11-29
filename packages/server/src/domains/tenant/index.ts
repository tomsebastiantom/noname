import type { TenantSettingsService } from "../documents/ports";
import type { CatalogBuildStore } from "./adapters/build-store";
import type { CatalogBundleStorage } from "./adapters/r2";
import { createTenantRoutes } from "./api";
import type { ClientBundleResolver } from "./routes/deps";
import { createTenantCatalogService } from "./service";
import { startCatalogBuildWorker } from "./worker";

export interface TenantDomainDeps {
  /** Both are built by the composition root (`bootstrap.ts`). */
  storage: CatalogBundleStorage;
  buildStore: CatalogBuildStore;
  tenantSettings?: TenantSettingsService;
  clientBundle?: ClientBundleResolver;
}

export function createTenantDomain(deps: TenantDomainDeps) {
  const storage = deps.storage;
  // Only build status is stored now; the manifest is composed (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
  const buildStore = deps.buildStore;
  const service = createTenantCatalogService({
    buildStore,
    tenantSettings: deps.tenantSettings,
    clientBundle: deps.clientBundle,
  });
  const routes = createTenantRoutes(service, deps.tenantSettings, deps.clientBundle);
  const worker = startCatalogBuildWorker(storage, buildStore, deps.tenantSettings);

  return { service, routes, worker };
}
