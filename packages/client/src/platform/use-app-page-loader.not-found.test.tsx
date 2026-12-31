// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppPageLoader } from "./use-app-page-loader";
import { useAppPageLoader } from "./use-app-page-loader";

const hoisted = vi.hoisted(() => ({
  schemaStatus: 404,
  schemaBody: null as unknown,
  redirect: vi.fn(),
}));

vi.mock("../auth/session", () => ({
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
  LOGIN_EVENT: "noname:login",
  apiHeaders: () => ({}),
  clearSession: () => undefined,
  hasSessionHint: () => false,
  redirectToLoginAfterUnauthorized: hoisted.redirect,
}));

vi.mock("../auth/team-users", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../auth/team-users")>();
  return {
    ...actual,
    fetchAuthSessionStatus: async () => null,
  };
});

vi.mock("./browser-observability", () => ({
  getBrowserSessionId: () => null,
  initBrowserObservability: async () => undefined,
  syncObservabilityUserFromSession: () => undefined,
  syncBrowserObservabilityContext: async () => undefined,
  subscribeFlagLayoutRefresh: () => () => undefined,
}));

vi.mock("../catalog-loader", () => ({
  loadCatalogs: vi.fn(async () => ({ registry: {}, actionHandlerFactories: [] })),
  manifestFingerprint: (manifest: unknown) => JSON.stringify(manifest ?? null),
  platformRegistryFor: async () => ({}),
}));

vi.mock("../core/publishable-key", () => ({ setPublishableKey: () => undefined }));

vi.mock("./registry", () => ({
  platformSurfaceFor: () => "storefront",
  storefrontRegistry: {},
}));

vi.mock("@noname/http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/http")>();
  return {
    ...actual,
    fetchWithTimeout: async (url: string) =>
      new Response(
        JSON.stringify(
          url.includes("/api/edge/schema/") ? { data: hoisted.schemaBody } : { error: "not found" },
        ),
        {
          status: url.includes("/api/edge/schema/") ? hoisted.schemaStatus : 404,
          headers: { "content-type": "application/json" },
        },
      ),
  };
});

let container: HTMLDivElement;
let root: Root;
let latest: AppPageLoader | null = null;

function Probe() {
  const page = useAppPageLoader({
    storeSlug: "yogastore",
    pathname: "/missing",
    platformRoute: false,
    template: "home",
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
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  hoisted.schemaStatus = 404;
  hoisted.schemaBody = null;
  hoisted.redirect.mockClear();
  latest = null;
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("useAppPageLoader missing pages", () => {
  it("turns the edge's 404 into a not-found state instead of a generic error", async () => {
    await act(async () => {
      root.render(<Probe />);
      await flush();
    });

    expect(latest?.notFound).toBe(true);
    expect(latest?.error).toBeNull();
    expect(hoisted.redirect).not.toHaveBeenCalled();
  });
});
