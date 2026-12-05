import { describe, expect, it } from "vitest";
import type { AudienceMemberRowSource } from "../audiences/read-audience-member-rows";
import type { OrderRowSource } from "../commerce/read-order-rows";
import type { DeliveryRowSource } from "../notifications/read-delivery-rows";
import { MAX_REPORT_ROWS } from "./dataset-sources";
import {
  createDefaultDatasetRegistry,
  FORMS_SUBMISSIONS_DATASET,
  type SubmissionRowSource,
} from "./datasets";
import type {
  DatasetRegistry,
  NewReportExport,
  ReportExportDTO,
  ReportExportRepository,
} from "./ports";
import { createReportsService } from "./service";
import { createMemoryObjectStorage } from "./storage";

/**
 * The registry, RFC-REPORTS-001 §5: "the entire attack surface, in one file, reviewable in one sitting".
 *
 * These cases pin the properties the RFC buys with the registry — one permission table with a PII class and a cap per
 * dataset — and the cap itself, through the real service, because the cap is enforced by `service.createExport` asking
 * for `maxRows + 1` and the dataset source honouring that bound.
 */
const ORG = "org-1";
/**
 * Every permission the four datasets need, split the way `@noname/auth` splits them.
 *
 * `commerce:orders_view` lives in the **vertical** set on purpose: putting it in the kernel list would be the exact
 * bypass the grant shape exists to prevent, and every cap case below would then be proving the hole rather than the rule.
 */
const ANALYST_GRANT = {
  permissions: ["content:draft_write", "tenant:manage", "analytics:view"],
  verticalPermissions: ["commerce:orders_view"],
} as const;

function memoryRepository(): ReportExportRepository & { rows: ReportExportDTO[] } {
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

/** `count` rows of the shape each source promises, so a cap test is about the bound and not about the data. */
function sources(count: number): Parameters<typeof createDefaultDatasetRegistry>[0] {
  const submissions: SubmissionRowSource = {
    async form() {
      return { fields: [{ key: "name", label: "Name" }] };
    },
    async rows(_orgId, _formId, limit) {
      return Array.from({ length: Math.min(count, limit) }, (_, index) => ({
        id: `submission-${index}`,
        createdAt: new Date("2026-11-24T12:00:00.000Z"),
        status: "submitted",
        data: { name: `Row ${index}` },
      }));
    },
  };
  const orders: OrderRowSource = {
    async rows({ limit }) {
      return Array.from({ length: Math.min(count, limit) }, (_, index) => ({
        orderRef: `order-${index}`,
        occurredAt: new Date("2026-11-24T12:00:00.000Z"),
        paymentRef: `payment-${index}`,
        paymentStatus: "paid",
        fulfillmentStatus: "unfulfilled",
        amountMinor: 100,
        currency: "CAD",
        minorUnitExponent: 2,
        lineItemCount: 0,
        detailCompleteness: "complete",
        machineInstanceId: `cart-${index}`,
        correlationId: `cart-${index}`,
      }));
    },
  };
  const audienceMembers: AudienceMemberRowSource = {
    async audience() {
      return { key: "vip", status: "active", activeVersion: 1 };
    },
    async rows({ limit }) {
      return Array.from({ length: Math.min(count, limit) }, (_, index) => ({
        userId: `user-${index}`,
        audienceKey: "vip",
        assignedAt: new Date("2026-11-20T09:00:00.000Z"),
        expiresAt: null,
        revokedAt: null,
        definitionVersion: 1,
        sourceActivityId: `activity-${index}`,
      }));
    },
  };
  const deliveries: DeliveryRowSource = {
    async rows({ limit }) {
      return Array.from({ length: Math.min(count, limit) }, (_, index) => ({
        id: `delivery-${index}`,
        createdAt: new Date("2026-11-24T12:00:00.000Z"),
        channel: "email",
        provider: "ses",
        purpose: "transactional",
        status: "delivered",
        trigger: "order.shipped",
        templateId: "shipping",
        attemptCount: 1,
        sentAt: null,
        queuedAt: null,
      }));
    },
  };
  return {
    submissions,
    orders,
    audienceMembers,
    deliveries,
    now: () => new Date("2026-12-05T00:00:00.000Z"),
  };
}

/** The filter each dataset needs before it will resolve at all. */
const REQUIRED_FILTERS: Record<string, Record<string, string>> = {
  [FORMS_SUBMISSIONS_DATASET]: { formId: "form-1" },
  "commerce.orders": {},
  "audiences.members": { audienceKey: "vip" },
  "comms.deliveries": {},
};

function serviceWith(registry: DatasetRegistry) {
  const repository = memoryRepository();
  const storage = createMemoryObjectStorage();
  const service = createReportsService({ repository, storage, registry });
  return { service, repository, storage };
}

describe("the dataset registry (RFC-REPORTS-001 §5)", () => {
  it("registers exactly the four RFC datasets, each with a permission, a PII class and a cap", () => {
    const registry = createDefaultDatasetRegistry(sources(0));

    expect(
      registry
        .list()
        .map((dataset) => dataset.key)
        .sort(),
    ).toEqual(["audiences.members", "commerce.orders", "comms.deliveries", "forms.submissions"]);
    expect(
      Object.fromEntries(registry.list().map((dataset) => [dataset.key, dataset.permission])),
    ).toEqual({
      "forms.submissions": "content:draft_write",
      // The vertical's own key, not a kernel substitute — the same gate the evidence API uses for the same rows.
      "commerce.orders": "commerce:orders_view",
      "audiences.members": "tenant:manage",
      "comms.deliveries": "analytics:view",
    });
    expect(
      Object.fromEntries(registry.list().map((dataset) => [dataset.key, dataset.pii])),
    ).toEqual({
      // The file is the contact list / free-text answers.
      "forms.submissions": "high",
      "audiences.members": "high",
      // Per-subject operational records with no address column.
      "commerce.orders": "medium",
      "comms.deliveries": "medium",
    });
    for (const dataset of registry.list()) {
      expect(dataset.maxRows).toBeGreaterThan(0);
      expect(Number.isSafeInteger(dataset.maxRows)).toBe(true);
    }
  });

  it("keeps every cap inside the ceiling the read ports honour", () => {
    // The read ports take the caller's `limit` as given (the service asks for `cap + 1`), so nothing below them bounds
    // the page any more. That is deliberate — a hard-coded clamp duplicated the caps and would silently truncate the day
    // one was raised past it — which makes this assertion the guard: a cap above MAX_REPORT_ROWS means a single export
    // could materialise a file nobody size-checked.
    const registry = createDefaultDatasetRegistry(sources(0));
    for (const dataset of registry.list()) {
      expect(dataset.maxRows).toBeLessThanOrEqual(MAX_REPORT_ROWS);
    }
    expect(
      Object.fromEntries(registry.list().map((dataset) => [dataset.key, dataset.maxRows])),
    ).toEqual({
      "forms.submissions": 10_000,
      "commerce.orders": 10_000,
      "audiences.members": MAX_REPORT_ROWS,
      "comms.deliveries": 10_000,
    });
  });

  for (const key of [
    FORMS_SUBMISSIONS_DATASET,
    "commerce.orders",
    "audiences.members",
    "comms.deliveries",
  ]) {
    it(`${key}: exports exactly its cap and refuses one row more, naming the cap`, async () => {
      const dataset = createDefaultDatasetRegistry(sources(0)).get(key);
      if (!dataset) throw new Error(`${key} is not registered`);

      const atCap = serviceWith(createDefaultDatasetRegistry(sources(dataset.maxRows)));
      const exact = await atCap.service.createExport(
        ORG,
        "user-1",
        { dataset: key, filters: REQUIRED_FILTERS[key] },
        ANALYST_GRANT,
      );
      expect(exact.rowCount).toBe(dataset.maxRows);

      const over = serviceWith(createDefaultDatasetRegistry(sources(dataset.maxRows + 1)));
      await expect(
        over.service.createExport(
          ORG,
          "user-1",
          { dataset: key, filters: REQUIRED_FILTERS[key] },
          ANALYST_GRANT,
        ),
      ).rejects.toMatchObject({
        code: "EXPORT_TOO_LARGE",
        httpStatus: 413,
        message: expect.stringContaining(String(dataset.maxRows)),
      });
      // No file is written for a refused export: a 413 with an object in storage is a leak with an error code.
      expect(over.storage.files.size).toBe(0);
    });
  }

  it("refuses a dataset permission the actor does not hold, at run time", async () => {
    const { service, storage } = serviceWith(createDefaultDatasetRegistry(sources(0)));

    // `commerce.orders` requires the vertical key; holding every kernel key on the list is not enough, and neither is a
    // kernel list that happens to *spell* the vertical name (the vocabulary decides which set is read).
    const kernelOnly = {
      permissions: ["content:draft_write", "tenant:manage", "analytics:view"],
    } as const;
    await expect(
      service.createExport(ORG, "user-1", { dataset: "commerce.orders", filters: {} }, kernelOnly),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });
    expect(storage.files.size).toBe(0);

    // The vertical key is what unlocks it, and it unlocks it through the vertical field.
    await expect(
      service.createExport(
        ORG,
        "user-1",
        { dataset: "commerce.orders", filters: {} },
        ANALYST_GRANT,
      ),
    ).resolves.toMatchObject({ dataset: "commerce.orders" });
  });
});

describe("forms.submissions status filter", () => {
  const dataset = (rows: SubmissionRowSource["rows"]) =>
    createDefaultDatasetRegistry({
      submissions: { form: async () => ({ fields: [{ key: "name", label: "Name" }] }), rows },
    });

  it("filters a complete page, because the source was exhausted", async () => {
    const { service } = serviceWith(
      dataset(async () => [
        { id: "a", createdAt: new Date(), status: "spam", data: { name: "=" } },
        { id: "b", createdAt: new Date(), status: "submitted", data: {} },
      ]),
    );
    const row = await service.createExport(
      ORG,
      "user-1",
      { dataset: FORMS_SUBMISSIONS_DATASET, filters: { formId: "form-1", status: "spam" } },
      ANALYST_GRANT,
    );
    expect(row.rowCount).toBe(1);
  });

  it("refuses instead of shipping a short file when the filter cannot be applied inside the cap", async () => {
    // The 12 000-submission scenario, in the tree so it is reproducible: two `spam` rows exist, one inside the newest
    // `cap + 1` window and one older. On `5a656f9f` the export contained **1 of 2** matching rows and said nothing
    // (measured: `1 of 2 matching rows exported (12000 submissions, cap 10001)`); here the filter cannot be completed
    // inside the bound, so the export refuses rather than shipping a file that looks complete and is not.
    const TOTAL = 12_000;
    const { service, storage } = serviceWith(
      // Newest-first, like `formSubmissionsRepository.exportRows` (order by created_at desc, limited).
      dataset(async (_orgId, _formId, limit) =>
        Array.from({ length: TOTAL }, (_, index) => ({
          id: `s-${index}`,
          createdAt: new Date(Date.UTC(2026, 10, 24, 0, 0, index % 60, index)),
          status: index === 5_000 || index === 11_500 ? "spam" : "submitted",
          data: { name: `row ${index}` },
        })).slice(0, limit),
      ),
    );

    await expect(
      service.createExport(
        ORG,
        "user-1",
        { dataset: FORMS_SUBMISSIONS_DATASET, filters: { formId: "form-1", status: "spam" } },
        ANALYST_GRANT,
      ),
    ).rejects.toMatchObject({ code: "EXPORT_FILTER_INCOMPLETE", httpStatus: 409 });
    expect(storage.files.size).toBe(0);
  });

  it("tells the operator there is no narrowing axis, instead of advising a range that does not exist", async () => {
    const { service } = serviceWith(
      dataset(async (_orgId, _formId, limit) =>
        Array.from({ length: limit }, (_, index) => ({
          id: `s-${index}`,
          createdAt: new Date(),
          status: "submitted",
          data: { name: "x" },
        })),
      ),
    );

    // Over the cap with no filter: the 413 must not say "narrow the range" — this dataset has no range.
    await expect(
      service.createExport(
        ORG,
        "user-1",
        { dataset: FORMS_SUBMISSIONS_DATASET, filters: { formId: "form-1" } },
        ANALYST_GRANT,
      ),
    ).rejects.toMatchObject({
      code: "EXPORT_TOO_LARGE",
      message: expect.stringContaining("no filter that narrows the set"),
    });
  });
});
