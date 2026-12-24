import type { TenantSettingsService } from "../../../../kernel/documents/ports";
import type { PublicSiteReadiness } from "../../../tenant-registry/ports";
import type { CatalogBundleStorage } from "../../adapters/r2";
import type { ClientBundleResolver, TenantCatalogService } from "../../ports";
import type { SiteDomainService } from "../../site-domain";

export type { ClientBundleResolver };

export interface TenantRouteDeps {
  service: TenantCatalogService;
  /** The pack store, so a build status can hand out a signed URL instead of a stored public one. */
  bundleStorage?: CatalogBundleStorage;
  tenantSettings?: TenantSettingsService;
  clientBundle?: ClientBundleResolver;
  /** The site's public identity: read/change, with validation, uniqueness and the edge cache purge. */
  siteDomain?: SiteDomainService;
  /**
   * Public-site readiness for the slug resolution payload's `servable` flag. Org resolution itself
   * never depends on it; absent means "cannot assert ready" (fail closed for `servable`).
   */
  readiness?: PublicSiteReadiness;
}
