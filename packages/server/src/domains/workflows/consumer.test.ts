import { describe, expect, it, vi } from "vitest";
import { startWorkflowDeliveryCallback } from "./delivery-callback";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow, WorkflowRunnerPorts } from "./ports";
import { advance } from "./runner";
import { createWorkflowTestService } from "./testing/author";

/**
 * A1 — the first consumer (RFC-COMMS-005 phases 1–3): `send` through the real comms gate, the gate's **reason** recorded on
 * the run, the grammar's `channel` honoured, and an `await` resolved by a provider's delivery callback.
 *
 * These are the consumer's own acceptance cases. Each one fails on `675702f1`, where a skipped send recorded
 * `{ skipped: true }` with no reason, `channel` was dropped between the grammar and `notify()`, and no delivery callback
 * could reach `deliverEvent`.
 */
const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin" };
const T0 = new Date("2026-12-05T12:00:00.000Z");

function definition(document: WorkflowDocument): WorkflowDocumentRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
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

function ports(overrides: Partial<WorkflowRunnerPorts> = {}): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
    ...overrides,
  };
}

const skippedSend: WorkflowDocument = {
  name: "skip-reason",
  trigger: { event: "order.paid" },
  steps: [
    { id: "hello", kind: "send", params: { trigger: "welcome", channel: "email" } },
    { id: "done", kind: "end", params: {} },
  ],
};

describe("A1: a gate skip is a recorded decision, not a silence", () => {
  it("puts the gate's reason on the run facts and the timeline", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports({
      notify: vi.fn(async () => ({
        deliveryId: "",
        jobId: "",
        skipped: true,
        reason: "no_consent",
        channel: "email",
      })),
    });
    const run = await store.createRun({
      orgId: ORG,
      definitionId: definition(skippedSend).id,
      name: skippedSend.name,
      version: 1,
      driver: "durable",
      currentStep: "hello",
      input: { to: "buyer@example.com" },
    });

    const result = await advance(run, definition(skippedSend), {
      store,
      ports: runner,
      now: () => T0,
    });

    // COMMS-005 §3: the skip does not fail the run...
    expect(result.status).toBe("done");
    // ...and §5.3/§5.6: the run answers "why" from its own row, without another query. `kind` says the person decided,
    // rather than the address being unusable — the same vocabulary the contact log writes.
    expect(result.facts.hello).toEqual({
      skipped: true,
      reason: "no_consent",
      kind: "policy",
      channel: "email",
    });

    const events = await store.listEvents(ORG, result.id);
    const skipped = events.find((event) => event.type === "send_skipped");
    expect(skipped?.stepId).toBe("hello");
    expect(skipped?.payload).toEqual({
      trigger: "welcome",
      skipped: true,
      reason: "no_consent",
      kind: "policy",
      channel: "email",
    });
  });

  it("keeps fatigue's own message (the cap's numbers) instead of flattening it", async () => {
    const store = createMemoryWorkflowStore();
    const runner = ports({
      notify: vi.fn(async () => ({
        deliveryId: "",
        jobId: "",
        skipped: true,
        reason: "marketing:fatigued:2/1",
        channel: "email",
      })),
    });
    const run = await store.createRun({
      orgId: ORG,
      definitionId: definition(skippedSend).id,
      name: skippedSend.name,
      version: 1,
      driver: "durable",
      currentStep: "hello",
      input: { to: "buyer@example.com" },
    });

    const result = await advance(run, definition(skippedSend), {
      store,
      ports: runner,
      now: () => T0,
    });

    expect(result.facts.hello).toMatchObject({ reason: "marketing:fatigued:2/1", kind: "policy" });
  });
});

describe("A1: the grammar's `channel` reaches the gate", () => {
  it("passes email through and translates the grammar's `inbox` to comms' `in_app`", async () => {
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "delivery-1" }));
    const runner = ports({ notify });
    const document: WorkflowDocument = {
      name: "channels",
      trigger: { event: "order.paid" },
      steps: [
        { id: "mail", kind: "send", params: { trigger: "welcome", channel: "email" } },
        { id: "note", kind: "send", params: { trigger: "welcome", channel: "inbox" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const run = await store.createRun({
      orgId: ORG,
      definitionId: definition(document).id,
      name: document.name,
      version: 1,
      driver: "durable",
      currentStep: "mail",
      input: { to: "buyer@example.com" },
    });

    await advance(run, definition(document), { store, ports: runner, now: () => T0 });

    expect(notify.mock.calls.map((call) => (call[1] as { channel?: string }).channel)).toEqual([
      "email",
      "in_app",
    ]);
  });
});

describe("A1: a deferred send has no delivery id, and the await says so", () => {
  it("records the scheduled send without a deliveryId and refuses an await keyed on one", async () => {
    // Quiet hours (or `sendAt`) defer the send into comms_scheduled. That row id is not a delivery id: no provider
    // callback can ever carry it, so an `await` keyed on it could only time out. The runner must say that instead of
    // parking for the timeout.
    const store = createMemoryWorkflowStore();
    const runner = ports({
      notify: vi.fn(async () => ({ scheduled: true as const, jobId: "sched-1" })),
    });
    const document: WorkflowDocument = {
      name: "deferred-then-await",
      trigger: { event: "order.paid" },
      steps: [
        { id: "hello", kind: "send", params: { trigger: "welcome" } },
        {
          id: "arrived",
          kind: "await",
          params: {
            event: "comms.delivery.delivered",
            timeout: { hours: 24 },
            correlationKey: "facts.hello.deliveryId",
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const run = await store.createRun({
      orgId: ORG,
      definitionId: definition(document).id,
      name: document.name,
      version: 1,
      driver: "durable",
      currentStep: "hello",
      input: { to: "buyer@example.com" },
    });

    const result = await advance(run, definition(document), {
      store,
      ports: runner,
      now: () => T0,
    });

    // The send's fact proves the shape: deferred, queued, and explicitly id-less.
    expect(result.facts.hello).toEqual({ scheduled: true, jobId: "sched-1" });
    expect(result.facts.hello).not.toHaveProperty("deliveryId");
    // And the run fails fast with the reason, rather than parking on an id nobody will ever send.
    expect(result.status).toBe("failed");
    expect(result.error).toContain("deferred into comms_scheduled");
  });
});

describe("A1: an await resolves on a provider delivery callback", () => {
  it("resolves the wait keyed by the delivery id the send produced", async () => {
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "delivery-1" }));
    const service = createWorkflowTestService({
      store,
      ports: ports({ notify }),
      now: () => T0,
    });
    const document: WorkflowDocument = {
      name: "delivery-awaited",
      trigger: { event: "order.paid" },
      steps: [
        { id: "hello", kind: "send", params: { trigger: "welcome" } },
        {
          id: "arrived",
          kind: "await",
          params: {
            event: "comms.delivery.delivered",
            timeout: { hours: 24 },
            correlationKey: "facts.hello.deliveryId",
          },
        },
        { id: "done", kind: "end", params: { reason: "delivered" } },
      ],
    };
    const workflow = await service.createWorkflow(ORG, ACTOR, document);
    if (!workflow.ok) throw new Error(JSON.stringify(workflow.issues));
    const draft = { ok: true as const, value: workflow.value.versions[0]! };
    await service.publish(ORG, ACTOR, draft.value.id);

    const started = await service.startRun(ORG, ACTOR, {
      name: document.name,
      input: { to: "buyer@example.com" },
    });
    if (!started.ok) throw new Error(started.error);
    expect(started.value.run.status).toBe("waiting");
    expect(started.value.run.awaitedEvent).toMatchObject({
      event: "comms.delivery.delivered",
      correlationKey: "delivery-1",
    });

    // The provider callback: notifications publishes `comms.delivery.outcome`, the subscriber translates it into the
    // event worker's job — the same 202 path the HTTP intake uses, so the webhook never holds an advance (SRV-EX-12).
    const handlers = new Map<string, (payload: unknown) => Promise<void>>();
    const enqueued: Array<Record<string, unknown>> = [];
    startWorkflowDeliveryCallback({
      subscribe: (event, handler) => handlers.set(event, handler),
      enqueue: async (job) => {
        enqueued.push(job);
      },
    });
    const handler = handlers.get("comms.delivery.outcome");
    expect(handler).toBeDefined();

    await handler?.({
      orgId: ORG,
      deliveryId: "delivery-1",
      event: "delivered",
      provider: "resend",
      occurredAt: T0.toISOString(),
    });

    // The translation is the workflow event, correlated by the delivery id the send produced. `workflow` is null:
    // a provider callback is the platform's own fact and is delivered tenant-wide (A3 narrowed only the
    // credential-scoped deliveries).
    expect(enqueued).toEqual([
      {
        orgId: ORG,
        event: "comms.delivery.delivered",
        correlationKey: "delivery-1",
        payload: expect.objectContaining({ deliveryId: "delivery-1", event: "delivered" }),
        workflowId: null,
      },
    ]);
    // The worker then drives the same `deliverEvent` the HTTP intake uses; the run leaves the wait.
    const [job] = enqueued;
    await service.deliverEvent(ORG, String(job?.event), job?.payload, String(job?.correlationKey));

    const view = await service.getRun(ORG, started.value.run.id);
    expect(view?.run.status).toBe("done");
    expect(view?.run.facts.arrived).toMatchObject({
      event: "comms.delivery.delivered",
      payload: expect.objectContaining({ deliveryId: "delivery-1", event: "delivered" }),
    });
    expect(view?.events.map((event) => event.type)).toContain("event_received");
  });

  it("does not resolve a wait parked on another delivery (the correlation key is the guard)", async () => {
    const store = createMemoryWorkflowStore();
    const service = createWorkflowTestService({ store, ports: ports(), now: () => T0 });
    const document: WorkflowDocument = {
      name: "other-delivery",
      trigger: { event: "order.paid" },
      steps: [
        { id: "hello", kind: "send", params: { trigger: "welcome" } },
        {
          id: "arrived",
          kind: "await",
          params: {
            event: "comms.delivery.delivered",
            timeout: { hours: 24 },
            correlationKey: "facts.hello.deliveryId",
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const workflow = await service.createWorkflow(ORG, ACTOR, document);
    if (!workflow.ok) throw new Error(JSON.stringify(workflow.issues));
    const draft = { ok: true as const, value: workflow.value.versions[0]! };
    await service.publish(ORG, ACTOR, draft.value.id);
    const started = await service.startRun(ORG, ACTOR, {
      name: document.name,
      input: { to: "buyer@example.com" },
    });
    if (!started.ok) throw new Error(started.error);

    const delivered = await service.deliverEvent(
      ORG,
      "comms.delivery.delivered",
      { deliveryId: "someone-else" },
      "someone-else",
    );

    expect(delivered.delivered).toBe(0);
    const view = await service.getRun(ORG, started.value.run.id);
    expect(view?.run.status).toBe("waiting");
  });
});
