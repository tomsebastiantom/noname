import { describe, expect, it, vi } from "vitest";
import { runOrderThanksIntegration } from "./example";
import {
  canCallWithWorkflowToken,
  createWorkflowClient,
  WorkflowApiError,
  type WorkflowClientOptions,
  type WorkflowSdkFetch,
} from "./index";

/**
 * The typed client (A3 §2), against a fake transport.
 *
 * What is asserted is the part that makes the generated SDK safe rather than merely convenient: it speaks the
 * table's paths, it parses what it received with the same schema the server produced it with, and a refusal is a
 * **code** rather than a message. The generated module itself is proved against its sources by
 * `domains/workflows/sdk-drift.test.ts`; this file proves the transport does not undo it.
 */

const runViewBody = {
  run: {
    id: "run-1",
    orgId: "org-1",
    workflowId: "wf-1",
    documentId: "def-1",
    name: "order-thanks",
    version: 1,
    driver: "durable",
    status: "waiting",
    currentStep: "wait",
    facts: { wait: { parked: true } },
    input: {},
    nextStepAt: "2026-12-07T10:00:00.000Z",
    awaitedEvent: null,
    attempt: 1,
    stepCount: 1,
    parentRunId: null,
    parentStepId: null,
    startedAt: "2026-12-05T10:00:00.000Z",
    finishedAt: null,
    error: null,
  },
  events: [],
};

type Call = { url: string; method: string; headers: Record<string, string>; body?: string };

function transport(
  reply: { status?: number; body: unknown } | ((call: Call) => { status?: number; body: unknown }),
) {
  const calls: Call[] = [];
  const fetch: WorkflowSdkFetch = async (url, init) => {
    const call: Call = { url, method: init.method, headers: init.headers, body: init.body };
    calls.push(call);
    const answer = typeof reply === "function" ? reply(call) : reply;
    const status = answer.status ?? 200;
    const text = JSON.stringify(answer.body);
    return {
      ok: status >= 200 && status < 300,
      status,
      text: async () => text,
    };
  };
  return { fetch, calls };
}

function client(options: Partial<WorkflowClientOptions> & { fetch: WorkflowSdkFetch }) {
  return createWorkflowClient({
    baseUrl: "https://acme.example/",
    credential: { kind: "token", token: "nnwf_abc.def" },
    ...options,
  });
}

describe("generated operations", () => {
  it("states which operations a workflow token may call", () => {
    // The scope boundary as data: a token may start, read, deliver, resume and cancel, and nothing else.
    expect(canCallWithWorkflowToken("startRun")).toBe(true);
    expect(canCallWithWorkflowToken("deliverEvent")).toBe(true);
    expect(canCallWithWorkflowToken("runs")).toBe(true);
    expect(canCallWithWorkflowToken("publishWorkflow")).toBe(false);
    expect(canCallWithWorkflowToken("mintToken")).toBe(false);
    expect(canCallWithWorkflowToken("tokens")).toBe(false);
  });

  it("refuses a session-only operation on a token credential before the round trip", async () => {
    const { fetch, calls } = transport({ body: { data: {} } });
    const api = client({ fetch });

    await expect(api.mintToken({ body: { workflowId: "wf-1" } })).rejects.toMatchObject({
      code: "FORBIDDEN",
      status: 403,
    });
    expect(calls).toEqual([]);
  });
});

describe("calls the routes the table names", () => {
  it("starts a run with the token's credential and no tenant header", async () => {
    const { fetch, calls } = transport({ body: { data: runViewBody } });
    const api = client({ fetch });

    const view = await api.startRun({
      body: { workflowId: "wf-1", input: { to: "sam@example.com" } },
    });

    expect(view.run.id).toBe("run-1");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://acme.example/api/workflows/runs");
    expect(calls[0]?.method).toBe("POST");
    expect(calls[0]?.headers.authorization).toBe("Bearer nnwf_abc.def");
    // A token credential must not claim a tenant with a header: the credential is the tenant.
    expect(calls[0]?.headers["x-org-id"]).toBeUndefined();
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      workflowId: "wf-1",
      input: { to: "sam@example.com" },
    });
  });

  it("encodes path parameters and serialises query filters", async () => {
    const { fetch, calls } = transport({
      body: { data: { runId: "run/1", events: [], hasMore: false } },
    });
    const api = client({ fetch });

    await api.runEvents({ params: { id: "run/1" }, query: { afterSeq: 2 } });

    // Encoded, from the table's own path template — a hand-spelled URL would eventually disagree with the server.
    expect(calls[0]?.url).toBe("https://acme.example/api/workflows/runs/run%2F1/events?afterSeq=2");
  });

  it("sends the session's tenant header when the credential is a session", async () => {
    const { fetch, calls } = transport({
      body: { data: { items: [], nextCursor: null } },
    });
    const api = createWorkflowClient({
      baseUrl: "https://acme.example",
      credential: { kind: "session", token: "eyJhbGciOi", orgId: "org-1" },
      fetch,
    });

    await api.tokens();

    expect(calls[0]?.headers.authorization).toBe("Bearer eyJhbGciOi");
    expect(calls[0]?.headers["x-org-id"]).toBe("org-1");
  });

  it("delivers an event and answers the contract's receipt", async () => {
    const { fetch, calls } = transport({ status: 202, body: { data: { accepted: true } } });
    const api = client({ fetch });

    const receipt = await api.deliverEvent({
      body: { event: "payment.succeeded", correlationKey: "cust-1" },
    });

    expect(receipt).toEqual({ accepted: true });
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      event: "payment.succeeded",
      correlationKey: "cust-1",
    });
  });
});

describe("refusals are codes, not messages", () => {
  it("throws the envelope's code for a revoked credential", async () => {
    const { fetch } = transport({
      status: 401,
      body: { error: "Workflow token revoked", code: "WORKFLOW_TOKEN_REVOKED" },
    });
    const api = client({ fetch });

    const failure = api.startRun({ body: { workflowId: "wf-1" } });
    await expect(failure).rejects.toBeInstanceOf(WorkflowApiError);
    await expect(failure).rejects.toMatchObject({
      status: 401,
      code: "WORKFLOW_TOKEN_REVOKED",
      message: "Workflow token revoked",
    });
  });

  it("refuses a success response its contract does not describe", async () => {
    // A server that answered a run without its lifecycle: the client must not hand that shape to a caller typed
    // against the contract.
    const { fetch } = transport({ body: { data: { run: { id: "run-1" }, events: [] } } });
    const api = client({ fetch });

    await expect(api.run({ params: { id: "run-1" } })).rejects.toMatchObject({
      code: "CONTRACT_VIOLATION",
    });
  });

  it("refuses a body that is not the { data } envelope", async () => {
    const { fetch } = transport({ body: runViewBody });
    const api = client({ fetch });

    await expect(api.run({ params: { id: "run-1" } })).rejects.toMatchObject({
      code: "BAD_ENVELOPE",
    });
  });

  it("refuses an empty body on a route that always answers one", async () => {
    const { fetch } = transport({ status: 200, body: null });
    const api = client({ fetch });

    await expect(api.run({ params: { id: "run-1" } })).rejects.toMatchObject({
      code: "EMPTY_BODY",
    });
  });
});

describe("the usage sample compiles and runs", () => {
  it("drives the start / poll / deliver / read cycle", async () => {
    const replies: unknown[] = [
      { data: { run: { ...runViewBody.run, status: "waiting" }, events: [] } },
      {
        data: {
          runId: "run-1",
          hasMore: false,
          events: [
            {
              id: "e1",
              runId: "run-1",
              seq: 1,
              stepId: "pause",
              type: "parked",
              payload: {},
              createdAt: "2026-12-05T10:00:01.000Z",
            },
          ],
        },
      },
      { status: 202, data: { accepted: true } },
      { data: { run: { ...runViewBody.run, status: "done", currentStep: null }, events: [] } },
      {
        data: {
          runId: "run-1",
          hasMore: false,
          events: [
            {
              id: "e2",
              runId: "run-1",
              seq: 2,
              stepId: "ask",
              type: "step_completed",
              payload: {},
              createdAt: "2026-12-07T10:00:00.000Z",
            },
            {
              id: "e3",
              runId: "run-1",
              seq: 3,
              stepId: "done",
              type: "finished",
              payload: {},
              createdAt: "2026-12-07T10:00:01.000Z",
            },
          ],
        },
      },
    ];
    const fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      text: async () => JSON.stringify(replies.shift()),
    })) as unknown as WorkflowSdkFetch;

    const orderThanks = await runOrderThanksIntegration(
      createWorkflowClient({
        baseUrl: "https://acme.example",
        credential: { kind: "token", token: "nnwf_x.y" },
        fetch,
      }),
    );

    expect(orderThanks.runId).toBe("run-1");
    expect(orderThanks.finalStatus).toBe("done");
    // The follow-up timeline starts after the cursor the first poll returned, not from the beginning.
    expect(orderThanks.steps).toEqual(["ask", "done"]);
    expect(fetch).toHaveBeenCalledTimes(5);
  });
});

describe("the client reports protocol and usage failures as typed errors", () => {
  it("carries the issue list a validation refusal sends beside the envelope", async () => {
    const { fetch } = transport({
      status: 422,
      body: {
        error: "Workflow document is not publishable",
        code: "UNPROCESSABLE",
        issues: [{ code: "unknown_step_type", path: "steps[0]", message: "x" }],
      },
    });
    const api = createWorkflowClient({
      baseUrl: "https://acme.example",
      credential: { kind: "session", token: "jwt", orgId: "org-1" },
      fetch,
    });

    const failure = api.createWorkflow({ body: { document: {} } });
    await expect(failure).rejects.toMatchObject({ code: "UNPROCESSABLE", status: 422 });
    await expect(failure).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof WorkflowApiError &&
        Array.isArray(error.issues) &&
        error.issues.length === 1,
    );
  });

  it("reports a non-JSON success body as a protocol error rather than an empty one", async () => {
    const fetch: WorkflowSdkFetch = async () => ({
      ok: true,
      status: 200,
      text: async () => "<html>proxy error</html>",
    });
    const api = client({ fetch });

    await expect(api.run({ params: { id: "run-1" } })).rejects.toMatchObject({
      code: "BAD_ENVELOPE",
    });
  });

  it("names a missing path parameter as a client bug, not an API refusal", async () => {
    const { fetch, calls } = transport({ body: { data: {} } });
    const api = client({ fetch });

    // @ts-expect-error — the type system rejects this; the runtime check is the backstop for untyped callers.
    await expect(api.run({})).rejects.toMatchObject({ code: "MISSING_PATH_PARAM" });
    expect(calls).toEqual([]);
  });

  it("refuses to be built without a transport in a runtime that has no global fetch", () => {
    const original = (globalThis as { fetch?: unknown }).fetch;
    // Removing the global is the only way to exercise the branch; restore it whatever happens.
    try {
      delete (globalThis as { fetch?: unknown }).fetch;
      expect(() =>
        createWorkflowClient({
          baseUrl: "https://acme.example",
          credential: { kind: "token", token: "nnwf_x.y" },
        }),
      ).toThrowError(/needs a fetch/);
    } finally {
      if (original !== undefined) (globalThis as { fetch?: unknown }).fetch = original;
    }
  });
});
