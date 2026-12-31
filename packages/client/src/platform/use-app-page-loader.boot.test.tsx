// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../auth/session-snapshot";
import type { AuthSessionStatus } from "../auth/team-users";
import { notifyAdminLabelsChanged } from "./admin-label-refresh";
import { resetAdminManifest } from "./admin-manifest";
import type { AppPageLoader } from "./use-app-page-loader";
import { useAppPageLoader } from "./use-app-page-loader";

/**
 * Platform-operator boot (RFC-PLATFORM-ADMIN-PANELS-AND-ROUTES §2.3 / §7 phase 1).
 *
 * Live trace after the human operator's login POST 200: the document at `/admin/platform` shows `Loading…`, the only
 * `/api/` request is `GET /api/tenants/resolve/noname-platform` (200), and neither
 * `/api/auth/noname-platform/session` nor `/api/edge/schema/noname-platform?template=admin_platform` is ever issued.
 *
 * The page loader awaited `initBrowserObservability()` before its login check, shared session read and schema fetch.
 * That promise resolves the host org over the network and then waits for the browser SDK's replay recorder, whose
 * construction dynamically imports rrweb. Telemetry is best-effort: a pending (or slow) telemetry init must not hold
 * the authenticated page behind `Loading…`. These tests keep observability's promise pending forever and assert the
 * session and schema reads still happen; on the parent they do not.
 */
const hoisted = vi.hoisted(() => ({
  observabilityStarts: 0,
  sessionReads: [] as Array<{
    resolve: (session: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  schemaRequests: [] as Array<{ url: string; resolve: (response: Response) => void }>,
  manifestPayload: null as unknown,
  manifestReads: 0,
  redirect: vi.fn(),
  loadCatalogs: vi.fn(async () => ({ registry: {}, actionHandlerFactories: [] })),
}));

vi.mock("../auth/session", () => ({
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
  LOGIN_EVENT: "noname:login",
  apiHeaders: () => ({ Authorization: "Bearer test-token" }),
  clearSession: () => undefined,
  hasSessionHint: () => true,
  redirectToLoginAfterUnauthorized: hoisted.redirect,
}));

vi.mock("../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: () =>
      new Promise<AuthSessionStatus>((resolve, reject) => {
        hoisted.sessionReads.push({ resolve, reject });
      }),
  };
});

vi.mock("./browser-observability", () => ({
  getBrowserSessionId: () => null,
  // Never settles: the live symptom is the loader waiting on exactly this promise.
  initBrowserObservability: () => {
    hoisted.observabilityStarts += 1;
    return new Promise<void>(() => undefined);
  },
  syncObservabilityUserFromSession: () => undefined,
  syncBrowserObservabilityContext: async () => undefined,
  subscribeFlagLayoutRefresh: () => () => undefined,
}));

vi.mock("../catalog-loader", () => ({
  loadCatalogs: hoisted.loadCatalogs,
  manifestFingerprint: (manifest: unknown) => JSON.stringify(manifest ?? null),
  platformRegistryFor: async () => ({}),
}));

vi.mock("../core/publishable-key", () => ({ setPublishableKey: () => undefined }));

vi.mock("./registry", () => ({
  platformSurfaceFor: () => "admin",
  storefrontRegistry: {},
}));

vi.mock("./admin-layout", () => ({
  adminShellPropsFromSpec: () => ({ title: "Admin" }),
  assertAdminPanelSpec: (spec: unknown) => spec,
}));

vi.mock("@noname/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/http")>();
  return {
    ...actual,
    fetchWithTimeout: (url: string) =>
      new Promise<Response>((resolve) => {
        if (url.includes("/api/admin/manifest")) {
          hoisted.manifestReads += 1;
          resolve(
            new Response(JSON.stringify({ data: hoisted.manifestPayload }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
          );
          return;
        }
        if (url.includes("/api/edge/schema/")) {
          hoisted.schemaRequests.push({ url, resolve });
          return;
        }
        // No catalogue refresh: a 404 bootstrap is the cheapest path to the page spec.
        resolve(new Response("{}", { status: 404 }));
      }),
  };
});

/** The live `/session` answer of the human platform operator after `init:platform-accounts`: no staff authority. */
const PLATFORM_OPERATOR_SESSION: AuthSessionStatus = {
  userId: "operator-1",
  requireMfaForAdmin: false,
  mfaEnrolled: false,
  roles: [],
  permissions: [],
  teamRole: null,
  email: "operator@noname.localhost",
  displayName: "Platform Operator",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

/** A panel response shaped like the edge's: `admin_platform` returns the tenants/schedules panel + admin shell. */
function panelBody(label: string, templateName: string) {
  return {
    siteId: "platform-org",
    layout: {
      root: "panel",
      elements: { panel: { type: "TextBase", props: { content: label } } },
    },
    templateName,
    renderAs: "panel" as const,
    shell: {
      root: "shell",
      elements: { shell: { type: "AdminShell", props: { title: "Admin" } } },
    },
    shellRef: "admin_shell",
    flags: {},
    requestContext: { pageKey: label, locale: null },
    experience: null,
    preview: null,
    previewMode: null,
    contentRef: null,
    dropped: [],
  };
}

const PLATFORM_PANEL_ID = "11111111-1111-4111-8111-111111111111";
const PLATFORM_ROUTE_ID = "22222222-2222-4222-8222-222222222222";

/** The platform-org projected menus: the sidebar group and an empty profile menu (no tenant link). */
function platformNavigation(routeId: string = PLATFORM_ROUTE_ID) {
  return {
    menus: [
      {
        id: "admin.sidebar",
        nodes: [
          {
            id: "platform",
            kind: "group" as const,
            label: null,
            children: [
              {
                id: "tenants",
                kind: "link" as const,
                target: { kind: "adminRoute" as const, routeId },
              },
            ],
          },
        ],
      },
      { id: "admin.profile", nodes: [] },
    ],
  };
}

function platformManifest(
  overrides: {
    shellTitle?: string;
    routeTitle?: string;
    content?: string;
    effectiveAdminLocale?: string;
    shell?: Record<string, string>;
  } = {},
) {
  const shellTitle = overrides.shellTitle ?? "Admin";
  const routeTitle = overrides.routeTitle ?? "Tenants";
  const content = overrides.content ?? "Tenants";
  return {
    generatedAt: "2026-12-17T00:00:00.000Z",
    orgType: "platform",
    effectiveAdminLocale: overrides.effectiveAdminLocale ?? "en-US",
    shell: overrides.shell ?? { title: shellTitle },
    routes: [
      {
        id: PLATFORM_ROUTE_ID,
        revision: 2,
        path: "/admin/platform",
        panelRef: PLATFORM_PANEL_ID,
        title: routeTitle,
        surface: "platform",
        requiredPermissions: [],
        system: true,
      },
    ],
    panels: [
      {
        id: PLATFORM_PANEL_ID,
        revision: 2,
        title: routeTitle,
        description: null,
        renderMode: "spec",
        spec: {
          root: "panel",
          elements: { panel: { type: "TextBase", props: { content } } },
        },
        contentRefs: [],
      },
    ],
    navigation: platformNavigation(),
  };
}

let container: HTMLDivElement;
let root: Root;
let latest: AppPageLoader | null = null;

function Probe({
  pathname,
  template,
  adminManifest,
}: Readonly<{ pathname: string; template: string; adminManifest?: boolean }>) {
  const page = useAppPageLoader({
    storeSlug: "noname-platform",
    pathname,
    platformRoute: true,
    ...(adminManifest ? { adminManifest: true } : {}),
    template,
    adminRoute: true,
    editMode: false,
  });
  latest = page;
  const { loadPage } = page;
  useEffect(() => {
    void loadPage();
  }, [loadPage]);
  return null;
}

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await Promise.resolve();
}

async function renderProbe(
  pathname: string,
  template: string,
  adminManifest = false,
): Promise<void> {
  await act(async () => {
    root.render(<Probe pathname={pathname} template={template} adminManifest={adminManifest} />);
    await flush();
  });
}

async function resolveSession(index: number, session: AuthSessionStatus): Promise<void> {
  await act(async () => {
    hoisted.sessionReads[index]?.resolve(session);
    await flush();
  });
}

async function respondSchema(index: number, body: unknown): Promise<void> {
  await act(async () => {
    hoisted.schemaRequests[index]?.resolve(
      new Response(JSON.stringify({ data: body }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
    await flush();
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-platform-boot-token-csrf; Path=/; Secure";
  invalidateSessionSnapshot();
  hoisted.observabilityStarts = 0;
  hoisted.sessionReads = [];
  hoisted.schemaRequests = [];
  hoisted.manifestPayload = null;
  hoisted.manifestReads = 0;
  hoisted.redirect.mockClear();
  hoisted.loadCatalogs.mockClear();
  latest = null;
  resetAdminManifest();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  invalidateSessionSnapshot();
  resetAdminManifest();
});

describe("useAppPageLoader platform-operator boot", () => {
  it("reads the session and the platform panel while browser observability is still initializing", async () => {
    await renderProbe("/admin/platform", "admin_platform");

    // Telemetry is started, never awaited. On the parent the loader is parked on this promise: no session read, no
    // schema request, and the page stays on `Loading…`.
    expect(hoisted.observabilityStarts).toBeGreaterThan(0);
    expect(hoisted.sessionReads).toHaveLength(1);

    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);
    expect(hoisted.schemaRequests[0]?.url).toContain("template=admin_platform");

    await respondSchema(0, panelBody("Tenants", "admin_platform"));

    expect(latest?.composeMode).toBe("panel");
    expect(latest?.adminPanelSpec).not.toBeNull();
    expect(latest?.loading).toBe(false);
    expect(latest?.error).toBeNull();
  });

  it("composes the platform panel when the edge answers /admin with the platform template", async () => {
    await renderProbe("/admin", "admin_home");

    expect(hoisted.sessionReads).toHaveLength(1);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);
    expect(hoisted.schemaRequests[0]?.url).toContain("template=admin_home");

    // The edge resolves the platform surface's home to the existing platform panel and says so in `templateName`.
    // The client composes whatever template the server names; it never substitutes a tenant panel client-side.
    await respondSchema(0, panelBody("Tenants", "admin_platform"));

    expect(latest?.layoutTemplateName).toBe("admin_platform");
    expect(latest?.composeMode).toBe("panel");
    expect(latest?.adminPanelSpec).not.toBeNull();
    expect(latest?.loading).toBe(false);
    expect(latest?.error).toBeNull();
  });

  it("surfaces an invalid layout spec instead of rendering a blank page", async () => {
    await renderProbe("/admin/platform", "admin_platform");

    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await respondSchema(0, {
      ...panelBody("Tenants", "admin_platform"),
      layout: {
        type: "container",
        props: { style: { padding: 20 } },
        children: [{ type: "heading", children: ["Hello"] }],
      },
    });

    expect(latest?.spec).toBeNull();
    expect(latest?.loading).toBe(false);
    expect(latest?.error).toMatch(/Layout spec is invalid/i);
    expect(latest?.error).toMatch(/root/i);
  });

  it("renders the operator panel from the server manifest without an edge schema request or telemetry wait", async () => {
    hoisted.manifestPayload = platformManifest();
    await renderProbe("/admin/platform", "storefront", true);

    // The cross-cutting boot invariants still hold on the manifest path: telemetry is started but
    // never awaited, and the session read is the first network-visible boot step.
    expect(hoisted.observabilityStarts).toBeGreaterThan(0);
    expect(hoisted.sessionReads).toHaveLength(1);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });

    expect(hoisted.schemaRequests).toHaveLength(0);
    expect(latest?.composeMode).toBe("panel");
    expect(latest?.adminPanelSpec).not.toBeNull();
    expect(latest?.loading).toBe(false);
    expect(latest?.error).toBeNull();

    // A URL removed from the manifest must not leave the previously cached panel mounted under
    // the error banner: the explicit unavailable state is the only content.
    await renderProbe("/admin/unknown-after-move", "storefront", true);
    await act(async () => {
      await flush();
    });
    expect(latest?.error).toMatch(/not available/i);
    expect(latest?.adminBaseShellProps).toBeNull();
    expect(latest?.adminPanelSpec).toBeNull();
    expect(latest?.spec).toBeNull();
  });

  it("injects the resolved manifest navigation view instead of route-derived sections and accountLink", async () => {
    hoisted.manifestPayload = platformManifest();
    await renderProbe("/admin/platform", "storefront", true);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });

    expect(latest?.error).toBeNull();
    expect(latest?.adminBaseShellProps?.activeNav).toBe(PLATFORM_ROUTE_ID);
    expect(latest?.adminBaseShellProps?.platformConsole).toBe(true);
    expect(latest?.adminBaseShellProps?.navigation).toEqual({
      sidebar: [
        {
          kind: "group",
          id: "platform",
          label: null,
          children: [
            {
              kind: "link",
              id: "tenants",
              label: "Tenants",
              href: "/admin/platform",
              icon: null,
              routeId: PLATFORM_ROUTE_ID,
            },
          ],
        },
      ],
      profile: [],
    });
    expect(latest?.adminBaseShellProps).not.toHaveProperty("sections");
    expect(latest?.adminBaseShellProps).not.toHaveProperty("accountLink");
  });

  it("resolves the review deep link from projected routes without adding a navigation node", async () => {
    const payload = platformManifest();
    payload.routes.push({
      id: "33333333-3333-4333-8333-333333333333",
      revision: 1,
      path: "/admin/settings/agents/review",
      panelRef: PLATFORM_PANEL_ID,
      title: "Agents",
      surface: "platform",
      requiredPermissions: [],
      system: false,
    });
    hoisted.manifestPayload = payload;
    await renderProbe("/admin/platform", "storefront", true);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });

    expect(latest?.error).toBeNull();
    expect(latest?.adminBaseShellProps?.reviewHref).toBe("/admin/settings/agents/review");
    expect(JSON.stringify(latest?.adminBaseShellProps?.navigation)).not.toContain(
      "/admin/settings/agents/review",
    );
  });

  it("rejects a manifest without navigation menus instead of rendering an empty sidebar", async () => {
    const payload = platformManifest();
    delete (payload as { navigation?: unknown }).navigation;
    hoisted.manifestPayload = payload;
    await renderProbe("/admin/platform", "storefront", true);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });

    expect(latest?.error).toMatch(/navigation/i);
    expect(latest?.adminBaseShellProps).toBeNull();
    expect(latest?.adminPanelSpec).toBeNull();
    expect(latest?.spec).toBeNull();
  });

  it("re-fetches the manifest and overlays resolved shell labels when an admin language change is announced", async () => {
    hoisted.manifestPayload = platformManifest();
    await renderProbe("/admin/platform", "storefront", true);
    await resolveSession(0, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });
    expect(hoisted.manifestReads).toBe(1);
    // The manifest's resolved shell labels are overlaid onto the base shell layout props.
    expect(latest?.adminBaseShellProps?.title).toBe("Admin");
    expect(JSON.stringify(latest?.adminPanelSpec)).toContain("Tenants");

    // A preference/fallback save emits the refresh event: the loader forgets the session snapshot,
    // drops the shell/panel/manifest caches and reloads the current page with the new labels.
    hoisted.manifestPayload = platformManifest({
      shellTitle: "Administration",
      routeTitle: "Locataires",
      content: "Locataires",
      effectiveAdminLocale: "fr-CA",
    });
    await act(async () => {
      notifyAdminLabelsChanged();
      await flush();
    });
    expect(hoisted.sessionReads).toHaveLength(2);
    await resolveSession(1, PLATFORM_OPERATOR_SESSION);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
      await flush();
    });

    expect(hoisted.manifestReads).toBe(2);
    expect(hoisted.schemaRequests).toHaveLength(0);
    expect(latest?.adminBaseShellProps?.title).toBe("Administration");
    expect(JSON.stringify(latest?.adminPanelSpec)).toContain("Locataires");
    expect(latest?.error).toBeNull();
  });
});
