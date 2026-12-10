import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { handleDomainError } from "../../../../kernel/errors/error-handler";
import { registerAuthConfigRoutes } from "./config";

/**
 * SRV-ID-01: a route resolves its org from a path segment, and a platform-wide permission check says nothing about which
 * tenant the caller is acting for. These tests drive the real routes: a caller authenticated for one tenant must not be
 * able to read or rewrite another tenant's login configuration.
 *
 * L60 adds one more authority fact to the same route: `avatarVisibility` is a tenant-wide privacy decision, so a change
 * is audited (actor, tenant, before/after) and refused when the audit sink is missing — the lifecycle rule, applied to a
 * setting.
 */
const { requireAuthManageMock } = vi.hoisted(() => ({
  requireAuthManageMock: vi.fn(),
}));

vi.mock("./deps", async () => {
  const actual = await vi.importActual<typeof import("./deps")>("./deps");
  return { ...actual, requireAuthManage: requireAuthManageMock };
});

function appFor(
  callerOrgId: string,
  tenantSettings: { resolveStoreSlug: (slug: string) => Promise<string> },
  options: {
    auditWriter?: boolean;
    currentVisibility?: "team" | "public";
    nextVisibility?: "team" | "public";
  } = {},
) {
  const routes = new Hono();
  routes.onError((err, c) => handleDomainError(err, c) ?? c.json({ error: "internal" }, 500));
  routes.use("*", async (c, next) => {
    c.set("orgId", callerOrgId);
    c.set("userId", "admin-1");
    c.set("requestId", "req-1");
    await next();
  });
  let storedVisibility = options.currentVisibility ?? options.nextVisibility ?? "team";
  const updateConfig = vi.fn(
    async (
      _orgId: string,
      patch: { avatarVisibility?: string },
      onWrite?: (nextVisibility: string, executor: unknown) => Promise<void>,
    ) => {
      const next = {
        providers: [],
        avatarVisibility: patch.avatarVisibility ?? options.nextVisibility ?? "team",
      };
      if (onWrite) await onWrite(next.avatarVisibility, {});
      storedVisibility = next.avatarVisibility;
      return next;
    },
  );
  const getAvatarVisibility = vi.fn(async () => storedVisibility);
  const auditWriter = {
    audit: vi.fn(async () => undefined),
    auditInTransaction: vi.fn(async () => undefined),
  };
  registerAuthConfigRoutes(routes, {
    identity: {
      getConfig: vi.fn(async () => ({ providers: [] })),
      updateConfig,
      getAvatarVisibility,
    },
    tenantSettings,
    auditWriter: options.auditWriter === false ? undefined : auditWriter,
  } as never);
  return {
    routes,
    updateConfig,
    getAvatarVisibility,
    auditWriter,
    storedVisibility: () => storedVisibility,
  };
}

function put(routes: Hono, path: string, body: unknown, headers: Record<string, string> = {}) {
  return routes.request(path, {
    method: "PUT",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

describe("auth config route acting-org guard", () => {
  beforeEach(() => {
    requireAuthManageMock.mockReset().mockResolvedValue({ type: "human", userId: "admin-1" });
  });

  const tenantSettings = {
    resolveStoreSlug: async (slug: string) => (slug === "tenant-b" ? "org-b" : "org-a"),
  };

  it("refuses a caller reading another tenant's login config", async () => {
    const { routes } = appFor("org-a", tenantSettings);

    const response = await routes.request("/tenant-b/config");

    // 404, not 403: the caller has no business knowing whether that tenant exists.
    expect(response.status).toBe(404);
  });

  it("refuses a caller rewriting another tenant's login config", async () => {
    const { routes, updateConfig } = appFor("org-a", tenantSettings);

    const response = await put(routes, "/tenant-b/config", { providers: [] });

    expect(response.status).toBe(404);
    expect(updateConfig).not.toHaveBeenCalled();
  });

  it("allows the caller's own tenant", async () => {
    const { routes } = appFor("org-a", tenantSettings);

    const response = await routes.request("/tenant-a/config");

    expect(response.status).toBe(200);
  });
});

describe("avatar visibility (L60, RFC D13)", () => {
  const tenantSettings = { resolveStoreSlug: async () => "org-a" };

  beforeEach(() => {
    requireAuthManageMock.mockReset().mockResolvedValue({ type: "human", userId: "admin-1" });
  });

  it("audits a tenant-wide change with actor, tenant and before/after", async () => {
    const { routes, updateConfig, getAvatarVisibility, auditWriter } = appFor(
      "org-a",
      tenantSettings,
      {
        currentVisibility: "team",
        nextVisibility: "public",
      },
    );

    const response = await put(routes, "/tenant-a/config", {
      allowPassword: true,
      avatarVisibility: "public",
    });

    expect(response.status).toBe(200);
    expect(getAvatarVisibility).toHaveBeenCalledWith("org-a");
    expect(updateConfig).toHaveBeenCalledWith(
      "org-a",
      expect.objectContaining({ avatarVisibility: "public" }),
      expect.any(Function),
    );
    expect(auditWriter.auditInTransaction).toHaveBeenCalledWith(
      {},
      expect.objectContaining({
        orgId: "org-a",
        action: "auth.avatar_visibility_changed",
        actor: { type: "user", id: "admin-1" },
        subject: { type: "tenant", id: "org-a" },
        before: { avatarVisibility: "team" },
        after: { avatarVisibility: "public" },
        idempotencyKey: "avatar:visibility:org-a:team:public:req-1",
      }),
    );
  });

  it("refuses the change when the transactional audit fails", async () => {
    const { routes, updateConfig, auditWriter, storedVisibility } = appFor(
      "org-a",
      tenantSettings,
      {
        currentVisibility: "team",
        nextVisibility: "public",
      },
    );
    auditWriter.auditInTransaction.mockRejectedValueOnce(new Error("audit down"));

    const response = await put(routes, "/org-a/config", { avatarVisibility: "public" });

    expect(response.status).toBe(500);
    expect(updateConfig).toHaveBeenCalled();
    // The simulated settings transaction did not commit: the audit callback rejected before the write.
    expect(storedVisibility()).toBe("team");
  });

  it("does not audit a save that keeps the same policy", async () => {
    const { routes, auditWriter } = appFor("org-a", tenantSettings, {
      currentVisibility: "team",
      nextVisibility: "team",
    });

    const response = await put(routes, "/tenant-a/config", {
      allowPassword: true,
      avatarVisibility: "team",
    });

    expect(response.status).toBe(200);
    expect(auditWriter.auditInTransaction).not.toHaveBeenCalled();
  });

  it("does not consult or audit the policy for an ordinary auth-config save", async () => {
    const { routes, getAvatarVisibility, auditWriter } = appFor("org-a", tenantSettings);

    const response = await put(routes, "/tenant-a/config", { allowPassword: false });

    expect(response.status).toBe(200);
    expect(getAvatarVisibility).not.toHaveBeenCalled();
    expect(auditWriter.auditInTransaction).not.toHaveBeenCalled();
  });

  it("refuses a visibility change when the transactional audit writer is not configured", async () => {
    const { routes, updateConfig } = appFor("org-a", tenantSettings, { auditWriter: false });

    const response = await put(routes, "/tenant-a/config", { avatarVisibility: "public" });

    expect(response.status).toBe(503);
    expect(updateConfig).not.toHaveBeenCalled();
  });

  it("refuses a value outside the two policies", async () => {
    const { routes, updateConfig } = appFor("org-a", tenantSettings);

    const response = await put(routes, "/tenant-a/config", { avatarVisibility: "everyone" });

    expect(response.status).toBe(400);
    expect(updateConfig).not.toHaveBeenCalled();
  });
});
