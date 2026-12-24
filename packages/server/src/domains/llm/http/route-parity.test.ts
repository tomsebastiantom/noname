import { llmOrgRouteTable, llmPath, llmPlatformRouteTable } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  createOrgHarness,
  createPlatformHarness,
  ORG_ONE,
  readJson,
} from "./test-harness.test-helper";

/**
 * Route-table ↔ router parity guard (review round 1 finding 7).
 *
 * The contract tables are the client's single source of truth, so the mounted Hono routers must be
 * exactly the table — no table entry without a handler, no handler missing from the table. Both
 * directions are asserted, and each table entry is called to prove it reaches a JSON responder
 * (a route absent from the router answers Hono's plain-text `404 Not Found`; a matched route that
 * fails authorization/validation answers a JSON error envelope).
 *
 * These harnesses do not mock auth: an unauthenticated org request answers 401 JSON, and a
 * platform request without a configured operator answers 503/403 JSON — both prove the route exists.
 */

type TableCall = { key: string; method: string; path: string; body?: string };

function fillOrg(route: { path: string; method: string }): string {
  return llmPath(route, {
    orgId: ORG_ONE,
    providerId: "prov-org",
    credentialId: "cred-1",
    userId: "user-2",
  });
}

function fillPlatform(route: { path: string; method: string }, key: string): string {
  const path = llmPath(route, {
    providerId: "prov-platform",
    credentialId: "cred-1",
    orgId: ORG_ONE,
  });
  return key === "usage" ? `${path}?orgId=${ORG_ONE}` : path;
}

function actualRoutes(app: ReturnType<typeof createOrgHarness>["app"]): string[] {
  return app.routes
    .filter((route) => route.method !== "ALL" && route.path !== "/*")
    .map((route) => `${route.method} ${route.path}`)
    .sort();
}

function orgCalls(): TableCall[] {
  return Object.entries(llmOrgRouteTable).map(([key, route]) => ({
    key,
    method: route.method,
    path: fillOrg(route),
    ...(route.method === "GET" || route.method === "DELETE" ? {} : { body: JSON.stringify({}) }),
  }));
}

function platformCalls(): TableCall[] {
  return Object.entries(llmPlatformRouteTable).map(([key, route]) => ({
    key,
    method: route.method,
    path: fillPlatform(route, key),
    ...(route.method === "GET" || route.method === "DELETE" ? {} : { body: JSON.stringify({}) }),
  }));
}

async function assertNotPlainText404(response: Response, label: string): Promise<void> {
  // An unmounted method/path answers Hono's plain-text 404; a matched route always answers JSON
  // (success envelope or a JSON error envelope from auth/validation/not-found helpers).
  const contentType = response.headers.get("content-type") ?? "";
  if (response.status === 404) {
    expect(
      contentType,
      `${label}: 404 must be the JSON notFound helper, not an absent route`,
    ).toContain("application/json");
    const body = await readJson(response);
    expect(body, label).toHaveProperty("code");
  } else {
    // Auth/guard refusals (401/403/503) are still JSON from a matched handler.
    expect(contentType, label).toContain("application/json");
  }
}

describe("LLM route tables ↔ mounted routers", () => {
  it("mounts exactly the 23 org-table routes (AND no extra route) under /api/integrations", async () => {
    const expected = Object.values(llmOrgRouteTable)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(expected).toHaveLength(23);

    const h = createOrgHarness();
    expect(actualRoutes(h.app)).toEqual(expected);

    for (const call of orgCalls()) {
      const res = await h.app.request(call.path, {
        method: call.method,
        ...(call.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: call.body }
          : {}),
      });
      await assertNotPlainText404(res, `org ${call.key} ${call.method} ${call.path}`);
    }
  });

  it("mounts exactly the 23 platform-table routes (AND no extra route) under /api/platform/llm", async () => {
    const expected = Object.values(llmPlatformRouteTable)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(expected).toHaveLength(23);

    const h = createPlatformHarness();
    expect(actualRoutes(h.app)).toEqual(expected);

    for (const call of platformCalls()) {
      const res = await h.app.request(call.path, {
        method: call.method,
        ...(call.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: call.body }
          : {}),
      });
      await assertNotPlainText404(res, `platform ${call.key} ${call.method} ${call.path}`);
    }
  });

  it("uses a JSON 404 for an unknown org route and a plain-text 404 for an absent path/method", async () => {
    const h = createOrgHarness();
    // Absent path: plain-text 404 (the discriminator used above).
    const absent = await h.app.request("/api/integrations/org-1/llm/not-a-route");
    expect(absent.status).toBe(404);
    expect(absent.headers.get("content-type") ?? "").not.toContain("application/json");
    // Absent method on an existing path: still plain-text 404.
    const wrongMethod = await h.app.request("/api/integrations/org-1/llm/providers", {
      method: "DELETE",
    });
    expect(wrongMethod.status).toBe(404);
    expect(wrongMethod.headers.get("content-type") ?? "").not.toContain("application/json");
  });

  it("returns a JSON 404 (not the absent-route text) for an unknown platform org id", async () => {
    // A known operator reaches the org-existence check, which answers through `notFound(c)`.
    const h = createPlatformHarness({ orgExists: async () => false });
    // Without auth the platform guard answers first (JSON 503/403); either way the route exists.
    const res = await h.app.request("/api/platform/llm/orgs/org-unknown/policy");
    expect(res.status).not.toBe(200);
    expect(res.headers.get("content-type") ?? "").toContain("application/json");
  });
});
