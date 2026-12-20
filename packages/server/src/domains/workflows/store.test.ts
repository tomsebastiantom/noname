import { describe, expect, it } from "vitest";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";

const document: WorkflowDocument = {
  name: "store-test",
  trigger: { event: "store.request" },
  steps: [{ id: "done", kind: "end", params: {} }],
};

async function waitingRun(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  orgId: string,
  dueAt: Date,
) {
  const owner = await store.createWorkflow({
    orgId,
    name: document.name,
    document,
    createdBy: "admin",
  });
  const definition = (await store.listDocumentVersions(orgId, owner.id))[0]!;
  const run = await store.createRun({
    orgId,
    workflowId: definition.workflowId,
    definitionId: definition.id,
    name: document.name,
    version: 1,
    driver: "durable",
    currentStep: "done",
    input: {},
  });
  await store.saveRun({ ...run, status: "waiting", nextStepAt: dueAt });
  return run;
}

describe("workflow store: claim fairness and retention", () => {
  it("caps one tenant's share of a claim batch so a backfill cannot own the tick", async () => {
    const store = createMemoryWorkflowStore();
    const due = new Date("2026-01-01T00:00:00Z");
    for (let index = 0; index < 6; index += 1) await waitingRun(store, "org-a", due);
    for (let index = 0; index < 2; index += 1) await waitingRun(store, "org-b", due);

    const claimed = await store.claimDueRuns(new Date("2026-01-02T00:00:00Z"), 10, 60_000, 3);
    const byOrg = claimed.reduce<Record<string, number>>((totals, run) => {
      totals[run.orgId] = (totals[run.orgId] ?? 0) + 1;
      return totals;
    }, {});

    expect(byOrg["org-a"]).toBe(3);
    expect(byOrg["org-b"]).toBe(2);
    expect(claimed).toHaveLength(5);
  });

  it("interleaves tenant rank so a heavy tenant cannot take the batch while a light tenant is due", async () => {
    const store = createMemoryWorkflowStore();
    const due = new Date("2026-01-01T00:00:00Z");
    for (let index = 0; index < 50; index += 1) await waitingRun(store, "org-heavy", due);
    await waitingRun(store, "org-light", due);

    const claimed = await store.claimDueRuns(new Date("2026-01-02T00:00:00Z"), 10, 60_000, 20);
    const byOrg = claimed.reduce<Record<string, number>>((totals, run) => {
      totals[run.orgId] = (totals[run.orgId] ?? 0) + 1;
      return totals;
    }, {});

    expect(claimed).toHaveLength(10);
    // Rank 1 of each tenant comes first: the light tenant's only due run is in the batch.
    expect(byOrg["org-light"]).toBe(1);
    expect(byOrg["org-heavy"]).toBe(9);
    // Oldest-due within the org is selected first (all same due here, so order is creation).
    const heavyOrder = claimed
      .filter((run) => run.orgId === "org-heavy")
      .map((run) => run.startedAt.getTime());
    expect(heavyOrder).toEqual([...heavyOrder].sort((a, b) => a - b));
  });

  it("releases a limiter-denied claim back to waiting with the CAS lease token", async () => {
    const store = createMemoryWorkflowStore();
    const due = new Date("2026-01-01T00:00:00Z");
    await waitingRun(store, "org-a", due);
    const [claimed] = await store.claimDueRuns(new Date("2026-01-02T00:00:00Z"), 1, 60_000, 3);
    if (!claimed) throw new Error("expected a claim");
    const resumeAt = new Date("2026-01-02T00:00:30Z");
    expect(await store.releaseClaim("org-a", claimed.id, "wrong-token", resumeAt)).toBe(false);
    expect(await store.releaseClaim("org-a", claimed.id, claimed.leaseToken ?? "", resumeAt)).toBe(
      true,
    );
    const released = await store.getRun("org-a", claimed.id);
    expect(released).toMatchObject({
      status: "waiting",
      nextStepAt: resumeAt,
      leaseToken: null,
    });
  });

  it("reports the waiting backlog with the oldest deadline", async () => {
    const store = createMemoryWorkflowStore();
    const past = new Date("2026-01-01T00:00:00Z");
    const future = new Date("2026-06-01T00:00:00Z");
    await waitingRun(store, "org-a", past);
    await waitingRun(store, "org-a", future);

    const backlog = await store.backlog("org-a", new Date("2026-02-01T00:00:00Z"));
    expect(backlog).toEqual({
      waiting: 2,
      due: 1,
      oldestWaitingAt: past,
      parkedOnChild: 0,
      parkedOnAgent: 0,
    });
  });

  it("scopes the waiting backlog to the caller's org", async () => {
    const store = createMemoryWorkflowStore();
    const past = new Date("2026-01-01T00:00:00Z");
    await waitingRun(store, "org-a", past);
    await waitingRun(store, "org-b", past);
    await waitingRun(store, "org-b", past);

    await expect(store.backlog("org-a", new Date("2026-02-01T00:00:00Z"))).resolves.toEqual({
      waiting: 1,
      due: 1,
      oldestWaitingAt: past,
      parkedOnChild: 0,
      parkedOnAgent: 0,
    });
  });

  it("purges a finished run and its events, and leaves live runs alone", async () => {
    const store = createMemoryWorkflowStore();
    const finished = await waitingRun(store, "org-a", new Date("2026-01-01T00:00:00Z"));
    await store.appendEvent(finished.id, { type: "finished", stepId: "done", payload: {} });
    await store.saveRun({
      ...finished,
      status: "done",
      finishedAt: new Date("2026-01-05T00:00:00Z"),
    });
    const stillWaiting = await waitingRun(store, "org-a", new Date("2026-06-01T00:00:00Z"));

    const purged = await store.purgeFinishedBefore(new Date("2026-02-01T00:00:00Z"), 10);

    expect(purged).toEqual({ runs: 1, events: 1 });
    expect(await store.getRun("org-a", finished.id)).toBeNull();
    expect(await store.getRun("org-a", stillWaiting.id)).not.toBeNull();
    expect(await store.listEvents("org-a", finished.id)).toEqual([]);
  });
});
