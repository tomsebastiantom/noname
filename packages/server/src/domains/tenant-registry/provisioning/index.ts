import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import { createPlatformOperatorRoutes, createTenantProvisioningRoutes } from "./http/api";
import type { ProvisioningInviteMailer, ProvisioningService, ProvisioningStore } from "./ports";
import type { DirectoryPort, LayoutDefaultsResult, SiteLocaleInitializerPort } from "./service";
import { createTenantProvisioningService } from "./service";

export type { ProvisioningRecord, ProvisioningStore } from "./ports";
export { PROVISIONING_STATES, type ProvisioningState } from "./schema";
export type {
  LayoutDefaultsResult,
  SiteLocaleInitialization,
  SiteLocaleInitializationInput,
  SiteLocaleInitializerPort,
} from "./service";
export { createSiteLocaleInitializer } from "./site-locale";

export function createTenantProvisioningDomain(deps: {
  /** Built by the composition root (`bootstrap.ts`). */
  store: ProvisioningStore;
  directory: DirectoryPort;
  provisioner?: import("./service").ProvisionerPort;
  /** Materializes tenant-owned catalogue keys for a new org; omit only in tests. */
  ensureLayouts?: (orgId: string) => Promise<LayoutDefaultsResult>;
  /** Writes/verifies the explicit site default in the `site_locale` step. */
  initializeSiteLocale?: SiteLocaleInitializerPort;
  /** Sends the optional first-admin invite email when a platform create names an invitee. */
  inviteMailer?: ProvisioningInviteMailer;
  /**
   * Resolves the tenant's current public slug at invite time (settings slug), so a rename after
   * creation does not leave invite links pointing at the old host. Falls back to the record's slug.
   */
  resolveCurrentSlug?: (orgId: string) => Promise<string | null>;
  audit?: (input: {
    action: string;
    actorId: string;
    /** The tenant the action concerns; defaults to the historical `backfill` subject. */
    subjectId?: string;
    metadata?: Record<string, unknown>;
  }) => Promise<void>;
  /** Queue handoff for a provisioning run; omit only in tests. */
  enqueue?: (orgId: string) => Promise<void>;
  recordCredential?: (input: {
    orgId: string;
    accountId: string;
    accountName: string;
    roleKey: string;
    action?: "created" | "revoked";
  }) => Promise<void>;
}) {
  const store = deps.store;
  const service: ProvisioningService = createTenantProvisioningService(
    store,
    deps.directory,
    deps.provisioner,
    deps.enqueue,
    deps.recordCredential,
    deps.ensureLayouts,
    deps.initializeSiteLocale,
  );
  return {
    store,
    service,
    routes: createTenantProvisioningRoutes(
      service,
      deps.audit,
      deps.inviteMailer,
      deps.resolveCurrentSlug,
    ),
    operatorRoutes: createPlatformOperatorRoutes({
      invite: async ({ email }) => {
        const orgId = process.env.PLATFORM_ORG_ID?.trim();
        if (!orgId)
          throw new ServiceUnavailableError(
            "PLATFORM_ORG_ID is required to create a platform operator",
          );
        if (!deps.provisioner) throw new ServiceUnavailableError("no provisioner configured");
        return deps.provisioner.ensurePlatformOperator({ orgId, email });
      },
    }),
  };
}
