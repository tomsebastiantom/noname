import { sql } from "drizzle-orm";
import type { createPlatformAccessDomain } from "../domains/auth/platform-access";
import { CREDENTIAL_ACTIONS } from "../domains/auth/platform-access/actions";
import type { SetPasswordLinks } from "../domains/auth/set-password-link";
import type { createDocumentsDomain } from "../domains/documents";
import { createPostgresDocumentStorage } from "../domains/documents/adapters/postgres";
import { createDocumentsService } from "../domains/documents/service";
import { ensureLayoutDefaults } from "../domains/documents/services/layout-defaults";
import type { EvidenceService } from "../domains/evidence/ports";
import type { TenantDirectoryStore } from "../domains/tenant-registry/ports";
import {
  createSiteLocaleInitializer,
  createTenantProvisioningDomain,
} from "../domains/tenant-registry/provisioning";
import { createTenantProvisioningStore } from "../domains/tenant-registry/provisioning/adapters/postgres";
import { createZitadelProvisioner } from "../domains/tenant-registry/provisioning/adapters/zitadel";
import {
  type NotificationTemplateRepairProcessDeps,
  notificationTemplateRepairRunStatus,
  runNotificationTemplateRepairJob,
  startNotificationTemplateRepairRun,
} from "../domains/tenant-registry/provisioning/notification-template-repair";
import {
  createNotificationTemplatesEnsurer,
  NOTIFICATION_TEMPLATES_LOCK_NAMESPACE,
  type NotificationTemplatesEnsurerPort,
} from "../domains/tenant-registry/provisioning/notification-templates";
import type { ProvisioningInviteMailer } from "../domains/tenant-registry/provisioning/ports";
import {
  enqueueNotificationTemplateRepair,
  startNotificationTemplateRepairWorker,
} from "../domains/tenant-registry/provisioning/repair-queue";
import type { Database } from "../drizzle";
import type { SiteLocaleSettingsService } from "../kernel/documents/ports";
import { NotFoundError } from "../kernel/errors/domain-error";
import type { ErrorObservationSink } from "../kernel/errors/error-observation";
import type { CursorCodec } from "../kernel/http/pagination";
import { createNotificationTemplateRepairRunStoreForDb } from "./tenant-provisioning-repair";

type ProvisioningDeps = Parameters<typeof createTenantProvisioningDomain>[0];

/**
 * Builds the notification-template ensurer over a transaction that holds the per-org advisory
 * lock. The content services are instantiated on the same transaction connection, so pool=1 does
 * not deadlock (auth `createOrgLock` precedent).
 */
export function createNotificationTemplatesEnsurerForDb(
  db: Database,
  options: { cursorCodec?: CursorCodec } = {},
): NotificationTemplatesEnsurerPort {
  return createNotificationTemplatesEnsurer((orgId, work) =>
    db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${NOTIFICATION_TEMPLATES_LOCK_NAMESPACE}), hashtext(${orgId}))`,
      );
      const storage = createPostgresDocumentStorage(tx as unknown as Database);
      const locked = createDocumentsService(storage, undefined, {
        ...(options.cursorCodec ? { cursorCodec: options.cursorCodec } : {}),
      });
      return work({ contentTypes: locked.contentTypes, content: locked.content });
    }),
  );
}

/**
 * The document-backed defaults a provisioned tenant needs: its own `home` layout and the shared
 * notification content type + published welcome template. Composed here so the bootstrap root only
 * passes one spread (and does not grow; SRV-C-01).
 */
export function createProvisioningDefaults(
  docs: ReturnType<typeof createDocumentsDomain>,
  db: Database,
) {
  return {
    ensureLayouts: (orgId: string) => ensureLayoutDefaults(docs.service.layout, orgId, "tenant"),
    ensureNotificationTemplates: createNotificationTemplatesEnsurerForDb(db),
  };
}

/**
 * Composes the tenant provisioning domain: the queue owns the run, so a request only records intent and returns 202.
 *
 * The directory adapter reads the **shared** store rather than the domain's service — same methods, one adapter for the table. Credential recording goes through
 * the platform-access domain, which owns the credential rows. Extracted from `bootstrap.ts` (SRV-C-01).
 *
 * The explicit site default is written through the same `SiteLocaleSettingsService.initialize` the seed and
 * platform repair use, together with the tenant's public slug in the same settings upsert: the run never reaches
 * `ready` without either, and a retry never overwrites a configured default or an existing slug. The optional
 * first-admin invite requests its ZITADEL `returnCode` link through the shared auth issuer and sends the branded
 * Noname set-password email from the platform org (RFC D5–D7); both are best-effort after the account and roles
 * exist and report `emailQueued` as transport enqueue acceptance only.
 */
export function createTenantProvisioning(options: {
  db: Database;
  enqueue: ProvisioningDeps["enqueue"];
  evidence: EvidenceService;
  platformCredentials: ReturnType<typeof createPlatformAccessDomain>;
  /** Ensures a new org receives the tenant-owned catalogue keys (`home`) so it can render a page. */
  ensureLayouts: NonNullable<ProvisioningDeps["ensureLayouts"]>;
  directoryStore: TenantDirectoryStore;
  /** The locale settings service; the run initializes/verifies the explicit site default through it. */
  siteLocales: SiteLocaleSettingsService;
  /** Ensures the shared notification content type + published welcome template (D-034). */
  ensureNotificationTemplates: NonNullable<ProvisioningDeps["ensureNotificationTemplates"]>;
  /** The shared auth `returnCode` issuer + branded Noname mail, built once by the composition root. */
  setPasswordLinks: SetPasswordLinks;
  /** Current site slug at invite time (settings), so a renamed tenant's invite mail uses the live host. */
  currentSlug?: (orgId: string) => Promise<string | null>;
  workerErrorSink?: ErrorObservationSink | null;
}): ReturnType<typeof createTenantProvisioningDomain> & {
  startNotificationTemplateRepairWorker: () => ReturnType<
    typeof startNotificationTemplateRepairWorker
  >;
} {
  const inviteMailer: ProvisioningInviteMailer = {
    // The branded set-password email from the platform org; the shared link issuer minted the URL.
    sendFirstAdminSetPassword: (input) =>
      options.setPasswordLinks.mail.send({ flow: "first_admin_invite", ...input }),
  };

  const provisioningStore = createTenantProvisioningStore(options.db);
  const repairRunStore = createNotificationTemplateRepairRunStoreForDb(options.db);
  const audit = async (input: {
    action: string;
    actorId: string;
    subjectId?: string;
    metadata?: Record<string, unknown>;
  }) => {
    const platformOrgId = process.env.PLATFORM_ORG_ID?.trim();
    if (!platformOrgId) return;
    await options.evidence.audit({
      orgId: platformOrgId,
      action: input.action,
      actorType: "service",
      actorId: input.actorId,
      subjectType: "platform.tenant_directory",
      subjectId: input.subjectId ?? "backfill",
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
  };
  const directory = {
    list: async (filter?: { limit?: number; offset?: number; afterSlug?: string }) =>
      (await options.directoryStore.list({ excludePlatform: false, ...filter })).map((entry) => ({
        orgId: entry.orgId,
        slug: entry.slug,
        status: entry.status,
        isPlatform: entry.isPlatform,
      })),
    setStatus: async (orgId: string, status: "offboarding") => {
      const entry = await options.directoryStore.get(orgId);
      if (!entry) throw new NotFoundError("Tenant directory", orgId);
      await options.directoryStore.upsert({ orgId, slug: entry.slug, status });
    },
    upsert: async (input: {
      orgId: string;
      slug: string;
      provisioningState: "in_progress" | "ready";
    }) => {
      await options.directoryStore.upsert({
        orgId: input.orgId,
        slug: input.slug,
        provisioningState: input.provisioningState,
      });
    },
  };
  const repairDeps: NotificationTemplateRepairProcessDeps = {
    store: repairRunStore,
    directory,
    ensure: options.ensureNotificationTemplates,
    provisioningStore,
    audit,
  };

  const domain = createTenantProvisioningDomain({
    store: provisioningStore,
    // The queue owns the run; the request only records intent and returns 202.
    enqueue: options.enqueue,
    provisioner: createZitadelProvisioner(),
    // A new org must receive the tenant-owned catalogue keys (`home`) to render a page. Product keys resolve from the shared core.
    ensureLayouts: (orgId) => options.ensureLayouts(orgId),
    ensureNotificationTemplates: options.ensureNotificationTemplates,
    initializeSiteLocale: createSiteLocaleInitializer(options.siteLocales),
    setPasswordLink: options.setPasswordLinks.issuer,
    inviteMailer,
    ...(options.currentSlug ? { resolveCurrentSlug: options.currentSlug } : {}),
    audit,
    startNotificationTemplateRepair: (input) =>
      startNotificationTemplateRepairRun(
        {
          store: repairRunStore,
          enqueue: enqueueNotificationTemplateRepair,
          now: () => new Date(),
        },
        input,
      ),
    getNotificationTemplateRepairRun: async (runId) => {
      const run = await repairRunStore.get(runId);
      return run ? notificationTemplateRepairRunStatus(run) : null;
    },
    recordCredential: async (input) => {
      // Offboarding records a revocation; everything else records the creation and the grant that follows it.
      const actions =
        input.action === "revoked"
          ? [CREDENTIAL_ACTIONS.REVOKED]
          : [CREDENTIAL_ACTIONS.CREATED, CREDENTIAL_ACTIONS.GRANTED];
      for (const action of actions) {
        await options.platformCredentials.record({
          action,
          orgId: input.orgId,
          accountId: input.accountId,
          accountName: input.accountName,
          role: input.roleKey,
          actorType: "service",
          actorId: input.accountId,
        });
      }
    },
    directory,
  });

  return {
    ...domain,
    startNotificationTemplateRepairWorker: () =>
      startNotificationTemplateRepairWorker({
        processRun: (context) =>
          runNotificationTemplateRepairJob(repairDeps, {
            runId: context.runId,
            isFinalAttempt: context.isFinalAttempt,
            onProgress: context.updateProgress,
          }),
        markFailed: async ({ runId, error }) => {
          await repairRunStore.fail({ runId, error, at: new Date() });
        },
        errorSink: options.workerErrorSink ?? null,
      }),
  };
}
