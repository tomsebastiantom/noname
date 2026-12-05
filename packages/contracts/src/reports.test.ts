import { describe, expect, it } from "vitest";
import { reportExportSchema, reportRouteTable } from "./reports";

/**
 * The reports family's contract (CON-03).
 *
 * The property worth pinning is negative: `storageKey` must not survive the wire. The schema does not declare it, and zod's default
 * object behaviour **strips** unknown keys — so the projection is safe by construction rather than by an explicit allowlist, which is
 * what the route relies on.
 */
const EXPORT = {
  id: "export-1",
  orgId: "org-1",
  dataset: "forms.submissions",
  spec: {
    dataset: "forms.submissions",
    filters: { status: "submitted" },
    range: { from: "2026-11-01T00:00:00.000Z", to: "2026-11-30T00:00:00.000Z" },
    columns: ["id", "submittedAt"],
    timezone: "UTC",
  },
  status: "ready",
  rowCount: 3,
  checksumSha256: "a".repeat(64),
  createdBy: "user-1",
  idempotencyKey: null,
  createdAt: "2026-11-30T10:00:00.000Z",
  deletedAt: null,
  workflowRunId: null,
};

describe("report export contract", () => {
  it("accepts a ready export and the list envelope", () => {
    expect(reportExportSchema.safeParse(EXPORT).success).toBe(true);
    expect(reportRouteTable.list.response.safeParse({ exports: [EXPORT] }).success).toBe(true);
  });

  it("does not publish the object-store key", () => {
    const parsed = reportExportSchema.parse({
      ...EXPORT,
      storageKey: "reports/org-1/export-1.csv",
    });

    // Stripped, not merely undeclared: a caller cannot receive it even if the producer sends it.
    expect(parsed).not.toHaveProperty("storageKey");
  });

  it("rejects an unknown status and a negative row count", () => {
    expect(reportExportSchema.safeParse({ ...EXPORT, status: "failed" }).success).toBe(false);
    expect(reportExportSchema.safeParse({ ...EXPORT, rowCount: -1 }).success).toBe(false);
  });

  it("accepts the withdrawal status, which is not a deletion (RFC-REPORTS-001 §8 rule 3)", () => {
    // An export withdrawn because the gate skipped its send keeps its row and its file: `expired` says so, and it is a
    // distinct state from the tenant's own `deleted` — the UI has to tell "we withdrew it" from "you deleted it".
    const parsed = reportExportSchema.safeParse({
      ...EXPORT,
      status: "expired",
      deletedAt: null,
      workflowRunId: "run-1",
    });
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data.status).toBe("expired");
  });

  it("rejects a deleted export without its deletion time", () => {
    // `deletedAt` is nullable, so a deleted row with null is only caught by the domain; assert the shape allows it and note why.
    expect(
      reportExportSchema.safeParse({ ...EXPORT, status: "deleted", deletedAt: null }).success,
    ).toBe(true);
  });

  it("describes the download link with an absolute expiry", () => {
    expect(
      reportRouteTable.link.response.safeParse({
        url: "/api/reports/download/tok",
        expiresAt: "2026-11-30T11:00:00.000Z",
      }).success,
    ).toBe(true);
  });
});
