import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import {
  createWorkflowDraft,
  generateWorkflowDraft,
  isMissingRoute,
  loadWorkflowAudiences,
  loadWorkflowCapabilities,
  loadWorkflowRuns,
  publishWorkflowDocument,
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

  it("loads the run list with its query and parses { runs, total }", async () => {
    respondWith({
      data: {
        runs: [
          {
            id: "run-1",
            orgId: "org-1",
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
        total: 1,
      },
    });
    const runs = await loadWorkflowRuns({ name: "welcome-series", status: "waiting", limit: 50 });
    expect(runs.runs[0]?.nextStepAt).toBe("2026-12-07T10:00:00.000Z");
    expect(runs.total).toBe(1);
    expect(calls[0]?.url).toBe("/api/workflows/runs?name=welcome-series&status=waiting&limit=50");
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

  it("creates a draft with the document and publishes by id", async () => {
    const definition = {
      id: "def-2",
      orgId: "org-1",
      name: "flow",
      version: 2,
      status: "draft",
      document: { name: "flow", trigger: { event: "x.y" }, steps: [] },
      createdBy: "user-1",
      createdAt: "2026-12-05T10:00:00.000Z",
      publishedAt: null,
      source: null,
    };
    respondWith({ data: definition });
    const created = await createWorkflowDraft(definition.document);
    expect(created.version).toBe(2);
    expect(calls[0]?.url).toBe("/api/workflows/definitions");

    respondWith({
      data: { ...definition, status: "published", publishedAt: "2026-12-05T10:01:00.000Z" },
    });
    const published = await publishWorkflowDocument("def-2");
    expect(published.status).toBe("published");
    expect(calls[1]?.url).toBe("/api/workflows/definitions/def-2/publish");
  });

  it("starts a run with the exact body and parses the run view", async () => {
    respondWith({
      data: {
        run: {
          id: "run-9",
          orgId: "org-1",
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
    const view = await startWorkflowRun("welcome-series", { to: "sam@example.com" });
    expect(view.run.status).toBe("waiting");
    expect(calls[0]?.url).toBe("/api/workflows/runs");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      name: "welcome-series",
      input: { to: "sam@example.com" },
    });
  });

  it("reads the real audience list for the picker", async () => {
    respondWith({
      data: [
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
    });
    const audiences = await loadWorkflowAudiences();
    expect(audiences).toEqual([{ key: "repeat-buyers", status: "active", activeVersion: 2 }]);
    expect(calls[0]?.url).toBe("/api/audiences/definitions");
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
