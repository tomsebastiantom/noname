import { describe, expect, it, vi } from "vitest";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunnerPorts } from "./ports";
import { createWorkflowService } from "./service";
import { authorDraft, startByName, workflowIdFor } from "./testing/author";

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
  const draft = await service.createWorkflow("org-1", ACTOR, document);
  if (!draft.ok) throw new Error(JSON.stringify(draft.issues));
  const published = await service.publishWorkflow("org-1", ACTOR, draft.value.id);
  if (!published.ok) throw new Error(published.error);
  const live = published.value.versions.find((version) => version.status === "published");
  if (!live) throw new Error("publish produced no live version");
  return live;
}

describe("workflow service (P1)", () => {
  it("rejects an invalid document at draft time with the validator's issues", async () => {
    const { service } = setup();
    const result = await service.createWorkflow("org-1", ACTOR, {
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
    const firstWorkflow = (await service.listWorkflows("org-1")).find(
      (workflow) => workflow.name === "linear",
    );
    if (!firstWorkflow) throw new Error("workflow missing");
    const second = await service.saveDraft("org-1", ACTOR, firstWorkflow.id, {
      ...linear,
      steps: [...linear.steps, { id: "extra", kind: "end", params: { reason: "v2" } }],
    });
    expect(second.ok).toBe(true);

    const run = await startByName(service, "org-1", ACTOR, {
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

    const result = await startByName(service, "org-1", ACTOR, {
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
    await service.createWorkflow("org-1", ACTOR, linear);

    const result = await startByName(service, "org-1", ACTOR, { name: "linear" });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.status).toBe(404);
  });

  describe("provenance: one origin per workflow family (DECISION-WORKFLOW-AUTHORING-UX D2)", () => {
    const SOURCE = { stateMachine: "cart", stateMachineVersion: 1, event: "PAYMENT_SUCCEEDED" };
    const compiledDocument = { ...linear, name: "cart-payment-succeeded" };

    it("stores the compiler's source on a generated draft and leaves a manual draft null", async () => {
      const { service } = setup();
      const compiled = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      expect(compiled.ok).toBe(true);
      if (compiled.ok) expect(compiled.value.source).toEqual(SOURCE);

      const manual = await service.createWorkflow("org-1", ACTOR, linear);
      expect(manual.ok).toBe(true);
      if (manual.ok) {
        expect(manual.value.source).toBeNull();
        expect(manual.value.versions[0]?.source).toBeNull();
      }
    });

    it("allows the same display name for a manual workflow and a generated one — the ids differ", async () => {
      const { service, store } = setup();
      const compiled = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      if (!compiled.ok) throw new Error("compiled draft was refused");
      const manual = await service.createWorkflow("org-1", ACTOR, compiledDocument);
      expect(manual.ok).toBe(true);
      if (!manual.ok) return;
      expect(manual.value.id).not.toBe(compiled.value.workflowId);
      const workflows = await service.listWorkflows("org-1");
      expect(workflows).toHaveLength(2);
      expect(workflows.every((workflow) => workflow.name === compiledDocument.name)).toBe(true);
      expect(await store.listDocuments("org-1")).toHaveLength(2);
    });

    it("refuses a hand-authored draft saved into a generated workflow", async () => {
      const { service } = setup();
      const compiled = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      if (!compiled.ok) throw new Error("compiled draft was refused");

      const refused = await service.saveDraft("org-1", ACTOR, compiled.value.workflowId, linear);
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("WORKFLOW_COMPILED_FAMILY");
    });

    it("refuses a compiled draft saved into a hand-authored workflow", async () => {
      const { service } = setup();
      const manual = await service.createWorkflow("org-1", ACTOR, linear);
      if (!manual.ok) throw new Error("manual draft was refused");

      const refused = await service.saveGeneratedDraft(
        "org-1",
        ACTOR,
        manual.value.id,
        compiledDocument,
        SOURCE,
      );
      expect(refused.ok).toBe(false);
      if (refused.ok) return;
      expect(refused.status).toBe(409);
      expect(refused.code).toBe("WORKFLOW_HAND_AUTHORED_FAMILY");
    });

    it("is per generated event: another workflow and another org stay independent", async () => {
      const { service } = setup();
      await authorDraft(service, "org-1", ACTOR, compiledDocument, { source: SOURCE });

      const otherEvent = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
        source: { ...SOURCE, event: "CART_ABANDONED" },
      });
      expect(otherEvent.ok).toBe(true);
      const otherOrg = await authorDraft(service, "org-2", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      expect(otherOrg.ok).toBe(true);
    });

    it("refuses a hand publish of a compiled workflow, and a compile publish of a hand-authored one", async () => {
      const { service } = setup();
      const compiled = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
        source: SOURCE,
      });
      if (!compiled.ok) throw new Error("compiled draft was refused");

      const manualPublish = await service.publishWorkflow(
        "org-1",
        ACTOR,
        compiled.value.workflowId,
      );
      expect(manualPublish.ok).toBe(false);
      if (!manualPublish.ok) expect(manualPublish.code).toBe("WORKFLOW_COMPILED_FAMILY");

      const manual = await service.createWorkflow("org-1", ACTOR, linear);
      if (!manual.ok) throw new Error("manual draft was refused");
      const compilePublish = await service.publish("org-1", ACTOR, manual.value.versions[0]!.id, {
        source: SOURCE,
      });
      expect(compilePublish.ok).toBe(false);
      if (!compilePublish.ok) expect(compilePublish.code).toBe("WORKFLOW_HAND_AUTHORED_FAMILY");
    });

    it("publishes a generated draft when the caller names its exact source", async () => {
      const { service } = setup();
      const compiled = await authorDraft(service, "org-1", ACTOR, compiledDocument, {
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

    const started = await startByName(service, "org-1", ACTOR, { name: "waiting" });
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
    const started = await startByName(service, "org-1", ACTOR, { name: "await-pay" });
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

    const first = await startByName(service, "org-1", ACTOR, {
      name: "keyed-pay",
      input: { userId: "u1" },
    });
    const second = await startByName(service, "org-1", ACTOR, {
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
    const started = await startByName(service, "org-1", ACTOR, { name: "waiting" });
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
    const started = await startByName(service, "org-1", ACTOR, { name: "waiting" });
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
    const childWorkflowId = await workflowIdFor(service, "org-1", "child-flow");
    await publish(service, {
      name: "parent-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: childWorkflowId } },
        { id: "done", kind: "end", params: {} },
      ],
    });

    const started = await startByName(service, "org-1", ACTOR, { name: "parent-flow" });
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

  it("refuses to save a workflow step that names a workflow which does not exist in this workspace", async () => {
    const { service } = setup();
    const refused = await service.createWorkflow("org-1", ACTOR, {
      name: "parent-missing",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "call",
          kind: "workflow",
          params: { workflowId: "99999999-9999-4999-8999-999999999999" },
        },
      ],
    });
    expect(refused.ok).toBe(false);
    if (refused.ok) return;
    expect(refused.status).toBe(422);
    expect(refused.issues?.[0]?.code).toBe("unknown_workflow_reference");
    expect(refused.issues?.[0]?.path).toBe("steps[0].params.workflowId");
  });

  it("parks the parent on a callee that waits", async () => {
    const { service } = setup();
    await publish(service, {
      name: "parking-child",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pause", kind: "wait", params: { hours: 1 } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const parkChildId = await workflowIdFor(service, "org-1", "parking-child");
    await publish(service, {
      name: "parent-parks",
      trigger: { event: "order.paid" },
      steps: [{ id: "call", kind: "workflow", params: { workflowId: parkChildId } }],
    });

    // The callee parks, so the parent parks on it: `waiting`, on the call step, with no deadline to poll.
    const parks = await startByName(service, "org-1", ACTOR, { name: "parent-parks" });
    if (!parks.ok) throw new Error(parks.error);
    expect(parks.value.run.status).toBe("waiting");
    expect(parks.value.run.currentStep).toBe("call");
    expect(parks.value.run.nextStepAt).toBeNull();
  });

  it("cancels a run and refuses further resumption", async () => {
    const { service } = setup();
    await publish(service, waiting);
    const started = await startByName(service, "org-1", ACTOR, { name: "waiting" });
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

    const started = await startByName(service, "org-1", ACTOR, {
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

/**
 * Owner decisions of 2026-12-15 (docs/2026-12-15/UX-REVIEW-WORKFLOW-IDENTITY.md): Identity Option A — the workflow id
 * is the identity, the name is a repeatable display label — and save model S1 — one working draft saved in place,
 * Publish freezes the next numbered version. These are the domain rules the HTTP/UI layers rely on.
 */
describe("workflow identity Option A and the one working draft (S1)", () => {
  it("gives two hand-authored workflows the same display label two ids and independent drafts", async () => {
    const { service } = setup();
    const first = await service.createWorkflow("org-1", ACTOR, linear);
    const second = await service.createWorkflow("org-1", ACTOR, linear);
    if (!first.ok || !second.ok) throw new Error("create refused");

    expect(first.value.id).not.toBe(second.value.id);
    expect(first.value.name).toBe(second.value.name);
    const both = await service.listWorkflows("org-1");
    expect(both).toHaveLength(2);
    expect(new Set(both.map((workflow) => workflow.id)).size).toBe(2);

    // Editing one leaves the other alone: the label is not a lookup key.
    const edited = await service.saveDraft("org-1", ACTOR, first.value.id, {
      ...linear,
      description: "only the first",
    });
    if (!edited.ok) throw new Error(edited.error);
    const a = await service.getWorkflow("org-1", first.value.id);
    const b = await service.getWorkflow("org-1", second.value.id);
    if (!a || !b) throw new Error("workflow missing");
    expect(a.versions[0]?.document.description).toBe("only the first");
    expect(b.versions[0]?.document.description).toBeUndefined();
  });

  it("updates the one working draft in place on every save, and only Publish freezes the next version", async () => {
    const { service } = setup();
    const created = await service.createWorkflow("org-1", ACTOR, linear);
    if (!created.ok) throw new Error("create refused");
    const workflowId = created.value.id;
    const draftId = created.value.versions[0]?.id;
    expect(created.value.versions).toHaveLength(1);
    expect(created.value.versions[0]?.status).toBe("draft");

    const saved = await service.saveDraft("org-1", ACTOR, workflowId, {
      ...linear,
      description: "first edit",
    });
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.value.versions).toHaveLength(1);
    expect(saved.value.versions[0]?.id).toBe(draftId);
    expect(saved.value.versions[0]?.version).toBe(1);

    const again = await service.saveDraft("org-1", ACTOR, workflowId, {
      ...linear,
      description: "second edit",
    });
    if (!again.ok) throw new Error(again.error);
    expect(again.value.versions).toHaveLength(1);
    expect(again.value.versions[0]?.id).toBe(draftId);
    expect(again.value.versions[0]?.document.description).toBe("second edit");

    const live = await service.publishWorkflow("org-1", ACTOR, workflowId);
    if (!live.ok) throw new Error(live.error);
    expect(live.value.id).toBe(workflowId);
    expect(live.value.versions.filter((version) => version.status === "draft")).toEqual([]);
    const published = live.value.versions.find((version) => version.status === "published");
    expect(published?.version).toBe(1);
    expect(published?.document.description).toBe("second edit");
    // Publishing froze the draft row itself as the immutable live version.
    expect(published?.id).toBe(draftId);

    // The next edit opens a v2 working draft; v1 is untouched.
    const next = await service.saveDraft("org-1", ACTOR, workflowId, {
      ...linear,
      description: "third edit",
    });
    if (!next.ok) throw new Error(next.error);
    const draft = next.value.versions.find((version) => version.status === "draft");
    expect(draft?.version).toBe(2);
    expect(draft?.id).not.toBe(draftId);
    const stillLive = next.value.versions.find((version) => version.status === "published");
    expect(stillLive?.id).toBe(draftId);
    expect(stillLive?.document.description).toBe("second edit");

    const live2 = await service.publishWorkflow("org-1", ACTOR, workflowId);
    if (!live2.ok) throw new Error(live2.error);
    expect(
      live2.value.versions
        .filter((version) => version.status === "published")
        .map((version) => version.version)
        .sort(),
    ).toEqual([1, 2]);
    expect((await service.listWorkflows("org-1")).length).toBe(1);
  });

  it("starts a run that pins the live version even after a newer version is published", async () => {
    const { service } = setup();
    const created = await service.createWorkflow("org-1", ACTOR, linear);
    if (!created.ok) throw new Error("create refused");
    const workflowId = created.value.id;
    const first = await service.publishWorkflow("org-1", ACTOR, workflowId);
    if (!first.ok) throw new Error(first.error);

    const started = await service.startRun(
      "org-1",
      ACTOR,
      { workflowId, input: { to: "buyer@example.com" } },
      [],
    );
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.workflowId).toBe(workflowId);
    expect(started.value.run.version).toBe(1);

    await service.saveDraft("org-1", ACTOR, workflowId, {
      ...linear,
      steps: [...linear.steps, { id: "extra", kind: "end", params: {} }],
    });
    const second = await service.publishWorkflow("org-1", ACTOR, workflowId);
    if (!second.ok) throw new Error(second.error);
    expect(Math.max(...second.value.versions.map((version) => version.version))).toBe(2);

    // The run read still names the version row it pinned, and a new start picks v2.
    const read = await service.getRun("org-1", started.value.run.id);
    expect(read?.run.version).toBe(1);
    const next = await service.startRun("org-1", ACTOR, { workflowId }, []);
    if (!next.ok) throw new Error(next.error);
    expect(next.value.run.version).toBe(2);
  });
});
