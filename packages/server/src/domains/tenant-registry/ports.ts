import type {
  SiteLocaleMigrationPreviewDto,
  SiteLocaleMigrationRequest,
  SiteLocaleSettingsDto,
  SiteLocaleSettingsUpdate,
} from "@noname/contracts";
import type { TenantStatus } from "./schema";

export type TenantDirectoryEntry = {
  orgId: string;
  slug: string;
  status: TenantStatus;
  plan: string | null;
  region: string | null;
  excludedReason: string | null;
  provisioningState: "pending" | "in_progress" | "ready" | "failed";
  isPlatform: boolean;
  /** Recorded purge progress (SRV-ID-07); null until a purge starts. */
  purgeState: unknown;
  createdAt: Date;
  updatedAt: Date;
};

export type TenantListFilter = {
  status?: TenantStatus;
  excludePlatform?: boolean;
  limit?: number;
};

export type UpsertTenantInput = {
  orgId: string;
  slug: string;
  status?: TenantStatus;
  plan?: string | null;
  region?: string | null;
  excludedReason?: string | null;
  provisioningState?: "pending" | "in_progress" | "ready" | "failed";
  isPlatform?: boolean;
};

/** Why a tenant may not be selected by a wave. `null` means selectable. */
export type TenantSelectability =
  | { selectable: true }
  | {
      selectable: false;
      reason:
        | "unknown_tenant"
        | "tenant_suspended"
        | "tenant_offboarding"
        | "tenant_excluded"
        | "tenant_not_ready"
        | "tenant_deleted"
        | "platform_org";
    };

export interface TenantDirectoryStore {
  list(filter: TenantListFilter): Promise<TenantDirectoryEntry[]>;
  get(orgId: string): Promise<TenantDirectoryEntry | null>;
  /**
   * The tenant holding this public slug, if any.
   *
   * Its readers are the ones that must answer "is this hostname claimable?" — signup reserves a slug before the
   * tenant exists, and an operator-created tenant has no signup row, so the directory is the only authority for
   * the second kind. A `list()` scan would work at today's size and silently stop working at a larger one.
   */
  findBySlug(slug: string): Promise<TenantDirectoryEntry | null>;
  upsert(input: UpsertTenantInput): Promise<TenantDirectoryEntry>;
  /** Insert a row for every tenant_settings document that has no directory row yet. Returns rows created. */
  backfill(): Promise<number>;
}

export interface TenantDirectoryService extends TenantDirectoryStore {
  selectability(orgId: string): Promise<TenantSelectability>;
}

/**
 * The site's public identity, as the platform override route needs it.
 *
 * Structural on purpose: the service lives in `domains/tenant` (the tenant surface), and the platform
 * directory route only needs these two methods. Declaring the narrow shape here keeps the dependency
 * at the route seam instead of making the directory import the tenant domain.
 */
export type TenantSiteDomainPort = {
  read(orgId: string): Promise<{ orgId: string; slug: string | null }>;
  change(input: {
    orgId: string;
    actorOrgId: string;
    slug: string;
    actorId: string;
    actorType: "user";
    via: "platform";
  }): Promise<{ domain: { orgId: string; slug: string | null } }>;
};

/**
 * The tenant's locale configuration, reduced to the operations the platform operator's override
 * needs. The implementation is the documents domain's `SiteLocaleSettingsService`, so validation,
 * prefix conflicts and the migration digest are the same code the tenant admin uses.
 */
export type TenantLocaleSettingsPort = {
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
};
