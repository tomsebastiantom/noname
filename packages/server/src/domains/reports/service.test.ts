import type { PermissionKey } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../platform/swallowed", () => ({ noteSwallowed: vi.fn() }));

import { noteSwallowed } from "../../platform/swallowed";
import { createExportExpiryHandler } from "./export-expiry";
import type {
  NewReportExport,
  ReportDataset,
  ReportExportDTO,
  ReportExportRepository,
} from "./ports";
import { createReportsService } from "./service";

/** Typed, not cast: the excluded-from-typecheck suite had been hiding a bad annotation behind `as`. */
const PERMS: readonly PermissionKey[] = ["content:draft_write"];

import { createMemoryObjectStorage } from "./storage";

const ORG = "org-1";

function memoryRepository(): ReportExportRepository & { rows: ReportExportDTO[] } {
  const rows: ReportExportDTO[] = [];
  const downloads: Array<{ exportId: string; ipHash: string | null }> = [];
  return {
    rows,
    async create(input: NewReportExport) {
      const row: ReportExportDTO = {
        ...input,
        status: "ready",
        createdAt: new Date(),
        deletedAt: null,
      };
      rows.push(row);
      return row;
    },
    async findById(orgId, id) {
      return rows.find((row) => row.orgId === orgId && row.id === id) ?? null;
    },
    async findByIdempotency(orgId, key) {
      return (
        rows.find(
          (row) => row.orgId === orgId && row.idempotencyKey === key && row.deletedAt === null,
        ) ?? null
      );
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
    async expireForRun(orgId, workflowRunId, exportId) {
      // The same predicate the Postgres adapter uses, so the in-memory case cannot be more permissive than the real one.
      const expired = rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.workflowRunId === workflowRunId &&
          row.status === "ready" &&
          row.deletedAt === null &&
          (!exportId || row.id === exportId),
      );
      for (const row of expired) row.status = "expired";
      return expired;
    },
    async findExpiredForRun(orgId, workflowRunId, exportId) {
      return rows.filter(
        (row) =>
          row.orgId === orgId &&
          row.workflowRunId === workflowRunId &&
          row.status === "expired" &&
          row.deletedAt === null &&
          (!exportId || row.id === exportId),
      );
    },
    async recordDownload(input) {
      downloads.push({ exportId: input.exportId, ipHash: input.ipHash });
      void downloads;
    },
    async downloads() {
      return 0;
    },
  };
}

function dataset(overrides: Partial<ReportDataset> = {}): ReportDataset {
  return {
    key: "test.rows",
    title: "Test rows",
    permission: "content:draft_write",
    pii: "none",
    maxRows: 2,
    async resolve() {
      return {
        dataset: "test.rows",
        filters: {},
        range: {},
        columns: ["name"],
        timezone: "UTC",
      };
    },
    async rows(_orgId, _spec, limit) {
      const all = [['Ada, "the first"'], ["=SUM(1,1)"], ["third"]];
      return { headers: ["name"], rows: all.slice(0, limit) };
    },
    ...overrides,
  };
}

function serviceWith(
  rowsDataset = dataset(),
  repo = memoryRepository(),
  audit?: Parameters<typeof createReportsService>[0]["audit"],
) {
  const storage = createMemoryObjectStorage();
  const service = createReportsService({
    repository: repo,
    storage,
    registry: {
      get: (key) => (key === "test.rows" ? rowsDataset : undefined),
      list: () => [rowsDataset],
    },
    ...(audit ? { audit } : {}),
  });
  return { service, repo, storage };
}

describe("reports service (RFC-REPORTS-001)", () => {
  it("refuses an export when the actor lacks the dataset permission", async () => {
    const { service, storage } = serviceWith(dataset({ maxRows: 10 }));

    await expect(
      service.createExport(ORG, "user-1", { dataset: "test.rows", filters: {} }, []),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
    expect(storage.files.size).toBe(0);
  });

  it("reads a vertical key only from the vertical set, and a kernel key only from the kernel set", async () => {
    // `commerce.orders` requires `commerce:orders_view`, which is a vertical key.
    const vertical = dataset({
      maxRows: 10,
      permission: "commerce:orders_view",
    });

    // A grant that carries the vertical key where vertical keys live: allowed.
    const allowed = serviceWith(vertical);
    await expect(
      allowed.service.createExport(
        ORG,
        "user-1",
        { dataset: "test.rows", filters: {} },
        {
          permissions: [],
          verticalPermissions: ["commerce:orders_view"],
        },
      ),
    ).resolves.toMatchObject({ dataset: "test.rows" });

    // The same name in the **kernel** list grants nothing: the vocabulary decides which set is read, not the string.
    // (This is the bypass a flat `includes` over a caller-merged array would have allowed.)
    const kernelOnly = serviceWith(vertical);
    await expect(
      kernelOnly.service.createExport(
        ORG,
        "user-1",
        { dataset: "test.rows", filters: {} },
        // A forged kernel claim, which is what the shape check has to refuse.
        { permissions: ["commerce:orders_view" as never] },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });

    // And a kernel-keyed dataset refuses a grant that only carries vertical keys.
    const kernelDataset = serviceWith(dataset({ maxRows: 10 }), memoryRepository());
    await expect(
      kernelDataset.service.createExport(
        ORG,
        "user-1",
        { dataset: "test.rows", filters: {} },
        {
          permissions: [],
          verticalPermissions: ["content:draft_write" as never],
        },
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
  });

  it("accepts the workflow seam's kernel-only list as the kernel vocabulary", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    // `readonly PermissionKey[]` is what a run records (SRV-DO-05); it must keep working unchanged.
    await expect(
      service.createExport(ORG, "workflow", { dataset: "test.rows", filters: {} }, [
        "content:draft_write",
      ]),
    ).resolves.toMatchObject({ createdBy: "workflow" });
  });

  it("PINNED LIMITATION: a workflow run's kernel-only list can never satisfy a vertical-keyed dataset", async () => {
    // `commerce.orders` requires `commerce:orders_view` (RFC §5) and a run records only kernel permissions
    // (`workflow_runs.actor_permissions` is `PermissionKey[]`, `WorkflowExportDeps.actorPermissions` is kernel-only). So a
    // workflow export of that dataset fails closed at run time — correct, and recorded as wiring point 5 (L4 must widen
    // the seam to `ExportGrant` and record the run's vertical keys). This case exists so the limitation is pinned by a
    // test rather than implied by a comment: if someone widens the seam, this test fails and the ledger note gets fixed.
    const { service } = serviceWith(dataset({ maxRows: 10, permission: "commerce:orders_view" }));

    await expect(
      service.createExport(
        ORG,
        "workflow",
        { dataset: "test.rows", filters: {} },
        // Every kernel permission the run could plausibly hold.
        ["content:draft_write", "analytics:view", "tenant:manage"],
      ),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      httpStatus: 403,
      message: expect.stringContaining("commerce:orders_view"),
    });
  });

  it("refuses to mint a link without the dataset permission", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    const row = await service.createExport(
      ORG,
      "user-1",
      { dataset: "test.rows", filters: {} },
      PERMS,
    );

    await expect(service.downloadLink(ORG, row.id, [])).rejects.toMatchObject({
      code: "FORBIDDEN",
      httpStatus: 403,
    });
  });

  it("writes a file and a row whose spec records what was exported", async () => {
    const { service, storage } = serviceWith(dataset({ maxRows: 10 }));

    const row = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
      },
      PERMS,
    );

    expect(row.rowCount).toBe(3);
    expect(row.checksumSha256).toHaveLength(64);
    expect(row.spec.dataset).toBe("test.rows");
    expect(row.createdBy).toBe("user-1");
    const file = storage.files.get(row.storageKey);
    expect(file?.toString("utf8")).toContain('"\t=SUM(1,1)"');
  });

  it("returns the existing row for a repeated idempotency key", async () => {
    const { service, repo } = serviceWith(dataset({ maxRows: 10 }));

    const first = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
        idempotencyKey: "step-1",
      },
      PERMS,
    );
    const second = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
        idempotencyKey: "step-1",
      },
      PERMS,
    );

    expect(second.id).toBe(first.id);
    expect(repo.rows).toHaveLength(1);
  });

  it("refuses an export above the dataset cap instead of writing a short file", async () => {
    const { service, storage } = serviceWith(dataset({ maxRows: 2 }));

    await expect(
      service.createExport(ORG, "user-1", { dataset: "test.rows", filters: {} }, PERMS),
    ).rejects.toMatchObject({ code: "EXPORT_TOO_LARGE", httpStatus: 413 });
    expect(storage.files.size).toBe(0);
  });

  it("rejects an unknown dataset", async () => {
    const { service } = serviceWith();
    await expect(
      service.createExport(ORG, "user-1", { dataset: "nope", filters: {} }, PERMS),
    ).rejects.toMatchObject({ code: "UNKNOWN_DATASET" });
  });

  it("serves the file through a signed link and logs the download", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    const row = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
      },
      PERMS,
    );

    const link = await service.downloadLink(ORG, row.id, PERMS);
    const token = link.url.split("/").pop() ?? "";
    const opened = await service.openDownload(token, "iphash");

    expect(opened.exportRow.id).toBe(row.id);
    expect(opened.fileName).toMatch(/^test-rows-\d{4}-\d{2}-\d{2}\.csv$/);
    const chunks: Buffer[] = [];
    for await (const chunk of opened.stream) chunks.push(Buffer.from(chunk));
    expect(Buffer.concat(chunks).toString("utf8")).toContain('"Ada, ""the first"""');
  });

  it("refuses a deleted export even with a valid signature, and stops minting links", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    const row = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
      },
      PERMS,
    );
    const link = await service.downloadLink(ORG, row.id, PERMS);
    const token = link.url.split("/").pop() ?? "";

    await service.deleteExport(ORG, row.id);

    await expect(service.openDownload(token)).rejects.toMatchObject({
      code: "REPORT_EXPORT_DELETED",
      httpStatus: 410,
    });
    await expect(service.downloadLink(ORG, row.id, PERMS)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  it("refuses an expired link", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    const row = await service.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
      },
      PERMS,
    );
    const storage = createMemoryObjectStorage();
    const shortLived = createReportsService({
      repository: memoryRepository(),
      storage,
      registry: { get: () => dataset({ maxRows: 10 }), list: () => [] },
      now: () => new Date("2026-11-26T00:00:00Z"),
      linkTtlMs: 1000,
    });
    void row;
    const created = await shortLived.createExport(
      ORG,
      "user-1",
      {
        dataset: "test.rows",
        filters: {},
      },
      PERMS,
    );
    const link = await shortLived.downloadLink(ORG, created.id, PERMS);
    const token = link.url.split("/").pop() ?? "";
    const later = createReportsService({
      repository: memoryRepository(),
      storage,
      registry: { get: () => dataset({ maxRows: 10 }), list: () => [] },
      now: () => new Date("2026-11-26T00:00:05Z"),
    });
    await expect(later.openDownload(token)).rejects.toMatchObject({
      code: "REPORT_LINK_INVALID",
      httpStatus: 410,
    });
  });
});

/**
 * RFC-REPORTS-001 §8 rule 3 / §14.5 — the gate-skip expiry shortening.
 *
 * When the comms gate skips the `send` that was going to carry the link, the run records the skip and the export is
 * *withdrawn*: the row and the object stay for the audit trail, and the download stops working. Deleting would conflate
 * "we withdrew it" with "the tenant deleted it"; leaving it alone would keep an unsent PII file downloadable for the
 * rest of its 30-day TTL.
 */
describe("gate-skip expiry shortening (REPORT-001 §8 rule 3)", () => {
  async function createFor(
    service: ReturnType<typeof serviceWith>["service"],
    workflowRunId: string,
    stepId = "step-1",
  ) {
    const row = await service.createExport(
      ORG,
      "workflow",
      {
        dataset: "test.rows",
        filters: {},
        idempotencyKey: `${workflowRunId}:${stepId}`,
        workflowRunId,
      },
      PERMS,
    );
    const link = await service.downloadLink(ORG, row.id, PERMS);
    return { row, token: link.url.split("/").pop() ?? "" };
  }

  async function runExport(workflowRunId: string) {
    const harness = serviceWith(dataset({ maxRows: 10 }));
    const created = await createFor(harness.service, workflowRunId);
    return { ...harness, ...created };
  }

  it("withdraws the run's export: the link and the download stop, and the row and file stay", async () => {
    const { service, repo, storage, row, token } = await runExport("run-1");

    expect(await service.expireRunExports(ORG, "run-1", "send-skipped")).toBe(1);

    await expect(service.openDownload(token)).rejects.toMatchObject({
      code: "REPORT_EXPORT_EXPIRED",
      httpStatus: 410,
    });
    // A fresh link would only lead to that 410, so minting is refused too.
    await expect(service.downloadLink(ORG, row.id, PERMS)).rejects.toMatchObject({
      code: "REPORT_EXPORT_EXPIRED",
      httpStatus: 410,
    });
    // The audit trail survives: the row is still listable and the object is still there for the sweep to collect.
    expect((await service.listExports(ORG)).map((entry) => entry.status)).toEqual(["expired"]);
    expect(storage.files.has(row.storageKey)).toBe(true);
    expect(repo.rows[0]?.deletedAt).toBeNull();
  });

  it("is idempotent — a second skip (or a retried run event) finds nothing left to withdraw", async () => {
    const { service } = await runExport("run-1");
    expect(await service.expireRunExports(ORG, "run-1", "send-skipped")).toBe(1);
    expect(await service.expireRunExports(ORG, "run-1", "send-skipped")).toBe(0);
  });

  it("leaves another run's export, and a deleted export, alone", async () => {
    const { service } = serviceWith(dataset({ maxRows: 10 }));
    const mine = await createFor(service, "run-1");
    const other = await createFor(service, "run-2");
    await service.deleteExport(ORG, other.row.id);

    expect(await service.expireRunExports(ORG, "run-1", "send-skipped")).toBe(1);
    // The deleted row is not resurrected into `expired`: delete is the tenant's act and stays theirs.
    expect(await service.expireRunExports(ORG, "run-2", "send-skipped")).toBe(0);

    const byId = new Map((await service.listExports(ORG)).map((row) => [row.id, row.status]));
    expect(byId.get(mine.row.id)).toBe("expired");
    expect(byId.get(other.row.id)).toBeUndefined();
    expect(await service.expireRunExports(ORG, "", "send-skipped")).toBe(0);
  });

  it("records the run on the export row, which is the only link back from a file to the run that made it", async () => {
    const { repo } = await runExport("run-1");
    expect(repo.rows[0]?.workflowRunId).toBe("run-1");
  });

  it("puts when and why in the audit stream, because the row can only say 'withdrawn'", async () => {
    const events: Array<Record<string, unknown>> = [];
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), async (event) => {
      events.push(event as unknown as Record<string, unknown>);
    });
    const created = await createFor(harness.service, "run-1");

    await harness.service.expireRunExports(ORG, "run-1", "run-cancelled");

    expect(events).toEqual([
      {
        orgId: ORG,
        // RFC §10's own name for this act: a gate-skip withdrawal *is* a revocation. `reports.export.expired` would have
        // put a name in the audit stream that the RFC does not list.
        action: "reports.export.revoked",
        actorType: "service",
        subjectType: "report.export",
        subjectId: created.row.id,
        // The `reason` argument is what makes the record usable: "withdrawn at 23:10 because the send was skipped" is
        // answerable from the audit stream, and was not answerable from the row.
        reason: "run-cancelled",
        occurredAt: expect.any(Date),
        // One fact per export, no matter how often it is re-emitted (see the retry case below).
        idempotencyKey: `reports.export.revoked:${created.row.id}`,
      },
    ]);
  });

  it("writes no audit event when there was nothing to withdraw", async () => {
    const events: unknown[] = [];
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), async (event) => {
      events.push(event);
    });
    expect(await harness.service.expireRunExports(ORG, "run-none", "send-skipped")).toBe(0);
    expect(events).toEqual([]);
  });

  it("does not report a failure when the audit sink throws — the withdrawal already committed", async () => {
    // The status write is not transactional with the audit stream, so a throwing sink must not turn a successful
    // withdrawal into a failed step: the retry would then find no `ready` rows and the record would be lost for good.
    // The failure is counted (`noteSwallowed`), and the fact is re-emitted on the next call.
    const audit = vi.fn(async () => {
      throw new Error("evidence store down");
    });
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), audit);
    const created = await createFor(harness.service, "run-1");

    await expect(harness.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(1);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(noteSwallowed).toHaveBeenCalledWith(
      "reports.expiry.audit-write",
      expect.objectContaining({ fact: expect.objectContaining({ subjectId: created.row.id }) }),
    );
    // The withdrawal stands.
    expect((await harness.service.listExports(ORG)).map((row) => row.status)).toEqual(["expired"]);
  });

  it("re-emits every withdrawn fact of the run on a retry, so a partial audit loop does not lose one", async () => {
    let failures = 1;
    const seen: string[] = [];
    const audit = vi.fn(async (event: { idempotencyKey: string }) => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("first write failed");
      }
      seen.push(event.idempotencyKey);
    });
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), audit);
    const created = await createFor(harness.service, "run-1");

    // First call: swallowed, nothing recorded at the sink.
    await expect(harness.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(1);
    expect(seen).toEqual([]);

    // Retry: no `ready` rows are left, but the run's withdrawn set is re-emitted — same idempotency key, so the sink
    // records it exactly once.
    await expect(harness.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(0);
    expect(seen).toEqual([`reports.export.revoked:${created.row.id}`]);
  });

  it("recovers a lost fact when the later skip is about a different export of the same run", async () => {
    // The scope of the retry guarantee, exactly: the re-emit is keyed on the **run**, not the export, so a fact lost for
    // export A is recovered by a later call about export B. (A fact lost on the very last call, with no later call for
    // that run, is not recovered — which is why the failure is also counted.)
    const lost: string[] = [];
    let failNext = true;
    const audit = vi.fn(async (event: { idempotencyKey: string }) => {
      if (failNext) {
        failNext = false;
        throw new Error("sink down");
      }
      lost.push(event.idempotencyKey);
    });
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), audit);
    const first = await createFor(harness.service, "run-1", "export-1");
    const second = await createFor(harness.service, "run-1", "export-2");

    // Skip about export A: withdrawn, fact lost.
    await harness.service.expireRunExports(ORG, "run-1", "send-skipped", first.row.id);
    expect(lost).toEqual([]);

    // A later skip about export B: withdraws B and re-emits A's fact too.
    await harness.service.expireRunExports(ORG, "run-1", "send-skipped", second.row.id);
    expect([...lost].sort()).toEqual(
      [`reports.export.revoked:${first.row.id}`, `reports.export.revoked:${second.row.id}`].sort(),
    );
  });

  it("stamps a re-emitted fact with the retry's time and reason — the row cannot remember the original", async () => {
    const facts: Array<{ idempotencyKey: string; occurredAt: Date; reason: string }> = [];
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), async (event) => {
      facts.push(event as unknown as (typeof facts)[number]);
    });
    await createFor(harness.service, "run-1");

    await harness.service.expireRunExports(ORG, "run-1", "send-skipped");
    await harness.service.expireRunExports(ORG, "run-1", "run-cancelled");

    // Two writes for the same fact (the sink keeps the first); the second carries the second call's reason. The exact
    // scope of "no lost fact" is the idempotency key, not the original timestamp.
    expect(facts.map((fact) => fact.reason)).toEqual(["send-skipped", "run-cancelled"]);
    expect(facts[0]?.idempotencyKey).toBe(facts[1]?.idempotencyKey);
  });

  it("notes the absence of an audit sink instead of discarding the fact silently", async () => {
    const harness = serviceWith(dataset({ maxRows: 10 }), memoryRepository(), undefined);
    const created = await createFor(harness.service, "run-1");

    await expect(harness.service.expireRunExports(ORG, "run-1", "send-skipped")).resolves.toBe(1);

    expect(noteSwallowed).toHaveBeenCalledWith(
      "reports.expiry.audit",
      expect.objectContaining({ subjectId: created.row.id, reason: "send-skipped" }),
    );
  });

  it("narrows the withdrawal to one export when the skipped send names it", async () => {
    // A run with two export steps: withdrawing both would break the link of the one whose email was actually delivered.
    const { service } = serviceWith(dataset({ maxRows: 10 }), memoryRepository());
    const first = await createFor(service, "run-1", "export-1");
    const second = await createFor(service, "run-1", "export-2");

    expect(await service.expireRunExports(ORG, "run-1", "send-skipped", first.row.id)).toBe(1);

    const byId = new Map((await service.listExports(ORG)).map((row) => [row.id, row.status]));
    expect(byId.get(first.row.id)).toBe("expired");
    expect(byId.get(second.row.id)).toBe("ready");
  });

  it("exposes the rule as a handler the runner can call from its skip branch", async () => {
    const { service } = await runExport("run-1");
    const handler = createExportExpiryHandler(service);
    await expect(
      handler({ orgId: ORG, workflowRunId: "run-1", reason: "send-skipped" }),
    ).resolves.toEqual({ expired: 1 });
  });
});
