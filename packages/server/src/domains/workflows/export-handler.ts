import { PERMISSIONS, type PermissionKey } from "@noname/auth";
import { DomainError } from "../../kernel/errors/domain-error";
import type { ExportHandler } from "./ports";

/**
 * The workflow `export` step's authorisation seam (SRV-DO-05).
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
    input: { dataset: string; filters?: Record<string, string>; idempotencyKey: string },
    actorPermissions: readonly PermissionKey[],
  ): Promise<{ id: string; rowCount: number }>;
  downloadLink(
    orgId: string,
    exportId: string,
    actorPermissions: readonly PermissionKey[],
  ): Promise<{ url: string; expiresAt: string }>;
  publicAppUrl?: string;
}

export function createWorkflowExportHandler(deps: WorkflowExportDeps): ExportHandler {
  return async (request) => {
    const permissions = request.actorPermissions;
    if (!permissions.includes(PERMISSIONS.WORKFLOW_EXPORT)) {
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
      },
      permissions,
    );
    // The reports service checks the dataset permission again here, so both gates hold for the link itself.
    const link = await deps.downloadLink(request.orgId, exportRow.id, permissions);
    const base = deps.publicAppUrl?.replace(/\/$/, "") ?? "";
    return {
      exportId: exportRow.id,
      downloadUrl: `${base}${link.url}`,
      rowCount: exportRow.rowCount,
      expiresAt: link.expiresAt,
    };
  };
}
