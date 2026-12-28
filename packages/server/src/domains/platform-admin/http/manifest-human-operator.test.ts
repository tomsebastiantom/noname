import { PERMISSIONS, registerVerticalManifest, zitadelProjectRolesClaimKey } from "@noname/auth";
import { commerceManifest } from "@noname/verticals/commerce";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { clearProjectRolesCache } from "../../../kernel/auth/service-authorizations";
import { handleDomainError } from "../../../kernel/errors/error-handler";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { installTestJwks, signTestToken } from "../../auth/testing/test-tokens";
import { createPlatformAdminService } from "../service";
import { createMemoryPlatformAdminStore } from "../test-store";
import { createAdminManifestRoutes } from "./routes";

const { listProjectAuthorizationsMock } = vi.hoisted(() => ({
  listProjectAuthorizationsMock: vi.fn(),
}));

vi.mock("../../../kernel/auth/zitadel/authorizations", () => ({
  listProjectAuthorizations: listProjectAuthorizationsMock,
}));

registerVerticalManifest(commerceManifest);

const PLATFORM_ORG = "platform-org";
const TENANT_ORG = "tenant-org";
const PLATFORM_PROJECT = "platform-project";
const TENANT_PROJECT = "tenant-project";
const OPERATOR = "operator-1";
const WRITE_ACTOR = { actorType: "human" as const, actorId: OPERATOR };
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "h".repeat(32) }] });

type Manifest = {
  data: {
    orgType: string;
    permissions: string[];
    routes: Array<{ path: string }>;
    panels: Array<{ id: string }>;
  };
};

function createApp(callerOrgId: string, edgeUserId?: string) {
  const memory = createMemoryPlatformAdminStore();
  const service = createPlatformAdminService({
    store: memory.store,
    cursorCodec,
    navigation: { listPublishedNavigationMenus: async () => [] },
  });
  const root = new Hono();
  root.use("*", async (c, next) => {
    c.set("orgId", callerOrgId);
    if (edgeUserId) c.set("userId", edgeUserId);
    await next();
  });
  root.route(
    "/api/admin",
    createAdminManifestRoutes(service, { platformOrgId: () => PLATFORM_ORG }),
  );
  root.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "Internal" }, 500));
  return { root, service };
}

async function seedPlatformManifest(service: ReturnType<typeof createPlatformAdminService>) {
  const panel = await service.createPanel(
    PLATFORM_ORG,
    {
      title: "Platform panel",
      renderMode: "spec",
      spec: { root: "main", elements: { main: { type: "StackBase" } } },
    },
    WRITE_ACTOR,
  );
  const publishedPanel = await service.publishPanel(
    PLATFORM_ORG,
    panel.id,
    panel.revision,
    WRITE_ACTOR,
  );
  const route = await service.createRoute(
    PLATFORM_ORG,
    {
      path: "/admin/platform",
      panelRef: publishedPanel.id,
      title: "Platform",
      surface: "platform",
      requiredPermissions: [PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE],
    },
    WRITE_ACTOR,
  );
  await service.publishRoute(PLATFORM_ORG, route.id, route.revision, WRITE_ACTOR);
  return { panel: publishedPanel, route };
}

function platformGrantToken(userId = OPERATOR): string {
  return signTestToken({
    sub: userId,
    [zitadelProjectRolesClaimKey(PLATFORM_PROJECT)]: {
      platform_operator: { [PLATFORM_ORG]: "Platform" },
    },
  });
}

function mockPlatformGrant(userId = OPERATOR): void {
  listProjectAuthorizationsMock.mockImplementation(async (orgId: string, projectId: string) => {
    if (orgId === PLATFORM_ORG && projectId === PLATFORM_PROJECT) {
      return [{ user: { id: userId }, roles: [{ key: "platform_operator" }] }];
    }
    return [];
  });
}

async function getManifest(
  root: Hono,
  token: string,
): Promise<{ status: number; manifest: Manifest }> {
  const response = await root.request("/api/admin/manifest", {
    headers: { Authorization: `Bearer ${token}` },
  });
  const manifest = (await response.json()) as Manifest;
  return { status: response.status, manifest };
}

beforeEach(() => {
  installTestJwks();
  process.env.PLATFORM_ORG_ID = PLATFORM_ORG;
  process.env.ZITADEL_PLATFORM_PROJECT_ID = PLATFORM_PROJECT;
  process.env.ZITADEL_PROJECT_ID = TENANT_PROJECT;
  delete process.env.ZITADEL_ALLOW_PROJECT_ID_FALLBACK;
  listProjectAuthorizationsMock.mockReset();
  clearProjectRolesCache();
});

afterEach(() => {
  delete process.env.PLATFORM_ORG_ID;
  delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
  delete process.env.ZITADEL_PROJECT_ID;
  vi.clearAllMocks();
});

describe("platform human operator manifest", () => {
  it("resolves a platform human's platform_operator grant into permissions, routes and panels", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    const { panel } = await seedPlatformManifest(service);
    mockPlatformGrant();

    const { status, manifest } = await getManifest(root, platformGrantToken());

    expect(status).toBe(200);
    expect(manifest.data.orgType).toBe("platform");
    expect(manifest.data.permissions).toEqual(
      expect.arrayContaining([
        PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE,
        PERMISSIONS.PLATFORM_LLM_MANAGE,
      ]),
    );
    expect(manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
    expect(manifest.data.panels.map((item) => item.id)).toEqual([panel.id]);
    // The token's project-role claim names `platform_operator`, which is not a staff role: the
    // grant is resolved at the origin for the platform org and platform project.
    expect(listProjectAuthorizationsMock).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });

  it("does not grant platform permissions to a tenant human carrying a platform grant", async () => {
    const { root, service } = createApp(TENANT_ORG);
    await seedPlatformManifest(service);
    mockPlatformGrant();

    const { status, manifest } = await getManifest(root, platformGrantToken());

    expect(status).toBe(200);
    expect(manifest.data.orgType).toBe("tenant");
    expect(manifest.data.permissions).not.toContain(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE);
    expect(manifest.data.routes).toEqual([]);
    expect(manifest.data.panels).toEqual([]);
    // The platform claim makes this token role-bearing for the no-live-read rule; a tenant request
    // resolves no origin grant at all and never reads the platform project.
    expect(listProjectAuthorizationsMock).not.toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
    expect(listProjectAuthorizationsMock).not.toHaveBeenCalled();
  });

  it("unions a platform staff role from the token with the origin platform grant", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    mockPlatformGrant();
    const token = signTestToken({
      sub: OPERATOR,
      [zitadelProjectRolesClaimKey(PLATFORM_PROJECT)]: {
        admin: { [PLATFORM_ORG]: "Platform" },
        platform_operator: { [PLATFORM_ORG]: "Platform" },
      },
    });

    const { status, manifest } = await getManifest(root, token);

    expect(status).toBe(200);
    expect(manifest.data.permissions).toEqual(
      expect.arrayContaining([PERMISSIONS.AUTH_MANAGE, PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE]),
    );
    expect(manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
  });

  it("unions the platform grant with a vertical permission on the platform project", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    mockPlatformGrant();
    const token = signTestToken({
      sub: OPERATOR,
      [zitadelProjectRolesClaimKey(PLATFORM_PROJECT)]: {
        platform_operator: { [PLATFORM_ORG]: "Platform" },
        "commerce:viewer": { [PLATFORM_ORG]: "Platform" },
      },
    });

    const { status, manifest } = await getManifest(root, token);

    expect(status).toBe(200);
    expect(manifest.data.permissions).toEqual(
      expect.arrayContaining([PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE, "commerce:orders_view"]),
    );
    expect(manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
  });

  it("does not fall back to the tenant project when the platform project is unset", async () => {
    delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    mockPlatformGrant();
    const token = signTestToken({
      sub: OPERATOR,
      [zitadelProjectRolesClaimKey(PLATFORM_PROJECT)]: {
        platform_operator: { [PLATFORM_ORG]: "Platform" },
      },
      [zitadelProjectRolesClaimKey(TENANT_PROJECT)]: {
        admin: { [PLATFORM_ORG]: "Platform" },
      },
    });

    const { status, manifest } = await getManifest(root, token);

    expect(status).toBe(200);
    expect(manifest.data.orgType).toBe("platform");
    expect(manifest.data.permissions).toEqual([]);
    expect(manifest.data.routes).toEqual([]);
    expect(listProjectAuthorizationsMock).not.toHaveBeenCalled();
  });

  it("queries the origin with the verified token subject, not the edge user id", async () => {
    const { root, service } = createApp(PLATFORM_ORG, "edge-user");
    await seedPlatformManifest(service);
    mockPlatformGrant(OPERATOR);

    const { status, manifest } = await getManifest(root, platformGrantToken(OPERATOR));

    expect(status).toBe(200);
    expect(manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
    expect(listProjectAuthorizationsMock).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });

  it("serves repeated platform human lookups from the shared project-roles cache", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    mockPlatformGrant();
    const token = platformGrantToken();

    const first = await getManifest(root, token);
    const second = await getManifest(root, token);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(first.manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
    expect(second.manifest.data.routes.map((route) => route.path)).toEqual(["/admin/platform"]);
    expect(listProjectAuthorizationsMock).toHaveBeenCalledTimes(1);
  });

  it("grants no platform permissions to a platform human without an origin grant", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    listProjectAuthorizationsMock.mockResolvedValue([]);

    const { status, manifest } = await getManifest(root, platformGrantToken());

    expect(status).toBe(200);
    expect(manifest.data.orgType).toBe("platform");
    expect(manifest.data.permissions).toEqual([]);
    expect(manifest.data.routes).toEqual([]);
    expect(manifest.data.panels).toEqual([]);
    // The stale token claim is not a grant: the origin is the authority and answers with no roles.
    expect(listProjectAuthorizationsMock).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });

  it("fails closed with no platform permissions when the platform grant lookup fails", async () => {
    const { root, service } = createApp(PLATFORM_ORG);
    await seedPlatformManifest(service);
    listProjectAuthorizationsMock.mockRejectedValue(new Error("zitadel unavailable"));

    const { status, manifest } = await getManifest(root, platformGrantToken());

    expect(status).toBe(200);
    expect(manifest.data.orgType).toBe("platform");
    expect(manifest.data.permissions).toEqual([]);
    expect(manifest.data.routes).toEqual([]);
    expect(manifest.data.panels).toEqual([]);
    expect(listProjectAuthorizationsMock).toHaveBeenCalledWith(PLATFORM_ORG, PLATFORM_PROJECT);
  });
});
