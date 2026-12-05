import { describe, expect, it } from "vitest";
import {
  workflowCapabilitiesDtoSchema,
  workflowDefinitionDtoSchema,
  workflowDefinitionsDtoSchema,
  workflowPath,
  workflowRouteTable,
  workflowRunsDtoSchema,
  workflowRunViewDtoSchema,
  workflowValidationDtoSchema,
} from "./workflows";

/**
 * The workflow wire contract, pinned to what the server actually serialises.
 *
 * The payloads here are the shapes the routes answer at `13b0ca44` (JSON.stringify of the service's rows), so a
 * renamed or dropped field fails here before a panel turns it into `undefined`.
 */

const definition = {
  id: "def-1",
  orgId: "org-1",
  name: "welcome-series",
  version: 1,
  status: "published" as const,
  document: {
    name: "welcome-series",
    trigger: { event: "welcome.requested" },
    steps: [
      { id: "hello", kind: "send", params: { trigger: "welcome" } },
      {
        id: "member",
        kind: "resolve",
        params: { fact: "member", from: "audience", key: "repeat-buyers" },
      },
    ],
  },
  createdBy: "user-1",
  createdAt: "2026-12-05T10:00:00.000Z",
  publishedAt: "2026-12-05T10:01:00.000Z",
};

const run = {
  id: "run-1",
  orgId: "org-1",
  definitionId: "def-1",
  name: "welcome-series",
  version: 1,
  driver: "durable" as const,
  status: "waiting" as const,
  currentStep: "member",
  facts: {
    hello: { skipped: true, reason: "no_consent", kind: "policy", channel: "email" },
  },
  input: { to: "sam@example.com", userId: "user-42" },
  nextStepAt: "2026-12-07T10:00:00.000Z",
  awaitedEvent: null,
  attempt: 1,
  stepCount: 1,
  parentRunId: null,
  parentStepId: null,
  // The row carries the lease and the actor's permissions today; the contract does not publish them.
  leaseToken: "lease-secret",
  leaseExpiresAt: "2026-12-05T10:02:00.000Z",
  actorPermissions: ["machines:read"],
  startedAt: "2026-12-05T10:00:00.000Z",
  finishedAt: null,
  error: null,
};

describe("workflow wire contract", () => {
  it("parses a definition list with status and version, and keeps the document opaque", () => {
    const parsed = workflowDefinitionsDtoSchema.parse({ definitions: [definition] });
    expect(parsed.definitions[0]?.status).toBe("published");
    expect(parsed.definitions[0]?.version).toBe(1);
    expect(parsed.definitions[0]?.document).toEqual(definition.document);
  });

  it("parses a definition by itself (the create/publish responses)", () => {
    expect(workflowDefinitionDtoSchema.parse(definition).id).toBe("def-1");
  });

  it("parses a parked run with its facts and next_step_at, and strips the lease columns", () => {
    const parsed = workflowRunViewDtoSchema.parse({
      run,
      events: [
        {
          id: "evt-1",
          runId: "run-1",
          seq: 1,
          stepId: "hello",
          type: "send_skipped",
          payload: { trigger: "welcome", skipped: true, reason: "no_consent", kind: "policy" },
          createdAt: "2026-12-05T10:00:01.000Z",
        },
      ],
    });
    expect(parsed.run.nextStepAt).toBe("2026-12-07T10:00:00.000Z");
    expect(parsed.run.status).toBe("waiting");
    expect(parsed.run.facts.hello).toMatchObject({ reason: "no_consent" });
    expect(parsed.events[0]?.type).toBe("send_skipped");
    // Not published: the operator surface cannot show a lease token, and the contract says so structurally.
    expect(parsed.run).not.toHaveProperty("leaseToken");
    expect(parsed.run).not.toHaveProperty("leaseExpiresAt");
  });

  it("parses the run list handoff shape ({ runs, total })", () => {
    const summary = {
      id: "run-1",
      orgId: "org-1",
      definitionId: "def-1",
      name: "welcome-series",
      version: 1,
      driver: "durable",
      status: "done",
      currentStep: null,
      nextStepAt: null,
      attempt: 1,
      stepCount: 4,
      startedAt: "2026-12-05T10:00:00.000Z",
      finishedAt: "2026-12-05T10:00:04.000Z",
      error: null,
    };
    const parsed = workflowRunsDtoSchema.parse({ runs: [summary], total: 1 });
    expect(parsed.runs[0]?.stepCount).toBe(4);
    expect(parsed.total).toBe(1);
  });

  it("parses a capabilities manifest whose step parameters are JSON Schema", () => {
    const parsed = workflowCapabilitiesDtoSchema.parse({
      version: "1",
      drivers: [
        { id: "durable", summary: "Persists the run.", forbids: [] },
        { id: "inline", summary: "Finishes in the request.", forbids: ["wait", "await"] },
      ],
      steps: [
        {
          type: "send",
          summary: "Perform a comms send through notify().",
          blocking: false,
          allowsNext: true,
          parameters: {
            type: "object",
            properties: { trigger: { type: "string" } },
            required: ["trigger"],
          },
        },
        {
          type: "wait",
          summary: "Let time pass.",
          blocking: true,
          allowsNext: false,
          parameters: { anyOf: [{ type: "object" }, { type: "object" }] },
        },
      ],
      modifiers: [
        { name: "retry", summary: "Total attempts.", parameters: { type: "object" } },
        { name: "catch", summary: "Target on failure.", parameters: { type: "string" } },
      ],
      limits: { maxSteps: 100, maxWaitDays: 30 },
      notYet: [{ feature: "task", reason: "sandbox", unlock: "RFC-007 trigger" }],
    });
    expect(parsed.steps.map((step) => step.type)).toEqual(["send", "wait"]);
    expect(parsed.steps[1]?.blocking).toBe(true);
    expect(parsed.steps.map((step) => step.allowsNext)).toEqual([true, false]);
  });

  it("parses an invalid verdict (the gate answers 200 with issues)", () => {
    const parsed = workflowValidationDtoSchema.parse({
      valid: false,
      issues: [
        {
          code: "unknown_step_type",
          path: "steps[0].kind",
          message: 'Unknown step type "sned" — did you mean "send"?',
          closest: "send",
        },
      ],
      document: null,
    });
    expect(parsed.valid).toBe(false);
    expect(parsed.issues[0]?.closest).toBe("send");
  });

  it("builds every route from the table, encoding parameters", () => {
    expect(workflowRouteTable.runs.path).toBe("/api/workflows/runs");
    expect(workflowPath(workflowRouteTable.run, { id: "run/1" })).toBe(
      "/api/workflows/runs/run%2F1",
    );
    expect(workflowPath(workflowRouteTable.publishDefinition, { id: "def-1" })).toBe(
      "/api/workflows/definitions/def-1/publish",
    );
    expect(workflowPath(workflowRouteTable.definitions)).toBe("/api/workflows/definitions");
  });
});
