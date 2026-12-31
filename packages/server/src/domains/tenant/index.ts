import type { TenantSettingsService } from "../../kernel/documents/ports";
import type { ErrorObservationSink } from "../../kernel/errors/error-observation";
import type { PublicSiteReadiness } from "../tenant-registry/ports";
import type { CatalogBuildStore } from "./adapters/build-store";
import type { CatalogBundleStorage } from "./adapters/r2";
import type { ExtensionInstallService } from "./extension-install-service";
import { createTenantRoutes } from "./http/api";
import type { ClientBundleResolver } from "./ports";
import { createTenantCatalogService } from "./service";
import type { SiteDomainService } from "./site-domain";
import { startCatalogBuildWorker } from "./worker";

export interface TenantDomainDeps {
  /** Both are built by the composition root (`bootstrap.ts`). */
  storage: CatalogBundleStorage;
  buildStore: CatalogBuildStore;
  tenantSettings?: TenantSettingsService;
  clientBundle?: ClientBundleResolver;
  extensionInstalls: ExtensionInstallService;
  /**
   * The site's public identity. Built by the composition root because it needs the audit stream and
   * the edge cache port; absent means the domain routes answer 503 rather than renaming without a purge.
   */
  siteDomain?: SiteDomainService;
  /** Signs a built catalog pack; absent means unsigned entries (EXT-02). */
  signPack?: (pack: {
    name: string;
    hash: string;
    version: number | string;
  }) => Promise<{ keyId: string; value: string }>;
  /** Public-site readiness for `/resolve/:slug`'s `servable` flag. */
  readiness?: PublicSiteReadiness;
  workerErrorSink?: ErrorObservationSink | null;
}

export function createTenantDomain(deps: TenantDomainDeps) {
  const storage = deps.storage;
  // Only build status is stored now; the manifest is composed (docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md).
  const buildStore = deps.buildStore;
  const service = createTenantCatalogService({
    buildStore,
    extensionInstalls: deps.extensionInstalls,
    tenantSettings: deps.tenantSettings,
    clientBundle: deps.clientBundle,
  });
  const routes = createTenantRoutes(
    service,
    deps.tenantSettings,
    deps.clientBundle,
    storage,
    deps.siteDomain,
    deps.readiness,
  );
  const worker = startCatalogBuildWorker(
    storage,
    buildStore,
    deps.tenantSettings,
    deps.signPack,
    deps.workerErrorSink ?? null,
  );

  return { service, routes, worker };
}
