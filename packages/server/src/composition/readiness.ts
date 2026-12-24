import { listTenantSettingsSlugs } from "../domains/documents/adapters/content-scope";
import { createTenantDirectoryPostgresStore } from "../domains/tenant-registry/adapters/postgres";
import type { PublicSiteReadiness } from "../domains/tenant-registry/ports";
import { createPublicSiteReadiness } from "../domains/tenant-registry/public-readiness";
import type { Database } from "../drizzle";
import type { TenantSettingsService } from "../kernel/documents/ports";

/**
 * The public-site readiness authority, composed once for every public serving path.
 *
 * It needs the directory row and the tenant's stored settings; one instance is shared by the edge
 * schema, the public storefront content API, the worker slug resolution (`servable`) and the worker
 * HTML gate so every answer is the same rule. The directory store is a thin table adapter; building
 * it here (rather than reusing the later-built composition root store) keeps the edge mount — which
 * happens earlier in `bootstrap.ts` — from threading a getter through the whole file.
 */
export function createServerPublicSiteReadiness(options: {
  db: Database;
  tenantSettings: TenantSettingsService;
  platformOrgId?: string | null;
}): PublicSiteReadiness {
  return createPublicSiteReadiness({
    directory: createTenantDirectoryPostgresStore(options.db, {
      listTenantSlugs: () => listTenantSettingsSlugs(options.db),
    }),
    tenantSettings: options.tenantSettings,
    platformOrgId: options.platformOrgId ?? process.env.PLATFORM_ORG_ID?.trim() ?? null,
  });
}
