import { ServiceUnavailableError } from "../../../kernel/errors/domain-error";
import type { SetPasswordLinkIssuer } from "../../auth/set-password-link";
import { createPlatformOperatorRoutes, createTenantProvisioningRoutes } from "./http/api";
import type { NotificationTemplateRepairRunStatus } from "./notification-template-repair";
import {
  type NotificationTemplateRepairSummary,
  type NotificationTemplatesEnsurerPort,
  repairNotificationTemplates,
} from "./notification-templates";
import type { ProvisioningInviteMailer, ProvisioningService, ProvisioningStore } from "./ports";
import {
  createTenantProvisioningService,
  type DirectoryPort,
  type LayoutDefaultsResult,
  listAllTenants,
  type SiteLocaleInitializerPort,
} from "./service";

export type {
  NotificationTemplateRepairRunStatus,
  NotificationTemplateRepairRunStore,
} from "./notification-template-repair";
export type {
  NotificationTemplateDefaultsReport,
  NotificationTemplateRepairResult,
  NotificationTemplateRepairSummary,
  NotificationTemplatesEnsurerPort,
} from "./notification-templates";
export type { ProvisioningRecord, ProvisioningStore } from "./ports";
export { invitedUserId } from "./ports";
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
  /** Ensures the shared notification content type + welcome template; required in production. */
  ensureNotificationTemplates?: NotificationTemplatesEnsurerPort;
  /** Sends the optional first-admin invite email when a platform create names an invitee. */
  inviteMailer?: ProvisioningInviteMailer;
  /**
   * Auth-owned `returnCode` link issuer (RFC D5/D6): the invite path requests the code and builds the
   * `/login?…&redirect=%2Fadmin` URL only after `provisioning.invite` (grant → human → ORG_OWNER → roles)
   * succeeds. Required: an invitee must never be created with no way to obtain a password.
   */
  setPasswordLink: SetPasswordLinkIssuer;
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
  /** Durable notification-template repair run start (composition wires the store + queue). */
  startNotificationTemplateRepair?: (input: {
    actorId: string;
  }) => Promise<{ runId: string; created: boolean }>;
  /** Durable notification-template repair progress read. */
  getNotificationTemplateRepairRun?: (
    runId: string,
  ) => Promise<NotificationTemplateRepairRunStatus | null>;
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
    deps.ensureNotificationTemplates,
  );
  return {
    store,
    service,
    routes: createTenantProvisioningRoutes({
      provisioning: service,
      setPasswordLink: deps.setPasswordLink,
      ...(deps.audit ? { audit: deps.audit } : {}),
      ...(deps.inviteMailer ? { inviteMailer: deps.inviteMailer } : {}),
      ...(deps.resolveCurrentSlug ? { resolveCurrentSlug: deps.resolveCurrentSlug } : {}),
      ...(deps.startNotificationTemplateRepair
        ? { startNotificationTemplateRepair: deps.startNotificationTemplateRepair }
        : {}),
      ...(deps.getNotificationTemplateRepairRun
        ? { getNotificationTemplateRepairRun: deps.getNotificationTemplateRepairRun }
        : {}),
      repairNotificationTemplates: async (): Promise<NotificationTemplateRepairSummary> => {
        if (!deps.ensureNotificationTemplates) {
          throw new ServiceUnavailableError(
            "no notification-template ensurer configured; cannot repair existing tenants",
          );
        }
        const tenants = await listAllTenants(deps.directory);
        return repairNotificationTemplates({
          tenants,
          ensure: deps.ensureNotificationTemplates,
          store,
        });
      },
    }),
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
