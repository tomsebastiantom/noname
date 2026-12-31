// @vitest-environment happy-dom
import { adminShellSpec, noAccessSpec } from "@noname/layout-defaults/specs";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdminShell } from "../admin/components/shell/AdminShell";
import { NoAccessPanel } from "../admin/components/shared/NoAccessPanel";
import type { AppPageLoader } from "./use-app-page-loader";
import { useAppPageLoader } from "./use-app-page-loader";

/**
 * Regression (review finding P1): a non-manifest edge panel response can use the `admin_shell`
 * shell with `NoAccessPanel` (the permission-projection fallback). The page loader never has a
 * manifest there, so it must pass an explicit empty navigation view to the strict AdminShell;
 * otherwise the fallback throws "render failed" instead of showing the honest no-access state.
 */
const hoisted = vi.hoisted(() => ({
  redirect: vi.fn(),
  session: {
    userId: "user-1",
    requireMfaForAdmin: false,
    mfaEnrolled: true,
    roles: [],
    permissions: [],
    teamRole: "admin",
    email: "admin@example.com",
    displayName: "Ada Lovelace",
    avatarVisibility: "team",
  },
}));

vi.mock("../auth/session", () => ({
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
  LOGIN_EVENT: "noname:login",
  apiHeaders: () => ({ Authorization: "Bearer test-token" }),
  clearSession: () => undefined,
  hasSessionHint: () => false,
  redirectToLoginAfterUnauthorized: hoisted.redirect,
  sessionDisplayName: () => null,
  sessionUserEmail: () => null,
}));

vi.mock("../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/team-users")>();
  return { ...actual };
});

vi.mock("../auth/admin-access", () => ({
  useAdminSession: () => ({ loading: false, session: hoisted.session, retry: vi.fn() }),
}));

vi.mock("../core/hooks/useAdminShellNotifications", () => ({
  useAdminShellNotifications: () => ({
    unread: 0,
    items: [],
    loading: false,
    loadError: false,
    writeError: false,
    refresh: vi.fn(),
    retryWrite: vi.fn(),
    markRead: vi.fn(),
    markAllRead: vi.fn(),
  }),
}));

vi.mock("../core/hooks/useAdminWorkQueueCounts", () => ({
  useAdminWorkQueueCounts: () => ({ badges: {}, reviewCount: 0 }),
}));

vi.mock("@json-render/react", () => ({
  useActions: () => ({ execute: vi.fn(async () => undefined) }),
  useStateValue: () => undefined,
}));

vi.mock("../catalog-loader", () => ({
  loadCatalogs: vi.fn(async () => ({ registry: {}, actionHandlerFactories: [] })),
  manifestFingerprint: (manifest: unknown) => JSON.stringify(manifest ?? null),
  platformRegistryFor: async () => ({}),
}));

vi.mock("../core/publishable-key", () => ({ setPublishableKey: () => undefined }));

vi.mock("./registry", () => ({
  platformSurfaceFor: () => "admin",
  storefrontRegistry: {},
}));

vi.mock("./browser-observability", () => ({
  getBrowserSessionId: () => null,
  initBrowserObservability: async () => undefined,
  syncObservabilityUserFromSession: () => undefined,
  syncBrowserObservabilityContext: async () => undefined,
  subscribeFlagLayoutRefresh: () => () => undefined,
}));

vi.mock("@noname/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/http")>();
  return {
    ...actual,
    fetchWithTimeout: async (url: string) => {
      if (url.includes("/api/edge/schema/")) {
        return new Response(
          JSON.stringify({
            data: {
              siteId: "tenant-org",
              layout: noAccessSpec,
              templateName: "no_access",
              renderAs: "panel",
              shell: adminShellSpec,
              shellRef: "admin_shell",
              flags: {},
              requestContext: { pageKey: "no_access", locale: null },
              experience: null,
              preview: null,
              previewMode: null,
              contentRef: null,
              dropped: [],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response("{}", { status: 404 });
    },
  };
});

let container: HTMLDivElement;
let root: Root;
let shellContainer: HTMLDivElement;
let shellRoot: Root;
let latest: AppPageLoader | null = null;

function Probe() {
  const page = useAppPageLoader({
    storeSlug: "tenant",
    pathname: "/account/no-access",
    platformRoute: false,
    template: "no_access",
    adminRoute: false,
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
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  shellContainer = document.createElement("div");
  document.body.append(shellContainer);
  shellRoot = createRoot(shellContainer);
  latest = null;
});

afterEach(() => {
  act(() => root.unmount());
  act(() => shellRoot.unmount());
  container.remove();
  shellContainer.remove();
});

describe("non-manifest admin_shell panel fallback", () => {
  it("renders AdminShell with NoAccessPanel from the loader's explicit empty navigation", async () => {
    await act(async () => {
      root.render(<Probe />);
      await flush();
    });

    expect(latest?.error).toBeNull();
    expect(latest?.layoutRenderAs).toBe("panel");
    expect(latest?.adminBaseShellProps?.navigation).toEqual({ sidebar: [], profile: [] });
    const shellProps = latest?.adminBaseShellProps as Record<string, unknown>;
    const noAccessLayout = noAccessSpec as {
      elements: Record<string, { props: Record<string, unknown> }>;
    };
    const noAccessProps = noAccessLayout.elements.noAccess?.props ?? {};

    await act(async () => {
      shellRoot.render(
        <AdminShell props={shellProps as never} emit={() => {}}>
          <NoAccessPanel props={noAccessProps as never} emit={() => {}} />
        </AdminShell>,
      );
    });

    expect(shellContainer.querySelector("aside")).not.toBeNull();
    expect(shellContainer.querySelector("aside a")).toBeNull();
    expect(shellContainer.querySelector("header")).not.toBeNull();
    expect(shellContainer.textContent).toContain("Ask an administrator for access");
  });
});
