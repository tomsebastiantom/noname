import {
  NOTIFICATION_EMAIL_CONTENT_TYPE,
  notificationEmailContentType,
  WELCOME_NOTIFICATION_TEMPLATE_KEY,
  welcomeNotificationTemplate,
} from "@noname/notification-defaults";
import {
  isNotificationTemplateKeyConflict,
  normalizeNotificationTemplateKey,
} from "../../../kernel/documents/notification-template-key";
import type {
  ContentDocumentService,
  ContentTypeDocumentService,
} from "../../../kernel/documents/ports";
import { noteSwallowed } from "../../../platform/swallowed";
import type { ProvisioningStore } from "./ports";

/**
 * Tenant notification-template defaults (D-034).
 *
 * A platform-provisioned tenant must not depend on `seed:demo` for its welcome email. The same shared
 * `@noname/notification-defaults` definitions are written by this step and by the demo seeder, so the two
 * onboarding paths cannot drift. The step is ensure-only: an existing welcome row (published or edited) is
 * never overwritten, which is what makes a retry/repair a no-op and preserves tenant-authored copy.
 */

export type NotificationTemplateDefaultsReport = {
  /** "present" when the content type already existed (even if tenant-edited); this step never rewrites it. */
  contentType: "created" | "present";
  /** Outcome for the `welcome` template row. */
  welcome: "created" | "published" | "present" | "conflict";
  /** Required templates that are not published after the step. Non-empty fails the provisioning step. */
  missing: string[];
  conflicts: string[];
};

export type NotificationTemplatesEnsurerPort = (
  orgId: string,
) => Promise<NotificationTemplateDefaultsReport>;

/** Namespace for the per-org notification-template advisory lock (separate from auth/evidence keyspaces). */
export const NOTIFICATION_TEMPLATES_LOCK_NAMESPACE =
  "noname:tenant-registry:notification-templates";

type ContentTypePort = Pick<ContentTypeDocumentService, "get" | "create">;
type ContentEntryPort = Pick<ContentDocumentService, "listEntriesPage" | "create" | "publish">;

/** The content ports the ensurer uses, scoped to the transaction that holds the org lock. */
export type NotificationTemplateContent = {
  contentTypes: ContentTypePort;
  content: ContentEntryPort;
};

/**
 * Runs one org's ensure inside the caller's serialization boundary (a Postgres transaction holding
 * `pg_advisory_xact_lock` in production; a serial fake in unit tests). The content services passed
 * to `work` MUST be bound to that same transaction connection: using a second pooled connection
 * while the lock transaction holds the only connection deadlocks at pool=1 (auth `createOrgLock`
 * precedent).
 */
export type NotificationTemplatesTransaction = <T>(
  orgId: string,
  work: (content: NotificationTemplateContent) => Promise<T>,
) => Promise<T>;

function isConflict(cause: unknown): boolean {
  return (cause as { code?: unknown } | null)?.code === "CONFLICT";
}

type LiveTemplateRow = {
  id: string;
  status: string;
  revision?: number;
  data: Record<string, unknown>;
};

function welcomeConflict(
  contentType: NotificationTemplateDefaultsReport["contentType"],
  message: string,
): NotificationTemplateDefaultsReport {
  return {
    contentType,
    welcome: "conflict",
    missing: [WELCOME_NOTIFICATION_TEMPLATE_KEY],
    conflicts: [message],
  };
}

/**
 * Every live row with the normalised `welcome` key, paged to the end. listEntriesPage filters
 * `environment = live` and follows the same cursor the admin list uses; findByType was both
 * unpaged (default cap 200) and included preview clones, which made a tenant that ever previewed
 * welcome look like a duplicate. Archived live rows are included on purpose: the ensurer reports
 * them as an explicit conflict rather than silently creating a second row.
 */
async function liveWelcomeRows(
  orgId: string,
  content: ContentEntryPort,
): Promise<LiveTemplateRow[]> {
  const rows: LiveTemplateRow[] = [];
  let cursor: string | null = null;
  for (;;) {
    const page = await content.listEntriesPage(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
      limit: 200,
      cursor,
    });
    rows.push(...page.items);
    if (!page.nextCursor) break;
    cursor = page.nextCursor;
  }
  return rows.filter(
    (row) =>
      normalizeNotificationTemplateKey(row.data.template_key) === WELCOME_NOTIFICATION_TEMPLATE_KEY,
  );
}

/**
 * Publish an existing (tenant-authored or race-winner) draft as-is. A template-key conflict on
 * the publish itself is reported as an explicit conflict, never allowed to escape as a raw 500:
 * the concurrent index is the invariant, and the ensurer's job is to describe the outcome.
 */
async function publishExistingWelcome(
  orgId: string,
  content: ContentEntryPort,
  contentType: NotificationTemplateDefaultsReport["contentType"],
  row: LiveTemplateRow,
): Promise<NotificationTemplateDefaultsReport> {
  try {
    await content.publish(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, row.id, {
      all: true,
      expectedRevision: row.revision ?? 1,
    });
    return { contentType, welcome: "published", missing: [], conflicts: [] };
  } catch (cause) {
    if (isNotificationTemplateKeyConflict(cause)) {
      return welcomeConflict(
        contentType,
        `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: another live template claimed the key while publishing`,
      );
    }
    throw cause;
  }
}

/**
 * Adapt the documents content services into the provisioning port.
 *
 * Publish selects `all` (the tenant's enabled locales), so it runs after `site_locale` and works for any
 * explicit site default, not only en-US.
 */
export function createNotificationTemplatesEnsurer(
  runInOrg: NotificationTemplatesTransaction,
): NotificationTemplatesEnsurerPort {
  return (orgId) =>
    runInOrg(orgId, async ({ contentTypes, content }) => {
      let contentType: NotificationTemplateDefaultsReport["contentType"] = "present";
      if (!(await contentTypes.get(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE))) {
        try {
          await contentTypes.create(
            orgId,
            NOTIFICATION_EMAIL_CONTENT_TYPE,
            notificationEmailContentType,
          );
          contentType = "created";
        } catch (cause) {
          // Two concurrent provisioning/repair runs may race to create the same platform type. The
          // winner's type is the one both need; a non-conflict failure still fails the step.
          if (!isConflict(cause)) throw cause;
        }
      }

      const welcomeRows = await liveWelcomeRows(orgId, content);
      // Archived rows are outside the unique index (the migration archives duplicate losers), so
      // they must not make a tenant with one active welcome look duplicated. A lone archived row
      // still reports the historical "template is archived" conflict.
      const activeWelcomeRows = welcomeRows.filter((row) => row.status !== "archived");

      if (activeWelcomeRows.length > 1) {
        return welcomeConflict(
          contentType,
          `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: ${activeWelcomeRows.length} template rows claim the same key`,
        );
      }

      const existing = activeWelcomeRows[0];
      if (!existing && welcomeRows.length > 0) {
        return welcomeConflict(
          contentType,
          `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: template is archived`,
        );
      }
      if (!existing) {
        try {
          const created = await content.create(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, {
            ...welcomeNotificationTemplate,
          });
          await content.publish(orgId, NOTIFICATION_EMAIL_CONTENT_TYPE, created.id, {
            all: true,
            expectedRevision: created.revision ?? 1,
          });
          return { contentType, welcome: "created", missing: [], conflicts: [] };
        } catch (cause) {
          if (!isNotificationTemplateKeyConflict(cause)) throw cause;
          // The unique index rejected our insert: another writer (a tenant editor or a creator
          // outside the advisory lock) committed this template key between our list and create.
          // The failed content write ran in a savepoint, so this lock-holding transaction is still
          // usable: re-list once and describe the winner instead of duplicating the row or failing.
          const afterRace = await liveWelcomeRows(orgId, content);
          const activeAfterRace = afterRace.filter((row) => row.status !== "archived");
          if (activeAfterRace.length > 1) {
            return welcomeConflict(
              contentType,
              `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: ${activeAfterRace.length} template rows claim the same key after a concurrent write`,
            );
          }
          const winner = activeAfterRace[0];
          if (!winner) {
            if (afterRace.length > 0) {
              return welcomeConflict(
                contentType,
                `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: template is archived`,
              );
            }
            return welcomeConflict(
              contentType,
              `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: template key conflicted but no active live row was found on re-list`,
            );
          }
          if (winner.status === "published") {
            return { contentType, welcome: "present", missing: [], conflicts: [] };
          }
          if (winner.status === "draft") {
            return publishExistingWelcome(orgId, content, contentType, winner);
          }
          return welcomeConflict(
            contentType,
            `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: template is ${winner.status}`,
          );
        }
      }

      if (existing.status === "published") {
        // Never rewrite or republish: tenant edits may be unpublished drafts on this same row.
        return { contentType, welcome: "present", missing: [], conflicts: [] };
      }

      if (existing.status === "draft") {
        // Publish the tenant's existing draft copy as-is; no seed data replaces it.
        return publishExistingWelcome(orgId, content, contentType, existing);
      }

      return welcomeConflict(
        contentType,
        `${WELCOME_NOTIFICATION_TEMPLATE_KEY}: template is ${existing.status}`,
      );
    });
}

export type NotificationTemplateRepairTenant = {
  orgId: string;
  slug: string;
  /** Directory lifecycle; absent on legacy/test callers and treated as eligible. */
  status?: string;
  isPlatform?: boolean;
};

/** Only active tenant rows are repaired; platform, suspended, offboarding and deleted rows are skipped. */
export function isNotificationTemplateRepairCandidate(
  tenant: NotificationTemplateRepairTenant,
): boolean {
  return (tenant.status === undefined || tenant.status === "active") && tenant.isPlatform !== true;
}

export function repairTenantCandidates<T extends NotificationTemplateRepairTenant>(
  tenants: readonly T[],
): T[] {
  return tenants.filter(isNotificationTemplateRepairCandidate);
}

export type NotificationTemplateRepairResult = {
  orgId: string;
  slug: string;
  ok: boolean;
  report?: NotificationTemplateDefaultsReport;
  error?: string;
  /** False when the tenant has no provisioning record to merge the step into. */
  stepRecorded: boolean;
};

export type NotificationTemplateRepairSummary = {
  /** Directory rows in scope for repair (active, non-platform). */
  examined: number;
  /** Rows filtered out before any ensure (deleted/suspended/offboarding/platform). */
  skipped: number;
  ensured: number;
  failed: number;
  noRecord: number;
  results: NotificationTemplateRepairResult[];
};

export type NotificationTemplateRepairDeps = {
  tenants: readonly NotificationTemplateRepairTenant[];
  ensure: NotificationTemplatesEnsurerPort;
  store: Pick<ProvisioningStore, "get" | "mergeStep">;
  now?: () => string;
};

/**
 * The per-tenant unit shared by the synchronous route and the durable batched worker: ensure one
 * tenant, record the `notification_templates` step on its provisioning record when one exists, and
 * return its result. All failures are captured in the result so one tenant never stops a batch.
 */
export type NotificationTemplateTenantRepairOutcome = {
  result: NotificationTemplateRepairResult;
  /** True when the store confirmed the tenant has no provisioning record (not when the read threw). */
  noRecord: boolean;
};

export async function repairNotificationTemplateTenant(
  tenant: NotificationTemplateRepairTenant,
  deps: Pick<NotificationTemplateRepairDeps, "ensure" | "store" | "now">,
): Promise<NotificationTemplateTenantRepairOutcome> {
  const at = (deps.now ?? (() => new Date().toISOString()))();
  let recordPresent = false;
  let noRecord = false;
  try {
    const record = await deps.store.get(tenant.orgId);
    recordPresent = record !== null;
    noRecord = !recordPresent;

    const report = await deps.ensure(tenant.orgId);
    const problem = repairProblem(report);
    if (recordPresent) {
      await deps.store.mergeStep(tenant.orgId, "notification_templates", {
        status: problem ? "failed" : "done",
        at,
        ...(problem ? { error: problem } : {}),
        detail: report,
      });
    }
    return {
      result: {
        orgId: tenant.orgId,
        slug: tenant.slug,
        ok: problem === undefined,
        report,
        ...(problem ? { error: problem } : {}),
        stepRecorded: recordPresent,
      },
      noRecord,
    };
  } catch (cause) {
    const error = errorMessage(cause);
    let stepRecorded = false;
    if (recordPresent) {
      try {
        await deps.store.mergeStep(tenant.orgId, "notification_templates", {
          status: "failed",
          at,
          error,
        });
        stepRecorded = true;
      } catch (recordCause) {
        noteSwallowed("provisioning.notification-templates-record", recordCause);
        // The repair result already carries the failure; a record-write failure cannot erase it.
      }
    }
    return {
      result: {
        orgId: tenant.orgId,
        slug: tenant.slug,
        ok: false,
        error,
        stepRecorded,
      },
      noRecord,
    };
  }
}

function repairProblem(report: NotificationTemplateDefaultsReport): string | undefined {
  if (report.missing.length === 0 && report.conflicts.length === 0) return undefined;
  return `notification templates incomplete: missing=[${report.missing.join(", ")}] conflicts=[${report.conflicts.join(", ")}]`;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Repair existing tenants without templates (D-034): ensure each tenant's content type + welcome template,
 * and record the step on its provisioning record when one exists. Re-running is a no-op because the ensurer
 * only creates missing rows and publishes an existing draft; a published (possibly tenant-edited) row is
 * left untouched.
 */
export async function repairNotificationTemplates(
  deps: NotificationTemplateRepairDeps,
): Promise<NotificationTemplateRepairSummary> {
  const results: NotificationTemplateRepairResult[] = [];
  const candidates = repairTenantCandidates(deps.tenants);
  const skipped = deps.tenants.length - candidates.length;
  let ensured = 0;
  let failed = 0;
  let noRecord = 0;

  for (const tenant of candidates) {
    const outcome = await repairNotificationTemplateTenant(tenant, deps);
    results.push(outcome.result);
    if (outcome.noRecord) noRecord += 1;
    if (outcome.result.ok) ensured += 1;
    else failed += 1;
  }

  return { examined: candidates.length, skipped, ensured, failed, noRecord, results };
}
