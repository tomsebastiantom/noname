import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../kernel/errors/domain-error";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowDocumentRow, WorkflowRunnerPorts, WorkflowRunRow } from "./ports";
import { advance, matchesCondition, readSubWorkflowLink, SUBFLOW_LINK_FACT } from "./runner";

const ORG = "org-1";
const T0 = new Date("2026-11-26T12:00:00.000Z");

function definition(document: WorkflowDocument): WorkflowDocumentRow {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    orgId: ORG,
    workflowId: "22222222-2222-4222-8222-222222222222",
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

/** Runs must exist in the store: the runner appends events and saves state against a real row. */
async function start(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  document: WorkflowDocument,
  input: Record<string, unknown> = {},
  actorPermissions: readonly string[] = [],
): Promise<WorkflowRunRow> {
  return store.createRun({
    orgId: ORG,
    workflowId: "22222222-2222-4222-8222-222222222222",
    definitionId: "11111111-1111-4111-8111-111111111111",
    name: document.name,
    version: 1,
    driver: "durable",
    currentStep: document.steps[0]?.id ?? null,
    input,
    actorPermissions,
  });
}

function ports(overrides: Partial<WorkflowRunnerPorts> = {}): WorkflowRunnerPorts {
  return {
    notify: vi.fn(async () => ({ deliveryId: "delivery-1" })),
    audienceMemberships: vi.fn(async () => []),
    ...overrides,
  };
}

describe("workflow runner (P1)", () => {
  it("runs send -> switch -> end, records facts and the branch, and finishes", async () => {
    const document: WorkflowDocument = {
      name: "review-flow",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" } },
        {
          id: "branch",
          kind: "switch",
          params: [
            { when: { "send.deliveryId": { exists: true } }, goto: "done" },
            { goto: "end" },
          ],
        },
        { id: "done", kind: "end", params: { reason: "review requested" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const run = await start(store, document, { to: "buyer@example.com" });

    const result = await advance(run, definition(document), {
      store,
      ports: runner,
      now: () => T0,
    });

    expect(result.status).toBe("done");
    expect(result.facts.send).toEqual({ deliveryId: "delivery-1" });
    expect(runner.notify).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({ trigger: "review.request", to: "buyer@example.com" }),
    );

    const events = await store.listEvents(ORG, result.id);
    expect(events.map((event) => event.type)).toContain("finished");
    const branch = events.find(
      (event) => event.stepId === "branch" && event.type === "step_completed",
    );
    expect(branch?.payload.branch).toEqual({ "send.deliveryId": { exists: true } });
  });

  it("addresses the recipient named by send.params.userId over the run's subject (D-010)", async () => {
    const document: WorkflowDocument = {
      name: "explicit-recipient",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "send",
          kind: "send",
          params: { trigger: "review.request", userId: "step-user" },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const run = await start(store, document, {
      to: "buyer@example.com",
      userId: "subject-user",
    });

    await advance(run, definition(document), { store, ports: runner, now: () => T0 });

    expect(runner.notify).toHaveBeenCalledWith(
      ORG,
      expect.objectContaining({
        trigger: "review.request",
        to: "buyer@example.com",
        userId: "step-user",
      }),
    );
  });

  it("keeps the send idempotency key stable across a retry of the same step", async () => {
    const document: WorkflowDocument = {
      name: "idempotent",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const runner = ports();
    const run = await start(store, document, { to: "buyer@example.com" });

    await advance(run, definition(document), { store, ports: runner, now: () => T0 });

    const key = (runner.notify as ReturnType<typeof vi.fn>).mock.calls[0]?.[1]
      ?.idempotencyKey as string;
    expect(key).toBe(`${run.id}:send:0`);
  });

  it("records a gate skip and keeps going (a skipped send is not a failure)", async () => {
    const document: WorkflowDocument = {
      name: "skipped",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    // The port's contract requires the reason: a skip without one is a producer defect, and the runner now says so
    // loudly instead of recording `not_reported` (see the case below).
    const runner = ports({
      notify: vi.fn(async () => ({ skipped: true, reason: "no_consent", channel: "email" })),
    });
    const run = await start(store, document, { to: "buyer@example.com" });

    const result = await advance(run, definition(document), {
      store,
      ports: runner,
      now: () => T0,
    });

    expect(result.status).toBe("done");
    const events = await store.listEvents(ORG, result.id);
    expect(events.map((event) => event.type)).toContain("send_skipped");
  });

  it("fails the step when a producer returns a skip with no reason", async () => {
    const document: WorkflowDocument = {
      name: "skipped-no-reason",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    // A cast because this is exactly the shape the port's type forbids — proving the runtime answer to a broken producer.
    const runner = ports({
      notify: vi.fn(async () => ({ skipped: true }) as never),
    });
    const run = await start(store, document, { to: "buyer@example.com" });

    const result = await advance(run, definition(document), {
      store,
      ports: runner,
      now: () => T0,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("without a reason");
  });

  it("fails explicitly when a send has no recipient, rather than skipping silently", async () => {
    const document: WorkflowDocument = {
      name: "no-recipient",
      trigger: { event: "order.paid" },
      steps: [{ id: "send", kind: "send", params: { trigger: "review.request" } }],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("no recipient");
  });

  it("resolves the await correlation key from the run's input", async () => {
    const document: WorkflowDocument = {
      name: "keyed-await",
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
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document, { userId: "user-1" });

    const parked = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(parked.awaitedEvent?.correlationKey).toBe("user-1");
  });

  it("fails an await whose correlation key resolves to nothing", async () => {
    const document: WorkflowDocument = {
      name: "bad-key",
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
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("correlationKey");
  });

  it("parks on a wait and resumes at the following step, not the wait again", async () => {
    const document: WorkflowDocument = {
      name: "waiting",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pause", kind: "wait", params: { hours: 2 } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const parked = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(parked.status).toBe("waiting");
    expect(parked.currentStep).toBe("done");
    expect(parked.nextStepAt?.toISOString()).toBe("2026-11-26T14:00:00.000Z");

    const later = new Date("2026-11-26T14:00:01.000Z");
    const resumed = await advance(parked, definition(document), {
      store,
      ports: ports(),
      now: () => later,
    });

    expect(resumed.status).toBe("done");
    const events = await store.listEvents(ORG, resumed.id);
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["parked", "resumed", "finished"]),
    );
  });

  it("records what an await is waiting for", async () => {
    const document: WorkflowDocument = {
      name: "awaiting",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { days: 1 } } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const parked = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(parked.status).toBe("waiting");
    expect(parked.currentStep).toBe("pay");
    expect(parked.awaitedEvent).toEqual({
      event: "payment.succeeded",
      timeoutAt: "2026-11-27T12:00:00.000Z",
      stepId: "pay",
      onTimeout: null,
      correlationKey: null,
    });
  });

  it("completes an await from an event and records the payload as a fact", async () => {
    const document: WorkflowDocument = {
      name: "await-event",
      trigger: { event: "order.paid" },
      steps: [
        { id: "pay", kind: "await", params: { event: "payment.succeeded", timeout: { days: 1 } } },
        { id: "done", kind: "end", params: { reason: "paid" } },
        { id: "late", kind: "end", params: { reason: "timeout" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);
    const parked = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    const resumed = await advance(parked, definition(document), {
      store,
      ports: ports(),
      now: () => new Date("2026-11-26T13:00:00.000Z"),
      resume: { reason: "event", payload: { amount: 42 } },
    });

    expect(resumed.status).toBe("done");
    expect(resumed.facts.pay).toEqual({
      event: "payment.succeeded",
      payload: { amount: 42 },
    });
    const events = await store.listEvents(ORG, resumed.id);
    expect(events.map((event) => event.type)).toContain("event_received");
    const finished = events.find((event) => event.type === "finished");
    expect(finished?.payload.reason).toBe("paid");
  });

  it("takes the onTimeout branch when the deadline fires", async () => {
    const document: WorkflowDocument = {
      name: "await-timeout",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "pay",
          kind: "await",
          params: { event: "payment.succeeded", timeout: { days: 1 }, onTimeout: "late" },
        },
        { id: "paid", kind: "end", params: { reason: "paid" } },
        { id: "late", kind: "end", params: { reason: "timeout" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);
    const parked = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    const timedOut = await advance(parked, definition(document), {
      store,
      ports: ports(),
      now: () => new Date("2026-11-27T13:00:00.000Z"),
      resume: { reason: "deadline" },
    });

    expect(timedOut.status).toBe("done");
    const events = await store.listEvents(ORG, timedOut.id);
    expect(events.map((event) => event.type)).toContain("timed_out");
    const finished = events.find((event) => event.type === "finished");
    expect(finished?.payload.reason).toBe("timeout");
  });

  it("evaluates a transform over facts and input, and branches on the result", async () => {
    const document: WorkflowDocument = {
      name: "transform-branch",
      trigger: { event: "order.paid" },
      steps: [
        { id: "total", kind: "transform", params: { expr: "$sum(input.items.price)" } },
        {
          id: "branch",
          kind: "switch",
          params: [{ when: { total: { gte: 40 } }, goto: "big" }, { goto: "small" }],
        },
        { id: "big", kind: "end", params: { reason: "big order" } },
        { id: "small", kind: "end", params: { reason: "small order" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document, {
      items: [{ price: 32 }, { price: 10 }],
    });

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("done");
    expect(result.facts.total).toBe(42);
    const finished = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "finished",
    );
    expect(finished?.payload.reason).toBe("big order");
  });

  it("fails the run when a transform throws", async () => {
    const document: WorkflowDocument = {
      name: "transform-error",
      trigger: { event: "order.paid" },
      steps: [{ id: "boom", kind: "transform", params: { expr: '$error("boom")' } }],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("transform:");
  });

  it("parks a failed step and retries it on the next tick with the same idempotency key", async () => {
    const document: WorkflowDocument = {
      name: "retrying",
      trigger: { event: "order.paid" },
      steps: [
        { id: "send", kind: "send", params: { trigger: "review.request" }, retry: { attempts: 2 } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const notify = vi
      .fn()
      .mockRejectedValueOnce(new Error("provider down"))
      .mockResolvedValue({ deliveryId: "delivery-2" });
    const run = await start(store, document, { to: "buyer@example.com" });

    const first = await advance(run, definition(document), {
      store,
      ports: ports({ notify }),
      now: () => T0,
    });

    // The attempt is parked, not looped: the run waits until its next attempt is due.
    expect(first.status).toBe("waiting");
    expect(first.nextStepAt?.getTime()).toBeGreaterThan(T0.getTime());
    expect(notify).toHaveBeenCalledTimes(1);
    expect(first.facts.send).toMatchObject({ retries: 1 });

    const result = await advance(first, definition(document), {
      store,
      ports: ports({ notify }),
      now: () => first.nextStepAt ?? T0,
    });

    expect(result.status).toBe("done");
    expect(notify).toHaveBeenCalledTimes(2);
    const keys = notify.mock.calls.map(
      (call) => (call[1] as { idempotencyKey: string }).idempotencyKey,
    );
    expect(keys[0]).toBe(keys[1]);
    // The step's own facts survive, but the retry counter does not leak into whatever comes next.
    expect(result.facts.send).toMatchObject({ deliveryId: "delivery-2" });
    expect(result.facts.send).not.toHaveProperty("retries");
  });

  it("routes an exhausted step to its catch branch instead of failing the run", async () => {
    const document: WorkflowDocument = {
      name: "caught",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "send",
          kind: "send",
          params: { trigger: "review.request" },
          retry: { attempts: 2 },
          catch: "give-up",
        },
        { id: "done", kind: "end", params: {} },
        { id: "give-up", kind: "end", params: { reason: "provider down" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => {
      throw new Error("provider down");
    });
    const run = await start(store, document, { to: "buyer@example.com" });

    const first = await advance(run, definition(document), {
      store,
      ports: ports({ notify }),
      now: () => T0,
    });
    expect(first.status).toBe("waiting");

    const result = await advance(first, definition(document), {
      store,
      ports: ports({ notify }),
      now: () => first.nextStepAt ?? T0,
    });

    expect(result.status).toBe("done");
    expect(result.facts.send).toMatchObject({ error: "send: provider down" });
    const events = await store.listEvents(ORG, result.id);
    expect(events.map((event) => event.type)).toContain("step_failed");
    const finished = events.find((event) => event.type === "finished");
    expect(finished?.payload.reason).toBe("provider down");
  });

  it("ends the run when a catch target is `end`", async () => {
    const document: WorkflowDocument = {
      name: "caught-end",
      trigger: { event: "order.paid" },
      steps: [
        { id: "boom", kind: "transform", params: { expr: '$error("boom")' }, catch: "end" },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("done");
    const finished = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "finished",
    );
    expect(finished?.payload.reason).toBe("caught");
  });

  it("runs a bounded foreach, binding each item and keeping idempotency keys distinct", async () => {
    const document: WorkflowDocument = {
      name: "foreach-send",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.lines",
            as: "line",
            max: 10,
            steps: [
              {
                id: "notify",
                kind: "send",
                params: { trigger: "line.ready", to: "facts.line.email" },
              },
              {
                id: "label",
                kind: "transform",
                params: { expr: "facts.line.email & ':' & facts.index" },
              },
            ],
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const notify = vi.fn(async () => ({ deliveryId: "d" }));
    const run = await start(store, document, {
      lines: [{ email: "a@example.com" }, { email: "b@example.com" }],
    });

    const result = await advance(run, definition(document), {
      store,
      ports: ports({ notify }),
      now: () => T0,
    });

    expect(result.status).toBe("done");
    expect(notify).toHaveBeenCalledTimes(2);
    const recipients = notify.mock.calls.map((call) => {
      const input = call[1] as { to: string };
      return input.to;
    });
    expect(recipients).toEqual(["a@example.com", "b@example.com"]);
    const keys = notify.mock.calls.map((call) => {
      const input = call[1] as { idempotencyKey: string };
      return input.idempotencyKey;
    });
    expect(new Set(keys).size).toBe(2);
    expect(result.facts.lines).toEqual([
      {
        index: 0,
        item: { email: "a@example.com" },
        facts: { notify: { deliveryId: "d" }, label: "a@example.com:0" },
      },
      {
        index: 1,
        item: { email: "b@example.com" },
        facts: { notify: { deliveryId: "d" }, label: "b@example.com:1" },
      },
    ]);
  });

  it("fails a foreach over a non-list or beyond its max", async () => {
    const overNonList: WorkflowDocument = {
      name: "foreach-bad",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.lines",
            steps: [{ id: "t", kind: "transform", params: { expr: "facts.item" } }],
          },
        },
      ],
    };
    const store = createMemoryWorkflowStore();
    const missing = await advance(await start(store, overNonList, {}), definition(overNonList), {
      store,
      ports: ports(),
      now: () => T0,
    });
    expect(missing.status).toBe("failed");
    expect(missing.error).toContain("did not resolve to a list");

    const capped: WorkflowDocument = {
      name: "foreach-cap",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "lines",
          kind: "foreach",
          params: {
            over: "input.lines",
            max: 2,
            steps: [{ id: "t", kind: "transform", params: { expr: "facts.item" } }],
          },
        },
      ],
    };
    const overCap = await advance(
      await start(store, capped, { lines: [1, 2, 3] }),
      definition(capped),
      { store, ports: ports(), now: () => T0 },
    );
    expect(overCap.status).toBe("failed");
    expect(overCap.error).toContain("exceeds max 2");
  });

  it("runs a sub-workflow through the injected handler and records the child result", async () => {
    const document: WorkflowDocument = {
      name: "parent",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "child",
          kind: "workflow",
          params: {
            workflowId: "33333333-3333-4333-8333-333333333333",
            input: { source: "parent" },
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const subWorkflow = vi.fn(async () => ({
      runId: "child-run",
      status: "done" as const,
      facts: { result: 7 },
    }));
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      subWorkflow,
    });

    expect(result.status).toBe("done");
    expect(result.facts.child).toEqual({
      runId: "child-run",
      status: "done",
      facts: { result: 7 },
    });
    expect(subWorkflow).toHaveBeenCalledWith(
      expect.objectContaining({
        workflowId: "33333333-3333-4333-8333-333333333333",
        input: { source: "parent" },
        parentRunId: run.id,
        parentStepId: "child",
      }),
    );
  });

  it("fails an export step visibly, carrying the domain code", async () => {
    const document = {
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [{ id: "report", kind: "export", params: { dataset: "forms.submissions" } }],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);
    const refusing = vi.fn(async () => {
      throw new DomainError(
        "Workflow export requires the workflow:export permission",
        "FORBIDDEN",
        403,
      );
    });

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      export: refusing,
    });

    // Visible in the run record, and diagnosable: the code survives instead of being flattened into prose.
    expect(result.status).toBe("failed");
    expect(result.error).toContain("FORBIDDEN");
    expect(result.error).toContain("workflow:export");
  });

  it("runs an export step, records its facts and keys it by run+step", async () => {
    const document = {
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "report",
          kind: "export",
          params: { dataset: "forms.submissions", filters: { formId: "f-1" } },
        },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const exportHandler = vi.fn(async () => ({
      exportId: "export-1",
      downloadUrl: "/api/reports/download/token",
      rowCount: 42,
      expiresAt: "2026-11-27T00:00:00.000Z",
    }));
    const actorPermissions = ["workflow:export", "content:draft_write"];
    const run = await start(store, document, {}, actorPermissions);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      export: exportHandler,
    });

    expect(result.status).toBe("done");
    // The run's recorded permissions reach the seam, which is what the two-gate check runs against after a restart (SRV-DO-05).
    expect(exportHandler).toHaveBeenCalledWith(expect.objectContaining({ actorPermissions }));
    expect(result.facts.report).toEqual({
      exportId: "export-1",
      downloadUrl: "/api/reports/download/token",
      rowCount: 42,
      expiresAt: "2026-11-27T00:00:00.000Z",
    });
    expect(exportHandler).toHaveBeenCalledWith(
      expect.objectContaining({
        orgId: run.orgId,
        dataset: "forms.submissions",
        filters: { formId: "f-1" },
        idempotencyKey: `${run.id}:report`,
        workflowRunId: run.id,
      }),
    );
  });

  it("fails an export step honestly when no reports handler is configured", async () => {
    const document = {
      name: "daily-orders",
      trigger: { event: "order.paid" },
      steps: [
        { id: "report", kind: "export", params: { dataset: "forms.submissions" } },
        { id: "done", kind: "end", params: {} },
      ],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });

    expect(result.status).toBe("failed");
    expect(result.error).toContain("not configured");
  });

  it("parks on a callee that has not finished, and settles it from the child's terminal state", async () => {
    const document: WorkflowDocument = {
      name: "parent",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "child",
          kind: "workflow",
          params: { workflowId: "33333333-3333-4333-8333-333333333333" },
        },
        { id: "after", kind: "transform", params: { expr: "'ran'" } },
      ],
    };
    const store = createMemoryWorkflowStore();

    const notConfigured = await advance(await start(store, document), definition(document), {
      store,
      ports: ports(),
      now: () => T0,
    });
    expect(notConfigured.status).toBe("failed");
    expect(notConfigured.error).toContain("not configured");

    // The callee is parked: the parent parks on it with the explicit link and **no deadline** — nothing polls the child.
    const subWorkflow = vi.fn(async () => ({
      runId: "child-run",
      status: "waiting" as const,
      facts: {},
    }));
    const parked = await advance(await start(store, document), definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      subWorkflow,
    });
    expect(parked.status).toBe("waiting");
    expect(parked.currentStep).toBe("child");
    expect(parked.nextStepAt).toBeNull();
    expect(parked.awaitedEvent).toBeNull();
    expect(subWorkflow).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "start" }));
    expect(readSubWorkflowLink(parked.facts, "child")).toMatchObject({
      state: "ok",
      link: { childRunId: "child-run", workflowId: "33333333-3333-4333-8333-333333333333" },
    });
    const parkedEvent = (await store.listEvents(ORG, parked.id)).find(
      (event) => event.type === "parked",
    );
    // The operator-readable half of the link: the timeline names the child the parent is waiting for.
    expect(parkedEvent?.payload.subWorkflow).toEqual({
      runId: "child-run",
      name: "33333333-3333-4333-8333-333333333333",
      workflowId: "33333333-3333-4333-8333-333333333333",
    });
    expect(parkedEvent?.payload.nextStepAt).toBeNull();

    // Re-entered while the child is still parked: the parent re-parks and never advances past the call step. This is the
    // engine-level "never advance the parent before the child is terminal" rule (the service refuses a manual resume too).
    const stillWaiting = await advance(parked, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      subWorkflow: async () => ({ runId: "child-run", status: "waiting" as const, facts: {} }),
    });
    expect(stillWaiting.status).toBe("waiting");
    expect(stillWaiting.currentStep).toBe("child");
    expect(stillWaiting.nextStepAt).toBeNull();
    expect(readSubWorkflowLink(stillWaiting.facts, "child")).toMatchObject({ state: "ok" });
    expect(stillWaiting.stepCount).toBe(0);
    expect(stillWaiting.facts.after).toBeUndefined();
    expect(
      (await store.listEvents(ORG, stillWaiting.id)).some(
        (event) => event.type === "step_completed" && event.stepId === "child",
      ),
    ).toBe(false);

    // The child finished: the resume asks the service to *settle* the linked child (never to start a second one) and then
    // continues the normal continuation.
    const settle = vi.fn(async () => ({
      runId: "child-run",
      status: "done" as const,
      facts: { result: 7 },
    }));
    const done = await advance(stillWaiting, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      subWorkflow: settle,
    });
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({ mode: "settle", childRunId: "child-run" }),
    );
    expect(done.status).toBe("done");
    expect(done.facts.child).toEqual({
      runId: "child-run",
      status: "done",
      facts: { result: 7 },
    });
    expect(done.facts.after).toBe("ran");
    // The link is spent once the step produced an outcome.
    expect(done.facts[SUBFLOW_LINK_FACT]).toBeUndefined();
  });

  it("fails the parent with the child's reason, and cancels it when the child was cancelled", async () => {
    const document: WorkflowDocument = {
      name: "parent-outcome",
      trigger: { event: "order.paid" },
      steps: [{ id: "call", kind: "workflow", params: { name: "callee" } }],
    };

    const failedStore = createMemoryWorkflowStore();
    const failed = await advance(await start(failedStore, document), definition(document), {
      store: failedStore,
      ports: ports(),
      now: () => T0,
      subWorkflow: async () => ({
        runId: "child-run",
        status: "failed" as const,
        facts: {},
        error: "the payment provider refused",
      }),
    });
    expect(failed.status).toBe("failed");
    expect(failed.error).toContain("the payment provider refused");

    const store = createMemoryWorkflowStore();
    const cancelled = await advance(await start(store, document), definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      subWorkflow: async () => ({
        runId: "child-run",
        status: "cancelled" as const,
        facts: {},
      }),
    });
    expect(cancelled.status).toBe("cancelled");
    const cancelledEvent = (await store.listEvents(ORG, cancelled.id)).find(
      (event) => event.type === "cancelled",
    );
    expect(cancelledEvent?.payload.reason).toContain("was cancelled");
    expect(cancelledEvent?.payload.childRunId).toBe("child-run");
  });

  it("resolves an audience fact and branches on it", async () => {
    const document: WorkflowDocument = {
      name: "audience-branch",
      trigger: { event: "order.paid" },
      steps: [
        { id: "who", kind: "resolve", params: { fact: "audience", from: "audience", key: "vip" } },
        {
          id: "branch",
          kind: "switch",
          params: [{ when: { "audience.member": true }, goto: "vip-end" }, { goto: "plain-end" }],
        },
        { id: "vip-end", kind: "end", params: { reason: "vip" } },
        { id: "plain-end", kind: "end", params: { reason: "plain" } },
      ],
    };
    const store = createMemoryWorkflowStore();
    const runner = ports({ audienceMemberships: vi.fn(async () => ["vip"]) });
    const run = await start(store, document, { userId: "user-1" });

    const result = await advance(run, definition(document), {
      store,
      ports: runner,
      now: () => T0,
    });

    expect(result.status).toBe("done");
    expect(result.facts.audience).toEqual({ audienceKey: "vip", member: true });
    const finished = (await store.listEvents(ORG, result.id)).find(
      (event) => event.type === "finished",
    );
    expect(finished?.payload.reason).toBe("vip");
  });

  it("parks when a tick's step budget is spent instead of spinning", async () => {
    const document: WorkflowDocument = {
      name: "loop",
      trigger: { event: "order.paid" },
      steps: [{ id: "again", kind: "switch", params: [{ goto: "again" }] }],
    };
    const store = createMemoryWorkflowStore();
    const run = await start(store, document);

    const result = await advance(run, definition(document), {
      store,
      ports: ports(),
      now: () => T0,
      budget: 3,
    });

    expect(result.status).toBe("waiting");
    expect(result.nextStepAt?.getTime()).toBeGreaterThan(T0.getTime());
    const events = await store.listEvents(ORG, result.id);
    expect(events.map((event) => event.type)).toContain("budget_exhausted");
  });

  it("fails a looping definition at the run's step budget instead of hanging", async () => {
    const document: WorkflowDocument = {
      name: "runaway",
      trigger: { event: "order.paid" },
      steps: [{ id: "again", kind: "switch", params: [{ goto: "again" }] }],
    };
    const store = createMemoryWorkflowStore();
    let run = await start(store, document);
    let clock = T0;

    for (let tick = 0; tick < 10 && run.status !== "failed"; tick += 1) {
      clock = new Date(clock.getTime() + 2_000);
      run = await advance(run, definition(document), {
        store,
        ports: ports(),
        now: () => clock,
      });
    }

    expect(run.status).toBe("failed");
    expect(run.error).toContain("step budget");
    const events = await store.listEvents(ORG, run.id);
    expect(events.at(-1)?.type).toBe("failed");
  });
});

describe("condition matching", () => {
  const scope = { cart: { exists: true, total: 120 }, country: "US", tags: ["a", "b"] };

  it("matches equality, arrays-as-membership, operators and exists", () => {
    expect(matchesCondition({ country: "US" }, scope)).toBe(true);
    expect(matchesCondition({ country: "CA" }, scope)).toBe(false);
    expect(matchesCondition({ country: ["US", "CA"] }, scope)).toBe(true);
    expect(matchesCondition({ "cart.total": { gte: 100 } }, scope)).toBe(true);
    expect(matchesCondition({ "cart.total": { lt: 100 } }, scope)).toBe(false);
    expect(matchesCondition({ "cart.exists": true }, scope)).toBe(true);
    expect(matchesCondition({ "cart.missing": { exists: false } }, scope)).toBe(true);
    expect(matchesCondition({ "cart.missing": { exists: true } }, scope)).toBe(false);
    expect(matchesCondition({ "cart.total": { notEquals: 120 } }, scope)).toBe(false);
    expect(matchesCondition({ "cart.total": { in: [100, 120] } }, scope)).toBe(true);
    expect(matchesCondition({ tags: { exists: true } }, scope)).toBe(true);
  });

  it("requires every entry to hold", () => {
    expect(matchesCondition({ country: "US", "cart.total": { gt: 100 } }, scope)).toBe(true);
    expect(matchesCondition({ country: "US", "cart.total": { gt: 200 } }, scope)).toBe(false);
  });

  it("stops at a step boundary when the caller aborts", async () => {
    // SRV-EX-04: a timed-out advance must not keep calling effects while another worker reclaims the lease.
    const controller = new AbortController();
    const calls: string[] = [];
    let advanced = 0;
    const run = {
      id: "run-abort",
      orgId: "org-1",
      definitionId: "def-1",
      status: "running",
      currentStep: "one",
      input: {},
      facts: {},
      stepCount: 0,
      attempt: 1,
      actorPermissions: [],
    } as unknown as Parameters<typeof advance>[0];

    const definition = {
      id: "def-1",
      orgId: "org-1",
      document: {
        name: "abortable",
        steps: [
          { id: "one", type: "effect", port: "probe" },
          { id: "two", type: "effect", port: "probe" },
        ],
      },
    } as unknown as Parameters<typeof advance>[1];

    const deps = {
      store: {
        appendEvent: async () => {
          advanced += 1;
          // The first step boundary is where the cancellation is observed.
          controller.abort();
        },
        saveRun: async () => undefined,
      },
      ports: {
        probe: async () => {
          calls.push("probe");
          return {};
        },
      },
      signal: controller.signal,
    } as unknown as Parameters<typeof advance>[2];

    const result = await advance(run, definition, deps);

    // The run is left for the lease to recover; it did not march through every step.
    expect(result.status).toBe("running");
    expect(calls.length).toBeLessThan(2);
    expect(advanced).toBeGreaterThan(0);
  });
});
