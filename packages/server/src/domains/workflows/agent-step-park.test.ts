import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { DomainError, ValidationError } from "../../kernel/errors/domain-error";
import { createTraceStore, type TraceObservation } from "../traces";
import { AGENT_LINK_FACT, agentStepChildRunId, readAgentLink } from "./agent-step";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunRow } from "./ports";
import { createWorkflowService, type WorkflowService } from "./service";
import { createFakeAgentStep, type FakeAgentStep } from "./testing/agent-step";

const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };
const T0 = new Date("2026-12-19T12:00:00.000Z");
const MINUTE = 60_000;

function parentDocument(
  options: {
    timeout?: { minutes: number };
    continueOnDenial?: boolean;
    retryAfterFailure?: boolean;
    retryAttempts?: number;
    catchTarget?: string;
  } = {},
): WorkflowDocument {
  const agentStep: Record<string, unknown> = {
    id: "draft",
    kind: "agent",
    params: {
      agentType: "site_builder",
      prompt: "Draft the landing page",
      input: { targetLocale: "en" },
      ...(options.timeout ? { timeout: options.timeout } : {}),
      ...(options.continueOnDenial ? { continueOnDenial: true } : {}),
      ...(options.retryAfterFailure ? { retryAfterFailure: true } : {}),
    },
    ...(options.retryAttempts ? { retry: { attempts: options.retryAttempts } } : {}),
    ...(options.catchTarget ? { catch: options.catchTarget } : {}),
  };
  return {
    name: "agent-parent",
    trigger: { event: "order.paid" },
    steps: [
      agentStep as never,
      ...(options.catchTarget
        ? [
            {
              id: "recover",
              kind: "transform" as const,
              params: { expr: "'recovered'" },
            },
          ]
        : []),
      { id: "after", kind: "transform", params: { expr: "'parent-done'" } },
      { id: "done", kind: "end", params: {} },
    ],
  };
}

async function publish(service: WorkflowService, document: WorkflowDocument) {
  const created = await service.createWorkflow(ORG, ACTOR, document);
  if (!created.ok) throw new Error(JSON.stringify(created.issues));
  const draft = created.value.versions.find((version) => version.status === "draft");
  if (!draft) throw new Error("created workflow has no working draft");
  const published = await service.publish(ORG, ACTOR, draft.id);
  if (!published.ok) throw new Error(published.error);
  return published.value;
}

interface Harness {
  store: ReturnType<typeof createMemoryWorkflowStore>;
  fake: FakeAgentStep;
  service: WorkflowService;
  traces?: ReturnType<typeof createTraceStore>;
  now: () => Date;
  advanceTo: (at: Date) => void;
  start: (document?: WorkflowDocument) => Promise<WorkflowRunRow>;
}

function setup(
  options: { traceSink?: (observations: readonly TraceObservation[]) => Promise<void> } = {},
): Harness {
  let now = T0;
  const store = createMemoryWorkflowStore({ now: () => now });
  const fake = createFakeAgentStep();
  const traces = options.traceSink
    ? createTraceStore({
        sink: { append: options.traceSink },
        flushIntervalMs: 0,
      })
    : undefined;
  const service = createWorkflowService({
    store,
    ports: { notify: vi.fn(async () => ({ deliveryId: "delivery-1" })) },
    now: () => now,
    agentStep: fake.handler,
    ...(traces ? { traces } : {}),
  });
  return {
    store,
    fake,
    service,
    ...(traces ? { traces } : {}),
    now: () => now,
    advanceTo: (at) => {
      now = at;
    },
    async start(document = parentDocument()) {
      const workflow = await publish(service, document);
      const started = await service.startRun(ORG, ACTOR, { workflowId: workflow.workflowId }, [
        PERMISSIONS.CONTENT_DRAFT_WRITE,
      ]);
      if (!started.ok) throw new Error(started.error);
      return (await store.getRun(ORG, started.value.run.id)) ?? started.value.run;
    },
  };
}

async function linkedChild(
  harness: Harness,
  parent: WorkflowRunRow,
): Promise<{ link: ReturnType<typeof readAgentLink>; childId: string }> {
  const stored = await harness.store.getRun(ORG, parent.id);
  if (!stored?.currentStep) throw new Error("parent has no current step");
  const link = readAgentLink(stored.facts, stored.currentStep);
  if (link.state !== "ok") throw new Error("parent has no agent link");
  return { link, childId: link.link.childRunId };
}

describe("AR-D1: the workflow agent step parks on a real child and wakes once", () => {
  it("parks the parent with an explicit link, no deadline and a trace shared with the child", async () => {
    const harness = setup();
    const parent = await harness.start();
    expect(parent.status).toBe("waiting");
    expect(parent.currentStep).toBe("draft");
    expect(parent.nextStepAt).toBeNull();
    expect(parent.awaitedEvent).toBeNull();

    const { link, childId } = await linkedChild(harness, parent);
    if (link.state !== "ok") throw new Error("expected a saved agent link");
    const child = harness.fake.children.get(childId);
    expect(child).toBeDefined();
    expect(child?.agentType).toBe("site_builder");
    expect(child?.prompt).toBe("Draft the landing page");
    expect(child?.input).toEqual({ targetLocale: "en" });
    expect(child?.actorPermissions).toEqual([PERMISSIONS.CONTENT_DRAFT_WRITE]);
    // One trace: the child root context shares the step trace and is parented at the step span.
    expect(child?.trace?.traceId).toBe(link.link.trace.traceId);
    expect(child?.trace?.parentSpanId).toBe(link.link.trace.spanId);
    expect(link.link.trace.runId).toBe(parent.id);
    expect(link.link.trace.rootRunId).toBe(parent.id);

    const events = await harness.store.listEvents(ORG, parent.id);
    const parked = events.find((event) => event.type === "parked");
    expect(parked?.payload.agent).toMatchObject({
      runId: childId,
      agentType: "site_builder",
      traceId: link.link.trace.traceId,
      spanId: link.link.trace.spanId,
    });
    expect(parked?.payload.nextStepAt).toBeNull();
    // Reserved bookkeeping never reaches the read view.
    expect((await harness.service.getRun(ORG, parent.id))?.run.facts).not.toHaveProperty(
      AGENT_LINK_FACT,
    );

    // Nothing polls the child; it is counted as parked-on-child, not as due.
    expect(await harness.service.resumeDue()).toEqual({ resumed: 0, failed: 0 });
    expect(await harness.service.backlog(ORG)).toMatchObject({
      waiting: 1,
      due: 0,
      parkedOnChild: 0,
      parkedOnAgent: 1,
    });
    expect((await harness.service.getRun(ORG, parent.id))?.waitingOn).toEqual({
      kind: "agent",
      childRunId: childId,
      reason: "running",
    });
  });

  it("starts exactly one child for (parentRunId, stepId) across a retried dispatch", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    // Simulate a crash after the child was created and before the parent's link was written.
    const stored = await harness.store.getRun(ORG, parent.id);
    if (!stored) throw new Error("parent missing");
    const { [AGENT_LINK_FACT]: _links, ...facts } = stored.facts;
    await harness.store.saveRun({ ...stored, facts });

    const resumed = await harness.service.resumeRun(ORG, parent.id);
    expect(resumed.ok).toBe(true);
    const after = await harness.store.getRun(ORG, parent.id);
    expect(after?.status).toBe("waiting");
    const again = await linkedChild(harness, parent);
    expect(again.childId).toBe(childId);
    expect(harness.fake.creates).toHaveLength(1);
  });

  it("continues the parent exactly once when the child completes; duplicate wake is a no-op", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    harness.fake.complete(childId, { summary: "drafted", drafts: 1 });

    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: true });
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    expect(after?.run.facts.after).toBe("parent-done");
    expect(after?.run.facts.draft).toMatchObject({
      runId: childId,
      output: { summary: "drafted", drafts: 1 },
      draftIds: [],
    });
    expect(after?.run.facts).not.toHaveProperty(AGENT_LINK_FACT);

    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: false });
    const events = await harness.store.listEvents(ORG, parent.id);
    expect(events.filter((event) => event.type === "finished")).toHaveLength(1);
    expect(
      events.filter((event) => event.type === "step_completed" && event.stepId === "draft"),
    ).toHaveLength(1);
  });

  it("fails the parent with the child's typed reason, and a catch branch sees the code", async () => {
    const harness = setup();
    const failedParent = await harness.start();
    const failedChild = await linkedChild(harness, failedParent);
    harness.fake.fail(failedChild.childId, "provider down");
    await harness.service.wakeAgentChild(ORG, failedChild.childId);
    const failed = await harness.service.getRun(ORG, failedParent.id);
    expect(failed?.run.status).toBe("failed");
    expect(failed?.run.error).toBe("agent_failed: provider down");

    const caughtHarness = setup();
    const caughtParent = await caughtHarness.start(parentDocument({ catchTarget: "recover" }));
    const caughtChild = await linkedChild(caughtHarness, caughtParent);
    caughtHarness.fake.fail(caughtChild.childId, "provider down");
    await caughtHarness.service.wakeAgentChild(ORG, caughtChild.childId);
    const recovered = await caughtHarness.service.getRun(ORG, caughtParent.id);
    expect(recovered?.run.status).toBe("done");
    expect(recovered?.run.facts.recover).toBe("recovered");
    expect(recovered?.run.facts.draft).toMatchObject({
      code: "agent_failed",
      runId: caughtChild.childId,
      reason: "provider down",
      error: "agent_failed: provider down",
    });
  });

  it("derives awaiting_approval from the child without a second state copy and settles only on terminal", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    harness.fake.awaitApproval(childId);
    expect((await harness.service.getRun(ORG, parent.id))?.waitingOn).toEqual({
      kind: "agent",
      childRunId: childId,
      reason: "awaiting_approval",
    });
    expect(await harness.store.listEvents(ORG, parent.id)).not.toContainEqual(
      expect.objectContaining({ type: "step_completed" }),
    );

    harness.fake.complete(childId, { summary: "approved and done" });
    await harness.service.wakeAgentChild(ORG, childId);
    const done = await harness.service.getRun(ORG, parent.id);
    expect(done?.run.status).toBe("done");
    expect(done?.waitingOn).toBeUndefined();
  });

  it("times out a parked agent step at its deadline, cancels the child and fails as agent_timeout", async () => {
    const harness = setup();
    const parent = await harness.start(parentDocument({ timeout: { minutes: 5 } }));
    const { childId } = await linkedChild(harness, parent);
    expect(parent.nextStepAt?.toISOString()).toBe(
      new Date(T0.getTime() + 5 * MINUTE).toISOString(),
    );
    harness.advanceTo(new Date(T0.getTime() + 6 * MINUTE));
    await harness.service.resumeDue();
    const failed = await harness.service.getRun(ORG, parent.id);
    expect(failed?.run.status).toBe("failed");
    expect(failed?.run.error).toContain("agent_timeout:");
    expect(harness.fake.cancels).toEqual([
      { childRunId: childId, error: expect.stringContaining("timeout:") },
    ]);
    expect(harness.fake.children.get(childId)?.status).toBe("failed");
    // A late terminal write cannot advance the timed-out parent.
    harness.fake.complete(childId, { summary: "too late" });
    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: false });
    expect((await harness.service.getRun(ORG, parent.id))?.run.status).toBe("failed");
  });

  it("defaults an approval wait timeout to deny/fail with agent_approval_timeout", async () => {
    const harness = setup();
    const parent = await harness.start(parentDocument({ timeout: { minutes: 5 } }));
    const { childId } = await linkedChild(harness, parent);
    harness.fake.awaitApproval(childId);
    harness.advanceTo(new Date(T0.getTime() + 6 * MINUTE));
    await harness.service.resumeDue();
    const failed = await harness.service.getRun(ORG, parent.id);
    expect(failed?.run.status).toBe("failed");
    expect(failed?.run.error).toContain("agent_approval_timeout:");
    expect(harness.fake.cancels[0]?.error).toContain("approval_timeout:");
    expect(harness.fake.children.get(childId)?.status).toBe("failed");
  });

  it("forwards a configured continue-on-denial outcome instead of failing", async () => {
    const timedOutHarness = setup();
    const timedOutParent = await timedOutHarness.start(
      parentDocument({ timeout: { minutes: 5 }, continueOnDenial: true }),
    );
    const timedOutChild = await linkedChild(timedOutHarness, timedOutParent);
    timedOutHarness.fake.awaitApproval(timedOutChild.childId);
    timedOutHarness.advanceTo(new Date(T0.getTime() + 6 * MINUTE));
    await timedOutHarness.service.resumeDue();
    const timedOut = await timedOutHarness.service.getRun(ORG, timedOutParent.id);
    expect(timedOut?.run.status).toBe("done");
    expect(timedOut?.run.facts.after).toBe("parent-done");
    expect(timedOut?.run.facts.draft).toMatchObject({
      outcome: "timed_out",
      runId: timedOutChild.childId,
      output: null,
    });

    const deniedHarness = setup();
    const deniedParent = await deniedHarness.start(parentDocument({ continueOnDenial: true }));
    const deniedChild = await linkedChild(deniedHarness, deniedParent);
    deniedHarness.fake.fail(deniedChild.childId, "approval_rejected: generateLayoutDraft: no", {
      code: "approval_rejected",
    });
    await deniedHarness.service.wakeAgentChild(ORG, deniedChild.childId);
    const denied = await deniedHarness.service.getRun(ORG, deniedParent.id);
    expect(denied?.run.status).toBe("done");
    expect(denied?.run.facts.draft).toMatchObject({
      outcome: "denied",
      reason: "approval_rejected: generateLayoutDraft: no",
    });
  });

  it("cancels the agent child when the parent is cancelled, and a late wake is a no-op", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    const cancelled = await harness.service.cancelRun(ORG, ACTOR, parent.id);
    expect(cancelled.ok).toBe(true);
    expect(harness.fake.cancels).toEqual([
      { childRunId: childId, error: expect.stringContaining("cancelled: parent run") },
    ]);
    expect(harness.fake.children.get(childId)?.status).toBe("failed");
    // Even a child that somehow reaches a terminal state later cannot settle a cancelled parent.
    harness.fake.complete(childId, { summary: "late" });
    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: false });
    expect((await harness.service.getRun(ORG, parent.id))?.run.status).toBe("cancelled");
  });

  it("refuses a manual resume while the child is not terminal and settles when it is", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    const refused = await harness.service.resumeRun(ORG, parent.id);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.status).toBe(409);
      expect(refused.error).toContain(`waiting for agent child ${childId}`);
    }
    harness.fake.complete(childId, { summary: "done" });
    const settled = await harness.service.resumeRun(ORG, parent.id);
    expect(settled.ok).toBe(true);
    expect((await harness.service.getRun(ORG, parent.id))?.run.status).toBe("done");
    expect(harness.fake.creates).toHaveLength(1);
  });

  it("fails on an unreadable or foreign link without starting a second child", async () => {
    const corruptHarness = setup();
    const corruptParent = await corruptHarness.start();
    const corruptStored = await corruptHarness.store.getRun(ORG, corruptParent.id);
    if (!corruptStored) throw new Error("parent missing");
    await corruptHarness.store.saveRun({
      ...corruptStored,
      facts: { ...corruptStored.facts, [AGENT_LINK_FACT]: { draft: "not-a-link" } },
    });
    await corruptHarness.service.resumeRun(ORG, corruptParent.id);
    const corruptAfter = await corruptHarness.service.getRun(ORG, corruptParent.id);
    expect(corruptAfter?.run.status).toBe("failed");
    expect(corruptAfter?.run.error).toContain("unreadable");
    expect(corruptHarness.fake.creates).toHaveLength(1);

    const foreignHarness = setup();
    const foreignParent = await foreignHarness.start();
    const foreignStored = await foreignHarness.store.getRun(ORG, foreignParent.id);
    const foreign = await linkedChild(foreignHarness, foreignParent);
    if (!foreignStored || foreign.link.state !== "ok") throw new Error("parent missing");
    await foreignHarness.store.saveRun({
      ...foreignStored,
      facts: {
        ...foreignStored.facts,
        [AGENT_LINK_FACT]: {
          draft: {
            ...foreign.link.link,
            childRunId: "99999999-9999-4999-8999-999999999999",
          },
        },
      },
    });
    await foreignHarness.service.resumeRun(ORG, foreignParent.id);
    const foreignAfter = await foreignHarness.service.getRun(ORG, foreignParent.id);
    expect(foreignAfter?.run.status).toBe("failed");
    expect(foreignAfter?.run.error).toContain("another run's child");
    expect(foreignHarness.fake.creates).toHaveLength(1);
  });

  it("fails a parent whose linked child is gone, without creating a replacement", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    harness.fake.children.delete(childId);
    const resumed = await harness.service.resumeRun(ORG, parent.id);
    expect(resumed.ok).toBe(true);
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("failed");
    expect(after?.run.error).toContain("is missing");
    expect(harness.fake.creates).toHaveLength(1);
  });

  it("recovers a crash between the child's terminal write and the wake through the sweep", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    harness.fake.complete(childId, { summary: "done" });
    // The push wake never ran.
    const [first, second] = await Promise.all([
      harness.service.resumeDue(),
      harness.service.resumeDue(),
    ]);
    expect([first, second].map((result) => result.resumed).reduce((a, b) => a + b, 0)).toBe(1);
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    const events = await harness.store.listEvents(ORG, parent.id);
    expect(events.filter((event) => event.type === "finished")).toHaveLength(1);
    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: false });
  });

  it("never re-runs a started child by default; an explicit opt-in retry creates a new child attempt", async () => {
    const defaultHarness = setup();
    const defaultParent = await defaultHarness.start(parentDocument({ retryAttempts: 2 }));
    const defaultChild = await linkedChild(defaultHarness, defaultParent);
    defaultHarness.fake.fail(defaultChild.childId, "provider down");
    await defaultHarness.service.wakeAgentChild(ORG, defaultChild.childId);
    const defaultAfter = await defaultHarness.service.getRun(ORG, defaultParent.id);
    expect(defaultAfter?.run.status).toBe("failed");
    expect(defaultHarness.fake.creates).toHaveLength(1);

    const retryHarness = setup();
    const retryParent = await retryHarness.start(
      parentDocument({ retryAttempts: 2, retryAfterFailure: true }),
    );
    const firstChild = await linkedChild(retryHarness, retryParent);
    retryHarness.fake.fail(firstChild.childId, "provider down");
    await retryHarness.service.wakeAgentChild(ORG, firstChild.childId);
    const parkedForRetry = await retryHarness.store.getRun(ORG, retryParent.id);
    expect(parkedForRetry?.status).toBe("waiting");
    expect(parkedForRetry?.nextStepAt).not.toBeNull();
    retryHarness.advanceTo(new Date(T0.getTime() + 60 * MINUTE));
    await retryHarness.service.resumeDue();
    expect(retryHarness.fake.creates).toHaveLength(2);
    const secondChild = retryHarness.fake.creates[1];
    expect(secondChild?.attempt).toBe(1);
    expect(secondChild?.id).toBe(agentStepChildRunId(ORG, retryParent.id, "draft", 1));
    expect(secondChild?.id).not.toBe(firstChild.childId);
    const reparked = await retryHarness.store.getRun(ORG, retryParent.id);
    expect(reparked?.status).toBe("waiting");
    if (!secondChild) throw new Error("second child missing");
    secondChild.draftIds = ["draft-from-second-attempt"];
    retryHarness.fake.complete(secondChild.id, { summary: "second done" });
    await retryHarness.service.wakeAgentChild(ORG, secondChild.id);
    const completed = await retryHarness.service.getRun(ORG, retryParent.id);
    expect(completed?.run.status).toBe("done");
    expect(completed?.run.facts.draft).toEqual({
      runId: secondChild.id,
      output: { summary: "second done" },
      draftIds: ["draft-from-second-attempt"],
    });
    expect(completed?.run.facts.after).toBe("parent-done");
  });

  it("does not settle a child whose terminal write landed after the step deadline", async () => {
    const harness = setup();
    const parent = await harness.start(parentDocument({ timeout: { minutes: 5 } }));
    const { childId } = await linkedChild(harness, parent);
    harness.fake.complete(childId, { summary: "too late" }, new Date(T0.getTime() + 10 * MINUTE));
    expect(await harness.service.wakeAgentChild(ORG, childId)).toEqual({ advanced: true });
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("failed");
    expect(after?.run.error).toContain("agent_timeout:");
    expect(after?.run.facts.draft).toBeUndefined();
  });

  it("uses the immutable terminal outcome timestamp, not a later human edit to updatedAt", async () => {
    const harness = setup();
    const parent = await harness.start(parentDocument({ timeout: { minutes: 5 } }));
    const { childId } = await linkedChild(harness, parent);
    harness.fake.complete(childId, { summary: "done" }, new Date(T0.getTime() + MINUTE));
    const child = harness.fake.children.get(childId);
    if (child) child.updatedAt = new Date(T0.getTime() + 10 * MINUTE);
    await harness.service.wakeAgentChild(ORG, childId);
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    expect(after?.run.facts.after).toBe("parent-done");
  });

  it("stays parked with the link when a child read fails transiently, then settles on re-read", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    harness.fake.failNextSettle(new Error("transient database read failure"));
    await harness.service.wakeAgentChild(ORG, childId);
    const stillParked = await harness.store.getRun(ORG, parent.id);
    expect(stillParked?.status).toBe("waiting");
    expect(stillParked?.currentStep).toBe("draft");
    expect(readAgentLink(stillParked?.facts ?? {}, "draft").state).toBe("ok");
    expect(harness.fake.creates).toHaveLength(1);

    harness.fake.complete(childId, { summary: "done" });
    await harness.service.wakeAgentChild(ORG, childId);
    expect((await harness.service.getRun(ORG, parent.id))?.run.status).toBe("done");
  });

  it("reuses the same child attempt when start throws after creating the child", async () => {
    const harness = setup();
    const workflow = await publish(
      harness.service,
      parentDocument({ retryAttempts: 2, retryAfterFailure: true }),
    );
    harness.fake.failNextStart(new Error("post-create dispatch failure"), { afterCreate: true });
    const started = await harness.service.startRun(
      ORG,
      ACTOR,
      { workflowId: workflow.workflowId },
      [PERMISSIONS.CONTENT_DRAFT_WRITE],
    );
    if (!started.ok) throw new Error(started.error);
    const parentId = started.value.run.id;
    expect(harness.fake.creates).toHaveLength(1);
    const firstChild = harness.fake.creates[0];
    const parked = await harness.store.getRun(ORG, parentId);
    expect(parked?.status).toBe("waiting");
    expect(parked?.nextStepAt).not.toBeNull();

    harness.advanceTo(new Date(T0.getTime() + 60 * MINUTE));
    await harness.service.resumeDue();
    expect(harness.fake.creates).toHaveLength(1);
    const reparked = await harness.store.getRun(ORG, parentId);
    expect(reparked?.status).toBe("waiting");
    const link = readAgentLink(reparked?.facts ?? {}, "draft");
    expect(link.state).toBe("ok");
    if (link.state === "ok") expect(link.link.childRunId).toBe(firstChild?.id);
  });

  it("bounds a large child output in facts and does not echo facts into the step event", async () => {
    const harness = setup();
    const parent = await harness.start();
    const { childId } = await linkedChild(harness, parent);
    const huge = "x".repeat(20_000);
    harness.fake.complete(childId, { summary: "huge", body: huge });
    await harness.service.wakeAgentChild(ORG, childId);
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    const output = after?.run.facts.draft as {
      output?: { truncated?: boolean; ref?: string; body?: string };
    };
    expect(output?.output?.truncated).toBe(true);
    expect(output?.output?.ref).toBe(childId);
    expect(JSON.stringify(after?.run.facts)).not.toContain(huge);
    const completed = (await harness.store.listEvents(ORG, parent.id)).find(
      (event) => event.type === "step_completed" && event.stepId === "draft",
    );
    expect(completed?.payload.facts).toBeUndefined();
    expect(JSON.stringify(completed?.payload)).not.toContain(huge);
  });

  it("maps action_ceiling and max_steps stop reasons to typed failures, not success", async () => {
    for (const [stoppedReason, expected] of [
      ["action_ceiling", "agent_action_ceiling:"],
      ["max_steps", "agent_max_steps:"],
    ] as const) {
      const harness = setup();
      const parent = await harness.start();
      const { childId } = await linkedChild(harness, parent);
      harness.fake.complete(childId, { summary: "stopped", stoppedReason });
      await harness.service.wakeAgentChild(ORG, childId);
      const after = await harness.service.getRun(ORG, parent.id);
      expect(after?.run.status).toBe("failed");
      expect(after?.run.error).toContain(expected);
    }
  });

  it("classifies pre-child kill-switch and budget refusals as typed non-retryable failures", async () => {
    for (const [failure, expected] of [
      [
        new DomainError("Agent runs are stopped for this tenant", "AGENT_PAUSED", 403),
        "agent_killed:",
      ],
      [
        new ValidationError("budget", "The agent budget for this period is exhausted"),
        "agent_budget_exhausted:",
      ],
    ] as const) {
      const harness = setup();
      const workflow = await publish(harness.service, parentDocument({ retryAttempts: 2 }));
      harness.fake.failNextStart(failure);
      const started = await harness.service.startRun(
        ORG,
        ACTOR,
        { workflowId: workflow.workflowId },
        [PERMISSIONS.CONTENT_DRAFT_WRITE],
      );
      if (!started.ok) throw new Error(started.error);
      const after = await harness.service.getRun(ORG, started.value.run.id);
      expect(after?.run.status).toBe("failed");
      expect(after?.run.error).toContain(expected);
      expect(harness.fake.creates).toHaveLength(0);
    }
  });

  it("continues with a timed_out outcome on a plain step timeout when continueOnDenial is configured", async () => {
    const harness = setup();
    const parent = await harness.start(
      parentDocument({ timeout: { minutes: 5 }, continueOnDenial: true }),
    );
    await linkedChild(harness, parent);
    harness.advanceTo(new Date(T0.getTime() + 6 * MINUTE));
    await harness.service.resumeDue();
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    expect(after?.run.facts.after).toBe("parent-done");
    expect(after?.run.facts.draft).toMatchObject({ outcome: "timed_out", output: null });
  });

  it("recovers a timed parent whose wake was lost before its deadline", async () => {
    const harness = setup();
    const parent = await harness.start(parentDocument({ timeout: { minutes: 5 } }));
    const { childId } = await linkedChild(harness, parent);
    harness.fake.complete(childId, { summary: "done" }, new Date(T0.getTime() + MINUTE));
    harness.advanceTo(new Date(T0.getTime() + 2 * MINUTE));
    await harness.service.resumeDue();
    const after = await harness.service.getRun(ORG, parent.id);
    expect(after?.run.status).toBe("done");
    expect(after?.run.facts.after).toBe("parent-done");
  });

  it("cancels an agent child two levels down through a parent → child-workflow chain", async () => {
    const harness = setup();
    const childFlow = await publish(harness.service, {
      name: "agent-child-flow",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "draft",
          kind: "agent",
          params: { agentType: "localization", prompt: "Translate it" },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const parentFlow = await publish(harness.service, {
      name: "workflow-parent",
      trigger: { event: "order.paid" },
      steps: [
        { id: "call", kind: "workflow", params: { workflowId: childFlow.workflowId } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const started = await harness.service.startRun(
      ORG,
      ACTOR,
      { workflowId: parentFlow.workflowId },
      [PERMISSIONS.CONTENT_DRAFT_WRITE],
    );
    if (!started.ok) throw new Error(started.error);
    const parentId = started.value.run.id;
    const childRun = await harness.store.findChildRun(ORG, parentId, "call");
    if (!childRun) throw new Error("child workflow run missing");
    const childLink = readAgentLink(childRun.facts, "draft");
    if (childLink.state !== "ok") throw new Error("child workflow has no agent link");
    const cancelled = await harness.service.cancelRun(ORG, ACTOR, parentId);
    expect(cancelled.ok).toBe(true);
    expect((await harness.store.getRun(ORG, childRun.id))?.status).toBe("cancelled");
    expect(harness.fake.cancels.map((call) => call.childRunId)).toContain(
      childLink.link.childRunId,
    );
  });

  it("writes step and wake spans in one trace and keeps facts/events to references", async () => {
    const observations: TraceObservation[] = [];
    const harness = setup({
      traceSink: async (batch) => {
        observations.push(...batch);
      },
    });
    const parent = await harness.start();
    const { link, childId } = await linkedChild(harness, parent);
    if (link.state !== "ok") throw new Error("expected link");
    harness.fake.complete(childId, { summary: "done" });
    await harness.service.wakeAgentChild(ORG, childId);
    await harness.traces?.flush();

    const steps = observations.filter((row) => row.kind === "step");
    expect(steps.length).toBeGreaterThanOrEqual(2);
    const stepSpan = steps.find((row) => row.name === "agent-step");
    const wakeSpan = steps.find((row) => row.name === "agent-wake");
    expect(stepSpan?.traceId).toBe(link.link.trace.traceId);
    expect(stepSpan?.spanId).toBe(link.link.trace.spanId);
    expect(wakeSpan?.traceId).toBe(link.link.trace.traceId);
    expect(wakeSpan?.parentSpanId).toBe(link.link.trace.spanId);
    expect(stepSpan?.status).toBe("ok");

    const storedFacts = (await harness.store.getRun(ORG, parent.id))?.facts ?? {};
    const publicFacts = (await harness.service.getRun(ORG, parent.id))?.run.facts ?? {};
    const facts = JSON.stringify(storedFacts);
    const publicFactJson = JSON.stringify(publicFacts);
    const events = JSON.stringify(await harness.store.listEvents(ORG, parent.id));
    expect(facts).not.toContain("Draft the landing page");
    expect(events).not.toContain("Draft the landing page");
    expect(events).toContain(link.link.trace.traceId);
    // The persisted run trace is a reference in reserved run state and is stripped from the read view.
    expect(facts).toContain(link.link.trace.traceId);
    expect(publicFactJson).not.toContain(link.link.trace.traceId);
  });

  it("keeps one persisted run trace across two agent steps", async () => {
    const harness = setup();
    const parent = await harness.start({
      name: "two-agent-steps",
      trigger: { event: "order.paid" },
      steps: [
        { id: "draft", kind: "agent", params: { agentType: "site_builder", prompt: "First" } },
        { id: "translate", kind: "agent", params: { agentType: "localization", prompt: "Second" } },
        { id: "done", kind: "end", params: {} },
      ],
    });
    const first = await linkedChild(harness, parent);
    const firstChild = harness.fake.children.get(first.childId);
    harness.fake.complete(first.childId, { summary: "first done" });
    await harness.service.wakeAgentChild(ORG, first.childId, firstChild?.updatedAt ?? undefined);
    const secondParent = await harness.store.getRun(ORG, parent.id);
    expect(secondParent?.currentStep).toBe("translate");
    const second = await linkedChild(harness, secondParent ?? parent);
    const secondChild = harness.fake.children.get(second.childId);
    expect(secondChild?.trace?.traceId).toBe(firstChild?.trace?.traceId);
    expect(second.childId).not.toBe(first.childId);
  });
});
