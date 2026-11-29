import { describe, expect, it } from "vitest";
import type {
  NewReportExport,
  ReportDataset,
  ReportExportDTO,
  ReportExportRepository,
} from "./ports";
import { createReportsService } from "./service";

const PERMS = ["content:draft_write"] as ReportDataset["permission"][];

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
    permission: "content:draft_write" as ReportDataset["permission"],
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

function serviceWith(rowsDataset = dataset(), repo = memoryRepository()) {
  const storage = createMemoryObjectStorage();
  const service = createReportsService({
    repository: repo,
    storage,
    registry: {
      get: (key) => (key === "test.rows" ? rowsDataset : undefined),
      list: () => [rowsDataset],
    },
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
