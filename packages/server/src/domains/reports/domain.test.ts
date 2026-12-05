import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/swallowed", () => ({ noteSwallowed: vi.fn() }));

import { noteSwallowed } from "../../platform/swallowed";
import { createReportsDomain } from "./domain";
import type { NewReportExport, ReportExpiryAuditInput, ReportExportDTO } from "./ports";
import { createMemoryObjectStorage } from "./storage";

/**
 * The composition contract of the reports domain.
 *
 * The audit sink is the piece RFC §10 needs and the only record of *when and why* an export was withdrawn (§8 rule 3).
 * `ReportsDomainDeps` must therefore accept it and `createReportsDomain` must forward it — otherwise the documented
 * "one-line composition change" is a type error (TS2353) and every withdrawal silently loses its fact. These cases pin
 * the forwarding, the absence policy, and the fact's shape.
 */
const ORG = "org-1";

function repository(): {
  rows: ReportExportDTO[];
  create(input: NewReportExport): Promise<ReportExportDTO>;
} & Omit<import("./ports").ReportExportRepository, "create"> {
  const rows: ReportExportDTO[] = [];
  return {
    rows,
    async create(input: NewReportExport) {
      const row: ReportExportDTO = {
        ...input,
        status: "ready",
        createdAt: new Date("2026-12-05T00:00:00.000Z"),
        deletedAt: null,
      };
      rows.push(row);
      return row;
    },
    async findById(orgId, id) {
      return rows.find((row) => row.orgId === orgId && row.id === id) ?? null;
    },
    async findByIdempotency() {
      return null;
    },
    async list(orgId) {
      return rows.filter((row) => row.orgId === orgId && row.deletedAt === null);
    },
    async markDeleted(orgId, id) {
      const row = rows.find((entry) => entry.orgId === orgId && entry.id === id);
      if (!row) return null;
      row.status = "deleted";
      row.deletedAt = new Date();
      return row;
    },
    async expireForRun(orgId, workflowRunId) {
      const expired = rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.workflowRunId === workflowRunId &&
          row.status === "ready" &&
          row.deletedAt === null,
      );
      for (const row of expired) row.status = "expired";
      return expired;
    },
    async findExpiredForRun(orgId, workflowRunId) {
      return rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.workflowRunId === workflowRunId &&
          row.status === "expired" &&
          row.deletedAt === null,
      );
    },
    async recordDownload() {},
    async downloads() {
      return 0;
    },
  };
}

const submissions = {
  form: async () => ({ fields: [{ key: "name", label: "Name" }] }),
  rows: async () => [
    {
      id: "sub-1",
      createdAt: new Date("2026-11-24T12:00:00.000Z"),
      status: "submitted",
      data: { name: "Ada" },
    },
  ],
};

async function exportForRun(
  service: ReturnType<typeof createReportsDomain>["service"],
  workflowRunId: string,
) {
  return service.createExport(
    ORG,
    "workflow",
    {
      dataset: "forms.submissions",
      filters: { formId: "form-1" },
      idempotencyKey: `${workflowRunId}:export`,
      workflowRunId,
    },
    ["content:draft_write"],
  );
}

describe("createReportsDomain audit wiring", () => {
  it("accepts and forwards the audit sink — the composition change really is one line", async () => {
    const facts: ReportExpiryAuditInput[] = [];
    const domain = createReportsDomain({
      repository: repository() as never,
      storage: createMemoryObjectStorage(),
      submissions,
      // The line the wiring request documents, and the one that used to be a type error.
      audit: async (input) => {
        facts.push(input);
      },
    });
    const row = await exportForRun(domain.service, "run-1");

    await expect(domain.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(1);

    expect(facts).toHaveLength(1);
    expect(facts[0]).toMatchObject({
      action: "reports.export.revoked",
      subjectType: "report.export",
      subjectId: row.id,
      reason: "send-skipped",
      idempotencyKey: `reports.export.revoked:${row.id}`,
    });
  });

  it("does not fail the withdrawal when composition left the sink out, and counts the missing fact", async () => {
    const domain = createReportsDomain({
      repository: repository() as never,
      storage: createMemoryObjectStorage(),
      submissions,
    });
    const row = await exportForRun(domain.service, "run-1");

    // The safety property holds without the sink: the file is withdrawn.
    await expect(domain.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(1);
    expect((await domain.service.listExports(ORG)).map((entry) => entry.status)).toEqual([
      "expired",
    ]);
    // And the absence is observable rather than silent.
    expect(noteSwallowed).toHaveBeenCalledWith(
      "reports.expiry.audit",
      expect.objectContaining({ subjectId: row.id }),
    );
  });
});
