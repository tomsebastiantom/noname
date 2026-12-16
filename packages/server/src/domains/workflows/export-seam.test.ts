import type { PermissionName } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createExportExpiryHandler } from "../reports/export-expiry";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type {
  ExportExpiryHandler,
  ExportHandler,
  WorkflowDocumentRow,
  WorkflowRunnerPorts,
} from "./ports";
import { advance } from "./runner";
import { recordedPermissions } from "./store";

/**
 * C2 — the three inert seams, now live:
 *
 * 1. the export step passes `workflowRunId` (the only link from a file back to its run);
 * 2. a gate-skipped `send` calls the reports withdrawal seam for the export it was carrying;
 * 3. a run records the actor's **vertical** permissions, so `commerce.orders` can pass its dataset gate.
 *
 * Cases 1–3 fail on `675702f1`: the export request had no run id, `executeSend`'s skipped branch never called reports, and
 * the store's read filter dropped every vertical key (`filter(isPermissionKey)`).
 */
const ORG = "org-1";
const T0 = new Date("2026-12-05T12:00:00.000Z");

function definition(document: WorkflowDocument): WorkflowDocumentRow {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    orgId: ORG,
    name: document.name,
    version: 1,
    status: "published",
    document,
    createdBy: "admin",
    createdAt: T0,
    publishedAt: T0,
    source: null,
  };
}

function ports(skipped = false): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () =>
      skipped
        ? { deliveryId: "", jobId: "", skipped: true, reason: "suppressed", channel: "email" }
        : { deliveryId: "delivery-1" },
    ),
    audienceMemberships: vi.fn(async () => []),
  };
}

async function start(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  document: WorkflowDocument,
  actorPermissions: readonly PermissionName[] = [],
) {
  return store.createRun({
    orgId: ORG,
    definitionId: definition(document).id,
    name: document.name,
    version: 1,
    driver: "durable",
    currentStep: document.steps[0]?.id ?? null,
    input: { to: "buyer@example.com" },
    actorPermissions,
  });
}

function exportHandler(): ExportHandler {
  return async (request) => ({
    exportId: request.idempotencyKey.replace(":", "-"),
    downloadUrl: "/api/reports/download/x",
    rowCount: 3,
    expiresAt: "2026-12-06T00:00:00.000Z",
  });
}

const exportThenSend: WorkflowDocument = {
  name: "export-then-send",
  trigger: { event: "order.paid" },
  steps: [
    { id: "report", kind: "export", params: { dataset: "commerce.orders" } },
    { id: "hello", kind: "send", params: { trigger: "welcome" } },
    { id: "done", kind: "end", params: {} },
  ],
};

describe("the two halves of the seam fit without a cast", () => {
  it("accepts reports' factory as this domain's expiry handler", async () => {
    // Compile-time (this assignment) plus runtime (the call). The composition root wires the two with one line; if the
    // port shapes drift, this fails here instead of at the integrator's merge.
    const handler: ExportExpiryHandler = createExportExpiryHandler({
      expireRunExports: async () => 0,
    });

    await expect(
      handler({ orgId: ORG, workflowRunId: "run-1", reason: "send-skipped", exportId: "exp-1" }),
    ).resolves.toEqual({ expired: 0 });
  });
});

describe("C2: recorded permissions keep both vocabularies", () => {
  it("keeps kernel and vertical names and drops junk", () => {
    expect(
      recordedPermissions([
        "runtime:read",
        "commerce:orders_view",
        "not a permission",
        "a:b:c",
        "",
        42,
        null,
      ]),
    ).toEqual(["runtime:read", "commerce:orders_view"]);
  });

  it("reads a run's stored vertical grant back instead of erasing it", () => {
    // This is the exact regression: the Postgres adapter used `.filter(isPermissionKey)`, so a run that recorded
    // `commerce:orders_view` read back as a run that held nothing and every export of `commerce.orders` failed closed.
    expect(recordedPermissions(["runtime:define", "commerce:orders_view"])).toContain(
      "commerce:orders_view",
    );
  });
});

describe("C2: the export step names its run and its actor's vertical keys", () => {
  it("passes workflowRunId and the run's full permission list to the seam", async () => {
    const store = createMemoryWorkflowStore();
    const exportStep = vi.fn(exportHandler());
    const document: WorkflowDocument = {
      name: "export-only",
      trigger: { event: "order.paid" },
      steps: [
        { id: "report", kind: "export", params: { dataset: "commerce.orders" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const run = await start(store, document, ["workflow:export", "commerce:orders_view"]);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      export: exportStep,
    });

    expect(result.status).toBe("done");
    expect(exportStep).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: ORG,
        dataset: "commerce.orders",
        idempotencyKey: `${run.id}:report`,
        workflowRunId: run.id,
        actorPermissions: ["workflow:export", "commerce:orders_view"],
      }),
    );
  });
});

describe("C2: a skipped send withdraws the export it carried", () => {
  it("calls the reports seam with the run, the reason and the one export it can name", async () => {
    const store = createMemoryWorkflowStore();
    const exportExpiry = vi.fn(async () => ({ expired: 1 }));
    const run = await start(store, exportThenSend, ["workflow:export"]);

    const result = await advance(run, definition(exportThenSend), {
      store,
      ports: ports(true),
      now: () => T0,
      export: vi.fn(exportHandler()),
      exportExpiry,
    });

    expect(result.status).toBe("done");
    expect(exportExpiry).toHaveBeenCalledTimes(1);
    expect(exportExpiry).toHaveBeenCalledWith({
      orgId: ORG,
      workflowRunId: run.id,
      reason: "send-skipped",
      exportId: result.facts.report && (result.facts.report as { exportId: string }).exportId,
    });
    const skipped = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "send_skipped",
    );
    expect(skipped?.payload.exportExpiry).toEqual({ expired: 1 });
  });

  it("withdraws nothing when the run has two exports and the send cannot name one", async () => {
    const store = createMemoryWorkflowStore();
    const exportExpiry = vi.fn(async () => ({ expired: 2 }));
    const document: WorkflowDocument = {
      name: "two-exports",
      trigger: { event: "order.paid" },
      steps: [
        { id: "first", kind: "export", params: { dataset: "commerce.orders" } },
        { id: "second", kind: "export", params: { dataset: "audiences.members" } },
        { id: "hello", kind: "send", params: { trigger: "welcome" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const run = await start(store, document, ["workflow:export"]);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(true),
      now: () => T0,
      export: vi.fn(exportHandler()),
      exportExpiry,
    });

    // Withdrawing every ready export would break a link the other send may already have delivered
    // (`reports/export-expiry.ts`). The honest answer is "undetermined", recorded on the timeline.
    expect(exportExpiry).not.toHaveBeenCalled();
    const skipped = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "send_skipped",
    );
    expect(skipped?.payload.exportExpiry).toEqual({ undetermined: ["first", "second"] });
  });

  it("does not call the seam when the skipped send carried no export at all", async () => {
    const store = createMemoryWorkflowStore();
    const exportExpiry = vi.fn(async () => ({ expired: 0 }));
    const document: WorkflowDocument = {
      name: "no-export",
      trigger: { event: "order.paid" },
      steps: [
        { id: "hello", kind: "send", params: { trigger: "welcome" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const run = await start(store, document, ["workflow:export"]);

    await advance(run, definition(document), {
      store,
      ports: ports(true),
      now: () => T0,
      exportExpiry,
    });

    expect(exportExpiry).not.toHaveBeenCalled();
  });

  it("records `not-configured` when the withdrawal seam is not wired, instead of staying silent", async () => {
    const store = createMemoryWorkflowStore();
    const run = await start(store, exportThenSend, ["workflow:export"]);

    // No `exportExpiry` supplied: the deployment has not wired the reports seam (the state of this branch until the
    // integrator applies the handoff). A PII file that stays downloadable must not be an untold story.
    const result = await advance(run, definition(exportThenSend), {
      store,
      ports: ports(true),
      now: () => T0,
      export: exportHandler(),
    });

    expect(result.status).toBe("done");
    const skipped = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "send_skipped",
    );
    expect(skipped?.payload.exportExpiry).toEqual({ skipped: "not-configured" });
  });

  it("records a withdrawal failure on the timeline instead of failing the run", async () => {
    const store = createMemoryWorkflowStore();
    const exportExpiry = vi.fn(async () => {
      throw new Error("object storage unavailable");
    });
    const run = await start(store, exportThenSend, ["workflow:export"]);

    const result = await advance(run, definition(exportThenSend), {
      store,
      ports: ports(true),
      now: () => T0,
      export: vi.fn(exportHandler()),
      exportExpiry,
    });

    // COMMS-005 §3: the skip is not a failure, so a reports hiccup must not turn it into one — but a file that stays
    // downloadable is a data-protection fact, so it is visible rather than swallowed.
    expect(result.status).toBe("done");
    const skipped = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "send_skipped",
    );
    expect(skipped?.payload.exportExpiry).toEqual({ error: "object storage unavailable" });
  });
});
