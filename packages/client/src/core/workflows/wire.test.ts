import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import {
  createWorkflow,
  generateWorkflowDraft,
  isMissingRoute,
  loadWorkflow,
  loadWorkflowAudiences,
  loadWorkflowCapabilities,
  loadWorkflowRuns,
  loadWorkflows,
  publishWorkflow,
  saveWorkflowDraft,
  startWorkflowRun,
  validateWorkflowDraft,
} from "./wire";

/**
 * The panel's wire calls: every path from the contract, every response parsed. `12` and `13` fail on the parent branch
 * because the module does not exist there (the surface did not exist); the behaviour they pin is that a drifted payload
 * or a missing run-list route is a named failure, not an empty list.
 */

const calls: Array<{ url: string; init?: RequestInit }> = [];

function respondWith(body: unknown, status = 200) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      return new Response(JSON.stringify(body), { status });
    }),
  );
}

beforeEach(() => {
  calls.length = 0;
  // `apiHeaders()` reads the browser session; the node test environment gets a minimal one.
  vi.stubGlobal("document", { cookie: "" });
  vi.stubGlobal("sessionStorage", {
    getItem: () => null,
    setItem: () => undefined,
    removeItem: () => undefined,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const CAPABILITIES = {
  version: "1",
  drivers: [{ id: "durable", summary: "Persists.", forbids: [] }],
  steps: [
    {
      type: "send",
      summary: "Send through notify().",
      blocking: false,
      parameters: {
        type: "object",
        properties: { trigger: { type: "string" } },
        required: ["trigger"],
      },
    },
  ],
  modifiers: [],
  limits: { maxSteps: 100 },
  notYet: [],
};

describe("workflow wire calls", () => {
  it("loads the capability manifest from the contract path", async () => {
    respondWith({ data: CAPABILITIES });
    const capabilities = await loadWorkflowCapabilities();
    expect(capabilities.steps[0]?.type).toBe("send");
    expect(calls[0]?.url).toBe("/api/workflows/capabilities");
  });

  it("loads the run list with filters and limit, omitting cursor on the first page", async () => {
    respondWith({
      data: {
        items: [
          {
            id: "run-1",
            orgId: "org-1",
            workflowId: "wf-1",
            documentId: "def-1",
            name: "welcome-series",
            version: 1,
            driver: "durable",
            status: "waiting",
            currentStep: "member",
            nextStepAt: "2026-12-07T10:00:00.000Z",
            attempt: 1,
            stepCount: 2,
            startedAt: "2026-12-05T09:59:00.000Z",
            finishedAt: null,
            error: null,
          },
        ],
        nextCursor: "pc1.k1.opaque-next",
      },
    });
    const runs = await loadWorkflowRuns({ workflowId: "wf-1", status: "waiting", limit: 50 });
    expect(runs.items[0]?.nextStepAt).toBe("2026-12-07T10:00:00.000Z");
    expect(runs.nextCursor).toBe("pc1.k1.opaque-next");
    expect(calls[0]?.url).toBe("/api/workflows/runs?workflowId=wf-1&status=waiting&limit=50");
    expect(calls[0]?.url).not.toContain("offset");
  });

  it("sends the next cursor verbatim and rejects a response that still carries a total", async () => {
    respondWith({ data: { items: [], nextCursor: null } });
    await loadWorkflowRuns({ status: "failed", limit: 25, cursor: "pc1.k1.next-page" });
    expect(calls[0]?.url).toBe(
      "/api/workflows/runs?status=failed&limit=25&cursor=pc1.k1.next-page",
    );

    respondWith({ data: { items: [], nextCursor: null, total: 1 } });
    await expect(loadWorkflowRuns()).rejects.toThrow();
  });

  it("turns the unmounted run-list route into a named, typed absence", async () => {
    respondWith({ error: "Not Found", code: "NOT_FOUND" }, 404);
    const failure = await loadWorkflowRuns().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ApiFailureError);
    expect(isMissingRoute(failure)).toBe(true);
  });

  it("posts the exact validation body and parses an invalid verdict", async () => {
    respondWith({
      data: {
        valid: false,
        issues: [{ code: "invalid_value", path: "steps[0].params.trigger", message: "bad" }],
        document: null,
      },
    });
    const document = { name: "flow", trigger: { event: "x.y" }, steps: [] };
    const verdict = await validateWorkflowDraft(document);
    expect(verdict.valid).toBe(false);
    expect(verdict.issues[0]?.path).toBe("steps[0].params.trigger");
    expect(calls[0]?.url).toBe("/api/workflows/validate");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ document });
  });

  const workflowView = (overrides: Record<string, unknown> = {}) => ({
    id: "wf-2",
    orgId: "org-1",
    name: "flow",
    createdBy: "user-1",
    createdAt: "2026-12-05T10:00:00.000Z",
    updatedAt: "2026-12-05T10:00:00.000Z",
    source: null,
    versions: [
      {
        id: "def-2",
        orgId: "org-1",
        workflowId: "wf-2",
        name: "flow",
        version: 2,
        status: "draft",
        document: { name: "flow", trigger: { event: "x.y" }, steps: [] },
        createdBy: "user-1",
        createdAt: "2026-12-05T10:00:00.000Z",
        publishedAt: null,
        source: null,
      },
    ],
    ...overrides,
  });

  it("lists workflows and reads one by its immutable id", async () => {
    respondWith({ data: { items: [workflowView()], nextCursor: "pc1.k1.next" } });
    const listed = await loadWorkflows();
    expect(listed.items[0]?.id).toBe("wf-2");
    expect(listed.nextCursor).toBe("pc1.k1.next");
    expect(calls[0]?.url).toBe("/api/workflows");

    respondWith({ data: { items: [workflowView()], nextCursor: null } });
    await loadWorkflows({ limit: 25, cursor: "pc1.k1.next" });
    expect(calls[1]?.url).toBe("/api/workflows?limit=25&cursor=pc1.k1.next");

    respondWith({ data: workflowView() });
    const one = await loadWorkflow("wf-2");
    expect(one.versions[0]?.workflowId).toBe("wf-2");
    expect(calls[2]?.url).toBe("/api/workflows/wf-2");
  });

  it("creates a workflow, saves its one draft in place and publishes it by id", async () => {
    respondWith({ data: workflowView({ versions: [workflowView().versions[0]] }) });
    const created = await createWorkflow({ name: "flow" });
    expect(created.id).toBe("wf-2");
    expect(calls[0]?.url).toBe("/api/workflows");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ document: { name: "flow" } });

    respondWith({ data: workflowView() });
    const saved = await saveWorkflowDraft("wf-2", { name: "flow" });
    expect(saved.versions[0]?.status).toBe("draft");
    expect(calls[1]?.url).toBe("/api/workflows/wf-2/draft");
    expect(calls[1]?.init?.method).toBe("PUT");

    respondWith({
      data: workflowView({
        versions: [
          {
            ...workflowView().versions[0],
            status: "published",
            publishedAt: "2026-12-05T10:01:00.000Z",
          },
        ],
      }),
    });
    const published = await publishWorkflow("wf-2");
    expect(published.versions[0]?.status).toBe("published");
    expect(calls[2]?.url).toBe("/api/workflows/wf-2/publish");
    expect(calls[2]?.init?.method).toBe("POST");
  });

  it("starts a run with the exact body and parses the run view", async () => {
    respondWith({
      data: {
        run: {
          id: "run-9",
          orgId: "org-1",
          workflowId: "wf-1",
          documentId: "def-1",
          name: "welcome-series",
          version: 1,
          driver: "durable",
          status: "waiting",
          currentStep: "member",
          facts: {},
          input: { to: "sam@example.com" },
          nextStepAt: "2026-12-07T10:00:00.000Z",
          awaitedEvent: null,
          attempt: 1,
          stepCount: 2,
          parentRunId: null,
          parentStepId: null,
          startedAt: "2026-12-05T10:00:00.000Z",
          finishedAt: null,
          error: null,
        },
        events: [],
      },
    });
    const view = await startWorkflowRun("wf-1", { to: "sam@example.com" });
    expect(view.run.status).toBe("waiting");
    expect(calls[0]?.url).toBe("/api/workflows/runs");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      workflowId: "wf-1",
      input: { to: "sam@example.com" },
    });
  });

  it("reads the real audience list for the picker", async () => {
    respondWith({
      data: {
        items: [
          {
            id: "aud-1",
            orgId: "org-1",
            key: "repeat-buyers",
            status: "active",
            activeVersion: 2,
            createdAt: "2026-12-01T10:00:00.000Z",
            updatedAt: "2026-12-01T10:00:00.000Z",
            versions: [],
          },
        ],
        nextCursor: null,
      },
    });
    const audiences = await loadWorkflowAudiences();
    expect(audiences).toEqual([{ key: "repeat-buyers", status: "active", activeVersion: 2 }]);
    expect(calls[0]?.url).toBe("/api/audiences/definitions?limit=200");
  });

  it("fails loudly when the manifest drifts (a step without a parameter schema)", async () => {
    respondWith({ data: { ...CAPABILITIES, steps: [{ type: "send" }] } });
    await expect(loadWorkflowCapabilities()).rejects.toThrow(/did not match its contract/);
  });
});

describe("generateWorkflowDraft", () => {
  it("posts the prompt and optional base to the AI proposal route and parses the result", async () => {
    const generated = {
      generationId: "gen-1",
      model: "mock",
      tokens: 0,
      attempts: 1,
      status: "draft",
      mode: "mock",
      summary: { steps: 1, event: "order.paid" },
      proposal: { kind: "document", document: { name: "flow" } },
    };
    respondWith({ data: generated });
    const result = await generateWorkflowDraft("email after a day", { name: "draft" });
    expect(result.proposal.kind).toBe("document");
    expect(calls[0]?.url).toBe("/api/ai/generate-workflow");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      prompt: "email after a day",
      base: { name: "draft" },
    });
  });

  it("refuses a response the contract does not describe", async () => {
    respondWith({ data: { generationId: "gen-1", status: "published" } });
    await expect(generateWorkflowDraft("x")).rejects.toThrow();
  });
});
