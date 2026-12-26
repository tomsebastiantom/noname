import type { SiteLocaleSettingsService } from "../../kernel/documents/ports";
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
  offset?: number;
  afterSlug?: string; // keyset continuation over the unique slug order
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
 * The org's locale configuration, reduced to the operations the platform operator's override
 * needs. The implementation is the documents domain's `SiteLocaleSettingsService`, so validation,
 * prefix conflicts and the migration digest are the same code the org admin uses.
 */
export type OrgLocaleSettingsPort = SiteLocaleSettingsService;

/** Why a tenant's public site may not be served. */
export type PublicSiteReadinessReason =
  | "missing"
  | "inactive"
  | "excluded"
  | "not_ready"
  | "no_default";

export type PublicSiteReadinessDecision =
  | { ready: true }
  | { ready: false; reason: PublicSiteReadinessReason };

/**
 * The public-site readiness authority: may this org serve its public storefront?
 *
 * Ready means: a directory row exists, is `active`, not excluded, `provisioningState === "ready"`,
 * and an explicit canonical default locale is stored in its enabled locales. The platform org is
 * exempt (it is the operator console, not a customer site). Org resolution, login, admin, account,
 * API and bootstrap never consult this — only public serving does.
 */
export interface PublicSiteReadiness {
  status(orgId: string): Promise<PublicSiteReadinessDecision>;
}
