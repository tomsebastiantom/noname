import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";

/**
 * The tenant's locale registry and the guided default-locale migration.
 *
 * One service is used by the tenant admin (documents routes) and the platform operator's tenant
 * override (tenant-registry routes), so validation, URL-impact preview and the digest cannot drift.
 */
export interface SiteLocaleSettingsService {
  read(orgId: string): Promise<SiteLocaleSettingsDto>;
  update(orgId: string, input: SiteLocaleSettingsUpdate): Promise<SiteLocaleSettingsDto>;
  previewDefaultLocale(
    orgId: string,
    targetDefaultLocale: string,
  ): Promise<SiteLocaleMigrationPreviewDto>;
  migrateDefaultLocale(
    orgId: string,
    input: SiteLocaleMigrationRequest,
  ): Promise<SiteLocaleSettingsDto>;
}
