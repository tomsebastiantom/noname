import type { WorkflowDefinitionDto, WorkflowRunViewDto } from "@noname/contracts/workflows";
import { describe, expect, it } from "vitest";
import {
  definitionForRun,
  definitionStatusTone,
  describeExportExpiry,
  describeRunEvent,
  formatRelative,
  parkDescription,
  runStatusTone,
  skippedSends,
  stepFactRows,
  stepStateLabel,
  whySkippedSummary,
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
      attempt: 1,
      stepCount: 2,
      parentRunId: null,
      parentStepId: null,
      startedAt: "2026-12-05T09:59:00.000Z",
      finishedAt: null,
      error: null,
      ...overrides,
    },
    events: [
      {
        id: "e1",
        runId: "run-1",
        seq: 1,
        stepId: "hello",
        type: "send_skipped",
        payload: {
          trigger: "welcome",
          skipped: true,
          reason: "no_consent",
          kind: "policy",
          channel: "email",
          exportExpiry: { expired: 1 },
        },
        createdAt: "2026-12-05T09:59:01.000Z",
      },
      {
        id: "e2",
        runId: "run-1",
        seq: 2,
        stepId: "pause",
        type: "step_completed",
        payload: { next: "member" },
        createdAt: "2026-12-05T09:59:02.000Z",
      },
    ],
  };
}

describe("the pinned definition and step facts", () => {
  it("finds the definition by the id a run pins", () => {
    expect(definitionForRun([definition], view().run)?.id).toBe("def-1");
    expect(definitionForRun([], view().run)).toBeNull();
  });

  it("shows one row per step, with the state that explains a missing fact", () => {
    const rows = stepFactRows(definition, view().run, view().events);
    expect(rows.map((row) => `${row.stepId}:${row.state}`)).toEqual([
      "hello:recorded",
      "pause:completed-no-fact",
      "member:parked-here",
      "route:not-reached",
      "newcomer:not-reached",
      "done:not-reached",
    ]);
    expect(stepStateLabel(rows[0]!)).toBe("fact recorded");
    expect(stepStateLabel(rows[1]!)).toMatch(/records no fact/);
    expect(rows[0]?.fact).toMatchObject({ reason: "no_consent" });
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
    });
  });

  it("works without a definition: every fact becomes a row", () => {
    const rows = stepFactRows(null, view().run, []);
    expect(rows.map((row) => row.stepId)).toEqual(["hello"]);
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
    expect(whySkippedSummary(view())).toBe("hello: no_consent (policy) on email");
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
    expect(whySkippedSummary(clean)).toBe("nothing skipped");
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
      describeRunEvent({
        id: "e3",
        runId: "run-1",
        seq: 3,
        stepId: "pause",
        type: "parked",
        payload: { nextStepAt: "2026-12-07T10:00:00.000Z" },
        createdAt: "2026-12-05T09:59:03.000Z",
      }),
    ).toBe("parked (step pause) until 2026-12-07T10:00:00.000Z");
  });
});
