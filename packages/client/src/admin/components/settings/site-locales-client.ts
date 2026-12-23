import {
  platformTenantLocaleRouteTable,
  type SiteLocaleMigrationPreviewDto,
  type SiteLocaleMigrationRequest,
  type SiteLocaleSettingsDto,
  type SiteLocaleSettingsUpdate,
  siteLocaleMigrationPreviewSchema,
  siteLocaleMigrationRequestSchema,
  siteLocaleSettingsDtoSchema,
  siteLocaleSettingsUpdateSchema,
  tenantPath,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { apiFetchDataParsed } from "../../../lib/api";
import { buildPageUrl } from "../../../lib/pagination";

/**
 * The admin wire boundary for the locale registry and guided default-locale migration.
 *
 * The tenant and platform wires are the same operations against different routes; this module is the
 * only place that selects between them, and every answer/body is parsed through the contract.
 */
function routes(orgId?: string | null) {
  if (orgId) {
    return {
      read: tenantPath(platformTenantLocaleRouteTable.read, { orgId }),
      update: tenantPath(platformTenantLocaleRouteTable.update, { orgId }),
      preview: tenantPath(platformTenantLocaleRouteTable.previewDefaultLocale, { orgId }),
      migrate: tenantPath(platformTenantLocaleRouteTable.migrateDefaultLocale, { orgId }),
    };
  }
  return {
    read: tenantSettingsRouteTable.siteLocales.path,
    update: tenantSettingsRouteTable.updateSiteLocales.path,
    preview: tenantSettingsRouteTable.previewDefaultLocale.path,
    migrate: tenantSettingsRouteTable.migrateDefaultLocale.path,
  };
}

export async function loadSiteLocales(orgId?: string | null): Promise<SiteLocaleSettingsDto> {
  return apiFetchDataParsed(routes(orgId).read, siteLocaleSettingsDtoSchema);
}

export async function saveSiteLocales(
  input: SiteLocaleSettingsUpdate,
  orgId?: string | null,
): Promise<SiteLocaleSettingsDto> {
  return apiFetchDataParsed(
    routes(orgId).update,
    siteLocaleSettingsDtoSchema,
    jsonRequest("PUT", siteLocaleSettingsUpdateSchema.parse(input)),
  );
}

export async function previewDefaultLocale(
  defaultLocale: string,
  orgId?: string | null,
): Promise<SiteLocaleMigrationPreviewDto> {
  return apiFetchDataParsed(
    buildPageUrl(routes(orgId).preview, {}, { defaultLocale }),
    siteLocaleMigrationPreviewSchema,
  );
}

export async function migrateDefaultLocale(
  input: SiteLocaleMigrationRequest,
  orgId?: string | null,
): Promise<SiteLocaleSettingsDto> {
  return apiFetchDataParsed(
    routes(orgId).migrate,
    siteLocaleSettingsDtoSchema,
    jsonRequest("POST", siteLocaleMigrationRequestSchema.parse(input)),
  );
}

function jsonRequest(method: "POST" | "PUT", body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}
