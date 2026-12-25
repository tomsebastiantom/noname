import type {
  WorkflowDocumentDto,
  WorkflowRunEventDto,
  WorkflowRunViewDto,
} from "@noname/contracts/workflows";
import { adminWorkflowsSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import {
  definitionForRun,
  describeCompletion,
  describeExportExpiry,
  describeRunEvent,
  documentStatusTone,
  formatRelative,
  parkDescription,
  parkedSubWorkflow,
  runStatusTone,
  skippedSends,
  stepFactRows,
  stepStateLabel,
  stepTableCaption,
} from "./runs";
import type { RunHistoryLabels } from "./workflows-admin-labels";

const LABELS = (() => {
  const spec = adminWorkflowsSpec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "WorkflowsAdmin",
  );
  return (panel?.props ?? {}) as unknown as RunHistoryLabels;
})();

const NOW = new Date("2026-12-05T10:00:00.000Z");

const definition: WorkflowDocumentDto = {
  id: "def-1",
  orgId: "org-1",
  workflowId: "wf-1",
  name: "welcome-series",
  version: 1,
  status: "published",
  document: {
    name: "welcome-series",
    trigger: { event: "workflow.welcome.requested" },
    steps: [
      { id: "hello", kind: "send", params: { trigger: "welcome" } },
      { id: "pause", kind: "wait", params: { days: 2 } },
      { id: "member", kind: "resolve", params: { fact: "repeatBuyer", from: "audience" } },
      { id: "route", kind: "switch", params: [{ goto: "newcomer" }] },
      { id: "newcomer", kind: "send", params: { trigger: "welcome" } },
      { id: "done", kind: "end", params: {} },
    ],
  },
  createdBy: "user-1",
  createdAt: "2026-12-05T09:00:00.000Z",
  publishedAt: "2026-12-05T09:01:00.000Z",
  source: null,
};

function event(
  seq: number,
  stepId: string | null,
  type: WorkflowRunEventDto["type"],
  payload: Record<string, unknown> = {},
): WorkflowRunEventDto {
  return {
    id: `e${seq}`,
    runId: "run-1",
    seq,
    stepId,
    type,
    payload,
    createdAt: `2026-12-05T09:59:0${seq}.000Z`,
  };
}

/**
 * The sequence the runner actually produces for the seeded flow: `wait` parks (no `step_completed`), the run's
 * `currentStep` becomes its successor, and the resolve/switch/send/end steps complete normally. The earlier fixture
 * fabricated a `step_completed` for the wait, a sequence the runner never emits.
 */
function view(overrides: Partial<WorkflowRunViewDto["run"]> = {}): WorkflowRunViewDto {
  return {
    run: {
      id: "run-1",
      orgId: "org-1",
      workflowId: "wf-1",
      documentId: "def-1",
      name: "welcome-series",
      version: 1,
      driver: "durable",
      status: "waiting",
      currentStep: "member",
      facts: {
        hello: { skipped: true, reason: "no_consent", kind: "policy", channel: "email" },
      },
      input: { to: "sam@example.com", userId: "user-42" },
      nextStepAt: "2026-12-07T10:00:00.000Z",
      awaitedEvent: null,
      attempt: 2,
      stepCount: 1,
      parentRunId: null,
      parentStepId: null,
      startedAt: "2026-12-05T09:59:00.000Z",
      finishedAt: null,
      error: null,
      ...overrides,
    },
    events: [
      event(1, "hello", "send_skipped", {
        trigger: "welcome",
        skipped: true,
        reason: "no_consent",
        kind: "policy",
        channel: "email",
        exportExpiry: { expired: 1 },
      }),
      event(2, "pause", "parked", {
        nextStepAt: "2026-12-07T10:00:00.000Z",
        nextStepId: "member",
      }),
    ],
  };
}

describe("the pinned definition and step facts", () => {
  it("finds the definition by the id a run pins", () => {
    expect(definitionForRun([definition], view().run)?.id).toBe("def-1");
    expect(definitionForRun([], view().run)).toBeNull();
  });

  it("labels a wait that elapsed as completed, not 'not reached'", () => {
    const rows = stepFactRows(definition, view().run, LABELS, view().events);
    expect(rows.map((row) => `${row.stepId}:${row.state}`)).toEqual([
      "hello:recorded",
      "pause:completed-no-fact",
      "member:parked-here",
      "route:not-reached",
      "newcomer:not-reached",
      "done:not-reached",
    ]);
    expect(rows[1]?.detail).toBe("waiting until 2026-12-07T10:00:00.000Z");
    expect(stepStateLabel(rows[1]!, LABELS)).toBe(
      "completed — waiting until 2026-12-07T10:00:00.000Z",
    );
    expect(stepStateLabel(rows[2]!, LABELS)).toBe("parked here");
    expect(rows[0]?.fact).toMatchObject({ reason: "no_consent" });
  });

  it("labels a successful run's wait, switch and end from the timeline", () => {
    const done = view({
      status: "done",
      currentStep: null,
      finishedAt: "2026-12-07T10:00:01.000Z",
      facts: {
        hello: { deliveryId: "d1" },
        member: { repeatBuyer: { audienceKey: "repeat-buyers", member: false } },
        newcomer: { deliveryId: "d2" },
      },
    });
    done.events = [
      event(1, "hello", "step_completed", { next: "pause" }),
      event(2, "pause", "parked", { nextStepAt: "2026-12-07T10:00:00.000Z", nextStepId: "member" }),
      event(3, null, "resumed", { attempt: 2 }),
      event(4, "member", "step_completed", { next: "route" }),
      event(5, "route", "step_completed", { next: "newcomer", branch: "default" }),
      event(6, "newcomer", "step_completed", { next: "done" }),
      event(7, "done", "finished", { reason: "workflow ended" }),
    ];
    const rows = stepFactRows(definition, done.run, LABELS, done.events);
    expect(rows.map((row) => `${row.stepId}:${row.state}`)).toEqual([
      "hello:recorded",
      "pause:completed-no-fact",
      "member:recorded",
      "route:completed-no-fact",
      "newcomer:recorded",
      "done:completed-no-fact",
    ]);
    expect(rows[3]?.detail).toBe("default branch");
    expect(rows[5]?.detail).toBe("workflow ended");
  });

  it("labels a failed step as failed, not 'running here'", () => {
    const failed = view({
      status: "failed",
      currentStep: "newcomer",
      error: "send: no recipient",
      facts: { hello: { deliveryId: "d1" } },
    });
    failed.events = [
      event(1, "hello", "step_completed", { next: "pause" }),
      event(2, null, "failed", { error: "send: no recipient" }),
    ];
    // The run-level `failed` event normally carries the current step; without it the row still must not say "running".
    const withoutStep = {
      ...failed,
      events: [failed.events[0]!, event(3, "newcomer", "failed", { error: "send: no recipient" })],
    };
    const rows = stepFactRows(definition, withoutStep.run, LABELS, withoutStep.events);
    const newcomer = rows.find((row) => row.stepId === "newcomer");
    expect(newcomer?.state).toBe("failed");
    expect(stepStateLabel(newcomer!, LABELS)).toBe("failed — send: no recipient");
    expect(
      stepFactRows(definition, failed.run, LABELS, failed.events).find(
        (row) => row.stepId === "newcomer",
      )?.state,
    ).toBe("failed");
  });

  it("parks an await on the event it waits for", () => {
    const awaited = view({
      currentStep: "wait-open",
      nextStepAt: "2026-12-05T11:00:00.000Z",
      awaitedEvent: {
        event: "comms.delivery.outcome",
        timeoutAt: "2026-12-05T11:00:00.000Z",
        stepId: "wait-open",
        onTimeout: "nudge",
        correlationKey: "d1",
      },
    });
    awaited.events = [
      event(1, "hello", "step_completed", { next: "wait-open" }),
      event(2, "wait-open", "parked", {
        nextStepAt: "2026-12-05T11:00:00.000Z",
        nextStepId: "nudge",
        await: { event: "comms.delivery.outcome", timeoutAt: "2026-12-05T11:00:00.000Z" },
      }),
    ];
    const withWait = {
      ...definition,
      document: {
        ...definition.document,
        steps: [
          { id: "hello", kind: "send", params: { trigger: "welcome" } },
          { id: "wait-open", kind: "await", params: { event: "comms.delivery.outcome" } },
          { id: "nudge", kind: "send", params: { trigger: "welcome" } },
        ],
      },
    };
    const row = stepFactRows(withWait, awaited.run, LABELS, awaited.events).find(
      (candidate) => candidate.stepId === "wait-open",
    );
    expect(row?.state).toBe("parked-here");
    expect(row?.detail).toContain('waiting for event "comms.delivery.outcome"');
  });

  it("keeps facts the pinned definition no longer declares (the record is the answer)", () => {
    const rows = stepFactRows(
      definition,
      view({ facts: { hello: { sent: true }, legacy: { kept: true } } }).run,
      LABELS,
      [],
    );
    expect(rows.find((row) => row.stepId === "legacy")).toEqual({
      stepId: "legacy",
      kind: "unknown",
      state: "recorded",
      fact: { kept: true },
      detail: null,
    });
  });

  it("works without a definition: every fact becomes a row", () => {
    const rows = stepFactRows(null, view().run, LABELS, []);
    expect(rows.map((row) => row.stepId)).toEqual(["hello"]);
  });
});

describe("why it took a branch", () => {
  it("names the branch a switch took and the condition it matched", () => {
    const switched = view();
    switched.events = [
      ...switched.events,
      event(3, "route", "step_completed", {
        next: "newcomer",
        branch: { "repeatBuyer.member": true },
      }),
    ];
    const row = stepFactRows(definition, switched.run, LABELS, switched.events).find(
      (candidate) => candidate.stepId === "route",
    );
    expect(row?.detail).toBe('matched {"repeatBuyer.member":true}');
    expect(row ? stepStateLabel(row, LABELS) : null).toBe(
      'completed — matched {"repeatBuyer.member":true}',
    );
    const last = switched.events.at(-1);
    expect(last ? describeRunEvent(last, LABELS) : null).toBe(
      'step completed (step route): matched {"repeatBuyer.member":true}',
    );
  });

  it("names the default branch and a foreach item count", () => {
    expect(describeCompletion({ branch: "default" }, LABELS)).toBe("default branch");
    expect(describeCompletion({ items: 3 }, LABELS)).toBe("3 item(s)");
    expect(describeCompletion({ next: "member" }, LABELS)).toBeNull();
    expect(
      describeRunEvent(event(1, "route", "step_completed", { branch: "default" }), LABELS),
    ).toBe("step completed (step route): default branch");
    expect(describeRunEvent(event(2, "each", "step_completed", { items: 3 }), LABELS)).toBe(
      "step completed (step each): 3 item(s)",
    );
  });

  it("captions the table for the half of the record it can show", () => {
    expect(stepTableCaption(definition, view().run, LABELS)).toMatch(/pinned definition v1/);
    expect(stepTableCaption(null, view().run, LABELS)).toMatch(/not in the definitions list/);
  });
});

describe("why nothing was sent", () => {
  it("reads the skip from the timeline (with its trigger and withdrawal)", () => {
    const [skip] = skippedSends(view(), LABELS);
    expect(skip).toEqual({
      stepId: "hello",
      trigger: "welcome",
      reason: "no_consent",
      kind: "policy",
      channel: "email",
      exportExpiry: { expired: 1 },
      at: "2026-12-05T09:59:01.000Z",
    });
  });

  it("falls back to the run facts when the event is absent (older runs)", () => {
    const older = view();
    older.events = [];
    const [skip] = skippedSends(older, LABELS);
    expect(skip).toMatchObject({ stepId: "hello", reason: "no_consent", at: null });
  });

  it("does not double-count a skip recorded in both places", () => {
    expect(skippedSends(view(), LABELS)).toHaveLength(1);
  });

  it("says nothing skipped when nothing was", () => {
    const clean = view({ facts: {} });
    clean.events = [];
    expect(skippedSends(clean, LABELS)).toEqual([]);
  });

  it("distinguishes the four export-withdrawal outcomes", () => {
    expect(describeExportExpiry({ expired: 1 }, LABELS)).toBe("export withdrawn (1)");
    expect(describeExportExpiry({ undetermined: ["first", "second"] }, LABELS)).toMatch(
      /could not name a single export/,
    );
    expect(describeExportExpiry({ skipped: "not-configured" }, LABELS)).toMatch(/not configured/);
    expect(describeExportExpiry({ error: "bucket down" }, LABELS)).toBe(
      "withdrawal failed: bucket down",
    );
    expect(describeExportExpiry(null, LABELS)).toBeNull();
  });
});

describe("every park shape, and failures that are not results", () => {
  it("renders a retry-park as parked here, not as its retry counter fact", () => {
    const retrying = view({
      currentStep: "newcomer",
      status: "waiting",
      facts: { hello: { deliveryId: "d1" }, newcomer: { retries: 1 } },
    });
    retrying.events = [
      event(1, "hello", "step_completed", { next: "pause" }),
      event(2, "pause", "parked", {
        nextStepAt: "2026-12-06T10:00:00.000Z",
        nextStepId: "newcomer",
      }),
      event(3, "newcomer", "parked", {
        nextStepAt: "2026-12-05T10:00:05.000Z",
        nextStepId: "newcomer",
        retryAttempt: 1,
        delayMs: 250,
      }),
    ];
    const row = stepFactRows(definition, retrying.run, LABELS, retrying.events).find(
      (candidate) => candidate.stepId === "newcomer",
    );
    expect(row?.state).toBe("parked-here");
    expect(row?.fact).toBeNull();
    expect(row?.detail).toBe("retry attempt 1 (250 ms)");
  });

  it("renders a foreach park with its item cursor", () => {
    const looping: WorkflowDocumentDto = {
      ...definition,
      document: {
        ...definition.document,
        steps: [{ id: "each", kind: "foreach", params: { over: "facts.people", steps: [] } }],
      },
    };
    const parked = view({ currentStep: "each", facts: {} });
    parked.events = [
      event(1, "each", "parked", {
        nextStepAt: "2026-12-05T10:00:05.000Z",
        nextStepId: "each",
        foreach: { item: 1, itemCount: 3, nextNestedStep: 0 },
      }),
    ];
    const row = stepFactRows(looping, parked.run, LABELS, parked.events).find(
      (candidate) => candidate.stepId === "each",
    );
    expect(row?.state).toBe("parked-here");
    expect(row?.detail).toBe("loop at item 2 of 3, next nested step 1");
  });

  it("completes an await on timeout and on the event it waited for", () => {
    const awaited: WorkflowDocumentDto = {
      ...definition,
      document: {
        ...definition.document,
        steps: [
          { id: "wait-open", kind: "await", params: { event: "comms.delivery.outcome" } },
          { id: "nudge", kind: "send", params: { trigger: "welcome" } },
        ],
      },
    };
    const timedOut = view({ currentStep: "nudge", facts: {} });
    timedOut.events = [
      event(1, "wait-open", "timed_out", { event: "comms.delivery.outcome", next: "nudge" }),
    ];
    const timedRow = stepFactRows(awaited, timedOut.run, LABELS, timedOut.events).find(
      (candidate) => candidate.stepId === "wait-open",
    );
    expect(timedRow?.state).toBe("completed-no-fact");
    expect(timedRow?.detail).toBe('timed out waiting for "comms.delivery.outcome"');

    const received = view({ currentStep: "nudge", facts: {} });
    received.events = [
      event(1, "wait-open", "event_received", { event: "comms.delivery.outcome" }),
    ];
    const eventRow = stepFactRows(awaited, received.run, LABELS, received.events).find(
      (candidate) => candidate.stepId === "wait-open",
    );
    expect(eventRow?.state).toBe("completed-no-fact");
    expect(eventRow?.detail).toBe('event "comms.delivery.outcome" arrived');
  });

  it("shows a caught failure as failed, not as its recorded error fact", () => {
    // The runner's catch path writes `facts[step] = { error }` (its own test asserts that shape), so an error-only
    // fact must not shadow the failure event.
    const caught = view({
      currentStep: "done",
      status: "waiting",
      facts: { newcomer: { error: "send: provider down" } },
    });
    caught.events = [
      event(1, "newcomer", "step_failed", { error: "send: provider down", catch: "end" }),
      event(2, "newcomer", "finished", { reason: "caught" }),
    ];
    const row = stepFactRows(definition, caught.run, LABELS, caught.events).find(
      (candidate) => candidate.stepId === "newcomer",
    );
    expect(row?.state).toBe("failed");
    expect(row?.fact).toBeNull();
    expect(row?.detail).toBe("caught to end — send: provider down");
  });

  it("treats a retry-counter-only fact with no parked event as parked here, not a result", () => {
    const retrying = view({
      currentStep: "newcomer",
      status: "waiting",
      facts: { newcomer: { retries: 2 } },
    });
    retrying.events = [event(1, "hello", "step_completed", { next: "pause" })];
    const row = stepFactRows(definition, retrying.run, LABELS, retrying.events).find(
      (candidate) => candidate.stepId === "newcomer",
    );
    expect(row?.state).toBe("parked-here");
    expect(row?.fact).toBeNull();
    expect(row?.detail).toBe("retry attempt 2");
  });

  it("does not let a run-level failure override the step that just completed", () => {
    const budget = view({
      currentStep: "route",
      status: "failed",
      facts: {},
      error: "step budget of 5 exceeded",
    });
    budget.events = [
      event(1, "route", "step_completed", { next: "newcomer" }),
      event(2, "route", "failed", { error: "step budget of 5 exceeded" }),
    ];
    const row = stepFactRows(definition, budget.run, LABELS, budget.events).find(
      (candidate) => candidate.stepId === "route",
    );
    expect(row?.state).toBe("completed-no-fact");
    expect(row?.detail).toBeNull();
  });
});

describe("parking", () => {
  it("shows next_step_at and how far away it is", () => {
    expect(parkDescription(view().run, NOW, LABELS)).toBe(
      "Parked until 2026-12-07T10:00:00.000Z (in 2d 0h)",
    );
  });

  it("names an awaited event instead of pretending it is a timer", () => {
    const run = view({
      awaitedEvent: {
        event: "comms.delivery.outcome",
        timeoutAt: "2026-12-05T11:00:00.000Z",
        stepId: "wait-for-open",
        onTimeout: "nudge",
        correlationKey: "delivery-1",
      },
    });
    expect(parkDescription(run.run, NOW, LABELS)).toBe(
      'Waiting for event "comms.delivery.outcome" — timeout in 1h 0m',
    );
  });

  it("is null for a run that is not parked, and honest about a missing deadline", () => {
    expect(parkDescription(view({ status: "done" }).run, NOW, LABELS)).toBeNull();
    expect(parkDescription(view({ nextStepAt: null }).run, NOW, LABELS)).toBe(
      "Waiting, with no deadline recorded",
    );
  });

  it("names and links the child run a parked sub-workflow waits on (D-018)", () => {
    const events = [
      event(1, "call", "parked", {
        subWorkflow: { runId: "child-1", name: "child-flow", workflowId: "wf-2" },
      }),
    ];
    expect(parkedSubWorkflow(events)).toEqual({
      runId: "child-1",
      name: "child-flow",
      workflowId: "wf-2",
    });
    expect(parkDescription(view({ nextStepAt: null }).run, NOW, LABELS, events)).toBe(
      'waiting for child run "child-1" (child-flow)',
    );
    expect(describeRunEvent(events[0]!, LABELS)).toBe(
      'parked (step call), waiting for child run "child-1" (child-flow)',
    );
  });

  it("formats future and overdue distances", () => {
    expect(formatRelative(new Date("2026-12-05T10:00:30.000Z"), NOW, LABELS)).toBe("in 30s");
    expect(formatRelative(new Date("2026-12-05T09:59:00.000Z"), NOW, LABELS)).toBe(
      "overdue by 1m 0s",
    );
    expect(formatRelative(new Date("2026-12-05T09:00:00.000Z"), NOW, LABELS)).toBe(
      "overdue by 1h 0m",
    );
  });
});

describe("presentation", () => {
  it("tones statuses by outcome", () => {
    expect(runStatusTone("done")).toBe("ok");
    expect(runStatusTone("waiting")).toBe("warn");
    expect(runStatusTone("failed")).toBe("bad");
    expect(documentStatusTone("published")).toBe("ok");
    expect(documentStatusTone("draft")).toBe("warn");
  });

  it("summarises the events an operator opens the run for", () => {
    expect(describeRunEvent(view().events[0]!, LABELS)).toBe(
      "send skipped (step hello): no_consent [policy]",
    );
    expect(
      describeRunEvent(
        event(3, "pause", "parked", { nextStepAt: "2026-12-07T10:00:00.000Z" }),
        LABELS,
      ),
    ).toBe("parked (step pause) until 2026-12-07T10:00:00.000Z");
  });
});
