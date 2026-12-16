import { describe, expect, it, vi } from "vitest";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService } from "./service";

const T0 = new Date("2026-11-26T12:00:00.000Z");
const ACTOR = { kind: "human" as const, id: "admin-1" };

function ports(): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
  };
}

const linear = {
  name: "linear",
  trigger: { event: "order.paid" },
  steps: [
    { id: "send", kind: "send", params: { trigger: "review.request" } },
    { id: "done", kind: "end", params: {} },
  ],
};

const waiting = {
  name: "waiting",
  trigger: { event: "order.paid" },
  steps: [
    { id: "pause", kind: "wait", params: { hours: 1 } },
    { id: "done", kind: "end", params: {} },
  ],
};

function setup(now: () => Date = () => T0) {
  const store = createMemoryWorkflowStore();
  const service = createWorkflowService({ store, ports: ports(), now });
  return { store, service };
}

async function publish(service: ReturnType<typeof setup>["service"], document: unknown) {
  const draft = await service.createDraft("org-1", ACTOR, document);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const published = await service.publish("org-1", ACTOR, draft.value.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

describe("workflow service (P1)", () => {
  it("rejects an invalid document at draft time with the validator's issues", async () => {
    const { service } = setup();
    const result = await service.createDraft("org-1", ACTOR, {
      name: "bad",
      trigger: { event: "order.paid" },
      steps: [{ id: "a", kind: "sned", params: { trigger: "review.request" } }],
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.issues?.[0]?.closest).toBe("send");
  });

  it("versions definitions and runs the latest published one", async () => {
    const { service } = setup();
    const first = await publish(service, linear);
    expect(first.version).toBe(1);

    // A second draft exists but is not published: the run must pin v1.
    const second = await service.createDraft("org-1", ACTOR, {
      ...linear,
      steps: [...linear.steps, { id: "extra", kind: "end", params: { reason: "v2" } }],
    });
    expect(second.ok).toBe(true);

    const run = await service.startRun("org-1", ACTOR, {
      name: "linear",
      input: { to: "buyer@example.com" },
    });

    expect(run.ok).toBe(true);
    if (!run.ok) return;
    expect(run.value.run.version).toBe(1);
    expect(run.value.run.status).toBe("done");
    expect(
      run.value.events.some((event) => event.type === "step_completed" && event.stepId === "send"),
    ).toBe(true);
  });

  it("rejects an inline run that would park, before creating a run", async () => {
    const { service } = setup();
    await publish(service, waiting);

    const result = await service.startRun("org-1", ACTOR, {
      name: "waiting",
      driver: "inline",
    });

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(422);
    expect(result.issues?.[0]?.code).toBe("inline_driver_cannot_block");
  });

  it("refuses to start a workflow that is not published", async () => {
    const { service } = setup();
    await service.createDraft("org-1", ACTOR, linear);

    const result = await service.startRun("org-1", ACTOR, { name: "linear" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
  });

  describe("provenance: one origin per workflow family (DECISION-WORKFLOW-AUTHORING-UX D2)", () => {
    const SOURCE = { stateMachine: "cart", stateMachineVersion: 1, event: "PAYMENT_SUCCEEDED" };
    const compiledDocument = { ...linear, name: "cart-payment-succeeded" };

    it("stores the compiler's source on a compiled draft and leaves a manual draft null", async () => {
      const { service } = setup();
      const compiled = await service.createDraft("org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) expect(compiled.value.source).toEqual(SOURCE);

      const manual = await service.createDraft("org-1", ACTOR, linear);
      expect(manual.ok).toBe(true);
      if (manual.ok) expect(manual.value.source).toBeNull();
    });

    it("refuses a manual draft in a family that has a compiled version", async () => {
      const { service, store } = setup();
      await service.createDraft("org-1", ACTOR, compiledDocument, { source: SOURCE });

      const refused = await service.createDraft("org-1", ACTOR, compiledDocument);
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("WORKFLOW_COMPILED_FAMILY");
      expect(await store.listDocuments("org-1")).toHaveLength(1);
    });

    it("refuses a compiled draft in a family that has a hand-authored version", async () => {
      const { service, store } = setup();
      await service.createDraft("org-1", ACTOR, linear);

      const refused = await service.createDraft("org-1", ACTOR, linear, { source: SOURCE });
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("WORKFLOW_HAND_AUTHORED_FAMILY");
      expect(await store.listDocuments("org-1")).toHaveLength(1);
    });

    it("is per name, not per tenant: another family stays free and another org stays isolated", async () => {
      const { service } = setup();
      await service.createDraft("org-1", ACTOR, compiledDocument, { source: SOURCE });

      const otherName = await service.createDraft("org-1", ACTOR, {
        ...linear,
        name: "order-thanks",
      });
      expect(otherName.ok).toBe(true);
      const otherOrg = await service.createDraft("org-2", ACTOR, compiledDocument);
      expect(otherOrg.ok).toBe(true);
    });

    it("refuses a hand publish of a compiled draft, and a compile publish of a hand-authored draft", async () => {
      const { service } = setup();
      const compiled = await service.createDraft("org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      if (!compiled.ok) throw new Error("compiled draft was refused");

      const manualPublish = await service.publish("org-1", ACTOR, compiled.value.id);
      expect(manualPublish.ok).toBe(false);
      if (!manualPublish.ok) expect(manualPublish.code).toBe("WORKFLOW_COMPILED_FAMILY");

      const manual = await service.createDraft("org-1", ACTOR, linear);
      if (!manual.ok) throw new Error("manual draft was refused");
      const compilePublish = await service.publish("org-1", ACTOR, manual.value.id, {
        source: SOURCE,
      });
      expect(compilePublish.ok).toBe(false);
      if (!compilePublish.ok) expect(compilePublish.code).toBe("WORKFLOW_HAND_AUTHORED_FAMILY");
    });

    it("publishes a compiled draft when the caller names its exact source", async () => {
      const { service } = setup();
      const compiled = await service.createDraft("org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      if (!compiled.ok) throw new Error("compiled draft was refused");

      const published = await service.publish("org-1", ACTOR, compiled.value.id, {
        source: SOURCE,
      });
      expect(published.ok).toBe(true);
      if (published.ok) {
        expect(published.value.status).toBe("published");
        expect(published.value.source).toEqual(SOURCE);
      }
    });
  });

  it("resumes only a waiting run, and only when due", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore();
    const service = createWorkflowService({ store, ports: ports(), now: () => now });
    await publish(service, waiting);

    const started = await service.startRun("org-1", ACTOR, { name: "waiting" });
    expect(started.ok).toBe(true);
    if (!started.ok) return;
    expect(started.value.run.status).toBe("waiting");
    const runId = started.value.run.id;

    // Not due yet: the sweep leaves it alone.
    expect(await service.resumeDue()).toEqual({ resumed: 0, failed: 0 });

    // A second resume of a non-waiting run is refused (here: still waiting but not due is a manual
    // resume, which the API allows; the sweep is the deadline-driven path).
    now = new Date(T0.getTime() + 2 * 3_600_000);
    expect(await service.resumeDue()).toEqual({ resumed: 1, failed: 0 });

    const done = await service.getRun("org-1", runId);
    expect(done?.run.status).toBe("done");

    const again = await service.resumeRun("org-1", runId);
    expect(again.ok).toBe(false);
    if (again.ok) return;
    expect(again.status).toBe(409);
  });

  it("delivers an event to a waiting run exactly once", async () => {
    const { service } = setup();
    const awaiting = {
      name: "await-pay",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { days: 1 } } },
        { id: "done", kind: "end", params: { reason: "paid" } },
      ],
    };
    await publish(service, awaiting);
    const started = await service.startRun("org-1", ACTOR, { name: "await-pay" });
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");

    const delivered = await service.deliverEvent("org-1", "payment.succeeded", { amount: 42 });
    expect(delivered).toEqual({ delivered: 1, failed: 0 });

    const view = await service.getRun("org-1", started.value.run.id);
    expect(view?.run.status).toBe("done");
    expect(view?.run.facts.pay).toEqual({
      event: "payment.succeeded",
      payload: { amount: 42 },
    });

    // The run is no longer waiting, so a redelivered event has nothing to resolve.
    const again = await service.deliverEvent("org-1", "payment.succeeded", {});
    expect(again.delivered).toBe(0);
  });

  it("delivers a keyed event only to the run that owns the key", async () => {
    const { service } = setup();
    const keyed = {
      name: "keyed-pay",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "pay",
          kind: "await",
          params: {
            event: "payment.succeeded",
            timeout: { days: 1 },
            correlationKey: "input.userId",
          },
        },
        { id: "done", kind: "end", params: { reason: "paid" } },
      ],
    };
    await publish(service, keyed);

    const first = await service.startRun("org-1", ACTOR, {
      name: "keyed-pay",
      input: { userId: "u1" },
    });
    const second = await service.startRun("org-1", ACTOR, {
      name: "keyed-pay",
      input: { userId: "u2" },
    });
    if (!first.ok || !second.ok) throw new Error("expected both runs to start");

    const delivered = await service.deliverEvent("org-1", "payment.succeeded", { amount: 1 }, "u1");
    expect(delivered).toEqual({ delivered: 1, failed: 0 });
    expect((await service.getRun("org-1", first.value.run.id))?.run.status).toBe("done");
    expect((await service.getRun("org-1", second.value.run.id))?.run.status).toBe("waiting");

    // An unkeyed event must not resolve keyed waits: "someone paid" is not "this customer paid".
    const unkeyed = await service.deliverEvent("org-1", "payment.succeeded", {});
    expect(unkeyed).toEqual({ delivered: 0, failed: 0 });
  });

  it("lets only one caller claim a waiting run", async () => {
    const { service } = setup();
    await publish(service, waiting);
    const started = await service.startRun("org-1", ACTOR, { name: "waiting" });
    if (!started.ok) throw new Error(started.error);

    const [first, second] = await Promise.all([
      service.resumeRun("org-1", started.value.run.id),
      service.resumeRun("org-1", started.value.run.id),
    ]);

    expect([first.ok, second.ok].filter(Boolean)).toHaveLength(1);
  });

  it("returns a run whose lease expired to waiting", async () => {
    const { store, service } = setup();
    await publish(service, waiting);
    const started = await service.startRun("org-1", ACTOR, { name: "waiting" });
    if (!started.ok) throw new Error(started.error);

    const claimed = await store.claimRun("org-1", started.value.run.id, T0, 1);
    expect(claimed).not.toBeNull();
    if (!claimed) return;
    // A worker that died: its lease is in the past and nobody completed the run.
    await store.saveRun({ ...claimed, leaseExpiresAt: new Date(T0.getTime() - 1) });

    expect(await store.reclaimExpiredLeases(T0)).toBe(1);
    const after = await store.getRun("org-1", started.value.run.id);
    expect(after?.status).toBe("waiting");
    expect(after?.leaseToken).toBeNull();
  });

  it("runs a published callee as a linked child run with its version pinned", async () => {
    const { service, store } = setup();
    await publish(service, {
      name: "child-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "mark", kind: "transform", params: { expr: "'ok'" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    await publish(service, {
      name: "parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { name: "child-flow" } },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const started = await service.startRun("org-1", ACTOR, { name: "parent-flow" });
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("done");

    const childRef = started.value.run.facts.call as {
      runId: string;
      status: string;
      facts: Record<string, unknown>;
    };
    expect(childRef.status).toBe("done");
    expect(childRef.facts.mark).toBe("ok");

    const child = await store.getRun("org-1", childRef.runId);
    expect(child?.parentRunId).toBe(started.value.run.id);
    expect(child?.parentStepId).toBe("call");
    expect(child?.version).toBe(1);
  });

  it("parks the parent on a callee that waits, and still refuses one that does not exist", async () => {
    const { service } = setup();
    await publish(service, {
      name: "parking-child",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pause", kind: "wait", params: { hours: 1 } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    await publish(service, {
      name: "parent-parks",
      trigger: { event: "order.paid" },
      steps: [{ id: "call", kind: "workflow", params: { name: "parking-child" } }],
    });

    // The callee parks, so the parent parks on it: `waiting`, on the call step, with no deadline to poll.
    const parks = await service.startRun("org-1", ACTOR, { name: "parent-parks" });
    if (!parks.ok) throw new Error(parks.error);
    expect(parks.value.run.status).toBe("waiting");
    expect(parks.value.run.currentStep).toBe("call");
    expect(parks.value.run.nextStepAt).toBeNull();

    await publish(service, {
      name: "parent-missing",
      trigger: { event: "order.paid" },
      steps: [{ id: "call", kind: "workflow", params: { name: "does-not-exist" } }],
    });
    const missing = await service.startRun("org-1", ACTOR, { name: "parent-missing" });
    if (!missing.ok) throw new Error(missing.error);
    expect(missing.value.run.status).toBe("failed");
    // The refusal is now a coded NotFoundError (SRV-C-05): the run records "Published workflow not found: does-not-exist".
    expect(missing.value.run.error).toContain("Published workflow not found");
  });

  it("cancels a run and refuses further resumption", async () => {
    const { service } = setup();
    await publish(service, waiting);
    const started = await service.startRun("org-1", ACTOR, { name: "waiting" });
    if (!started.ok) throw new Error(started.error);

    const cancelled = await service.cancelRun("org-1", ACTOR, started.value.run.id);
    expect(cancelled.ok).toBe(true);
    if (!cancelled.ok) return;
    expect(cancelled.value.run.status).toBe("cancelled");

    const resume = await service.resumeRun("org-1", started.value.run.id);
    expect(resume.ok).toBe(false);
  });

  it("does not expose the runner's foreach cursor as a run fact", async () => {
    // The cursor is engine state stored in the same jsonb as the facts; the read view is what a client or an operator
    // sees, so reserved keys are stripped there and the stored row keeps them for the resume.
    const { store, service } = setup();
    await publish(service, {
      name: "loop-wait",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "people",
          kind: "foreach",
          params: {
            over: "input.people",
            steps: [
              {
                id: "note",
                kind: "send",
                params: { trigger: "welcome", to: "facts.item.email" },
              },
              { id: "pause", kind: "wait", params: { seconds: 60 } },
            ],
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const started = await service.startRun("org-1", ACTOR, {
      name: "loop-wait",
      input: { people: [{ email: "a@example.com" }] },
    });
    if (!started.ok) throw new Error(started.error);

    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.facts).not.toHaveProperty("__foreachCursor");
    // The stored row still carries it: that is what a resume reads.
    const stored = await store.getRun("org-1", started.value.run.id);
    expect(stored?.facts).toHaveProperty("__foreachCursor");
  });
});
