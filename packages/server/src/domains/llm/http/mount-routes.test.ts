import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { isSelectableLlmOrg, mountLlmRoutes } from "../../../routes/llm";
import type { LlmAuditEvent } from "./audit";
import {
  ADMIN_USER,
  createOrgHarness,
  ORG_ONE,
  readJson,
  slugTenantSettings,
} from "./test-harness.test-helper";

/**
 * `mountLlmRoutes` seam tests (review round 2 findings 4 + 2):
 *
 * - both seams are **required**: `orgResolver` (store slug → org id; raw ids refused) and
 *   `orgDirectory` (tenant directory selectability for platform per-org routes);
 * - the directory predicate is the tenant directory's own selectability rule: active + ready +
 *   not excluded + not the platform org — deleted/suspended/offboarding/not-ready/excluded/
 *   platform-org/unknown org ids are 404 with no write and no audit row;
 * - active orgs resolve and are served end-to-end through the real mount function (not the test
 *   harness's own route construction).
 */

const authState = vi.hoisted(() => ({
  actor: {
    type: "human" as const,
    userId: "admin-1",
    permissions: ["integrations:manage", "agent:manage", "auth:manage", "content:draft_write"],
    verticalPermissions: [] as string[],
    userToken: "user-token",
  },
  operator: {
    userId: "operator-1",
    roles: ["platform_operator"],
    permissions: ["platform:llm_manage", "platform:audit_read"],
  },
}));

vi.mock("../../auth/http/middleware", () => ({
  requireAuthenticatedActor: vi.fn(async () => authState.actor),
  requirePlatformOperator: vi.fn(async () => authState.operator),
  requireHumanPermission: vi.fn(async () => authState.actor),
  requirePermission: vi.fn(async () => authState.actor),
}));

type DirectoryEntry = {
  status: string;
  provisioningState: string;
  excludedReason: string | null;
  isPlatform: boolean;
};

/** Stub tenant directory: one row per selectability category. */
const DIRECTORY: Record<string, DirectoryEntry> = {
  "org-active": {
    status: "active",
    provisioningState: "ready",
    excludedReason: null,
    isPlatform: false,
  },
  "org-deleted": {
    status: "deleted",
    provisioningState: "ready",
    excludedReason: null,
    isPlatform: false,
  },
  "org-suspended": {
    status: "suspended",
    provisioningState: "ready",
    excludedReason: null,
    isPlatform: false,
  },
  "org-offboarding": {
    status: "offboarding",
    provisioningState: "ready",
    excludedReason: null,
    isPlatform: false,
  },
  "org-not-ready": {
    status: "active",
    provisioningState: "pending",
    excludedReason: null,
    isPlatform: false,
  },
  "org-excluded": {
    status: "active",
    provisioningState: "ready",
    excludedReason: "legal hold",
    isPlatform: false,
  },
  "platform-org": {
    status: "active",
    provisioningState: "ready",
    excludedReason: null,
    isPlatform: true,
  },
};

const directory = {
  get: async (orgId: string): Promise<DirectoryEntry | null> => DIRECTORY[orgId] ?? null,
};

/** Mount the real `mountLlmRoutes` over a fresh domain + app; caller org configurable. */
function mountedApp(callerOrgId: string) {
  const harness = createOrgHarness();
  const app = new Hono();
  const audits: LlmAuditEvent[] = [];
  app.use("*", async (c, next) => {
    c.set("orgId", callerOrgId);
    c.set("userId", ADMIN_USER);
    c.set("role", "admin");
    await next();
  });
  app.onError((err, c) => {
    const handled = handleDomainError(err, c);
    if (handled) return handled;
    throw err;
  });
  mountLlmRoutes(
    app,
    harness.domain,
    {
      audit: async (event) => {
        audits.push(event as unknown as LlmAuditEvent);
        return { ...event, id: `audit-${audits.length}`, recordedAt: new Date() };
      },
    },
    directory,
    slugTenantSettings({ acme: ORG_ONE }),
  );
  return { app, audits, storage: harness.storage };
}

function request(app: Hono, method: string, path: string, body?: unknown): Promise<Response> {
  return app.request(path, {
    method,
    ...(body !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  });
}

describe("isSelectableLlmOrg (directory selectability rule)", () => {
  it("accepts only active + ready + non-excluded + non-platform entries", () => {
    expect(isSelectableLlmOrg(DIRECTORY["org-active"]!)).toBe(true);
    expect(isSelectableLlmOrg(null)).toBe(false);
    for (const orgId of [
      "org-deleted",
      "org-suspended",
      "org-offboarding",
      "org-not-ready",
      "org-excluded",
      "platform-org",
    ]) {
      expect(isSelectableLlmOrg(DIRECTORY[orgId]!), orgId).toBe(false);
    }
  });
});

describe("mountLlmRoutes — org routes resolve store slugs through the required resolver", () => {
  it("serves a mapped store slug and refuses raw org ids and unknown slugs", async () => {
    const { app, audits } = mountedApp(ORG_ONE);
    const mapped = await request(app, "GET", "/api/integrations/acme/llm/providers");
    expect(mapped.status).toBe(200);
    expect((await readJson(mapped)).data.providers.length).toBeGreaterThan(0);

    // With a resolver wired, a raw org id is not a slug: no fallback, 404 before auth/service.
    for (const segment of [ORG_ONE, "no-such-store"]) {
      const res = await request(app, "GET", `/api/integrations/${segment}/llm/providers`);
      expect(res.status, segment).toBe(404);
      expect((await readJson(res)).code, segment).toBe("NOT_FOUND");
    }
    // A mapped slug also resolves for a mutation route (create org provider).
    const created = await request(app, "POST", "/api/integrations/acme/llm/providers", {
      name: "Mounted Org Provider",
      kind: "anthropic",
      baseUrl: null,
    });
    expect(created.status).toBe(201);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ orgId: ORG_ONE, action: "llm.provider.created" });
  });
});

describe("mountLlmRoutes — platform per-org routes enforce directory selectability", () => {
  const NON_SELECTABLE = [
    "org-deleted",
    "org-suspended",
    "org-offboarding",
    "org-not-ready",
    "org-excluded",
    "platform-org",
    "org-unknown",
  ] as const;

  it("serves selectable orgs and refuses every non-selectable category with 404, no write and no audit", async () => {
    const { app, audits, storage } = mountedApp("platform-org");

    const activePolicy = await request(app, "GET", "/api/platform/llm/orgs/org-active/policy");
    expect(activePolicy.status).toBe(200);
    expect((await readJson(activePolicy)).data).toEqual({ policy: null });
    const activeEffective = await request(
      app,
      "GET",
      "/api/platform/llm/orgs/org-active/effective-policy",
    );
    expect(activeEffective.status).toBe(200);
    const activeUsage = await request(app, "GET", "/api/platform/llm/usage?orgId=org-active");
    expect(activeUsage.status).toBe(200);

    for (const orgId of NON_SELECTABLE) {
      for (const [method, path, body] of [
        ["GET", `/api/platform/llm/orgs/${orgId}/policy`, undefined],
        ["PUT", `/api/platform/llm/orgs/${orgId}/policy`, { enabled: true }],
        ["DELETE", `/api/platform/llm/orgs/${orgId}/policy`, undefined],
        ["GET", `/api/platform/llm/orgs/${orgId}/effective-policy`, undefined],
        ["GET", `/api/platform/llm/usage?orgId=${orgId}`, undefined],
      ] as const) {
        const res = await request(app, method, path, body);
        expect(res.status, `${orgId} ${method} ${path}`).toBe(404);
        const payload = await readJson(res);
        expect(payload.code, `${orgId} ${method} ${path}`).toBe("NOT_FOUND");
        expect(payload, `${orgId} ${method} ${path}`).not.toHaveProperty("data");
        expect(payload, `${orgId} ${method} ${path}`).not.toHaveProperty("deleted");
      }
    }
    expect(storage.state.platformOrgPolicies.size).toBe(0);
    expect(audits).toEqual([]);

    // Selectable writes work and are audited in the platform org with the operator as service actor.
    const put = await request(app, "PUT", "/api/platform/llm/orgs/org-active/policy", {
      enabled: true,
      reason: "pilot",
    });
    expect(put.status).toBe(200);
    expect(storage.state.platformOrgPolicies.has("org-active")).toBe(true);
    const del = await request(app, "DELETE", "/api/platform/llm/orgs/org-active/policy");
    expect(del.status).toBe(200);
    expect((await readJson(del)).data).toEqual({ deleted: true });
    expect(storage.state.platformOrgPolicies.has("org-active")).toBe(false);
    expect(audits.map((event) => event.action)).toEqual([
      "platform.llm.org_policy.updated",
      "platform.llm.org_policy.deleted",
    ]);
    expect(audits[0]).toMatchObject({
      orgId: "platform-org",
      actorType: "service",
      actorId: "operator-1",
      subjectType: "llm.org_override",
      subjectId: "org-active",
    });
  });
});
