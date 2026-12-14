import {
  platformHistorySchema,
  platformPath,
  platformRouteTable,
  provisioningRecordSchema,
  rolloutResultSchema,
  tenantBackfillResultSchema,
  tenantListDtoSchema,
  tenantVerdictSchema,
} from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

/**
 * Platform console actions.
 *
 * The panel is a catalog component, so it must not call `fetch` itself (spec-driven-ui checklist): every request goes
 * through an action handler that writes to `$state`, and the component renders what it reads. That keeps one place
 * where the console talks to the API, and keeps the copy/behaviour in the layout document.
 */
type TenantRow = import("@noname/contracts").TenantDirectoryEntryDto;

/** One line per tenant: "none", "done", or the step that stopped the purge. */
function purgeSummary(state: TenantRow["purgeState"]): string {
  if (!state) return "none";
  const steps: string[] = ["documents", "idp", "provisioning", "directory"];
  const stuck = steps.find(
    (step) => state.steps[step] === "failed" || state.steps[step] === "running",
  );
  if (stuck) {
    const suffix = state.lastError ? `: ${state.lastError}` : "";
    return `${stuck} ${state.steps[stuck]}${suffix}`;
  }
  return steps.every((step) => state.steps[step] === "done") ? "done" : "in progress";
}

export { purgeSummary };

type TenantState = { provisioning: string; verdict: string; purge: string };

/** Catalog action parameters arrive untyped; this is the one place the shape is asserted. */
function orgIdOf(params: unknown): string | undefined {
  const value = (params as { orgId?: unknown }).orgId;
  return typeof value === "string" && value ? value : undefined;
}

const STATE = ADMIN_STATE.platform;

export type PlatformNotice =
  | { kind: "provisioning"; slug: string }
  | { kind: "backfill"; examined: number; created: number }
  | { kind: "invited"; email: string }
  | { kind: "acknowledged" }
  | { kind: "releaseIdRequired" }
  | { kind: "deleted" }
  | { kind: "purged" };

export const PLATFORM_ROLLBACK_RESULT = "rolledBack";

async function loadRows(setState: (path: string, value: unknown) => void): Promise<void> {
  setState(STATE.loading, true);
  setState(STATE.error, null);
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
    setState(STATE.error, cause instanceof Error ? cause.message : "Failed to load tenants");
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
    const slug = String((params as { slug?: string }).slug ?? "")
      .trim()
      .toLowerCase();
    if (!slug) return;
    setState(STATE.notice, null);
    try {
      await apiFetchVoid(platformRouteTable.createTenant.path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        // The API answers 202: steps run after the response, so this is "accepted", never "done".
        body: JSON.stringify({ slug, idempotencyKey: `console:${slug}:${Date.now()}` }),
      });
      setState(STATE.notice, { kind: "provisioning", slug } satisfies PlatformNotice);
      await loadRows(setState);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Create failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Backfill failed");
    }
  }) satisfies CatalogActionHandler,

  invitePlatformTenant: (async (params, setState) => {
    const { orgId, email } = params as { orgId?: string; email?: string };
    if (!orgId || !email) return;
    try {
      await apiFetchVoid(platformPath(platformRouteTable.invite, { orgId }), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      setState(STATE.notice, { kind: "invited", email } satisfies PlatformNotice);
    } catch (cause) {
      setState(STATE.error, cause instanceof Error ? cause.message : "Invite failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Acknowledgement failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Promotion failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Delete failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Purge failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "Rollback failed");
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
      setState(STATE.error, cause instanceof Error ? cause.message : "History failed");
    }
  }) satisfies CatalogActionHandler,
};
