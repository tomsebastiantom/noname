// @vitest-environment happy-dom

import type { BrowserSDK } from "@noname/browser-sdk";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../auth/session-snapshot";
import type { AuthSessionStatus } from "../auth/team-users";
import type { AppPageLoader } from "./use-app-page-loader";
import { useAppPageLoader } from "./use-app-page-loader";

/**
 * The page loader no longer awaits browser telemetry (a host lookup plus the replay recorder's rrweb import), so the
 * first schema request and the page context can arrive before the SDK exists. Two things must not be lost:
 *
 *  1. the schema request still carries `x-session-id`. The SDK's session id is created cheaply by the same
 *     `getOrCreateSession()` record `init()` adopts — it must not require `init()` to have finished;
 *  2. the server's experience context and edge flags for that page are still attributed. They are queued while the
 *     SDK is null and applied when it becomes ready.
 *
 * Only `init()` is deferred here; the session-id read, the observability module and the page loader are the real
 * ones. On the previous revision `getBrowserSessionId()` was `sdk?.replay.getSessionId() ?? null` (null until init)
 * and `syncBrowserObservabilityContext()` returned early while sdk was null (context lost).
 */
const hoisted = vi.hoisted(() => ({
  sdkInits: [] as Array<(sdk: unknown) => void>,
  sessionReads: [] as Array<{
    resolve: (session: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  schemaRequests: [] as Array<{
    url: string;
    headers: Headers;
    resolve: (response: Response) => void;
  }>,
  redirect: vi.fn(),
  loadCatalogs: vi.fn(async () => ({ registry: {}, actionHandlerFactories: [] })),
}));

vi.mock("@noname/browser-sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@noname/browser-sdk")>();
  return {
    ...actual,
    // Deferred: the real SDK init resolves the host and waits for rrweb before it returns. Keep the real
    // getBrowserSessionId — the point of the test is that the id does not depend on init.
    init: () =>
      new Promise<BrowserSDK>((resolve) => {
        hoisted.sdkInits.push(resolve as (sdk: unknown) => void);
      }),
  };
});

vi.mock("../auth/org", () => ({
  resolveOrgIdFromHostname: async () => "platform-org",
}));

vi.mock("../auth/session", () => ({
  recordSessionIdentity: () => undefined,
  notifyLogin: () => undefined,
  LOGIN_EVENT: "noname:login",
  apiHeaders: () => ({ Authorization: "Bearer test-token" }),
  clearSession: () => undefined,
  hasSessionHint: () => true,
  redirectToLoginAfterUnauthorized: hoisted.redirect,
  sessionUserEmail: () => "operator@noname.localhost",
  sessionUserId: () => "operator-1",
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

vi.mock("../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/api")>();
  return {
    ...actual,
    // browser-observability's layout-flag-key read is best-effort background work; keep it out of this
    // test's request trace without touching the loader's real API error classes.
    apiFetchDataParsed: async () => ({ items: [], nextCursor: null }),
  };
});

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
    fetchWithTimeout: (url: string, init: RequestInit = {}) =>
      new Promise<Response>((resolve) => {
        if (url.includes("/api/edge/schema/")) {
          hoisted.schemaRequests.push({
            url,
            headers: new Headers(init.headers),
            resolve,
          });
          return;
        }
        resolve(new Response("{}", { status: 404 }));
      }),
  };
});

import { getBrowserSessionId as sdkBrowserSessionId } from "@noname/browser-sdk";
import { getBrowserSessionId } from "./browser-observability";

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

/** A panel response shaped like the edge's, with the attribution the loader hands to observability. */
function attributedPanel(label: string) {
  return {
    siteId: "platform-org",
    layout: {
      root: "panel",
      elements: { panel: { type: "TextBase", props: { content: label } } },
    },
    templateName: "admin_platform",
    renderAs: "panel" as const,
    shell: {
      root: "shell",
      elements: { shell: { type: "AdminShell", props: { title: "Admin" } } },
    },
    shellRef: "admin_shell",
    flags: { "hero-variant": "b" },
    requestContext: { pageKey: "/admin/platform", locale: "en-US" },
    experience: {
      audienceKey: "early-access",
      audienceDefinitionVersion: 3,
      bindingId: "binding-1",
      bindingVersion: 2,
      decisionId: "decision-1",
      pageKey: "/admin/platform",
      locale: "en-US",
      schemaId: "schema-1",
      variantId: "variant-b",
    },
    preview: null,
    previewMode: null,
    contentRef: null,
    dropped: [],
  };
}

function fakeSdk(): BrowserSDK {
  return {
    enabled: true,
    analytics: {
      track: vi.fn(),
      pageView: vi.fn(),
      identify: vi.fn(),
      setContext: vi.fn(),
      flush: vi.fn(async () => undefined),
    },
    errors: { capture: vi.fn(), breadcrumb: vi.fn(), setUser: vi.fn() },
    trace: {
      startSpan: vi.fn(),
      getTraceHeaders: vi.fn(() => ({})),
      flush: vi.fn(async () => undefined),
    },
    performance: { report: vi.fn(), reportNavigation: vi.fn() },
    flags: {
      get: vi.fn(),
      getAll: vi.fn(() => ({})),
      seed: vi.fn(),
      onUpdate: vi.fn(() => () => undefined),
      onAnyUpdate: vi.fn(() => () => undefined),
      evaluate: vi.fn(async () => undefined),
      isReady: vi.fn(() => true),
      getStatus: vi.fn(() => "ready" as const),
      getLastError: vi.fn(() => null),
    },
    replay: {
      start: vi.fn(),
      stop: vi.fn(),
      mask: vi.fn(),
      unmask: vi.fn(),
      getSessionId: vi.fn(() => "unused-while-sdk-ready"),
    },
    setUser: vi.fn(),
    clearUser: vi.fn(),
    destroy: vi.fn(),
  } as unknown as BrowserSDK;
}

let container: HTMLDivElement;
let root: Root;
let latest: AppPageLoader | null = null;

function Probe() {
  const page = useAppPageLoader({
    storeSlug: "noname-platform",
    pathname: "/admin/platform",
    platformRoute: true,
    template: "admin_platform",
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
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  // happy-dom is an automation browser by default (navigator.webdriver === true), which the SDK's privacy gate
  // treats as a bot. Model a normal browser so the real session-id read does not short-circuit.
  Object.defineProperty(window.navigator, "webdriver", { configurable: true, value: false });
  sessionStorage.clear();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  document.cookie = "__Host-nn_csrf=lane-platform-boot-token-csrf; Path=/; Secure";
  invalidateSessionSnapshot();
  hoisted.sdkInits = [];
  hoisted.sessionReads = [];
  hoisted.schemaRequests = [];
  hoisted.redirect.mockClear();
  hoisted.loadCatalogs.mockClear();
  latest = null;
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
});

describe("delayed telemetry init", () => {
  it("sends the SDK session id with the first schema request and replays the pending attribution once ready", async () => {
    await act(async () => {
      root.render(<Probe />);
      await flush();
    });

    // Telemetry is still starting: the SDK init promise has not settled.
    expect(hoisted.sdkInits).toHaveLength(1);
    expect(hoisted.sessionReads).toHaveLength(1);

    // The session id is the SDK's own session record, available without `init()`.
    const sessionId = sdkBrowserSessionId();
    expect(sessionId).toBeTruthy();
    expect(getBrowserSessionId()).toBe(sessionId);

    await act(async () => {
      hoisted.sessionReads[0]?.resolve(PLATFORM_OPERATOR_SESSION);
      await flush();
    });

    expect(hoisted.schemaRequests).toHaveLength(1);
    expect(hoisted.schemaRequests[0]?.url).toContain("template=admin_platform");
    // The parent revision sent no header here: getBrowserSessionId() was null until the SDK existed.
    expect(hoisted.schemaRequests[0]?.headers.get("x-session-id")).toBe(sessionId);

    await act(async () => {
      hoisted.schemaRequests[0]?.resolve(
        new Response(JSON.stringify({ data: attributedPanel("Tenants") }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
      await flush();
    });

    expect(latest?.composeMode).toBe("panel");
    expect(latest?.adminPanelSpec).not.toBeNull();

    // The schema arrived while sdk was null, so the attribution is queued — not dropped.
    const sdk = fakeSdk();
    const analytics = sdk.analytics as unknown as {
      setContext: ReturnType<typeof vi.fn>;
      pageView: ReturnType<typeof vi.fn>;
    };
    const flags = sdk.flags as unknown as {
      seed: ReturnType<typeof vi.fn>;
      evaluate: ReturnType<typeof vi.fn>;
    };
    expect(analytics.setContext).not.toHaveBeenCalled();

    await act(async () => {
      hoisted.sdkInits[0]?.(sdk);
      await flush();
    });

    expect(sdk.setUser).toHaveBeenCalledWith({
      id: "operator-1",
      email: "operator@noname.localhost",
    });
    expect(analytics.setContext).toHaveBeenCalledTimes(1);
    expect(analytics.setContext.mock.calls[0]?.[0]).toMatchObject({
      schemaId: "schema-1",
      variantId: "variant-b",
      audienceKey: "early-access",
      bindingId: "binding-1",
      decisionId: "decision-1",
      pageKey: "/admin/platform",
      locale: "en-US",
    });
    expect(flags.seed).toHaveBeenCalledWith({ "hero-variant": "b" });
    expect(flags.evaluate).toHaveBeenCalledTimes(1);
    expect(analytics.pageView).toHaveBeenCalledTimes(1);
  });
});
