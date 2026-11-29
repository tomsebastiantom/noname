import type { TenantSettingsService } from "../../../documents/ports";
import type { ClientBundleResolver, TenantCatalogService } from "../../ports";

export type { ClientBundleResolver };

export interface TenantRouteDeps {
  service: TenantCatalogService;
  tenantSettings?: TenantSettingsService;
  clientBundle?: ClientBundleResolver;
}
