import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import { createWorkflowExportHandler } from "./export-handler";

/**
 * SRV-DO-05: the workflow export seam needs **two** gates.
 *
 * `WORKFLOW_EXPORT` authorises producing a file; the reports service separately requires the dataset's permission. The seam refuses with a
 * coded 403 when the run actor never held the export permission, so a workflow cannot become a way to extract data its actor could not read.
 */
function deps(overrides: Partial<Parameters<typeof createWorkflowExportHandler>[0]> = {}) {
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

const request = (actorPermissions: readonly string[]) => ({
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

  it("exports and mints a link when the actor holds both permissions", async () => {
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
    // Both calls carry the actor's permissions, so the reports service re-checks the dataset gate.
    expect(d.createExport).toHaveBeenCalledWith(
      "org-1",
      "workflow",
      expect.objectContaining({ dataset: "forms.submissions", idempotencyKey: "run-1:export" }),
      permissions,
    );
    expect(d.downloadLink).toHaveBeenCalledWith("org-1", "export-1", permissions);
  });
});
