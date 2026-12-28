import { PERMISSIONS } from "@noname/auth";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const {
  requireAuthenticatedActorMock,
  requireAuthenticatedUserMock,
  listProjectAuthorizationsMock,
} = vi.hoisted(() => ({
  requireAuthenticatedActorMock: vi.fn(),
  requireAuthenticatedUserMock: vi.fn(),
  listProjectAuthorizationsMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/http/guards", () => ({
  requireAuthenticatedActor: requireAuthenticatedActorMock,
  requireAuthenticatedUser: requireAuthenticatedUserMock,
}));
vi.mock("../../../kernel/auth/zitadel/authorizations", () => ({
  listProjectAuthorizations: listProjectAuthorizationsMock,
}));

import { clearProjectRolesCache } from "../../../kernel/auth/service-authorizations";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { createPlatformAdminService } from "../service";
import { createMemoryPlatformAdminStore } from "../test-store";
import { createAdminManifestRoutes, createPlatformAdminRoutes } from "./routes";

const PLATFORM_ORG = "platform-org";
const TENANT_ORG = "tenant-org";
const PLATFORM_PROJECT = "platform-project";
const OPERATOR = "operator-1";
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "h".repeat(32) }] });

function testApp(callerOrgId: string, platformOrgId: () => string | null = () => PLATFORM_ORG) {
  const memory = createMemoryPlatformAdminStore();
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    navigation: { listPublishedNavigationMenus: async () => [] },
  });
  const root = new Hono();
  root.use("*", async (c, next) => {
    c.set("orgId", callerOrgId);
    await next();
  });
  root.route("/api/platform/admin", createPlatformAdminRoutes(service));
  root.route("/api/admin", createAdminManifestRoutes(service, { platformOrgId }));
  root.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "Internal" }, 500));
  return { root, memory, service };
}

function json(method: string, body: unknown): RequestInit {
  return {
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

const ACTOR = { actorType: "human" as const, actorId: OPERATOR };

async function seedPublishedDefinition(service: ReturnType<typeof createPlatformAdminService>) {
  const panel = await service.createPanel(
    PLATFORM_ORG,
    { title: "Home panel", renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    ACTOR,
  );
  const publishedPanel = await service.publishPanel(PLATFORM_ORG, panel.id, panel.revision, ACTOR);
  return publishedPanel;
}

async function seedPublishedSpecPanel(service: ReturnType<typeof createPlatformAdminService>) {
  const panel = await service.createPanel(
    PLATFORM_ORG,
    {
      title: "Spec panel",
      renderMode: "spec",
      spec: { root: "main", elements: { main: { type: "StackBase" } } },
    },
    ACTOR,
  );
  return service.publishPanel(PLATFORM_ORG, panel.id, panel.revision, ACTOR);
}

beforeEach(() => {
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  process.env.ZITADEL_PLATFORM_PROJECT_ID = PLATFORM_PROJECT;
  clearProjectRolesCache();
  requireAuthenticatedActorMock.mockReset();
  requireAuthenticatedUserMock.mockReset();
  listProjectAuthorizationsMock.mockReset();
  requireAuthenticatedUserMock.mockResolvedValue({
    userId: OPERATOR,
    userToken: "token",
    payload: { sub: OPERATOR },
  });
  listProjectAuthorizationsMock.mockResolvedValue([
    { user: { id: OPERATOR }, roles: [{ key: "platform_operator" }] },
  ]);
});

afterEach(() => {
  delete process.env.PLATFORM_ORG_ID;
  delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
  vi.clearAllMocks();
});

describe("platform admin API guard", () => {
  it("accepts a platform_operator, whose existing role now carries the new permission", async () => {
    const { root } = testApp(PLATFORM_ORG);
    const response = await root.request("/api/platform/admin/panels");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ data: { items: [], nextCursor: null } });
    expect(listProjectAuthorizationsMock).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });

  it("rejects a platform-org token without the platform_operator role", async () => {
    listProjectAuthorizationsMock.mockResolvedValue([{ user: { id: OPERATOR }, roles: [] }]);
    const { root } = testApp(PLATFORM_ORG);
    const response = await root.request("/api/platform/admin/panels");
    expect(response.status).toBe(403);
  });

  it("gives a tenant admin 403 for every platform admin read and write", async () => {
    const { root, service } = testApp(TENANT_ORG);
    const p = await seedPublishedDefinition(service);
    const route = await service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/home",
        panelRef: p.id,
        title: "Home",
        surface: "platform",
        requiredPermissions: [],
      },
      ACTOR,
    );
    const requests: Array<[string, string, RequestInit?]> = [
      ["GET", "/api/platform/admin/panels"],
      ["POST", "/api/platform/admin/panels", json("POST", { title: "X" })],
      ["GET", `/api/platform/admin/panels/${p.id}`],
      ["PUT", `/api/platform/admin/panels/${p.id}`, json("PUT", { title: "X" })],
      ["POST", `/api/platform/admin/panels/${p.id}/publish`, json("POST", { expectedRevision: 1 })],
      ["POST", `/api/platform/admin/panels/${p.id}/archive`, json("POST", { expectedRevision: 1 })],
      ["GET", `/api/platform/admin/panels/${p.id}/versions`],
      ["GET", "/api/platform/admin/routes"],
      ["POST", "/api/platform/admin/routes", json("POST", { title: "X" })],
      ["GET", `/api/platform/admin/routes/${route.id}`],
      ["PUT", `/api/platform/admin/routes/${route.id}`, json("PUT", { title: "X" })],
      [
        "POST",
        `/api/platform/admin/routes/${route.id}/publish`,
        json("POST", { expectedRevision: 1 }),
      ],
      [
        "POST",
        `/api/platform/admin/routes/${route.id}/archive`,
        json("POST", { expectedRevision: 1 }),
      ],
      ["GET", `/api/platform/admin/routes/${route.id}/versions`],
    ];
    for (const [method, path, init] of requests) {
      const response = await root.request(path, { method, ...init });
      expect(response.status, `${method} ${path}`).toBe(403);
    }
    expect(requireAuthenticatedUserMock).not.toHaveBeenCalled();
  });
});

describe("platform admin API flow", () => {
  it("creates, saves, publishes and versions a definition through the wire contracts", async () => {
    const { root } = testApp(PLATFORM_ORG);
    const createdPanel = await root.request(
      "/api/platform/admin/panels",
      json("POST", {
        title: "Home panel",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
      }),
    );
    expect(createdPanel.status).toBe(201);
    const panelBody = (await createdPanel.json()) as {
      data: { id: string; revision: number; status: string };
    };
    expect(panelBody.data.status).toBe("draft");
    expect(panelBody.data.revision).toBe(1);

    const saved = await root.request(
      `/api/platform/admin/panels/${panelBody.data.id}`,
      json("PUT", {
        title: "Home panel edited",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
        expectedRevision: 1,
      }),
    );
    expect(saved.status).toBe(200);
    const savedPanel = (await saved.json()) as { data: { revision: number } };
    expect(savedPanel.data.revision).toBe(2);

    const published = await root.request(
      `/api/platform/admin/panels/${panelBody.data.id}/publish`,
      json("POST", { expectedRevision: 2 }),
    );
    expect(published.status).toBe(200);
    const publishedPanel = (await published.json()) as {
      data: { revision: number; status: string };
    };
    expect(publishedPanel.data.status).toBe("published");
    expect(publishedPanel.data.revision).toBe(3);

    const stale = await root.request(
      `/api/platform/admin/panels/${panelBody.data.id}/publish`,
      json("POST", { expectedRevision: 2 }),
    );
    expect(stale.status).toBe(409);
    const staleBody = (await stale.json()) as { code: string };
    expect(staleBody.code).toBe("REVISION_CONFLICT");

    const versions = await root.request(
      `/api/platform/admin/panels/${panelBody.data.id}/versions?limit=10`,
    );
    expect(versions.status).toBe(200);
    const versionsBody = (await versions.json()) as {
      data: { items: Array<{ revision: number; data: { title: string } }>; nextCursor: null };
    };
    expect(versionsBody.data.items).toHaveLength(1);
    expect(versionsBody.data.items[0]?.revision).toBe(3);
    expect(versionsBody.data.items[0]?.data.title).toBe("Home panel edited");

    const legacyRoute = await root.request(
      "/api/platform/admin/routes",
      json("POST", {
        path: "/admin/legacy-route",
        panelRef: panelBody.data.id,
        title: "Legacy route",
        section: "Navigation",
        order: 10,
        icon: null,
        surface: "platform",
        requiredPermissions: [],
      }),
    );
    expect(legacyRoute.status).toBe(400);
    expect(((await legacyRoute.json()) as { code: string }).code).toBe("VALIDATION_ERROR");
  });

  it("rejects malformed query and body through typed validation", async () => {
    const { root } = testApp(PLATFORM_ORG);
    const offset = await root.request("/api/platform/admin/panels?offset=10");
    expect(offset.status).toBe(400);
    expect(((await offset.json()) as { code: string }).code).toBe("VALIDATION_ERROR");

    const badLimit = await root.request("/api/platform/admin/panels?limit=0");
    expect(badLimit.status).toBe(400);
    expect(((await badLimit.json()) as { code: string }).code).toBe("INVALID_PAGE_LIMIT");

    const badPath = await root.request(
      "/api/platform/admin/routes",
      json("POST", {
        path: "/admin/%2e%2e/secret",
        panelRef: "11111111-1111-4111-8111-111111111111",
        title: "Bad",
        surface: "platform",
        requiredPermissions: [],
      }),
    );
    expect(badPath.status).toBe(400);
    expect(((await badPath.json()) as { code: string }).code).toBe("VALIDATION_ERROR");

    const badId = await root.request("/api/platform/admin/panels/not-a-uuid");
    expect(badId.status).toBe(404);

    const systemClaim = await root.request(
      "/api/platform/admin/routes",
      json("POST", {
        path: "/admin/home",
        panelRef: "11111111-1111-4111-8111-111111111111",
        title: "Caller-declared system route",
        surface: "platform",
        requiredPermissions: [],
        system: true,
      }),
    );
    expect(systemClaim.status).toBe(400);
    expect(((await systemClaim.json()) as { code: string }).code).toBe("VALIDATION_ERROR");
  });

  it("walks a panel list through the HTTP cursor and rejects a cursor for another query", async () => {
    const { root } = testApp(PLATFORM_ORG);
    for (let index = 0; index < 3; index += 1) {
      const response = await root.request(
        "/api/platform/admin/panels",
        json("POST", {
          title: `Panel ${index}`,
          renderMode: "capability",
          panelKey: "platform_admin_routes_manager",
        }),
      );
      expect(response.status).toBe(201);
    }
    const first = await root.request("/api/platform/admin/panels?limit=1");
    const firstBody = (await first.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(firstBody.data.items).toHaveLength(1);
    expect(firstBody.data.nextCursor).toBeTruthy();
    const second = await root.request(
      `/api/platform/admin/panels?limit=1&cursor=${encodeURIComponent(firstBody.data.nextCursor!)}`,
    );
    expect(second.status).toBe(200);
    const secondBody = (await second.json()) as {
      data: { items: Array<{ id: string }>; nextCursor: string | null };
    };
    expect(secondBody.data.items[0]?.id).not.toBe(firstBody.data.items[0]?.id);

    const wrongQuery = await root.request(
      `/api/platform/admin/panels?limit=1&status=draft&cursor=${encodeURIComponent(firstBody.data.nextCursor!)}`,
    );
    expect(wrongQuery.status).toBe(400);
    expect(((await wrongQuery.json()) as { code: string }).code).toBe("INVALID_CURSOR");
  });
});

describe("signed-in admin manifest", () => {
  it("returns only tenant-surface metadata to a tenant caller and platform-surface to a platform caller", async () => {
    const tenantApp = testApp(TENANT_ORG);
    const tenantPanel = await seedPublishedSpecPanel(tenantApp.service);
    const hiddenPlatform = await tenantApp.service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/platform",
        panelRef: tenantPanel.id,
        title: "Platform",
        surface: "platform",
        requiredPermissions: [],
      },
      ACTOR,
    );
    const visibleTenant = await tenantApp.service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/tenant",
        panelRef: tenantPanel.id,
        title: "Tenant",
        surface: "tenant",
        requiredPermissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      },
      ACTOR,
    );
    await tenantApp.service.publishRoute(
      PLATFORM_ORG,
      hiddenPlatform.id,
      hiddenPlatform.revision,
      ACTOR,
    );
    await tenantApp.service.publishRoute(
      PLATFORM_ORG,
      visibleTenant.id,
      visibleTenant.revision,
      ACTOR,
    );

    // The permissions claim includes a platform-only key on purpose: the surface boundary still holds.
    requireAuthenticatedActorMock.mockResolvedValue({
      type: "human",
      userId: "tenant-admin",
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
      verticalPermissions: [],
    });
    const tenantResponse = await tenantApp.root.request("/api/admin/manifest");
    expect(tenantResponse.status).toBe(200);
    const tenantManifest = (await tenantResponse.json()) as {
      data: {
        orgType: string;
        routes: Array<{ path: string; surface: string }>;
        panels: Array<{ id: string }>;
      };
    };
    expect(tenantManifest.data.orgType).toBe("tenant");
    expect(tenantManifest.data.routes.map((item) => item.path)).toEqual(["/admin/tenant"]);
    expect(tenantManifest.data.routes.every((item) => item.surface !== "platform")).toBe(true);

    const { root, service } = testApp(PLATFORM_ORG);
    const panel = await seedPublishedSpecPanel(service);
    const platformRoute = await service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/platform",
        panelRef: panel.id,
        title: "Platform",
        surface: "platform",
        requiredPermissions: [],
      },
      ACTOR,
    );
    const tenantOnly = await service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/tenant-only",
        panelRef: panel.id,
        title: "Tenant only",
        surface: "tenant",
        requiredPermissions: [],
      },
      ACTOR,
    );
    await service.publishRoute(PLATFORM_ORG, platformRoute.id, platformRoute.revision, ACTOR);
    await service.publishRoute(PLATFORM_ORG, tenantOnly.id, tenantOnly.revision, ACTOR);

    requireAuthenticatedActorMock.mockResolvedValue({
      type: "human",
      userId: "operator-1",
      permissions: [],
      verticalPermissions: [],
    });
    const platformResponse = await root.request("/api/admin/manifest");
    expect(platformResponse.status).toBe(200);
    const platformManifest = (await platformResponse.json()) as {
      data: { orgType: string; routes: Array<{ path: string }> };
    };
    expect(platformManifest.data.orgType).toBe("platform");
    expect(platformManifest.data.routes.map((item) => item.path)).toEqual(["/admin/platform"]);
  });

  it("rejects anonymous or non-human callers and an unconfigured platform org", async () => {
    requireAuthenticatedActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }),
    );
    const { root } = testApp(TENANT_ORG);
    expect((await root.request("/api/admin/manifest")).status).toBe(401);

    requireAuthenticatedActorMock.mockResolvedValue({
      type: "agent",
      userId: "agent-1",
      permissions: [],
      verticalPermissions: [],
    });
    expect((await root.request("/api/admin/manifest")).status).toBe(403);

    requireAuthenticatedActorMock.mockResolvedValue({
      type: "human",
      userId: "tenant-admin",
      permissions: [],
      verticalPermissions: [],
    });
    delete process.env.PLATFORM_ORG_ID;
    const unconfigured = testApp(TENANT_ORG, () => process.env.PLATFORM_ORG_ID?.trim() || null);
    expect((await unconfigured.root.request("/api/admin/manifest")).status).toBe(503);
  });
});
