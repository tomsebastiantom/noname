import { PERMISSIONS, type PermissionName } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import type { WorkflowExportDeps } from "./export-handler";
import { createWorkflowExportHandler } from "./export-handler";

/**
 * SRV-DO-05 + C2: the workflow export seam needs **two** gates.
 *
 * `WORKFLOW_EXPORT` authorises producing a file; the reports service separately requires the dataset's permission — which for
 * `commerce.orders` is the vertical key `commerce:orders_view`. The seam refuses with a coded 403 when the run actor never
 * held the export permission, and it passes the run id so the export row can be found by the gate-skip rule.
 */
function deps(overrides: Partial<WorkflowExportDeps> = {}): WorkflowExportDeps {
  return {
    createExport: vi.fn(async () => ({ id: "export-1", rowCount: 12 })),
    downloadLink: vi.fn(async () => ({
      url: "/api/reports/export-1/file",
      expiresAt: "2026-12-02T00:00:00.000Z",
    })),
    publicAppUrl: "https://app.example",
    ...overrides,
  };
}

const request = (actorPermissions: readonly PermissionName[]) => ({
  orgId: "org-1",
  dataset: "forms.submissions",
  idempotencyKey: "run-1:export",
  workflowRunId: "run-1",
  actorPermissions,
});

describe("workflow export seam", () => {
  it("refuses with a coded 403 when the run actor lacks workflow:export", async () => {
    const d = deps();
    const handler = createWorkflowExportHandler(d);

    await expect(handler(request([PERMISSIONS.CONTENT_DRAFT_WRITE]))).rejects.toMatchObject({
      code: "FORBIDDEN",
      httpStatus: 403,
    });
    // Neither half of the two-gate path ran.
    expect(d.createExport).not.toHaveBeenCalled();
    expect(d.downloadLink).not.toHaveBeenCalled();
  });

  it("refuses when the run recorded no permissions at all", async () => {
    const handler = createWorkflowExportHandler(deps());

    // Older runs predate the column: an empty list fails closed rather than defaulting open.
    await expect(handler(request([]))).rejects.toBeInstanceOf(DomainError);
  });

  it("propagates the reports service's dataset refusal — the export key alone is not enough", async () => {
    const datasetRefusal = new DomainError(
      "Exporting forms.submissions requires content:draft_write",
      "FORBIDDEN",
      403,
    );
    const d = deps({ createExport: vi.fn(async () => Promise.reject(datasetRefusal)) });
    const handler = createWorkflowExportHandler(d);

    // `WORKFLOW_EXPORT` is held; the dataset permission check happens inside createExport and must reach the runner.
    await expect(handler(request([PERMISSIONS.WORKFLOW_EXPORT]))).rejects.toBe(datasetRefusal);
    expect(d.downloadLink).not.toHaveBeenCalled();
  });

  it("exports and mints a link, naming the run and both permission vocabularies", async () => {
    const d = deps();
    const handler = createWorkflowExportHandler(d);
    const permissions = [PERMISSIONS.WORKFLOW_EXPORT, PERMISSIONS.CONTENT_DRAFT_WRITE];

    const result = await handler(request(permissions));

    expect(result).toEqual({
      exportId: "export-1",
      downloadUrl: "https://app.example/api/reports/export-1/file",
      rowCount: 12,
      expiresAt: "2026-12-02T00:00:00.000Z",
    });
    // C2: the run id reaches the export row, which is the only link from a file back to its run.
    expect(d.createExport).toHaveBeenCalledWith(
      "org-1",
      "workflow",
      expect.objectContaining({
        dataset: "forms.submissions",
        idempotencyKey: "run-1:export",
        workflowRunId: "run-1",
      }),
      { permissions, verticalPermissions: [] },
    );
    expect(d.downloadLink).toHaveBeenCalledWith("org-1", "export-1", {
      permissions,
      verticalPermissions: [],
    });
  });

  it("keeps a vertical key out of the kernel list, so `commerce.orders` can pass its own gate", async () => {
    // The run actor is the demo admin: kernel `machines:read` + the commerce vertical key. A merged list would either
    // lose the vertical grant (kernel-only check) or let a vertical-shaped string satisfy a kernel check (the reports
    // side refuses that direction by shape).
    const d = deps();
    const handler = createWorkflowExportHandler(d);

    await handler({
      orgId: "org-1",
      dataset: "commerce.orders",
      idempotencyKey: "run-2:export",
      workflowRunId: "run-2",
      actorPermissions: [PERMISSIONS.WORKFLOW_EXPORT, "commerce:orders_view"],
    });

    expect(d.createExport).toHaveBeenCalledWith(
      "org-1",
      "workflow",
      expect.objectContaining({ dataset: "commerce.orders", workflowRunId: "run-2" }),
      {
        permissions: [PERMISSIONS.WORKFLOW_EXPORT],
        verticalPermissions: ["commerce:orders_view"],
      },
    );
  });
});
