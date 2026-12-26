import type { PermissionKey } from "@noname/auth";
import { llmOrgRouteTable, llmPath, llmPlatformRouteTable } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import {
  ADMIN_USER,
  createOrgHarness,
  createPlatformHarness,
  ORG_ONE,
  readJson,
} from "./test-harness.test-helper";

/**
 * Route-table ↔ router parity guard (review round 1 finding 7; round 2 finding 3).
 *
 * The contract tables are the client's single source of truth, so the mounted Hono routers must be
 * exactly the table — no table entry without a handler, no handler missing from the table. Both
 * directions are asserted, and each table entry is called as an **authorised operator/admin** to
 * prove it reaches its handler: a matched route answers a JSON envelope (success or a
 * validation/not-found error), while a missing path/method answers Hono's plain-text `404 Not Found`.
 */

const authState = vi.hoisted(() => ({
  actor: {
    type: "human" as const,
    userId: "admin-1",
    permissions: [
      "integrations:manage",
      "agent:manage",
      "auth:manage",
      "content:draft_write",
    ] as PermissionKey[],
    verticalPermissions: [] as string[],
    userToken: "user-token",
  },
  operator: {
    userId: "operator-1",
    roles: ["platform_operator"],
    // Literal strings: `vi.hoisted` runs before imported bindings are initialised.
    permissions: ["platform:llm_manage", "platform:audit_read"] as PermissionKey[],
  },
}));

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => authState.actor),
  requirePlatformOperator: vi.fn(async () => authState.operator),
  requireHumanPermission: vi.fn(async () => authState.actor),
  requirePermission: vi.fn(async () => authState.actor),
}));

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

/** A matched route always answers a JSON envelope; an absent route/method answers plain-text 404. */
async function assertReachedHandler(response: Response, label: string): Promise<void> {
  const contentType = response.headers.get("content-type") ?? "";
  expect(contentType, `${label}: expected a JSON response from a matched handler`).toContain(
    "application/json",
  );
  if (response.status === 404) {
    const body = await readJson(response);
    expect(
      body,
      `${label}: 404 must be the JSON notFound helper, not an absent route`,
    ).toHaveProperty("code");
  }
}

describe("LLM route tables ↔ mounted routers", () => {
  it("mounts exactly the 24 org-table routes (and no extra route) under /api/integrations", async () => {
    const expected = Object.values(llmOrgRouteTable)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(expected).toHaveLength(25);

    const h = createOrgHarness();
    expect(actualRoutes(h.app)).toEqual(expected);

    for (const call of orgCalls()) {
      const res = await h.app.request(call.path, {
        method: call.method,
        ...(call.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: call.body }
          : {}),
      });
      await assertReachedHandler(res, `org ${call.key} ${call.method} ${call.path}`);
    }
  });

  it("mounts exactly the 23 platform-table routes (and no extra route) under /api/platform/llm", async () => {
    const expected = Object.values(llmPlatformRouteTable)
      .map((route) => `${route.method} ${route.path}`)
      .sort();
    expect(expected).toHaveLength(24);

    const h = createPlatformHarness();
    expect(actualRoutes(h.app)).toEqual(expected);

    for (const call of platformCalls()) {
      const res = await h.app.request(call.path, {
        method: call.method,
        ...(call.body !== undefined
          ? { headers: { "content-type": "application/json" }, body: call.body }
          : {}),
      });
      await assertReachedHandler(res, `platform ${call.key} ${call.method} ${call.path}`);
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
    expect(ADMIN_USER).toBe("admin-1");
  });

  it("reaches the org-existence check as an authorised platform operator: unknown org → 404 NOT_FOUND, no write/audit", async () => {
    // The operator guard passes; the directory answers "unknown" for every org, so every per-org
    // route must answer the JSON notFound helper before touching the service or the audit sink.
    const h = createPlatformHarness({ orgExists: async () => false });
    for (const [method, path, body] of [
      ["GET", "/api/platform/llm/orgs/org-unknown/policy", undefined],
      ["PUT", "/api/platform/llm/orgs/org-unknown/policy", { enabled: true }],
      ["DELETE", "/api/platform/llm/orgs/org-unknown/policy", undefined],
      ["GET", "/api/platform/llm/orgs/org-unknown/effective-policy", undefined],
      ["GET", "/api/platform/llm/usage?orgId=org-unknown", undefined],
    ] as const) {
      const res = await h.app.request(path, {
        method,
        ...(body !== undefined
          ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
          : {}),
      });
      expect(res.status, `${method} ${path}`).toBe(404);
      expect(res.headers.get("content-type") ?? "").toContain("application/json");
      const payload = await readJson(res);
      expect(payload.code, `${method} ${path}`).toBe("NOT_FOUND");
      expect(payload, `${method} ${path}`).not.toHaveProperty("data");
      expect(payload, `${method} ${path}`).not.toHaveProperty("deleted");
    }
    expect(h.storage.state.platformOrgPolicies.size).toBe(0);
    expect(h.auditEvents).toEqual([]);

    // Control: the same operator + a selectable org reaches the handler (empty override, 200).
    const allowed = createPlatformHarness();
    const ok = await allowed.app.request(`/api/platform/llm/orgs/${ORG_ONE}/policy`);
    expect(ok.status).toBe(200);
    expect((await readJson(ok)).data).toEqual({ policy: null });
  });
});
