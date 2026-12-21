import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it, vi } from "vitest";
import { createTraceStore, type TraceObservation, type TraceStore } from "../traces";
import { RUN_TRACE_FACT, readRunTrace } from "./agent-step";
import type { WorkflowDocument } from "./document";
import { createMemoryWorkflowStore } from "./memory-store";
import type { WorkflowRunRow } from "./ports";
import { advance } from "./runner";
import { createWorkflowService, type WorkflowService } from "./service";

const ORG = "org-1";
const ACTOR = { kind: "human" as const, id: "admin-1" };
const T0 = new Date("2026-12-20T12:00:00.000Z");
const MINUTE = 60_000;

function parkedDocument(): WorkflowDocument {
  return {
    name: "parked-then-done",
    trigger: { event: "order.paid" },
    steps: [
      { id: "pause", kind: "wait", params: { minutes: 5 } },
      { id: "done", kind: "end", params: {} },
    ],
  };
}

function failingDocument(): WorkflowDocument {
  return {
    name: "transform-error",
    trigger: { event: "order.paid" },
    steps: [{ id: "boom", kind: "transform", params: { expr: '$error("boom")' } }],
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

function createCollectingStore(clock: () => Date): {
  traces: ReturnType<typeof createTraceStore>;
  observations: TraceObservation[];
} {
  const observations: TraceObservation[] = [];
  const traces = createTraceStore({
    sink: {
      async append(batch) {
        observations.push(...batch);
      },
    },
    clock,
    flushIntervalMs: 0,
  });
  return { traces, observations };
}

function createService(
  store: ReturnType<typeof createMemoryWorkflowStore>,
  now: () => Date,
  traces?: ReturnType<typeof createTraceStore>,
): WorkflowService {
  return createWorkflowService({
    store,
    ports: { notify: vi.fn(async () => ({ deliveryId: "delivery-1" })) },
    now,
    ...(traces ? { traces } : {}),
  });
}

async function startRun(service: WorkflowService, document: WorkflowDocument) {
  const workflow = await publish(service, document);
  const started = await service.startRun(ORG, ACTOR, { workflowId: workflow.workflowId }, [
    PERMISSIONS.CONTENT_DRAFT_WRITE,
  ]);
  if (!started.ok) throw new Error(started.error);
  return started.value.run;
}

describe("AR-T1: workflow run root span", () => {
  it("starts one root run span on first start and closes it once at done across park/resume", async () => {
    let now = T0;
    let traceNow = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces, observations } = createCollectingStore(() => traceNow);
    const service = createService(store, () => now, traces);

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    expect(parked.status).toBe("waiting");
    const persisted = readRunTrace(parked.facts);
    expect(persisted?.spanRef?.kind).toBe("run");
    expect(persisted?.spanRef?.startedAt).toBe(T0.toISOString());
    await traces.flush();
    // Started but not ended while the run is parked.
    expect(observations).toHaveLength(0);

    now = new Date(T0.getTime() + 10 * MINUTE);
    traceNow = new Date(T0.getTime() + 5 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    await traces.flush();

    const runSpans = observations.filter((row) => row.kind === "run");
    expect(runSpans).toHaveLength(1);
    const span = runSpans[0];
    if (!span) throw new Error("expected a run span");
    expect(span.name).toBe("workflow");
    expect(span.traceId).toBe(persisted?.context.traceId);
    expect(span.parentSpanId).toBeNull();
    expect(span.runId).toBe(parked.id);
    expect(span.rootRunId).toBe(parked.id);
    expect(span.parentRunId).toBeNull();
    expect(span.status).toBe("ok");
    expect(span.startedAt.toISOString()).toBe(T0.toISOString());
    expect(span.endedAt.toISOString()).toBe(new Date(T0.getTime() + 5 * MINUTE).toISOString());
    expect(span.durationMs).toBe(5 * MINUTE);
    expect(JSON.parse(span.result.inlineJson)).toMatchObject({ status: "done" });
    expect(JSON.parse(span.metadataJson)).toMatchObject({ workflowName: "parked-then-done" });

    const terminal = (await store.getRun(ORG, parked.id)) ?? parked;
    expect(terminal.status).toBe("done");
    // The open ref is stripped in the terminal row; the context remains for the tree.
    expect(readRunTrace(terminal.facts)?.spanRef).toBeUndefined();
    expect(readRunTrace(terminal.facts)?.context.traceId).toBe(persisted?.context.traceId);
    // Public facts hide the reserved trace fact entirely.
    const view = await service.getRun(ORG, parked.id);
    expect(view?.run.facts).not.toHaveProperty(RUN_TRACE_FACT);
  });

  it("closes the root span as error with the run's real error on failure", async () => {
    const now = T0;
    let traceNow = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces, observations } = createCollectingStore(() => traceNow);
    const service = createService(store, () => now, traces);

    const started = await startRun(service, failingDocument());
    traceNow = new Date(T0.getTime() + MINUTE);
    const failed = (await store.getRun(ORG, started.id)) ?? started;
    expect(failed.status).toBe("failed");
    await traces.flush();

    const runSpans = observations.filter((row) => row.kind === "run");
    expect(runSpans).toHaveLength(1);
    expect(runSpans[0]?.status).toBe("error");
    expect(runSpans[0]?.error?.message).toContain("transform:");
    expect(JSON.parse(runSpans[0]?.result.inlineJson ?? "{}")).toMatchObject({ status: "failed" });
    expect(readRunTrace(failed.facts)?.spanRef).toBeUndefined();
  });

  it("does not duplicate the root span on duplicate resume / terminal re-entry", async () => {
    let now = T0;
    const traceNow = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces, observations } = createCollectingStore(() => traceNow);
    const service = createService(store, () => now, traces);

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    now = new Date(T0.getTime() + 10 * MINUTE);

    const first = await service.resumeRun(ORG, parked.id);
    expect(first.ok).toBe(true);
    const second = await service.resumeRun(ORG, parked.id);
    expect(second.ok).toBe(false);
    // Re-entering the runner with the terminal row is a no-op too.
    const terminal = (await store.getRun(ORG, parked.id)) ?? parked;
    const definition = await store.getDocument(ORG, terminal.definitionId);
    if (!definition) throw new Error("missing pinned definition");
    await advance(terminal, definition, {
      store,
      ports: { notify: vi.fn(async () => ({ deliveryId: "delivery-1" })) },
      now: () => now,
      traces,
    });
    await traces.flush();

    expect(observations.filter((row) => row.kind === "run")).toHaveLength(1);
  });

  it("writes no span and no trace fact when no trace store is wired", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const service = createService(store, () => now);

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    expect(parked.status).toBe("waiting");
    expect(parked.facts).not.toHaveProperty(RUN_TRACE_FACT);
    expect(readRunTrace(parked.facts)).toBeNull();

    now = new Date(T0.getTime() + 10 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    const done = (await store.getRun(ORG, parked.id)) ?? parked;
    expect(done.status).toBe("done");
    expect(readRunTrace(done.facts)).toBeNull();
  });

  it("swallows a failing store on start (run still parks and completes)", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const failingStore = {
      startSpan: vi.fn(() => {
        throw new Error("trace store down");
      }),
      resumeSpan: vi.fn(() => {
        throw new Error("trace store down");
      }),
      endSpan: vi.fn(async () => {
        throw new Error("trace store down");
      }),
      flush: vi.fn(async () => {
        throw new Error("trace store down");
      }),
      close: vi.fn(async () => {}),
      pendingCount: () => 0,
    } as unknown as TraceStore;
    const service = createService(store, () => now, failingStore as never);

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    expect(parked.status).toBe("waiting");
    expect(readRunTrace(parked.facts)).toBeNull();

    now = new Date(T0.getTime() + 10 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    const done = (await store.getRun(ORG, parked.id)) ?? parked;
    expect(done.status).toBe("done");
    expect(done.error).toBeNull();
  });

  it("swallows a failing store on end (run outcome is unchanged)", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces } = createCollectingStore(() => T0);
    const failingEnd: TraceStore = {
      ...traces,
      resumeSpan: () =>
        ({
          end: async () => {
            throw new Error("trace store down");
          },
        }) as never,
    };
    const service = createService(store, () => now, failingEnd as never);

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    now = new Date(T0.getTime() + 10 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    const done = (await store.getRun(ORG, parked.id)) ?? parked;
    expect(done.status).toBe("done");
    expect(done.error).toBeNull();
    // The real store still holds nothing: the failed close never enqueued a row.
    expect(traces.pendingCount()).toBe(0);
  });

  it("closes the root span as cancelled when the run is cancelled", async () => {
    const now = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces, observations } = createCollectingStore(() => now);
    const service = createService(store, () => now, traces);

    const started = await startRun(service, parkedDocument());
    const cancelled = await service.cancelRun(ORG, ACTOR, started.id);
    expect(cancelled.ok).toBe(true);
    await traces.flush();

    const runSpans = observations.filter((row) => row.kind === "run");
    expect(runSpans).toHaveLength(1);
    expect(runSpans[0]?.status).toBe("cancelled");
    expect(JSON.parse(runSpans[0]?.result.inlineJson ?? "{}")).toMatchObject({
      status: "cancelled",
    });
    const terminal = (await store.getRun(ORG, started.id)) as WorkflowRunRow;
    expect(readRunTrace(terminal.facts)?.spanRef).toBeUndefined();
    expect(readRunTrace(terminal.facts)?.context.traceId).toBeDefined();
    // A second cancel is a no-op and cannot close a second span.
    const again = await service.cancelRun(ORG, ACTOR, started.id);
    expect(again.ok).toBe(false);
    await traces.flush();
    expect(observations.filter((row) => row.kind === "run")).toHaveLength(1);
  });

  it("emits one run span when a runner finish races an operator cancel", async () => {
    let now = T0;
    const store = createMemoryWorkflowStore({ now: () => now });
    const { traces, observations } = createCollectingStore(() => now);
    let serviceRef: WorkflowService | undefined;
    let raced = false;
    const racingStore: ReturnType<typeof createMemoryWorkflowStore> = {
      ...store,
      async saveTerminalRun(run) {
        if (!raced) {
          raced = true;
          await serviceRef?.cancelRun(ORG, ACTOR, run.id);
        }
        return store.saveTerminalRun(run);
      },
    };
    const service = createService(racingStore, () => now, traces);
    serviceRef = service;

    const started = await startRun(service, parkedDocument());
    const parked = (await store.getRun(ORG, started.id)) ?? started;
    now = new Date(T0.getTime() + 10 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.value.run.status).toBe("cancelled");
    await traces.flush();

    const runSpans = observations.filter((row) => row.kind === "run");
    expect(runSpans).toHaveLength(1);
    expect(runSpans[0]?.status).toBe("cancelled");
    const terminal = (await store.getRun(ORG, parked.id)) ?? parked;
    expect(terminal.status).toBe("cancelled");
    expect(readRunTrace(terminal.facts)?.spanRef).toBeUndefined();
  });

  it("strips and closes the root span when the pinned definition is missing", async () => {
    let now = T0;
    const base = createMemoryWorkflowStore({ now: () => now });
    let hideDefinition = false;
    const store: ReturnType<typeof createMemoryWorkflowStore> = {
      ...base,
      async getDocument(orgId, id) {
        return hideDefinition ? null : base.getDocument(orgId, id);
      },
    };
    const { traces, observations } = createCollectingStore(() => now);
    const service = createService(store, () => now, traces);

    const started = await startRun(service, parkedDocument());
    const parked = (await base.getRun(ORG, started.id)) ?? started;
    hideDefinition = true;
    now = new Date(T0.getTime() + 10 * MINUTE);
    const resumed = await service.resumeRun(ORG, parked.id);
    expect(resumed.ok).toBe(true);
    if (resumed.ok) expect(resumed.value.run.status).toBe("failed");
    await traces.flush();

    const runSpans = observations.filter((row) => row.kind === "run");
    expect(runSpans).toHaveLength(1);
    expect(runSpans[0]?.status).toBe("error");
    expect(runSpans[0]?.error?.message).toContain("pinned definition is missing");
    const terminal = (await base.getRun(ORG, parked.id)) ?? parked;
    expect(readRunTrace(terminal.facts)?.spanRef).toBeUndefined();
  });
});
