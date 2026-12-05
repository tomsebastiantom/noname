import {
  hasPermission,
  isPermissionKey,
  PERMISSIONS,
  type PermissionKey,
  type PermissionName,
  type VerticalPermissionKey,
} from "@noname/auth";
import { DomainError } from "../../kernel/errors/domain-error";
import type { ExportHandler } from "./ports";

/**
 * The workflow `export` step's authorisation seam (SRV-DO-05, C2).
 *
 * A workflow export produces a file from tenant data, so it needs **two** gates: `WORKFLOW_EXPORT` (the act of exporting) and the dataset's
 * own permission (access to the data), which the reports service enforces. The run's actor permissions were recorded when the run started,
 * because a resumed run has no request to read them from.
 *
 * It lives here rather than inline in `bootstrap.ts` so the gate can be tested: an inline closure in the composition root is untestable by
 * construction.
 */
export interface WorkflowExportDeps {
  createExport(
    orgId: string,
    createdBy: string,
    input: {
      dataset: string;
      filters?: Record<string, string>;
      idempotencyKey: string;
      /** The run that asked for the file — the only link from a report export back to its run (REPORTS-001 §8 rule 3). */
      workflowRunId: string;
    },
    grant: WorkflowExportGrant,
  ): Promise<{ id: string; rowCount: number }>;
  downloadLink(
    orgId: string,
    exportId: string,
    grant: WorkflowExportGrant,
  ): Promise<{ url: string; expiresAt: string }>;
  publicAppUrl?: string;
}

/**
 * The two permission vocabularies, kept apart (C2).
 *
 * The run records the names the actor actually held, in one jsonb array. A kernel key never contains a colon and a vertical key always does,
 * so the split is exact and the reports side keeps the security property it documents: a vertical-shaped string in the kernel list grants
 * nothing, because the *vocabulary* decides which set is read.
 */
export interface WorkflowExportGrant {
  permissions: readonly PermissionKey[];
  verticalPermissions: readonly VerticalPermissionKey[];
}

export function workflowExportGrant(names: readonly PermissionName[]): WorkflowExportGrant {
  const permissions: PermissionKey[] = [];
  const verticalPermissions: VerticalPermissionKey[] = [];
  for (const name of names) {
    if (isPermissionKey(name)) permissions.push(name);
    else verticalPermissions.push(name);
  }
  return { permissions, verticalPermissions };
}

export function createWorkflowExportHandler(deps: WorkflowExportDeps): ExportHandler {
  return async (request) => {
    const grant = workflowExportGrant(request.actorPermissions);
    if (!hasPermission(grant.permissions, PERMISSIONS.WORKFLOW_EXPORT)) {
      // Fail closed, and say why: the runner turns this into a visible step failure rather than a silent skip.
      throw new DomainError(
        "Workflow export requires the workflow:export permission",
        "FORBIDDEN",
        403,
        { workflowRunId: request.workflowRunId },
      );
    }

    const exportRow = await deps.createExport(
      request.orgId,
      "workflow",
      {
        dataset: request.dataset,
        ...(request.filters ? { filters: request.filters } : {}),
        idempotencyKey: request.idempotencyKey,
        // C2: without this the export row's `workflow_run_id` is null and the gate-skip rule can never find the file.
        workflowRunId: request.workflowRunId,
      },
      grant,
    );
    // The reports service checks the dataset permission again here, so both gates hold for the link itself. A dataset
    // keyed by a vertical permission (`commerce.orders` → `commerce:orders_view`) passes only when the run recorded it.
    const link = await deps.downloadLink(request.orgId, exportRow.id, grant);
    const base = deps.publicAppUrl?.replace(/\/$/, "") ?? "";
    return {
      exportId: exportRow.id,
      downloadUrl: `${base}${link.url}`,
      rowCount: exportRow.rowCount,
      expiresAt: link.expiresAt,
    };
  };
}
