import { describe, expect, it, vi } from "vitest";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowTestService } from "./testing/author";

/**
 * A scoped delivery resolves **its workflow's** waits and nobody else's (A3).
 *
 * The hole this closes is silent: `deliverEvent(orgId, event, …)` resolved every waiting run in the tenant that
 * named the event, so a credential minted for `order-thanks` could advance `welcome-series` — a cross-workflow
 * action under a perfectly valid signature. The narrowing had to reach the query, not the route: the fan-out
 * happens in the service (and in a worker for the queue path), so a route-level filter would only cover half.
 */

const T0 = new Date("2026-11-26T12:00:00.000Z");
const ACTOR = { kind: "human" as const, id: "admin-1" };

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

/** A workflow that parks on an external event — the shape a delivery resolves. */
function awaiting(name: string) {
  return {
    name,
    trigger: { event: "order.paid" },
    steps: [
      { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { days: 5 } } },
      { id: "done", kind: "end", params: {} },
    ],
  };
}

async function setup() {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowTestService({ store, ports: ports(), now: () => T0 });
  for (const name of ["order-thanks", "welcome-series"]) {
    const created = await service.createWorkflow("org-1", ACTOR, awaiting(name));
    if (!created.ok) throw new Error(JSON.stringify(created.issues));
    const draft = { ok: true as const, value: created.value.versions[0]! };
    const published = await service.publish("org-1", ACTOR, draft.value.id);
    if (!published.ok) throw new Error(published.error);
    const run = await service.startRun("org-1", ACTOR, { workflowId: created.value.id }, []);
    if (!run.ok) throw new Error(run.error);
  }
  return { store, service };
}

describe("workflow-scoped event delivery", () => {
  it("advances only the named workflow's waiting runs", async () => {
    const { service } = await setup();

    const delivered = await service.deliverEvent(
      "org-1",
      "payment.succeeded",
      {},
      null,
      50,
      (await service.listWorkflows("org-1")).find((workflow) => workflow.name === "order-thanks")!
        .id,
    );
    expect(delivered).toEqual({ delivered: 1, failed: 0 });

    const runs = await service.listRuns("org-1", {}, { limit: 50, position: null });
    const byName = new Map(runs.items.map((run) => [run.name, run.status]));
    // `order-thanks` was resolved and ran to its end step; `welcome-series` is untouched and still parked.
    expect(byName.get("order-thanks")).toBe("done");
    expect(byName.get("welcome-series")).toBe("waiting");
  });

  it("leaves every workflow's run settled for a tenant-wide delivery (a session's path)", async () => {
    const { service } = await setup();

    const delivered = await service.deliverEvent("org-1", "payment.succeeded", {}, null, 50);
    expect(delivered).toEqual({ delivered: 2, failed: 0 });

    const runs = await service.listRuns("org-1", {}, { limit: 50, position: null });
    expect(runs.items.every((run) => run.status === "done")).toBe(true);
  });

  it("matches a workflow name that has no waiting run without advancing another", async () => {
    const { service } = await setup();

    const delivered = await service.deliverEvent(
      "org-1",
      "payment.succeeded",
      {},
      null,
      50,
      "no-such-flow",
    );
    expect(delivered).toEqual({ delivered: 0, failed: 0 });

    const runs = await service.listRuns("org-1", {}, { limit: 50, position: null });
    expect(runs.items.every((run) => run.status === "waiting")).toBe(true);
  });

  it("does not cross the tenant boundary, even with a workflow name", async () => {
    const { service } = await setup();

    const delivered = await service.deliverEvent(
      "org-2",
      "payment.succeeded",
      {},
      null,
      50,
      (await service.listWorkflows("org-1")).find((workflow) => workflow.name === "order-thanks")!
        .id,
    );
    expect(delivered).toEqual({ delivered: 0, failed: 0 });
  });
});
