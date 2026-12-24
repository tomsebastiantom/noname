import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import type { MissingLocalePolicy } from "@noname/documents";

/** The initial-set input: an explicit default for a tenant that has none yet. */
export type SiteLocaleInitializeInput = {
  /** Required explicit default (canonical + supported for a new choice). */
  defaultLocale: string;
  /**
   * The full enabled list when the caller is initializing through the locale settings endpoint;
   * omitted by provisioning/seed, which merge the default into whatever locales are already stored.
   */
  locales?: readonly string[];
  missingLocalePolicy?: MissingLocalePolicy;
  /**
   * The tenant's public slug, written in the same settings upsert **only when the stored slug is
   * absent** (provisioning site-init, or platform repair of an unconfigured tenant). A stored slug is
   * never overwritten here — renames belong to the site-domain service (audit + edge purge + directory).
   */
  slug?: string;
};

/** Result of an initial-set attempt: the resulting configuration and whether this call wrote it. */
export type SiteLocaleInitializeResult = {
  settings: SiteLocaleSettingsDto;
  /** False when an explicit default already existed and was returned untouched (idempotent retry). */
  initialized: boolean;
  /**
   * The tenant's stored public slug after the call. Provisioning treats a null slug as a failed site
   * initialization: a ready tenant whose settings have no slug is unresolvable by hostname.
   */
  slug: string | null;
};

/**
 * The tenant's locale registry and the guided default-locale migration.
 *
 * One service is used by the tenant admin (documents routes) and the platform operator's tenant
 * override (tenant-registry routes), so validation, URL-impact preview and the digest cannot drift.
 */
export interface SiteLocaleSettingsService {
  read(orgId: string): Promise<SiteLocaleSettingsDto>;
  /**
   * Write the explicit default **only when none is configured yet**.
   *
   * Idempotent for provisioning retries: an existing configured default is returned unchanged and
   * never overwritten (later changes go through the guided migration). A new default is canonical and
   * must be a supported site locale.
   */
  initialize(orgId: string, input: SiteLocaleInitializeInput): Promise<SiteLocaleInitializeResult>;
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
