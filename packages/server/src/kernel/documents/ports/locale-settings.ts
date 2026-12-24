import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import type { MissingLocalePolicy } from "@noname/documents";
import type { TenantSettingsView } from "./tenant-service";

/** Who is claiming a slug or updating locales; carried into the slug-change audit row. */
export type SiteLocaleActor = {
  actorId: string;
  actorType: "user" | "service";
  via: "tenant" | "platform";
};

/** The locale fields written in the same settings upsert as a slug claim/repair. */
export type SiteSlugClaimPatch = {
  locales?: string[];
  defaultLocale?: string;
  missingLocalePolicy?: MissingLocalePolicy;
};

export type SiteSlugClaimInput = {
  orgId: string;
  slug: string;
  actor: SiteLocaleActor;
  patch?: SiteSlugClaimPatch;
};

/**
 * Claims or repairs the tenant's public slug through the site-domain chain: directory match, write,
 * `tenant.slug.changed` audit, edge `slug:<new>` purge and directory sync.
 *
 * The implementation refuses a slug that differs from the tenant's existing directory slug (and an
 * absent directory row) — a locale initial-set/repair fills an absent settings slug with the value
 * the directory already holds, never a rename. Renames stay with `SiteDomainService.change`.
 */
export type SiteSlugClaimer = (input: SiteSlugClaimInput) => Promise<{
  settings: TenantSettingsView;
}>;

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
   * The tenant's public slug, claimed through the site-domain chain when the stored settings slug is
   * **absent** (provisioning site-init, or repair of a slugless tenant). Accepted whenever the stored
   * slug is absent — independent of whether a default is configured — and independent of any rename:
   * an existing settings slug is never overwritten here, and the claimed value must equal the
   * tenant's existing directory slug (a mismatch or absent directory row is refused: use the
   * site-domain endpoint). The same settings upsert writes the locale fields when supplied.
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
   *
   * When `input.slug` is supplied: an absent settings slug is claimed through the site-domain chain
   * (in the same upsert as the default); a stored slug equal to it is re-converged (purge + directory
   * sync); a stored slug that differs is preserved (never a rename through initialization).
   */
  initialize(
    orgId: string,
    input: SiteLocaleInitializeInput,
    actor?: SiteLocaleActor,
  ): Promise<SiteLocaleInitializeResult>;
  /**
   * Update locales/policy and/or initial-set. When `input.slug` is supplied it is claimed/repaired
   * through the site-domain chain in the same upsert: a different slug than the stored one is
   * refused (400 `slug`), an existing equal slug re-converges, an absent slug requires the directory
   * row to hold the requested value.
   */
  update(
    orgId: string,
    input: SiteLocaleSettingsUpdate,
    actor?: SiteLocaleActor,
  ): Promise<SiteLocaleSettingsDto>;
  previewDefaultLocale(
    orgId: string,
    targetDefaultLocale: string,
  ): Promise<SiteLocaleMigrationPreviewDto>;
  migrateDefaultLocale(
    orgId: string,
    input: SiteLocaleMigrationRequest,
  ): Promise<SiteLocaleSettingsDto>;
}
