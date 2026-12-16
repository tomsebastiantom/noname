import { describe, expect, it } from "vitest";
import {
  WORKFLOW_RESERVED_FACT_KEYS,
  WORKFLOW_TOKEN_ERROR_CODES,
  WORKFLOW_TOKEN_SCOPES,
  workflowBacklogDtoSchema,
  workflowCapabilitiesDtoSchema,
  workflowDeliverEventBodySchema,
  workflowDocumentDtoSchema,
  workflowDtoSchema,
  workflowListPageDtoSchema,
  workflowListQuerySchema,
  workflowPath,
  workflowRouteTable,
  workflowRunEventsDtoSchema,
  workflowRunEventsQuerySchema,
  workflowRunListQuerySchema,
  workflowRunsDtoSchema,
  workflowRunViewDtoSchema,
  workflowTokenDtoSchema,
  workflowTokenListPageDtoSchema,
  workflowTokenListQuerySchema,
  workflowTokenMintBodySchema,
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
  workflowId: "wf-1",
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
  source: null,
};

const run = {
  id: "run-1",
  orgId: "org-1",
  workflowId: "wf-1",
  documentId: "def-1",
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
  actorPermissions: ["runtime:read"],
  startedAt: "2026-12-05T10:00:00.000Z",
  finishedAt: null,
  error: null,
};

describe("workflow wire contract", () => {
  it("parses a workflow list page: one item with its versions newest first, document opaque", () => {
    const workflow = {
      id: "wf-1",
      orgId: "org-1",
      name: "welcome-series",
      createdBy: "user-1",
      createdAt: "2026-12-05T10:00:00.000Z",
      updatedAt: "2026-12-05T10:01:00.000Z",
      source: null,
      versions: [definition],
    };
    const parsed = workflowListPageDtoSchema.parse({
      items: [workflow],
      nextCursor: "pc1.k1.next",
    });
    expect(parsed.items[0]?.versions[0]?.status).toBe("published");
    expect(parsed.items[0]?.versions[0]?.version).toBe(1);
    expect(parsed.items[0]?.versions[0]?.document).toEqual(definition.document);
    expect(parsed.nextCursor).toBe("pc1.k1.next");
    expect(workflowDtoSchema.parse(workflow).id).toBe("wf-1");
  });

  it("declares strict workflow management list queries and rejects the old array/page shapes", () => {
    expect(workflowListQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(workflowListQuerySchema.parse({ limit: "500", cursor: "pc1.k1.next" })).toEqual({
      limit: 200,
      cursor: "pc1.k1.next",
    });
    expect(workflowListQuerySchema.safeParse({ offset: 50 }).success).toBe(false);
    expect(workflowListQuerySchema.safeParse({ limit: 0 }).success).toBe(false);
    expect(workflowListPageDtoSchema.safeParse({ workflows: [] }).success).toBe(false);
    expect(
      workflowListPageDtoSchema.safeParse({ items: [], nextCursor: null, total: 1 }).success,
    ).toBe(false);
  });

  it("parses a version by itself and requires its workflow id", () => {
    expect(workflowDocumentDtoSchema.parse(definition).workflowId).toBe("wf-1");
    const { workflowId: _workflowId, ...legacy } = definition;
    expect(workflowDocumentDtoSchema.safeParse(legacy).success).toBe(false);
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

  it("parses the run list as one strict cursor page ({ items, nextCursor })", () => {
    const summary = {
      id: "run-1",
      orgId: "org-1",
      workflowId: "wf-1",
      documentId: "def-1",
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
    const parsed = workflowRunsDtoSchema.parse({ items: [summary], nextCursor: "pc1.k1.next" });
    expect(parsed.items[0]?.stepCount).toBe(4);
    expect(parsed.nextCursor).toBe("pc1.k1.next");
    // The old offset/total envelope is not accepted as an extension of the standard page.
    expect(() => workflowRunsDtoSchema.parse({ runs: [summary], total: 1 })).toThrow();
    expect(() =>
      workflowRunsDtoSchema.parse({ items: [summary], nextCursor: null, total: 1 }),
    ).toThrow();
  });

  it("accepts only the strict cursor query with default 50 / max 200 and no offset", () => {
    const defaults = workflowRunListQuerySchema.parse({});
    expect(defaults).toMatchObject({ limit: 50 });
    expect(defaults).not.toHaveProperty("offset");

    const capped = workflowRunListQuerySchema.parse({ limit: "500", cursor: "pc1.k1.next" });
    expect(capped).toMatchObject({ limit: 200, cursor: "pc1.k1.next" });
    expect(workflowRunListQuerySchema.parse({ limit: "25", status: "failed" })).toMatchObject({
      limit: 25,
      status: "failed",
    });

    for (const bad of [{ limit: "0" }, { limit: -1 }, { limit: "abc" }, { cursor: "" }]) {
      expect(workflowRunListQuerySchema.safeParse(bad).success).toBe(false);
    }
    // No compatibility offset/page fields.
    expect(workflowRunListQuerySchema.safeParse({ offset: 50 }).success).toBe(false);
    expect(workflowRunListQuerySchema.safeParse({ page: 2 }).success).toBe(false);
    expect(workflowRunListQuerySchema.safeParse({ offset: 0, limit: 50 }).success).toBe(false);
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
    expect(workflowPath(workflowRouteTable.publishWorkflow, { workflowId: "wf-1" })).toBe(
      "/api/workflows/wf-1/publish",
    );
    expect(workflowPath(workflowRouteTable.saveWorkflowDraft, { workflowId: "wf/1" })).toBe(
      "/api/workflows/wf%2F1/draft",
    );
    expect(workflowPath(workflowRouteTable.createWorkflow)).toBe("/api/workflows");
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
    workflowId: "wf-1",
    documentId: "def-1",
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

  it("parses a timeline page with its hasMore flag, and refuses one without it", () => {
    const page = {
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
    };
    expect(workflowRunEventsDtoSchema.safeParse(page).success).toBe(false);
    const parsed = workflowRunEventsDtoSchema.parse({ ...page, hasMore: true });
    expect(parsed.runId).toBe("run-1");
    expect(parsed.events[0]?.seq).toBe(1);
    // A truncated page must say so; that is the whole point of the flag.
    expect(parsed.hasMore).toBe(true);
  });

  it("bounds and defaults the timeline page query", () => {
    expect(workflowRunEventsQuerySchema.parse({})).toEqual({ limit: 200 });
    expect(workflowRunEventsQuerySchema.parse({ afterSeq: "3", limit: "10" })).toEqual({
      afterSeq: 3,
      limit: 10,
    });
    expect(workflowRunEventsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(workflowRunEventsQuerySchema.safeParse({ limit: "501" }).success).toBe(false);
  });

  it("publishes A4's parkedOnChild in the backlog (a field the contract used to strip)", () => {
    const parsed = workflowBacklogDtoSchema.parse({
      waiting: 2,
      due: 1,
      oldestWaitingAt: null,
      parkedOnChild: 1,
    });
    expect(parsed.parkedOnChild).toBe(1);
    expect(
      workflowBacklogDtoSchema.safeParse({ waiting: 0, due: 0, oldestWaitingAt: null }).success,
    ).toBe(false);
  });

  it("scopes the reserved-fact refusal to facts, not to an event's payload", () => {
    // An event payload is the caller's data. A key that *looks* reserved is still payload and must survive: the
    // refusal exists for the runner's bookkeeping in `facts`, and widening it to payloads would reject legitimate
    // tenant data.
    const parsed = workflowRunEventsDtoSchema.parse({
      runId: "run-1",
      hasMore: false,
      events: [
        {
          id: "evt-1",
          runId: "run-1",
          seq: 1,
          stepId: "paid",
          type: "event_received",
          payload: { [WORKFLOW_RESERVED_FACT_KEYS[0]]: { anything: true } },
          createdAt: "2026-12-05T10:00:01.000Z",
        },
      ],
    });
    expect(parsed.events[0]?.payload).toHaveProperty(WORKFLOW_RESERVED_FACT_KEYS[0]);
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
    const parsed = workflowTokenMintBodySchema.parse({ workflowId: "wf-1" });
    expect(parsed.workflowId).toBe("wf-1");
    // Omitted scopes means the server's default set; the body does not carry a second default list.
    expect(parsed.scopes).toBeUndefined();
    expect(workflowTokenMintBodySchema.safeParse({ workflowId: "" }).success).toBe(false);
    expect(
      workflowTokenMintBodySchema.safeParse({ workflowId: "wf-1", scopes: ["publish"] }).success,
    ).toBe(false);
  });

  it("parses the minted credential once and the list without it", () => {
    const minted = workflowTokenDtoSchema.parse({
      id: "tok-1",
      orgId: "org-1",
      workflowId: "wf-1",
      scopes: [...WORKFLOW_TOKEN_SCOPES],
      token: "nnwf_abc.def",
      createdAt: "2026-12-05T10:00:00.000Z",
      expiresAt: "2026-12-12T10:00:00.000Z",
    });
    expect(minted.token).toBe("nnwf_abc.def");

    const list = workflowTokenListPageDtoSchema.parse({
      items: [
        {
          id: "tok-1",
          orgId: "org-1",
          workflowId: "wf-1",
          scopes: ["start"],
          createdBy: "admin-1",
          createdAt: "2026-12-05T10:00:00.000Z",
          expiresAt: "2026-12-12T10:00:00.000Z",
          revokedAt: null,
        },
      ],
      nextCursor: null,
    });
    // The summary has no `token` field at all: a list read cannot hand out a working credential.
    expect(list.items[0]).not.toHaveProperty("token");
    expect(workflowTokenListQuerySchema.parse({})).toEqual({ limit: 50 });
    expect(workflowTokenListQuerySchema.safeParse({ offset: 10 }).success).toBe(false);
    expect(workflowTokenListPageDtoSchema.safeParse({ tokens: [] }).success).toBe(false);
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
      expect(
        route.path === "/api/workflows" || route.path.startsWith("/api/workflows/"),
        `${operation} path`,
      ).toBe(true);
    }
    // The token management surface is session-only: a credential that can mint credentials is not scoped.
    expect(workflowRouteTable.mintToken.auth).toBe("session");
    expect(workflowRouteTable.startRun.auth).toBe("either");
    // Every token-accepting route declares the verb it needs, and no session route declares one: the map is data,
    // so a new `either` route cannot be added without a verb and the SDK/matrix test can read it.
    for (const [operation, route] of Object.entries(workflowRouteTable)) {
      // Structural read: the table is a union, and a session entry has no `tokenScope` key at all (which is what
      // this asserts).
      const tokenScope = (route as { tokenScope?: string }).tokenScope;
      if (route.auth === "either") {
        expect(tokenScope, `${operation} needs a tokenScope`).toBeDefined();
      } else {
        expect(tokenScope, `${operation} must not declare a tokenScope`).toBeUndefined();
      }
    }
  });
});
