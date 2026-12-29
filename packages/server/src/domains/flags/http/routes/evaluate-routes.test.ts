import { flagsRouteTable } from "@noname/contracts";
import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { DomainError } from "../../../../kernel/errors/domain-error";
import { ORG_ID_KEY } from "../../../../platform/org";
import { registerFlagEvaluateRoutes } from "./evaluate";

/**
 * Route-level contract test for the flag evaluation endpoints (CON-03).
 *
 * This exists because the schema review found a guaranteed 500 that no shape test could see: `evaluate-batch` was declared as
 * `{ results: EvaluationResult[] }` while the service returns `{ subjectKind, evaluations }[]`, so every non-empty batch threw a
 * `ContractError`. On the parent this test fails — the descriptor accepted anything that was an array.
 */
// The batch route checks STOREFRONT_VIEW; the permission plumbing is not what these tests are about.
const DENY = vi.hoisted(() => ({ denyUnless: vi.fn(async () => undefined) }));
vi.mock("../../../auth/http/middleware", () => DENY);

const RESULT = {
  flagKey: "show_summer_sale",
  flagId: "flag-1",
  value: true,
  matchedRule: 0,
  reason: "targeting_match",
};

function app(service: Record<string, unknown>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set(ORG_ID_KEY, "org-1");
    await next();
  });
  registerFlagEvaluateRoutes(routes, { service } as never);
  routes.onError((error, c) => {
    if (error instanceof DomainError) {
      return c.json({ error: error.message, code: error.code }, error.httpStatus);
    }
    throw error;
  });
  return routes;
}

async function data(response: Response): Promise<unknown> {
  return ((await response.json()) as { data: unknown }).data;
}

describe("flag evaluation routes satisfy their descriptors", () => {
  it("answers /evaluate with its declared shape", async () => {
    const routes = app({ evaluate: vi.fn(async () => [RESULT]) });

    const response = await routes.request("/evaluate", {
      method: "POST",
      body: JSON.stringify({ flagKeys: ["show_summer_sale"] }),
    });

    expect(response.status).toBe(200);
    expect(flagsRouteTable.evaluate.response.safeParse(await data(response)).success).toBe(true);
  });

  it("answers /evaluate-batch with one entry per subject", async () => {
    const routes = app({
      evaluateBatch: vi.fn(async () => [{ subjectKind: "account", evaluations: [RESULT] }]),
    });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({ contexts: [{}], flagKeys: ["show_summer_sale"] }),
    });
    const payload = await data(response);

    expect(response.status).toBe(200);
    expect(flagsRouteTable.evaluateBatch.response.safeParse(payload).success).toBe(true);
  });

  it("rejects a batch entry without its subject kind", async () => {
    // The bug this test exists for: the descriptor described a different shape, so this returned 200 before.
    const routes = app({ evaluateBatch: vi.fn(async () => [{ evaluations: [RESULT] }]) });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({ contexts: [{}], flagKeys: ["show_summer_sale"] }),
    });
    const payload = (await response.json()) as { code?: string };

    expect(response.status).toBe(500);
    expect(payload.code).toBe("CONTRACT_VIOLATION");
  });

  it("rejects a non-array flagKeys on /evaluate before evaluation", async () => {
    const evaluate = vi.fn(async () => []);
    const routes = app({ evaluate });

    const response = await routes.request("/evaluate", {
      method: "POST",
      body: JSON.stringify({ flagKeys: "show_summer_sale" }),
    });

    expect(response.status).toBe(400);
    expect(evaluate).not.toHaveBeenCalled();
  });

  it("rejects a non-array contexts on /evaluate-batch before evaluation", async () => {
    const evaluateBatch = vi.fn(async () => []);
    const routes = app({ evaluateBatch });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({ contexts: "not-an-array", flagKeys: ["show_summer_sale"] }),
    });

    expect(response.status).toBe(400);
    expect(evaluateBatch).not.toHaveBeenCalled();
  });

  it("rejects a non-array flagKeys on /evaluate-batch before evaluation", async () => {
    const evaluateBatch = vi.fn(async () => []);
    const routes = app({ evaluateBatch });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({ contexts: [{}], flagKeys: "show_summer_sale" }),
    });

    expect(response.status).toBe(400);
    expect(evaluateBatch).not.toHaveBeenCalled();
  });

  it("rejects over-cap flagKeys and over-long keys on both evaluation routes", async () => {
    const evaluate = vi.fn(async () => []);
    const evaluateBatch = vi.fn(async () => []);
    const routes = app({ evaluate, evaluateBatch });
    const overCap = Array.from({ length: 101 }, (_, index) => `key_${index}`);
    const overLong = ["a".repeat(256)];

    for (const [path, body] of [
      ["/evaluate", { flagKeys: overCap }],
      ["/evaluate-batch", { contexts: [{}], flagKeys: overCap }],
      ["/evaluate", { keys: overCap }],
      ["/evaluate-batch", { contexts: [{}], keys: overCap }],
      ["/evaluate", { flagKeys: overLong }],
      ["/evaluate-batch", { contexts: [{}], flagKeys: overLong }],
      ["/evaluate", { keys: overLong }],
      ["/evaluate-batch", { contexts: [{}], keys: overLong }],
    ] as const) {
      const response = await routes.request(path, {
        method: "POST",
        body: JSON.stringify(body),
      });
      expect(response.status, `${path} ${JSON.stringify(body).slice(0, 60)}`).toBe(400);
    }
    expect(evaluate).not.toHaveBeenCalled();
    expect(evaluateBatch).not.toHaveBeenCalled();
  });

  it("forwards the keys alias on /evaluate-batch as the targeted list", async () => {
    const evaluateBatch = vi.fn(async () => []);
    const routes = app({ evaluateBatch });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({ contexts: [{}], keys: ["a", "b", "c"] }),
    });

    expect(response.status).toBe(200);
    expect(evaluateBatch).toHaveBeenCalledWith("org-1", expect.any(Array), ["a", "b", "c"]);
  });

  it("rejects legacy aliases on a batch context's nested subject", async () => {
    const evaluateBatch = vi.fn(async () => []);
    const routes = app({ evaluateBatch });

    const response = await routes.request("/evaluate-batch", {
      method: "POST",
      body: JSON.stringify({
        contexts: [{ context: { subject: { contextHash: "legacy" } } }],
        flagKeys: ["show_summer_sale"],
      }),
    });

    expect(response.status).toBe(400);
    expect(evaluateBatch).not.toHaveBeenCalled();
  });
});
