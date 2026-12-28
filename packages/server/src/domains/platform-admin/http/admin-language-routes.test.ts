import { type AdminManifest, adminManifestSchema } from "@noname/contracts";
import { siteLocalesLabels } from "@noname/layout-defaults";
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
import { createAdminLanguageService } from "../admin-language";
import { createMemoryAdminLanguageStore } from "../admin-language-memory";
import { createPlatformAdminService } from "../service";
import { createMemoryPlatformAdminStore } from "../test-store";
import {
  createAdminManifestRoutes,
  createPlatformAdminRoutes,
  createUserPreferencesRoutes,
} from "./routes";

const PLATFORM_ORG = "platform-org";
const TENANT_ORG = "tenant-org";
const PLATFORM_PROJECT = "platform-project";
const OPERATOR = "operator-1";
const cursorCodec = createCursorCodec({ keys: [{ version: "test", secret: "h".repeat(32) }] });

const BASE = { locale: "en-US", shell: {}, routes: {}, panels: {} } as const;
const FR = {
  locale: "fr-CA",
  shell: { title: "Administration", signOut: "Se déconnecter" },
  routes: { "admin_route.home": { title: "Tableau de bord" } },
  panels: { "admin_panel.admin_home": { home: { title: "Tableau de bord" } } },
} as const;
const DE = {
  locale: "de-DE",
  shell: { title: "Verwaltung", signOut: "Abmelden" },
  routes: { "admin_route.home": { title: "Übersicht" } },
  panels: { "admin_panel.admin_home": { home: { title: "Übersicht" } } },
} as const;

const ACTOR = { actorType: "human" as const, actorId: OPERATOR };

function humanActor(userId: string, permissions: string[] = []) {
  return {
    type: "human" as const,
    userId,
    permissions,
    verticalPermissions: [],
  };
}

async function seedManifestFixture(
  service: ReturnType<typeof createPlatformAdminService>,
): Promise<void> {
  const panel = await service.createPanel(
    PLATFORM_ORG,
    {
      title: "Dashboard",
      renderMode: "spec",
      spec: {
        root: "panel",
        elements: {
          panel: { type: "StackBase", props: { direction: "column", gap: 16, align: "stretch" } },
          home: {
            type: "NoAccessPanel",
            props: { title: "Dashboard", description: "Base description", hint: "Base hint" },
          },
        },
      },
    },
    ACTOR,
    { key: "admin_panel.admin_home" },
  );
  await service.publishPanel(PLATFORM_ORG, panel.id, panel.revision, ACTOR);
  const route = await service.createRoute(
    PLATFORM_ORG,
    {
      path: "/admin",
      panelRef: panel.id,
      title: "Dashboard",
      // `both` so the same fixture is visible on the tenant surface and in the platform caller's
      // manifest; the platform fallback must reach both surfaces.
      surface: "both",
      requiredPermissions: [],
    },
    ACTOR,
    { key: "admin_route.home" },
  );
  await service.publishRoute(PLATFORM_ORG, route.id, route.revision, ACTOR);
}

/**
 * One platform-admin stack (shared platform store + admin-language store) mounted under two org
 * contexts. Sharing the stack is what makes "the tenant caller's manifest follows the platform
 * fallback" a real cross-surface assertion rather than two unrelated fixtures.
 */
function buildStack(
  options: { fallbackLocale?: string | null; preferences?: Record<string, string | null> } = {},
) {
  const platformStore = createMemoryPlatformAdminStore();
  const languageMemory = createMemoryAdminLanguageStore({
    packs: [BASE, FR, DE],
    ...(options.fallbackLocale === undefined ? {} : { fallbackLocale: options.fallbackLocale }),
    ...(options.preferences ? { preferences: options.preferences } : {}),
  });
  const languageService = createAdminLanguageService({ store: languageMemory.store });
  const service = createPlatformAdminService({
    store: platformStore.store,
    cursorCodec,
    navigation: { listPublishedNavigationMenus: async () => [] },
    adminLanguage: {
      resolveForManifest: ({ userId }) => languageService.resolveForManifest(userId),
    },
  });
  const rootFor = (callerOrgId: string): Hono => {
    const root = new Hono();
    root.use("*", async (c, next) => {
      c.set("orgId", callerOrgId);
      await next();
    });
    root.route(
      "/api/platform/admin",
      createPlatformAdminRoutes(service, { adminLanguage: languageService }),
    );
    root.route(
      "/api/admin",
      createAdminManifestRoutes(service, {
        platformOrgId: () => PLATFORM_ORG,
      }),
    );
    root.route("/api/me", createUserPreferencesRoutes({ adminLanguage: languageService }));
    root.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "Internal" }, 500));
    return root;
  };
  return { service, languageService, languageMemory, rootFor };
}

function putJson(body: unknown): RequestInit {
  return {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

function patchJson(body: unknown): RequestInit {
  return {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  };
}

async function manifestOf(root: Hono): Promise<AdminManifest> {
  const response = await root.request("/api/admin/manifest");
  expect(response.status).toBe(200);
  const payload = (await response.json()) as { data: unknown };
  return adminManifestSchema.parse(payload.data);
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
  requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-default"));
});

afterEach(() => {
  delete process.env.PLATFORM_ORG_ID;
  delete process.env.ZITADEL_PLATFORM_PROJECT_ID;
  vi.clearAllMocks();
});

describe("account preferences routes (/api/me/preferences)", () => {
  it("requires an authenticated human and never accepts a target user", async () => {
    const { rootFor } = buildStack();
    const root = rootFor(TENANT_ORG);

    requireAuthenticatedActorMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }),
    );
    expect((await root.request("/api/me/preferences")).status).toBe(401);
    expect(
      (await root.request("/api/me/preferences", patchJson({ displayLocale: "fr-CA" }))).status,
    ).toBe(401);

    requireAuthenticatedActorMock.mockResolvedValue({
      type: "agent",
      userId: "agent-1",
      permissions: [],
      verticalPermissions: [],
    });
    expect((await root.request("/api/me/preferences")).status).toBe(403);
    expect(
      (await root.request("/api/me/preferences", patchJson({ displayLocale: "fr-CA" }))).status,
    ).toBe(403);
  });

  it("reads the caller's state and saves/clears only the authenticated caller's preference", async () => {
    const { rootFor, languageMemory } = buildStack({ preferences: { "u-b": "de-DE" } });
    const root = rootFor(TENANT_ORG);

    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-a"));
    const initial = await root.request("/api/me/preferences");
    expect(initial.status).toBe(200);
    expect(((await initial.json()) as { data: unknown }).data).toEqual({
      preferences: { displayLocale: null },
      displayLanguage: {
        effectiveLocale: "en-US",
        fallbackLocale: null,
        baseLocale: "en-US",
        options: [
          { locale: "en-US", label: "English (United States)", isBase: true },
          { locale: "de-DE", label: "Deutsch (Deutschland)" },
          { locale: "fr-CA", label: "Français (Canada)" },
        ],
      },
    });

    const saved = await root.request("/api/me/preferences", patchJson({ displayLocale: "fr-CA" }));
    expect(saved.status).toBe(200);
    expect(
      (
        (await saved.json()) as {
          data: {
            preferences: { displayLocale: string };
            displayLanguage: { effectiveLocale: string };
          };
        }
      ).data,
    ).toMatchObject({
      preferences: { displayLocale: "fr-CA" },
      displayLanguage: { effectiveLocale: "fr-CA" },
    });
    // Only u-a's row changed; u-b keeps their own preference.
    expect(languageMemory.preferences.get("u-b")).toBe("de-DE");
    expect(languageMemory.preferences.get("u-a")).toBe("fr-CA");

    // A query-string user id is ignored: the actor's own preference is the only target.
    await root.request("/api/me/preferences?userId=u-b", patchJson({ displayLocale: "de-DE" }));
    expect(languageMemory.preferences.get("u-b")).toBe("de-DE");
    expect(languageMemory.preferences.get("u-a")).toBe("de-DE");

    const cleared = await root.request("/api/me/preferences", patchJson({ displayLocale: null }));
    expect(cleared.status).toBe(200);
    expect(
      (
        (await cleared.json()) as {
          data: {
            preferences: { displayLocale: null };
            displayLanguage: { effectiveLocale: string };
          };
        }
      ).data,
    ).toMatchObject({
      preferences: { displayLocale: null },
      displayLanguage: { effectiveLocale: "en-US" },
    });
  });

  it("rejects unknown packs and an IDOR-shaped body field", async () => {
    const { rootFor, languageMemory } = buildStack();
    const root = rootFor(TENANT_ORG);
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-a"));

    const unknown = await root.request(
      "/api/me/preferences",
      patchJson({ displayLocale: "ja-JP" }),
    );
    expect(unknown.status).toBe(400);
    expect(languageMemory.preferences.get("u-a")).toBeUndefined();

    const idor = await root.request(
      "/api/me/preferences",
      patchJson({ displayLocale: "fr-CA", userId: "u-b" }),
    );
    expect(idor.status).toBe(400);
    expect(languageMemory.preferences.get("u-a")).toBeUndefined();
    expect(languageMemory.preferences.get("u-b")).toBeUndefined();
  });

  it("puts the caller's preference and the platform fallback into the manifest, per user", async () => {
    const { rootFor, service } = buildStack({
      fallbackLocale: "de-DE",
      preferences: { "u-fr": "fr-CA" },
    });
    await seedManifestFixture(service);
    const tenantRoot = rootFor(TENANT_ORG);

    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-fr"));
    const fr = await manifestOf(tenantRoot);
    expect(fr.effectiveAdminLocale).toBe("fr-CA");
    expect(fr.adminLanguage).toMatchObject({
      preference: "fr-CA",
      fallbackLocale: "de-DE",
      baseLocale: "en-US",
    });
    // Shared Languages labels ride on every manifest; this fixture's packs do not override them.
    expect(fr.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    expect(fr.shell?.title).toBe("Administration");
    expect(fr.routes[0]?.title).toBe("Tableau de bord");
    expect(JSON.stringify(fr)).not.toContain("seedKey");

    // A different user with no preference gets the platform fallback (never the other user's preference).
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-nopref"));
    const de = await manifestOf(tenantRoot);
    expect(de.effectiveAdminLocale).toBe("de-DE");
    expect(de.adminLanguage).toMatchObject({
      preference: null,
      fallbackLocale: "de-DE",
      baseLocale: "en-US",
    });
    expect(de.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    expect(de.shell?.title).toBe("Verwaltung");
    expect(de.routes[0]?.title).toBe("Übersicht");

    // Saving u-fr's preference does not leak into u-nopref's manifest.
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-fr"));
    await tenantRoot.request("/api/me/preferences", patchJson({ displayLocale: "en-US" }));
    const after = await manifestOf(tenantRoot);
    expect(after.effectiveAdminLocale).toBe("en-US");
    expect(after.shell?.title).toBe("Admin");
    expect(after.routes[0]?.title).toBe("Dashboard");
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-nopref"));
    expect((await manifestOf(tenantRoot)).effectiveAdminLocale).toBe("de-DE");
  });
});

describe("platform admin fallback routes (/api/platform/admin/admin-language-fallback)", () => {
  it("is platform-operator-only and tenant callers get 403", async () => {
    const { rootFor } = buildStack();
    const tenantRoot = rootFor(TENANT_ORG);
    // A tenant-org token is refused before any permission check.
    expect((await tenantRoot.request("/api/platform/admin/admin-language-fallback")).status).toBe(
      403,
    );
    expect(
      (
        await tenantRoot.request(
          "/api/platform/admin/admin-language-fallback",
          putJson({ fallbackLocale: "fr-CA" }),
        )
      ).status,
    ).toBe(403);

    // A platform-org user without the platform_operator role gets 403.
    listProjectAuthorizationsMock.mockResolvedValue([{ user: { id: OPERATOR }, roles: [] }]);
    const platformRoot = rootFor(PLATFORM_ORG);
    expect((await platformRoot.request("/api/platform/admin/admin-language-fallback")).status).toBe(
      403,
    );

    // Unauthenticated platform-org caller gets 401.
    requireAuthenticatedUserMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "Authentication required" }), { status: 401 }),
    );
    expect((await platformRoot.request("/api/platform/admin/admin-language-fallback")).status).toBe(
      401,
    );
  });

  it("lets a platform_operator read, set and clear the fallback, which reaches both manifest surfaces", async () => {
    const { rootFor, service, languageMemory, languageService } = buildStack();
    const platformRoot = rootFor(PLATFORM_ORG);
    const tenantRoot = rootFor(TENANT_ORG);
    await seedManifestFixture(service);

    const read = await platformRoot.request("/api/platform/admin/admin-language-fallback");
    expect(read.status).toBe(200);
    expect(((await read.json()) as { data: unknown }).data).toEqual({
      fallbackLocale: null,
      baseLocale: "en-US",
      options: [
        { locale: "en-US", label: "English (United States)", isBase: true },
        { locale: "de-DE", label: "Deutsch (Deutschland)" },
        { locale: "fr-CA", label: "Français (Canada)" },
      ],
    });

    requireAuthenticatedActorMock.mockResolvedValue(humanActor("tenant-user"));
    const before = await manifestOf(tenantRoot);
    expect(before.effectiveAdminLocale).toBe("en-US");

    const saved = await platformRoot.request(
      "/api/platform/admin/admin-language-fallback",
      putJson({ fallbackLocale: "fr-CA" }),
    );
    expect(saved.status).toBe(200);
    expect(
      ((await saved.json()) as { data: { fallbackLocale: string | null } }).data.fallbackLocale,
    ).toBe("fr-CA");
    expect(languageMemory.getFallbackValue()).toBe("fr-CA");

    // The tenant caller's manifest follows the platform fallback, and so does the platform caller's.
    const tenant = await manifestOf(tenantRoot);
    expect(tenant.effectiveAdminLocale).toBe("fr-CA");
    expect(tenant.shell?.title).toBe("Administration");
    expect(tenant.adminLanguage?.fallbackLocale).toBe("fr-CA");

    requireAuthenticatedActorMock.mockResolvedValue(humanActor(OPERATOR));
    const platform = await manifestOf(platformRoot);
    expect(platform.effectiveAdminLocale).toBe("fr-CA");
    expect(platform.routes[0]?.title).toBe("Tableau de bord");

    // A user preference still wins over the fallback.
    await languageService.setUserPreference("tenant-user", "de-DE");
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("tenant-user"));
    const preferred = await manifestOf(tenantRoot);
    expect(preferred.effectiveAdminLocale).toBe("de-DE");
    expect(preferred.adminLanguage).toMatchObject({
      preference: "de-DE",
      fallbackLocale: "fr-CA",
      baseLocale: "en-US",
    });
    expect(preferred.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });

    // The platform fallback never reads or changes a tenant's site locale settings (no tenant row exists).
    expect([...(await languageMemory.store.listPacks())].map((item) => item.locale).sort()).toEqual(
      ["de-DE", "en-US", "fr-CA"],
    );

    // Clearing the fallback returns preference-less callers to base source.
    const cleared = await platformRoot.request(
      "/api/platform/admin/admin-language-fallback",
      putJson({ fallbackLocale: null }),
    );
    expect(cleared.status).toBe(200);
    requireAuthenticatedActorMock.mockResolvedValue(humanActor("another-user"));
    const afterClear = await manifestOf(tenantRoot);
    expect(afterClear.effectiveAdminLocale).toBe("en-US");
    expect(afterClear.routes[0]?.title).toBe("Dashboard");
  });

  it("rejects unknown fallback packs and unknown body fields", async () => {
    const { rootFor, languageMemory } = buildStack();
    const platformRoot = rootFor(PLATFORM_ORG);
    const unknown = await platformRoot.request(
      "/api/platform/admin/admin-language-fallback",
      putJson({ fallbackLocale: "ja-JP" }),
    );
    expect(unknown.status).toBe(400);
    expect(languageMemory.getFallbackValue()).toBeNull();

    const extra = await platformRoot.request(
      "/api/platform/admin/admin-language-fallback",
      putJson({ fallbackLocale: "fr-CA", extra: true }),
    );
    expect(extra.status).toBe(400);
    expect(languageMemory.getFallbackValue()).toBeNull();
  });

  it("answers 503 when routes are mounted without an admin-language service", async () => {
    const platformStore = createMemoryPlatformAdminStore();
    const service = createPlatformAdminService({
      store: platformStore.store,
      navigation: { listPublishedNavigationMenus: async () => [] },
    });
    const root = new Hono();
    root.use("*", async (c, next) => {
      c.set("orgId", PLATFORM_ORG);
      await next();
    });
    root.route("/api/platform/admin", createPlatformAdminRoutes(service));
    root.route(
      "/api/admin",
      createAdminManifestRoutes(service, { platformOrgId: () => PLATFORM_ORG }),
    );
    root.route("/api/me", createUserPreferencesRoutes());
    root.onError((error, c) => handleDomainError(error, c) ?? c.json({ error: "Internal" }, 500));

    requireAuthenticatedActorMock.mockResolvedValue(humanActor("u-a"));
    expect((await root.request("/api/me/preferences")).status).toBe(503);
    expect((await root.request("/api/platform/admin/admin-language-fallback")).status).toBe(503);
  });
});
