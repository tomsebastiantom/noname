import { describe, expect, it } from "vitest";
import {
  WORKFLOW_RESERVED_FACT_KEYS,
  WORKFLOW_TOKEN_ERROR_CODES,
  WORKFLOW_TOKEN_SCOPES,
  workflowCapabilitiesDtoSchema,
  workflowDefinitionDtoSchema,
  workflowDefinitionsDtoSchema,
  workflowDeliverEventBodySchema,
  workflowPath,
  workflowRouteTable,
  workflowRunEventsDtoSchema,
  workflowRunsDtoSchema,
  workflowRunViewDtoSchema,
  workflowTokenDtoSchema,
  workflowTokenMintBodySchema,
  workflowTokensDtoSchema,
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

/**
 * A3: the external API's additions to the wire contract.
 *
 * The projections are the point of the first group: `facts` is a free-form record, so nothing structural stops the
 * runner's reserved keys from travelling in it. The contract refuses them, which turns a projection bug into a
 * CONTRACT_VIOLATION at the boundary instead of a quiet leak on the wire.
 */
describe("workflow API contract (A3)", () => {
  const run = {
    id: "run-1",
    orgId: "org-1",
    definitionId: "def-1",
    name: "order-thanks",
    version: 1,
    driver: "durable" as const,
    status: "waiting" as const,
    currentStep: "wait",
    facts: { ask: { skipped: false } },
    input: {},
    nextStepAt: null,
    awaitedEvent: null,
    attempt: 1,
    stepCount: 1,
    parentRunId: null,
    parentStepId: null,
    startedAt: "2026-12-05T10:00:00.000Z",
    finishedAt: null,
    error: null,
  };

  it("publishes a run's own facts and its lineage", () => {
    const parsed = workflowRunViewDtoSchema.parse({ run, events: [] });
    expect(parsed.run.facts.ask).toEqual({ skipped: false });
    expect(parsed.run.parentRunId).toBeNull();
  });

  it("refuses every reserved fact key the runner keeps", () => {
    for (const key of WORKFLOW_RESERVED_FACT_KEYS) {
      const verdict = workflowRunViewDtoSchema.safeParse({
        run: { ...run, facts: { [key]: { anything: true } } },
        events: [],
      });
      expect(verdict.success, `${key} must not be publishable`).toBe(false);
    }
  });

  it("parses a timeline page on its own", () => {
    const parsed = workflowRunEventsDtoSchema.parse({
      runId: "run-1",
      events: [
        {
          id: "evt-1",
          runId: "run-1",
          seq: 1,
          stepId: "wait",
          type: "parked",
          payload: {},
          createdAt: "2026-12-05T10:00:01.000Z",
        },
      ],
    });
    expect(parsed.runId).toBe("run-1");
    expect(parsed.events[0]?.seq).toBe(1);
  });

  it("parses the event delivery body and refuses an invalid event name", () => {
    expect(workflowDeliverEventBodySchema.parse({ event: "payment.succeeded" }).event).toBe(
      "payment.succeeded",
    );
    expect(workflowDeliverEventBodySchema.safeParse({ event: "Payment Succeeded" }).success).toBe(
      false,
    );
  });

  it("parses the mint request, its defaults-by-omission, and refuses an empty workflow", () => {
    const parsed = workflowTokenMintBodySchema.parse({ workflow: "order-thanks" });
    expect(parsed.workflow).toBe("order-thanks");
    // Omitted scopes means the server's default set; the body does not carry a second default list.
    expect(parsed.scopes).toBeUndefined();
    expect(workflowTokenMintBodySchema.safeParse({ workflow: "" }).success).toBe(false);
    expect(
      workflowTokenMintBodySchema.safeParse({ workflow: "order-thanks", scopes: ["publish"] })
        .success,
    ).toBe(false);
  });

  it("parses the minted credential once and the list without it", () => {
    const minted = workflowTokenDtoSchema.parse({
      id: "tok-1",
      orgId: "org-1",
      workflow: "order-thanks",
      scopes: [...WORKFLOW_TOKEN_SCOPES],
      token: "nnwf_abc.def",
      createdAt: "2026-12-05T10:00:00.000Z",
      expiresAt: "2026-12-12T10:00:00.000Z",
    });
    expect(minted.token).toBe("nnwf_abc.def");

    const list = workflowTokensDtoSchema.parse({
      tokens: [
        {
          id: "tok-1",
          orgId: "org-1",
          workflow: "order-thanks",
          scopes: ["start"],
          createdBy: "admin-1",
          createdAt: "2026-12-05T10:00:00.000Z",
          expiresAt: "2026-12-12T10:00:00.000Z",
          revokedAt: null,
        },
      ],
    });
    // The summary has no `token` field at all: a list read cannot hand out a working credential.
    expect(list.tokens[0]).not.toHaveProperty("token");
  });

  it("declares every refusal a token caller may have to branch on", () => {
    expect(WORKFLOW_TOKEN_ERROR_CODES).toContain("WORKFLOW_TOKEN_REVOKED");
    expect(WORKFLOW_TOKEN_ERROR_CODES).toContain("WORKFLOW_TENANT_MISMATCH");
    expect(WORKFLOW_TOKEN_ERROR_CODES).toContain("WORKFLOW_WORKFLOW_MISMATCH");
    expect(new Set(WORKFLOW_TOKEN_ERROR_CODES).size).toBe(WORKFLOW_TOKEN_ERROR_CODES.length);
  });

  it("describes requests in the same table as responses, and says which credential each route takes", () => {
    // The SDK is generated from these two facts, so a route with no body descriptor is a call the client cannot
    // type and a route with no auth descriptor is one whose credential is a guess.
    expect(workflowRouteTable.startRun.body).toBeDefined();
    expect(workflowRouteTable.runs.query).toBeDefined();
    expect(workflowRouteTable.runEvents.query).toBeDefined();
    for (const [operation, route] of Object.entries(workflowRouteTable)) {
      expect(["session", "either"], `${operation} auth`).toContain(route.auth);
      expect(route.path.startsWith("/api/workflows/"), `${operation} path`).toBe(true);
    }
    // The token management surface is session-only: a credential that can mint credentials is not scoped.
    expect(workflowRouteTable.mintToken.auth).toBe("session");
    expect(workflowRouteTable.startRun.auth).toBe("either");
  });
});
