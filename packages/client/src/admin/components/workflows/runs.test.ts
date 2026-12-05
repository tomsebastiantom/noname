import type {
  WorkflowDefinitionDto,
  WorkflowRunEventDto,
  WorkflowRunViewDto,
} from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import {
  definitionForRun,
  definitionStatusTone,
  describeCompletion,
  describeExportExpiry,
  describeRunEvent,
  formatRelative,
  parkDescription,
  runStatusTone,
  skippedSends,
  stepFactRows,
  stepStateLabel,
  stepTableCaption,
} from "./runs";

const NOW = new Date("2026-12-05T10:00:00.000Z");

const definition: WorkflowDefinitionDto = {
  id: "def-1",
  orgId: "org-1",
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
      definitionId: "def-1",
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
    const rows = stepFactRows(definition, view().run, view().events);
    expect(rows.map((row) => `${row.stepId}:${row.state}`)).toEqual([
      "hello:recorded",
      "pause:completed-no-fact",
      "member:parked-here",
      "route:not-reached",
      "newcomer:not-reached",
      "done:not-reached",
    ]);
    expect(rows[1]?.detail).toBe("waiting until 2026-12-07T10:00:00.000Z");
    expect(stepStateLabel(rows[1]!)).toBe("completed — waiting until 2026-12-07T10:00:00.000Z");
    expect(stepStateLabel(rows[2]!)).toBe("parked here");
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
    const rows = stepFactRows(definition, done.run, done.events);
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
    const rows = stepFactRows(definition, withoutStep.run, withoutStep.events);
    const newcomer = rows.find((row) => row.stepId === "newcomer");
    expect(newcomer?.state).toBe("failed");
    expect(stepStateLabel(newcomer!)).toBe("failed — send: no recipient");
    expect(
      stepFactRows(definition, failed.run, failed.events).find((row) => row.stepId === "newcomer")
        ?.state,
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
    const row = stepFactRows(withWait, awaited.run, awaited.events).find(
      (candidate) => candidate.stepId === "wait-open",
    );
    expect(row?.state).toBe("parked-here");
    expect(row?.detail).toContain('waiting for event "comms.delivery.outcome"');
  });

  it("keeps facts the pinned definition no longer declares (the record is the answer)", () => {
    const rows = stepFactRows(
      definition,
      view({ facts: { hello: { sent: true }, legacy: { kept: true } } }).run,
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
    const rows = stepFactRows(null, view().run, []);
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
    const row = stepFactRows(definition, switched.run, switched.events).find(
      (candidate) => candidate.stepId === "route",
    );
    expect(row?.detail).toBe('matched {"repeatBuyer.member":true}');
    expect(row ? stepStateLabel(row) : null).toBe(
      'completed — matched {"repeatBuyer.member":true}',
    );
    const last = switched.events.at(-1);
    expect(last ? describeRunEvent(last) : null).toBe(
      'step completed (step route): matched {"repeatBuyer.member":true}',
    );
  });

  it("names the default branch and a foreach item count", () => {
    expect(describeCompletion({ branch: "default" })).toBe("default branch");
    expect(describeCompletion({ items: 3 })).toBe("3 item(s)");
    expect(describeCompletion({ next: "member" })).toBeNull();
    expect(describeRunEvent(event(1, "route", "step_completed", { branch: "default" }))).toBe(
      "step completed (step route): default branch",
    );
    expect(describeRunEvent(event(2, "each", "step_completed", { items: 3 }))).toBe(
      "step completed (step each): 3 item(s)",
    );
  });

  it("captions the table for the half of the record it can show", () => {
    expect(stepTableCaption(definition, view().run)).toMatch(/pinned definition v1/);
    expect(stepTableCaption(null, view().run)).toMatch(/not in the definitions list/);
  });
});

describe("why nothing was sent", () => {
  it("reads the skip from the timeline (with its trigger and withdrawal)", () => {
    const [skip] = skippedSends(view());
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
    const [skip] = skippedSends(older);
    expect(skip).toMatchObject({ stepId: "hello", reason: "no_consent", at: null });
  });

  it("does not double-count a skip recorded in both places", () => {
    expect(skippedSends(view())).toHaveLength(1);
  });

  it("says nothing skipped when nothing was", () => {
    const clean = view({ facts: {} });
    clean.events = [];
    expect(skippedSends(clean)).toEqual([]);
  });

  it("distinguishes the four export-withdrawal outcomes", () => {
    expect(describeExportExpiry({ expired: 1 })).toBe("export withdrawn (1)");
    expect(describeExportExpiry({ undetermined: ["first", "second"] })).toMatch(
      /could not name a single export/,
    );
    expect(describeExportExpiry({ skipped: "not-configured" })).toMatch(/not configured/);
    expect(describeExportExpiry({ error: "bucket down" })).toBe("withdrawal failed: bucket down");
    expect(describeExportExpiry(null)).toBeNull();
  });
});

describe("parking", () => {
  it("shows next_step_at and how far away it is", () => {
    expect(parkDescription(view().run, NOW)).toBe(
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
    expect(parkDescription(run.run, NOW)).toBe(
      'Waiting for event "comms.delivery.outcome" — timeout in 1h 0m',
    );
  });

  it("is null for a run that is not parked, and honest about a missing deadline", () => {
    expect(parkDescription(view({ status: "done" }).run, NOW)).toBeNull();
    expect(parkDescription(view({ nextStepAt: null }).run, NOW)).toBe(
      "Waiting, with no deadline recorded",
    );
  });

  it("formats future and overdue distances", () => {
    expect(formatRelative(new Date("2026-12-05T10:00:30.000Z"), NOW)).toBe("in 30s");
    expect(formatRelative(new Date("2026-12-05T09:59:00.000Z"), NOW)).toBe("overdue by 1m 0s");
    expect(formatRelative(new Date("2026-12-05T09:00:00.000Z"), NOW)).toBe("overdue by 1h 0m");
  });
});

describe("presentation", () => {
  it("tones statuses by outcome", () => {
    expect(runStatusTone("done")).toBe("ok");
    expect(runStatusTone("waiting")).toBe("warn");
    expect(runStatusTone("failed")).toBe("bad");
    expect(definitionStatusTone("published")).toBe("ok");
    expect(definitionStatusTone("draft")).toBe("warn");
  });

  it("summarises the events an operator opens the run for", () => {
    expect(describeRunEvent(view().events[0]!)).toBe(
      "send skipped (step hello): no_consent [policy]",
    );
    expect(
      describeRunEvent(event(3, "pause", "parked", { nextStepAt: "2026-12-07T10:00:00.000Z" })),
    ).toBe("parked (step pause) until 2026-12-07T10:00:00.000Z");
  });
});
