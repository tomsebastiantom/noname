import {
  notificationTemplateRepairRunStartSchema,
  notificationTemplateRepairRunStatusSchema,
  type PlatformInviteResult,
  type ProvisioningRecordDto,
  platformHistorySchema,
  platformInviteResultSchema,
  platformPath,
  platformRouteTable,
  platformTenantCreateResultSchema,
  provisioningRecordSchema,
  rolloutResultSchema,
  tenantBackfillResultSchema,
  tenantListDtoSchema,
  tenantVerdictSchema,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import { actionError } from "./action-error";
import { runNotificationTemplateRepair } from "./notification-template-repair";
import type { CatalogActionHandler } from "./types";

/**
 * Platform console actions.
 *
 * The panel is a catalog component, so it must not call `fetch` itself (spec-driven-ui checklist): every request goes
 * through an action handler that writes to `$state`, and the component renders what it reads. That keeps one place
 * where the console talks to the API, and keeps the copy/behaviour in the layout document.
 */
type TenantRow = import("@noname/contracts").TenantDirectoryEntryDto;

/**
 * A structured purge status: the component renders the words from its flat label props.
 * `none`, `done` and `inProgress` are outcomes; `stuck` carries the step and the server's status/error data.
 */
export type PurgeSummary =
  | { kind: "none" }
  | { kind: "done" }
  | { kind: "inProgress" }
  | { kind: "stuck"; step: string; status: string; lastError: string | null };

function purgeSummary(state: TenantRow["purgeState"]): PurgeSummary {
  if (!state) return { kind: "none" };
  const steps: string[] = ["documents", "idp", "provisioning", "directory"];
  const stuck = steps.find(
    (step) => state.steps[step] === "failed" || state.steps[step] === "running",
  );
  if (stuck) {
    return {
      kind: "stuck",
      step: stuck,
      status: state.steps[stuck] ?? "",
      lastError: state.lastError ?? null,
    };
  }
  return steps.every((step) => state.steps[step] === "done")
    ? { kind: "done" }
    : { kind: "inProgress" };
}

export { purgeSummary };

type TenantState = { provisioning: string; verdict: string; purge: PurgeSummary };

/** Catalog action parameters arrive untyped; this is the one place the shape is asserted. */
function orgIdOf(params: unknown): string | undefined {
  const value = (params as { orgId?: unknown }).orgId;
  return typeof value === "string" && value ? value : undefined;
}

/** Catalog params are untyped; trim any string value once here. */
function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

const STATE = ADMIN_STATE.platform;

export type PlatformNotice =
  | { kind: "backfill"; examined: number; created: number }
  | {
      kind: "notificationTemplatesRepaired";
      examined: number;
      skipped: number;
      ensured: number;
      failed: number;
      noRecord: number;
    }
  | {
      kind: "notificationTemplatesProgress";
      examined: number;
      skipped: number;
      ensured: number;
      failed: number;
      noRecord: number;
    }
  | { kind: "invited"; email: string; emailQueued?: boolean }
  | { kind: "inviteFailed"; email: string }
  | { kind: "acknowledged" }
  | { kind: "releaseIdRequired" }
  | { kind: "deleted" }
  | { kind: "purged" };

export const PLATFORM_ROLLBACK_RESULT = "rolledBack";

/** Stable codes for failures without a server message; `PlatformTenantsAdmin` maps them to its label props. */
export const PLATFORM_ERROR_CODES = {
  loadTenants: "platform.loadTenantsFailed",
  create: "platform.createFailed",
  refresh: "platform.refreshFailed",
  invalidOnboarding: "platform.onboardingRequired",
  backfill: "platform.backfillFailed",
  repairTemplates: "platform.repairTemplatesFailed",
  invite: "platform.inviteFailed",
  acknowledge: "platform.acknowledgeFailed",
  promote: "platform.promoteFailed",
  delete: "platform.deleteFailed",
  purge: "platform.purgeFailed",
  rollback: "platform.rollbackFailed",
  history: "platform.historyFailed",
} as const;

/**
 * The typed result of creating a tenant (202 new / 200 replay) **plus** the follow-up provisioning
 * read, so the panel shows the current steps and the server-confirmed default instead of only the
 * create-time snapshot. `invite` comes from the create response; `slug`/`createdAt` identify the
 * submission (the panel links to that tenant's Languages disclosure by `orgId`).
 *
 * When the follow-up read fails, the result falls back to the create snapshot and the submitted
 * default with `provisioningReadFailed: true` (and `defaultLocaleConfirmed: false`), and the panel
 * says so explicitly instead of reporting a failed create.
 */
export type PlatformOnboardingResult = {
  orgId: string;
  state: ProvisioningRecordDto["state"];
  steps: ProvisioningRecordDto["steps"];
  invite?: PlatformInviteResult;
  slug: string;
  defaultLocale: string;
  defaultLocaleConfirmed: boolean;
  provisioningReadFailed: boolean;
  createdAt: number;
};

async function loadRows(setState: (path: string, value: unknown) => void): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.listError, null);
  try {
    const data = await apiFetchDataParsed(platformRouteTable.tenants.path, tenantListDtoSchema);
    const tenants = data.tenants;
    setState(STATE.tenants, tenants);

    const states: Record<string, TenantState> = {};
    await Promise.all(
      tenants.map(async (tenant) => {
        const [provisioning, verdict] = await Promise.all([
          apiFetchDataParsed(
            platformPath(platformRouteTable.provisioning, { orgId: tenant.orgId }),
            provisioningRecordSchema,
          ).catch(() => null),
          apiFetchDataParsed(
            platformPath(platformRouteTable.verdict, { orgId: tenant.orgId }),
            tenantVerdictSchema,
          ).catch(() => null),
        ]);
        states[tenant.orgId] = {
          // No provisioning record means the tenant predates the feature: a state, not a failure.
          provisioning: provisioning?.state ?? "unknown",
          verdict: verdict?.status ?? "unknown",
          purge: purgeSummary(tenant.purgeState ?? null),
        };
      }),
    );
    setState(STATE.rows, states);
  } catch (cause) {
    setState(STATE.listError, actionError(cause, PLATFORM_ERROR_CODES.loadTenants));
    setState(STATE.tenants, []);
  } finally {
    setState(STATE.loading, false);
  }
}

export const platformActions = {
  loadPlatformTenants: (async (_params, setState) => {
    await loadRows(setState);
  }) satisfies CatalogActionHandler,

  createPlatformTenant: (async (params, setState) => {
    const input = (params ?? {}) as {
      slug?: unknown;
      defaultLocale?: unknown;
      idempotencyKey?: unknown;
      inviteeEmail?: unknown;
    };
    const slug = text(input.slug).toLowerCase();
    const defaultLocale = text(input.defaultLocale);
    const inviteeEmail = text(input.inviteeEmail);
    const idempotencyKey = text(input.idempotencyKey);
    setState(ADMIN_STATE.platformOnboarding.loading, true);
    setState(ADMIN_STATE.platformOnboarding.error, null);
    setState(ADMIN_STATE.platformOnboarding.result, null);
    setState(ADMIN_STATE.platformOnboarding.refreshed, null);
    setState(ADMIN_STATE.platformOnboarding.refreshError, null);
    setState(ADMIN_STATE.platformOnboarding.refreshing, false);
    try {
      // The create contract requires both the slug and an explicit default site language: this
      // handler is the only caller left (the console's inline form is now a link to onboarding),
      // and it refuses an incomplete request instead of letting a tenant start without a default.
      // No generated fallback: a missing/blank key would make a retry create a second tenant, so the
      // caller (the onboarding component) must send its stable per-attempt key.
      if (!slug || !defaultLocale || !idempotencyKey) {
        setState(ADMIN_STATE.platformOnboarding.error, PLATFORM_ERROR_CODES.invalidOnboarding);
        return;
      }
      // The API answers 202: steps run after the response, so this is "accepted", never "done".
      const result = await apiFetchDataParsed(
        platformRouteTable.createTenant.path,
        platformTenantCreateResultSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            slug,
            defaultLocale,
            idempotencyKey,
            ...(inviteeEmail ? { inviteeEmail } : {}),
          }),
        },
      );
      // The create response is a 202 snapshot: read the provisioning record for the current steps
      // and the server-confirmed default. Best-effort: the tenant is already created, so a failed
      // follow-up read falls back to the create snapshot + submitted locale and says so.
      let provisioning: ProvisioningRecordDto | null = null;
      try {
        provisioning = await apiFetchDataParsed(
          platformPath(platformRouteTable.provisioning, { orgId: result.orgId }),
          provisioningRecordSchema,
        );
      } catch {
        provisioning = null;
      }
      const confirmedDefault =
        typeof provisioning?.defaultLocale === "string" && provisioning.defaultLocale.trim()
          ? provisioning.defaultLocale
          : null;
      setState(ADMIN_STATE.platformOnboarding.result, {
        orgId: provisioning?.orgId ?? result.orgId,
        state: provisioning?.state ?? result.state,
        steps: provisioning?.steps ?? result.steps,
        ...(result.invite ? { invite: result.invite } : {}),
        slug: provisioning?.slug ?? slug,
        defaultLocale: confirmedDefault ?? defaultLocale,
        defaultLocaleConfirmed: confirmedDefault !== null,
        provisioningReadFailed: provisioning === null,
        createdAt: Date.now(),
      } satisfies PlatformOnboardingResult);
      await loadRows(setState);
    } catch (cause) {
      setState(
        ADMIN_STATE.platformOnboarding.error,
        actionError(cause, PLATFORM_ERROR_CODES.create),
      );
    } finally {
      setState(ADMIN_STATE.platformOnboarding.loading, false);
    }
  }) satisfies CatalogActionHandler,

  /**
   * Re-read the provisioning record for an onboarding result so the operator can update the
   * state/steps/confirmed default after a transient failure or while the run is still finishing.
   * Writes the record to `refreshed`; the component overlays it on the create result (and keeps the
   * create's invite result / submitted fallback). A failed refresh is reported in `refreshError`
   * without discarding the current result.
   */
  refreshPlatformOnboarding: (async (params, setState) => {
    const orgId = text((params as { orgId?: unknown } | null | undefined)?.orgId);
    setState(ADMIN_STATE.platformOnboarding.refreshing, true);
    setState(ADMIN_STATE.platformOnboarding.refreshError, null);
    try {
      if (!orgId) {
        setState(ADMIN_STATE.platformOnboarding.refreshError, PLATFORM_ERROR_CODES.refresh);
        return;
      }
      const record = await apiFetchDataParsed(
        platformPath(platformRouteTable.provisioning, { orgId }),
        provisioningRecordSchema,
      );
      setState(ADMIN_STATE.platformOnboarding.refreshed, record);
    } catch (cause) {
      setState(
        ADMIN_STATE.platformOnboarding.refreshError,
        actionError(cause, PLATFORM_ERROR_CODES.refresh),
      );
    } finally {
      setState(ADMIN_STATE.platformOnboarding.refreshing, false);
    }
  }) satisfies CatalogActionHandler,

  backfillPlatformTenants: (async (_params, setState) => {
    try {
      const result = await apiFetchDataParsed(
        platformRouteTable.backfill.path,
        tenantBackfillResultSchema,
        { method: "POST" },
      );
      setState(STATE.notice, {
        kind: "backfill",
        examined: result.examined,
        created: result.created,
      } satisfies PlatformNotice);
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.backfill));
    }
  }) satisfies CatalogActionHandler,

  repairPlatformNotificationTemplates: (async (_params, setState) => {
    try {
      const result = await runNotificationTemplateRepair({
        start: () =>
          apiFetchDataParsed(
            platformRouteTable.startNotificationTemplateRepairRun.path,
            notificationTemplateRepairRunStartSchema,
            { method: "POST" },
          ),
        read: (runId) =>
          apiFetchDataParsed(
            platformPath(platformRouteTable.getNotificationTemplateRepairRun, { runId }),
            notificationTemplateRepairRunStatusSchema,
          ),
        onProgress: (status) => {
          setState(STATE.notice, {
            kind: "notificationTemplatesProgress",
            examined: status.examined,
            skipped: status.skipped,
            ensured: status.ensured,
            failed: status.failed,
            noRecord: status.noRecord,
          } satisfies PlatformNotice);
        },
      });
      if (result.timedOut || !result.status) {
        if (result.status) {
          // Polling hit its bound while the run is still queued/running. The progress notice set by
          // onProgress is the truthful state; never claim completion or reload as if it finished.
          return;
        }
        throw new Error("The notification-template repair run could not be read");
      }
      if (result.status.state === "failed") {
        throw new Error(result.status.lastError ?? "The notification-template repair failed");
      }
      setState(STATE.notice, {
        kind: "notificationTemplatesRepaired",
        examined: result.status.examined,
        skipped: result.status.skipped,
        ensured: result.status.ensured,
        failed: result.status.failed,
        noRecord: result.status.noRecord,
      } satisfies PlatformNotice);
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.repairTemplates));
    }
  }) satisfies CatalogActionHandler,

  invitePlatformTenant: (async (params, setState) => {
    const { orgId, email } = params as { orgId?: string; email?: string };
    if (!orgId || !email) return;
    try {
      const result = await apiFetchDataParsed(
        platformPath(platformRouteTable.invite, { orgId }),
        platformInviteResultSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ email }),
        },
      );
      const invited = result.email || email;
      const emailQueued = result.emailQueued;
      // An invite can fail without losing the tenant: report the outcome rather than pretending it
      // succeeded (the route answers a typed invite result, `status: "failed"` included).
      setState(
        STATE.notice,
        result.status === "failed"
          ? ({ kind: "inviteFailed", email: invited } satisfies PlatformNotice)
          : ({
              kind: "invited",
              email: invited,
              ...(emailQueued !== undefined ? { emailQueued } : {}),
            } satisfies PlatformNotice),
      );
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.invite));
    }
  }) satisfies CatalogActionHandler,

  ackPlatformTenant: (async (params, setState) => {
    const { orgId, reason } = params as { orgId?: string; reason?: string };
    if (!orgId || !reason) return;
    try {
      await apiFetchVoid(platformPath(platformRouteTable.ackVerdict, { orgId }), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ releaseId: "unassigned", reason }),
      });
      setState(STATE.notice, { kind: "acknowledged" } satisfies PlatformNotice);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.acknowledge));
    }
  }) satisfies CatalogActionHandler,

  promotePlatformTenant: (async (params, setState) => {
    const { orgId, releaseId } = params as { orgId?: string; releaseId?: string };
    if (!orgId || !releaseId) {
      setState(STATE.notice, { kind: "releaseIdRequired" } satisfies PlatformNotice);
      return;
    }
    try {
      const result = await apiFetchDataParsed(
        platformPath(platformRouteTable.rollout, { releaseId }),
        rolloutResultSchema,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ orgIds: [orgId], dryRun: false }),
        },
      );
      const outcome = result.results?.find((item) => item.orgId === orgId);
      setState(
        STATE.promoteResult,
        outcome ? `${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""}` : "unknown",
      );
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.promote));
    }
  }) satisfies CatalogActionHandler,

  /** Soft delete: hidden from the console, restorable inside the retention window. */
  deletePlatformTenant: (async (params, setState) => {
    const orgId = orgIdOf(params);
    if (!orgId) return;
    try {
      await apiFetchVoid(platformPath(platformRouteTable.deleteTenant, { orgId }), {
        method: "DELETE",
      });
      setState(STATE.notice, { kind: "deleted" } satisfies PlatformNotice);
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.delete));
    }
  }) satisfies CatalogActionHandler,

  /** Purge: irreversible. Only offered once the tenant is soft-deleted, and confirmed by the operator. */
  purgePlatformTenant: (async (params, setState) => {
    const { orgId, confirmMessage } = params as { orgId?: string; confirmMessage?: string };
    if (!orgId) return;
    if (!confirmMessage || !window.confirm(confirmMessage)) {
      return;
    }
    try {
      await apiFetchVoid(platformPath(platformRouteTable.purge, { orgId }), { method: "POST" });
      setState(STATE.notice, { kind: "purged" } satisfies PlatformNotice);
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.purge));
    }
  }) satisfies CatalogActionHandler,

  rollbackPlatformTenant: (async (params, setState) => {
    const orgId = orgIdOf(params);
    if (!orgId) return;
    try {
      await apiFetchVoid(platformPath(platformRouteTable.rollback, { orgId }), { method: "POST" });
      setState(STATE.promoteResult, PLATFORM_ROLLBACK_RESULT);
      await loadRows(setState);
    } catch (cause) {
      // A tenant with no previous release answers 409 with a clear message; surface it rather than inventing one.
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.rollback));
    }
  }) satisfies CatalogActionHandler,

  loadPlatformTenantHistory: (async (params, setState) => {
    const orgId = orgIdOf(params);
    if (!orgId) return;
    try {
      const events = await apiFetchDataParsed(
        platformPath(platformRouteTable.history, { orgId }),
        platformHistorySchema,
      );
      setState(STATE.historyOrgId, orgId);
      setState(STATE.history, events);
    } catch (cause) {
      setState(STATE.error, actionError(cause, PLATFORM_ERROR_CODES.history));
    }
  }) satisfies CatalogActionHandler,
};
