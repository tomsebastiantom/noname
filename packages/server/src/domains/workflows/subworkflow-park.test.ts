import { describe, expect, it, vi } from "vitest";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts, WorkflowRunRow } from "./ports";
import { advance, readSubWorkflowLink, SUBFLOW_LINK_FACT } from "./runner";
import { createWorkflowService, type WorkflowService } from "./service";

/**
 * A4 (`subworkflow-park`, RFC-WORKFLOW-004 §7's second recorded gap).
 *
 * A `workflow` step whose callee parks must park the **parent** with an explicit link to the child run, and the child's
 * terminal state must drive the parent — no polling. These cases fail on `a7e98d60`, where `runSubWorkflow` validated the
 * callee with the inline driver (so every parking callee was refused at call time) and the runner failed a `waiting`
 * child with "… parks; a blocking sub-workflow is not supported yet".
 *
 * The model under test:
 *
 * - the child is an ordinary durable run (`driver: "durable"`) that parks on its own `wait`/`await`;
 * - the parent parks on the child with `next_step_at = null` (nothing polls it) and a link in `facts.__subWorkflow`;
 * - the child's terminal transition (push) claims the waiting parent with the run lease and advances it once;
 * - `resumeDue()` also settles a parent whose push was lost in a crash (the recovery half) through the same CAS.
 */
const ORG = "org-1";
const ACTOR = "admin-1";
const T0 = new Date("2026-12-07T12:00:00.000Z");
const HOUR = 3_600_000;

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

interface Harness {
  store: ReturnType<typeof createMemoryWorkflowStore>;
  service: WorkflowService;
  runnerPorts: WorkflowRunnerPorts;
  now: () => Date;
  advanceTo: (at: Date) => void;
}

function setup(): Harness {
  let now = T0;
  const store = createMemoryWorkflowStore();
  const runnerPorts = ports();
  const service = createWorkflowService({ store, ports: runnerPorts, now: () => now });
  return {
    store,
    service,
    runnerPorts,
    now: () => now,
    advanceTo: (at: Date) => {
      now = at;
    },
  };
}

async function publish(service: WorkflowService, document: WorkflowDocument) {
  const draft = await service.createDraft(ORG, ACTOR, document);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const published = await service.publish(ORG, ACTOR, draft.value.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

/** The child a parked parent is waiting on, read through the one link the engine records. */
async function linkedChild(
  store: Harness["store"],
  parent: WorkflowRunRow,
): Promise<WorkflowRunRow> {
  const stored = await store.getRun(ORG, parent.id);
  if (!stored?.currentStep) throw new Error("parent has no current step");
  const read = readSubWorkflowLink(stored.facts, stored.currentStep);
  if (read.state !== "ok") throw new Error(`no child link on step ${stored.currentStep}`);
  const child = await store.getRun(ORG, read.link.childRunId);
  if (!child) throw new Error("linked child run is missing");
  return child;
}

async function startParent(
  harness: Harness,
  name = "parent-flow",
): Promise<{ parent: WorkflowRunRow; child: WorkflowRunRow }> {
  const started = await harness.service.startRun(ORG, ACTOR, { name }, []);
  if (!started.ok) throw new Error(started.error);
  return {
    parent: started.value.run,
    child: await linkedChild(harness.store, started.value.run),
  };
}

const childAwaiting: WorkflowDocument = {
  name: "child-await",
  trigger: { event: "order.paid" },
  steps: [
    { id: "paid", kind: "await", params: { event: "payment.succeeded", timeout: { hours: 1 } } },
    { id: "note", kind: "transform", params: { expr: "'child-done'" } },
    { id: "done", kind: "end", params: {} },
  ],
};

const childTimesOutThenFails: WorkflowDocument = {
  name: "child-timeout-fail",
  trigger: { event: "order.paid" },
  steps: [
    { id: "paid", kind: "await", params: { event: "payment.succeeded", timeout: { hours: 1 } } },
    // No recipient resolves after the timeout: the child fails for a reason of its own, on its own tick.
    { id: "boom", kind: "send", params: { trigger: "receipt", to: "facts.missing.recipient" } },
    { id: "done", kind: "end", params: {} },
  ],
};

function parentCalling(child: string): WorkflowDocument {
  return {
    name: "parent-flow",
    trigger: { event: "order.paid" },
    steps: [
      { id: "call", kind: "workflow", params: { name: child } },
      { id: "after", kind: "transform", params: { expr: "'parent-done'" } },
      { id: "done", kind: "end", params: {} },
    ],
  };
}

describe("A4: a callee that parks parks the parent, and its terminal state drives the parent", () => {
  it("parks the parent on the child with an explicit link and no deadline to poll", async () => {
    const harness = setup();
    const childDefinition = await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));

    const started = await harness.service.startRun(ORG, ACTOR, { name: "parent-flow" }, []);
    if (!started.ok) throw new Error(started.error);
    const parent = started.value.run;

    // The parent is waiting *on the call step*, with no deadline and no awaited event: nothing scans it, nothing polls.
    expect(parent.status).toBe("waiting");
    expect(parent.currentStep).toBe("call");
    expect(parent.nextStepAt).toBeNull();
    expect(parent.awaitedEvent).toBeNull();

    // The engine link (parent facts) and the operator link (parked event) name the same child run.
    const stored = await harness.store.getRun(ORG, parent.id);
    const read = readSubWorkflowLink(stored?.facts ?? {}, "call");
    if (read.state !== "ok") throw new Error("expected a saved child link");
    const child = await harness.store.getRun(ORG, read.link.childRunId);
    expect(child?.status).toBe("waiting");
    expect(child?.parentRunId).toBe(parent.id);
    expect(child?.parentStepId).toBe("call");
    // The callee's published version is pinned onto the child at call time, not re-resolved on resume.
    expect(child?.version).toBe(childDefinition.version);
    expect(child?.driver).toBe("durable");

    const parked = started.value.events.find((event) => event.type === "parked");
    expect(parked?.payload.subWorkflow).toEqual({ runId: child?.id, name: "child-await" });
    expect(parked?.payload.nextStepAt).toBeNull();

    // The runner's bookkeeping is not a fact an operator recorded.
    expect(parent.facts[SUBFLOW_LINK_FACT]).toBeUndefined();
    expect((await harness.service.getRun(ORG, parent.id))?.run.facts).not.toHaveProperty(
      SUBFLOW_LINK_FACT,
    );

    // Nothing polls the child: the sweep has no due work and no stranded parent while the child is not terminal.
    expect(await harness.service.resumeDue()).toEqual({ resumed: 0, failed: 0 });
    expect((await harness.store.getRun(ORG, parent.id))?.status).toBe("waiting");
  });

  it("continues the parent exactly once when an event makes the child terminal", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent, child } = await startParent(harness);

    const delivered = await harness.service.deliverEvent(ORG, "payment.succeeded", { amount: 42 });
    expect(delivered).toEqual({ delivered: 1, failed: 0 });

    const view = await harness.service.getRun(ORG, parent.id);
    expect(view?.run.status).toBe("done");
    // The normal continuation ran, and the child's result is the step's fact.
    expect(view?.run.facts.after).toBe("parent-done");
    expect(view?.run.facts.call).toMatchObject({
      runId: child.id,
      status: "done",
      facts: { note: "child-done" },
    });
    expect((await harness.service.getRun(ORG, child.id))?.run.status).toBe("done");

    const events = await harness.store.listEvents(ORG, parent.id);
    expect(events.filter((event) => event.type === "finished")).toHaveLength(1);
    expect(
      events.filter((event) => event.type === "step_completed" && event.stepId === "call"),
    ).toHaveLength(1);

    // A redelivered event resolves nothing, and the sweep has no stranded parent left to settle.
    expect(await harness.service.deliverEvent(ORG, "payment.succeeded", {})).toEqual({
      delivered: 0,
      failed: 0,
    });
    expect(await harness.service.resumeDue()).toEqual({ resumed: 0, failed: 0 });
    expect(
      (await harness.store.listEvents(ORG, parent.id)).filter((event) => event.type === "finished"),
    ).toHaveLength(1);
  });

  it("fails the parent with the child's reason when the child fails after its timeout", async () => {
    const harness = setup();
    await publish(harness.service, childTimesOutThenFails);
    await publish(harness.service, parentCalling("child-timeout-fail"));
    const { parent, child } = await startParent(harness, "parent-flow");

    expect(child.status).toBe("waiting");
    harness.advanceTo(new Date(T0.getTime() + 2 * HOUR));
    await harness.service.resumeDue();

    const childAfter = await harness.store.getRun(ORG, child.id);
    expect(childAfter?.status).toBe("failed");
    expect(childAfter?.error).toContain("resolved to nothing");

    const parentAfter = await harness.service.getRun(ORG, parent.id);
    expect(parentAfter?.run.status).toBe("failed");
    // The child's own reason is the parent's failure — a parent cannot claim a different explanation.
    expect(parentAfter?.run.error).toContain("child-timeout-fail");
    expect(parentAfter?.run.error).toContain("resolved to nothing");
    const failedEvent = (await harness.store.listEvents(ORG, parent.id)).find(
      (event) => event.type === "failed",
    );
    expect(failedEvent?.payload.error).toContain("resolved to nothing");
  });

  it("cancels the parent when the child is cancelled, and cancels the child when the parent is", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent, child } = await startParent(harness);

    // child → parent: the child's cancellation is a terminal state, so the parent is cancelled by the same rule.
    const cancelled = await harness.service.cancelRun(ORG, ACTOR, child.id);
    expect(cancelled.ok).toBe(true);
    const parentAfter = await harness.service.getRun(ORG, parent.id);
    expect(parentAfter?.run.status).toBe("cancelled");
    const cancelledEvent = (await harness.store.listEvents(ORG, parent.id)).find(
      (event) => event.type === "cancelled",
    );
    expect(cancelledEvent?.payload.reason).toContain("was cancelled");

    // parent → child: a cancelled parent must not leave a live child behind that would later settle a dead parent.
    const second = await harness.service.startRun(ORG, ACTOR, { name: "parent-flow" }, []);
    if (!second.ok) throw new Error(second.error);
    const secondChild = await linkedChild(harness.store, second.value.run);
    const parentCancelled = await harness.service.cancelRun(ORG, ACTOR, second.value.run.id);
    expect(parentCancelled.ok).toBe(true);
    expect((await harness.store.getRun(ORG, secondChild.id))?.status).toBe("cancelled");
  });

  it("recovers a crash between the child's terminal write and the parent advance, advancing once", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent, child } = await startParent(harness);

    // Simulate the crash window: the child reaches `done` through the runner alone, so the parent's push never ran.
    const storedChild = await harness.store.getRun(ORG, child.id);
    const childDefinition = await harness.store.getDefinition(ORG, child.definitionId);
    if (!storedChild || !childDefinition)
      throw new Error("expected the child run and its definition");
    const doneChild = await advance(storedChild, childDefinition, {
      store: harness.store,
      ports: harness.runnerPorts,
      now: harness.now,
      resume: { reason: "event", payload: { amount: 1 } },
    });
    expect(doneChild.status).toBe("done");
    expect((await harness.store.getRun(ORG, parent.id))?.status).toBe("waiting");

    // Two sweep ticks at once: the recovery query sees the same stranded parent, the claim CAS lets one advance it.
    const [first, second] = await Promise.all([
      harness.service.resumeDue(),
      harness.service.resumeDue(),
    ]);
    expect([first, second].map((result) => result.resumed).reduce((a, b) => a + b, 0)).toBe(1);

    const parentAfter = await harness.service.getRun(ORG, parent.id);
    expect(parentAfter?.run.status).toBe("done");
    expect(parentAfter?.run.facts.after).toBe("parent-done");
    const parentEvents = await harness.store.listEvents(ORG, parent.id);
    expect(parentEvents.filter((event) => event.type === "finished")).toHaveLength(1);
    expect(
      parentEvents.filter((event) => event.type === "step_completed" && event.stepId === "call"),
    ).toHaveLength(1);
    // The settlement names its cause: `child`, not a deadline that never existed.
    const resumed = parentEvents.find((event) => event.type === "resumed");
    expect(resumed?.payload.reason).toBe("child");
  });

  it("refuses a manual resume while the child is not terminal, and never starts a second child", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent, child } = await startParent(harness);

    const resumed = await harness.service.resumeRun(ORG, parent.id);
    expect(resumed.ok).toBe(false);
    if (resumed.ok) return;
    expect(resumed.status).toBe(409);
    expect(resumed.error).toContain(`waiting for child run ${child.id}`);

    // Still exactly one child for the step, still the same one: the refusal cannot fork the call.
    const again = await linkedChild(harness.store, parent);
    expect(again.id).toBe(child.id);
    expect((await harness.store.listRuns(ORG, { limit: 100, offset: 0 })).total).toBe(2);
  });

  it("still refuses a self-call at publish", async () => {
    const harness = setup();
    const result = await harness.service.createDraft(ORG, ACTOR, {
      name: "self-call",
      trigger: { event: "order.paid" },
      steps: [{ id: "call", kind: "workflow", params: { name: "self-call" } }],
    });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues?.map((issue) => issue.message).join(" ")).toContain("cannot call itself");
  });

  it("still refuses the depth-5 limit (the seventh run in a chain)", async () => {
    const harness = setup();
    // w0 → w1 → … → w6: the sixth nested call is the one the cap refuses.
    for (let index = 0; index <= 6; index += 1) {
      const document: WorkflowDocument =
        index === 6
          ? {
              name: "chain-6",
              trigger: { event: "order.paid" },
              steps: [{ id: "done", kind: "end", params: {} }],
            }
          : {
              name: `chain-${index}`,
              trigger: { event: "order.paid" },
              steps: [
                { id: "call", kind: "workflow", params: { name: `chain-${index + 1}` } },
                { id: "done", kind: "end", params: {} },
              ],
            };
      await publish(harness.service, document);
    }

    const started = await harness.service.startRun(ORG, ACTOR, { name: "chain-0" }, []);
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("failed");
    expect(started.value.run.error).toContain("depth limit 5");

    // Six runs exist (chain-0 … chain-5); the refused callee (chain-6) was never created.
    const runs = await harness.store.listRuns(ORG, { limit: 100, offset: 0 });
    expect(runs.total).toBe(6);
    expect(runs.runs.some((run) => run.name === "chain-6")).toBe(false);
  });

  it("keeps the inline driver refusing what parks: a wait, and a callee that waits", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));

    // The inline parent's own document has no blocking step, so the refusal happens at the call, where the callee is known.
    const parentInline = await harness.service.startRun(
      ORG,
      ACTOR,
      { name: "parent-flow", driver: "inline" },
      [],
    );
    if (!parentInline.ok) throw new Error(parentInline.error);
    expect(parentInline.value.run.status).toBe("failed");
    expect(parentInline.value.run.error).toContain("cannot run as a sub-workflow");
    expect(parentInline.value.run.error).toContain("inline driver");

    // And the inline driver itself still rejects a wait/await at start time (RFC-002 acceptance 7).
    const direct = await harness.service.startRun(
      ORG,
      ACTOR,
      { name: "child-await", driver: "inline" },
      [],
    );
    expect(direct.ok).toBe(false);
    if (direct.ok) return;
    expect(direct.status).toBe(422);
    expect(direct.issues?.[0]?.code).toBe("inline_driver_cannot_block");
  });

  it("keeps a retried call starting a fresh child after the child failed", async () => {
    // The v1 retry semantics must survive the new park: a step whose attempts are not exhausted starts a new child on the
    // next attempt (the failed child is a spent attempt, not an idempotency violation), while a settled link is never replayed.
    const harness = setup();
    await publish(harness.service, childTimesOutThenFails);
    await publish(harness.service, {
      name: "parent-retries",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "call",
          kind: "workflow",
          params: { name: "child-timeout-fail" },
          retry: { attempts: 2 },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const started = await harness.service.startRun(ORG, ACTOR, { name: "parent-retries" }, []);
    if (!started.ok) throw new Error(started.error);
    const parent = started.value.run;
    const firstChild = await linkedChild(harness.store, parent);

    // The child times out and fails; the parent's first attempt fails, so the step parks for its retry.
    harness.advanceTo(new Date(T0.getTime() + 2 * HOUR));
    await harness.service.resumeDue();
    expect((await harness.store.getRun(ORG, firstChild.id))?.status).toBe("failed");
    const retrying = await harness.store.getRun(ORG, parent.id);
    expect(retrying?.status).toBe("waiting");
    expect(retrying?.facts.call).toEqual({ retries: 1 });
    expect(readSubWorkflowLink(retrying?.facts ?? {}, "call")).toEqual({ state: "absent" });

    // The retry runs: a fresh child is started and parks, and the parent parks on the new one.
    harness.advanceTo(new Date(T0.getTime() + 2 * HOUR + 60_000));
    await harness.service.resumeDue();
    const retried = await harness.store.getRun(ORG, parent.id);
    expect(retried?.status).toBe("waiting");
    const secondChild = await linkedChild(harness.store, retried as WorkflowRunRow);
    expect(secondChild.id).not.toBe(firstChild.id);
    expect(secondChild.status).toBe("waiting");
    expect((await harness.store.listRuns(ORG, { limit: 100, offset: 0 })).total).toBe(3);
  });

  it("advances the parent once when an event and a deadline sweep race for the same child", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent, child } = await startParent(harness);

    // Make the child due *and* deliver its event in the same tick: the child's lease lets exactly one path advance it
    // (both continuations are the same step), and the parent's settlement goes through the same claim CAS either way.
    harness.advanceTo(new Date(T0.getTime() + 2 * HOUR));
    const [delivered, swept] = await Promise.all([
      harness.service.deliverEvent(ORG, "payment.succeeded", { amount: 1 }),
      harness.service.resumeDue(),
    ]);
    expect(delivered.failed).toBe(0);
    // The child was advanced exactly once; which path won is the scheduler's business, not a correctness property.
    expect(delivered.delivered + swept.resumed).toBeGreaterThanOrEqual(1);

    expect((await harness.service.getRun(ORG, parent.id))?.run.status).toBe("done");
    expect((await harness.service.getRun(ORG, child.id))?.run.status).toBe("done");
    const parentEvents = await harness.store.listEvents(ORG, parent.id);
    expect(parentEvents.filter((event) => event.type === "finished")).toHaveLength(1);
    expect(
      parentEvents.filter((event) => event.type === "step_completed" && event.stepId === "call"),
    ).toHaveLength(1);
  });

  it("fails a parent whose linked child run is gone instead of waiting forever", async () => {
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent } = await startParent(harness);

    // Retention/hand deletion removed the child row: the parked parent's link names a run that no longer exists.
    const stored = await harness.store.getRun(ORG, parent.id);
    if (!stored) throw new Error("expected the parent run");
    await harness.store.saveRun({
      ...stored,
      facts: {
        [SUBFLOW_LINK_FACT]: {
          call: { childRunId: "00000000-0000-4000-8000-000000000000", name: "child-await" },
        },
      },
    });

    await harness.service.resumeDue();

    const parentAfter = await harness.service.getRun(ORG, parent.id);
    expect(parentAfter?.run.status).toBe("failed");
    expect(parentAfter?.run.error).toContain("Child workflow run not found");
  });

  it("makes a reclaimed run due again instead of stranding a crashed tick", async () => {
    // The child→parent park is only one crash window. The runner clears `next_step_at` when it starts a tick, so a worker
    // that dies mid-advance leaves a `running` row that reclaim turns back to `waiting` with no deadline — stranded.
    const harness = setup();
    await publish(harness.service, childAwaiting);
    await publish(harness.service, parentCalling("child-await"));
    const { parent } = await startParent(harness);

    const claimed = await harness.store.claimRun(ORG, parent.id, T0, 1_000);
    expect(claimed).not.toBeNull();
    if (!claimed) return;
    // The runner's first save of a tick: running, no deadline.
    await harness.store.saveRun({ ...claimed, nextStepAt: null });

    expect(await harness.store.reclaimExpiredLeases(new Date(T0.getTime() + 2_000))).toBe(1);
    const reclaimed = await harness.store.getRun(ORG, parent.id);
    expect(reclaimed?.status).toBe("waiting");
    expect(reclaimed?.nextStepAt?.getTime()).toBe(T0.getTime() + 2_000);
    // ... and the due-run scanner now sees it.
    const due = await harness.store.claimDueRuns(new Date(T0.getTime() + 3_000), 10, 1_000);
    expect(due.map((run) => run.id)).toContain(parent.id);
  });
});
