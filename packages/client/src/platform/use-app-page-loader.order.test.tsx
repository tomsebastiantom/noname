// @vitest-environment happy-dom
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invalidateSessionSnapshot } from "../auth/session-snapshot";
import type { AuthSessionStatus } from "../auth/team-users";
import type { AppPageLoader } from "./use-app-page-loader";
import { useAppPageLoader } from "./use-app-page-loader";

/**
 * H2: out-of-order responses in `useAppPageLoader`.
 *
 * A page load awaits a `/session` read and a page-spec request. When a newer navigation starts first, an older answer
 * that lands afterwards belongs to a page the person already left — it must not start a stale page load, and a stale
 * 401/403 must not reset the session or drop the newer navigation's caches. The parent had a load-sequence guard on the
 * *state* writes but none on the session continuation and none on those response effects, so the older navigation still
 * ran (second spec request / a sign-out) after the newer one had rendered.
 */
const hoisted = vi.hoisted(() => ({
  reads: [] as Array<{
    resolve: (session: AuthSessionStatus) => void;
    reject: (error: unknown) => void;
  }>,
  schemaRequests: [] as Array<{ url: string; resolve: (response: Response) => void }>,
  /** Bootstrap (tenant manifest) requests, recorded only when `deferBootstrap` is on. */
  bootstrapRequests: [] as Array<{ url: string; resolve: (response: Response) => void }>,
  deferBootstrap: false,
  redirect: vi.fn(),
  setPublishableKey: vi.fn(),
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
        hoisted.reads.push({ resolve, reject });
      }),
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
  loadCatalogs: hoisted.loadCatalogs,
  manifestFingerprint: (manifest: unknown) => JSON.stringify(manifest ?? null),
  platformRegistryFor: async () => ({}),
}));

vi.mock("../core/publishable-key", () => ({
  setPublishableKey: hoisted.setPublishableKey,
}));

vi.mock("./registry", () => ({
  platformSurfaceFor: () => "storefront",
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
        if (url.includes("/api/edge/schema/")) {
          hoisted.schemaRequests.push({ url, resolve });
          return;
        }
        if (hoisted.deferBootstrap) {
          hoisted.bootstrapRequests.push({ url, resolve });
          return;
        }
        // The tenant bootstrap is not what most of these tests exercise: a 404 means "no catalogue refresh", which is
        // the cheapest path to a page spec.
        resolve(new Response("{}", { status: 404 }));
      }),
  };
});

const SESSION: AuthSessionStatus = {
  userId: "user-1",
  requireMfaForAdmin: false,
  mfaEnrolled: true,
  roles: ["admin"],
  permissions: ["auth:manage"],
  email: "admin@example.com",
  displayName: "Ada Admin",
  avatarVisibility: "team",
  expiresAt: 1_800_000_000_000,
};

/** The same person after a demotion: a different role and permission set, i.e. a different shell authority. */
const EDITOR_SESSION: AuthSessionStatus = {
  ...SESSION,
  roles: ["editor"],
  permissions: ["content:draft_write"],
  email: "editor@example.com",
  displayName: "Ed Editor",
};

/** A standalone page spec; the ordering bug is independent of shell/panel composition. */
function pageBody(label: string) {
  return {
    siteId: "org-1",
    layout: {
      root: "root",
      elements: { root: { type: "Page", props: { label }, children: [] } },
    },
    templateName: "admin_page",
    renderAs: "standalone" as const,
    shell: null,
    shellRef: null,
    flags: {},
    requestContext: { pageKey: label, locale: null },
    experience: null,
    preview: null,
    previewMode: null,
    contentRef: null,
    dropped: [],
  };
}

let container: HTMLDivElement;
let root: Root;
let latest: AppPageLoader | null = null;

function Probe({ pathname }: Readonly<{ pathname: string }>) {
  const page = useAppPageLoader({
    storeSlug: "yogastore",
    pathname,
    platformRoute: false,
    template: "admin_page",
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

async function renderPath(pathname: string): Promise<void> {
  await act(async () => {
    root.render(<Probe pathname={pathname} />);
    await flush();
  });
}

async function resolveRead(index: number, session: AuthSessionStatus): Promise<void> {
  await act(async () => {
    hoisted.reads[index]?.resolve(session);
    await flush();
  });
}

async function respondSchema(
  index: number,
  status: number,
  body: ReturnType<typeof pageBody> | null,
): Promise<void> {
  await act(async () => {
    hoisted.schemaRequests[index]?.resolve(
      new Response(JSON.stringify({ data: body }), {
        status,
        headers: { "content-type": "application/json" },
      }),
    );
    await flush();
  });
}

async function respondBootstrap(index: number, publishableKey: string): Promise<void> {
  await act(async () => {
    hoisted.bootstrapRequests[index]?.resolve(
      new Response(
        JSON.stringify({
          data: {
            platform: { version: "1.0.0", hash: `hash-${publishableKey}` },
            extensions: [],
            publishableKey,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    await flush();
  });
}

function specLabel(): string | undefined {
  const spec = latest?.spec as
    { elements?: Record<string, { props?: Record<string, unknown> }> } | null | undefined;
  return spec?.elements?.root?.props?.label as string | undefined;
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  document.cookie = "__Host-nn_csrf=lane-h2-token-csrf; Path=/; Secure";
  invalidateSessionSnapshot();
  hoisted.reads = [];
  hoisted.schemaRequests = [];
  hoisted.bootstrapRequests = [];
  hoisted.deferBootstrap = false;
  hoisted.redirect.mockClear();
  hoisted.setPublishableKey.mockClear();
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

describe("useAppPageLoader out-of-order responses", () => {
  it("does not start a stale page load when the first navigation's session read lands after the second's", async () => {
    await renderPath("/admin/routes");
    expect(hoisted.reads).toHaveLength(1);

    // A write invalidates the snapshot mid-navigation (the account page's self-save does exactly this), so the second
    // navigation starts its own read while the first request is still open.
    invalidateSessionSnapshot();
    await renderPath("/admin/content");
    expect(hoisted.reads).toHaveLength(2);

    // The newer navigation's answer arrives first...
    await resolveRead(1, SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);
    expect(hoisted.schemaRequests[0]?.url).toContain(encodeURIComponent("/admin/content"));

    // ...then the older request lands. On the parent this continuation ran anyway and requested the abandoned page a
    // second time (and could redirect the new page through the MFA/edit gates).
    await resolveRead(0, SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);

    await respondSchema(0, 200, pageBody("content"));
    expect(specLabel()).toBe("content");
  });

  it("ignores a stale 401 from the abandoned navigation instead of signing the newer page out", async () => {
    await renderPath("/admin/routes");
    await resolveRead(0, SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);

    await renderPath("/admin/content");
    // The shared snapshot answers the second navigation without another request (the TTL/cached answer is this one).
    for (const read of hoisted.reads.slice(1)) read.resolve(SESSION);
    await act(async () => {
      await flush();
    });
    expect(hoisted.schemaRequests).toHaveLength(2);

    // The newer page renders...
    await respondSchema(1, 200, pageBody("content"));
    expect(specLabel()).toBe("content");

    // ...and the abandoned page's request then answers 401. It is not evidence about this page's session.
    await respondSchema(0, 401, null);

    expect(hoisted.redirect).not.toHaveBeenCalled();
    expect(specLabel()).toBe("content");
  });

  it("ignores a bootstrap document that resolves after the newer navigation's", async () => {
    // The manifest carries the publishable key and the catalogue fingerprint. A boot document for an abandoned page
    // must not overwrite either: the newer navigation already recorded its own, and a late write would make the next
    // soft-nav fingerprint comparison wrong.
    hoisted.deferBootstrap = true;

    await renderPath("/admin/routes");
    await resolveRead(0, SESSION);
    // The first navigation now owns one bootstrap request and one page request, both still open.
    expect(hoisted.bootstrapRequests).toHaveLength(1);
    expect(hoisted.schemaRequests).toHaveLength(1);

    await renderPath("/admin/content");
    // The shared snapshot answers the second navigation (the parent issues a second read instead).
    for (const read of hoisted.reads.slice(1)) read.resolve(SESSION);
    await act(async () => {
      await flush();
    });
    expect(hoisted.bootstrapRequests).toHaveLength(2);
    expect(hoisted.schemaRequests).toHaveLength(2);

    // The newer navigation answers fully: its manifest, then its page.
    await respondBootstrap(1, "key-b");
    await respondSchema(1, 200, pageBody("content"));
    expect(specLabel()).toBe("content");
    expect(hoisted.setPublishableKey).toHaveBeenCalledTimes(1);
    expect(hoisted.setPublishableKey).toHaveBeenLastCalledWith("key-b");
    expect(hoisted.loadCatalogs).toHaveBeenCalledTimes(1);

    // The abandoned navigation's boot document lands afterwards. It must not write the key or the fingerprint.
    await respondBootstrap(0, "key-a");
    expect(hoisted.setPublishableKey).toHaveBeenCalledTimes(1);
    expect(hoisted.setPublishableKey).not.toHaveBeenCalledWith("key-a");
    expect(specLabel()).toBe("content");
  });

  it("revalidates a cached shell with a fresh read and re-resolves when the authority changed", async () => {
    // A hard load caches the shell/authority for the admin session.
    await renderPath("/admin/routes");
    await resolveRead(0, SESSION);
    expect(hoisted.schemaRequests).toHaveLength(1);
    await respondSchema(0, 200, pageBody("pages"));
    expect(specLabel()).toBe("pages");

    // A soft navigation reuses the cached shell — but it must REVALIDATE the authority, not answer from the TTL cache.
    await renderPath("/admin/content");
    expect(hoisted.reads).toHaveLength(2);
    expect(hoisted.schemaRequests).toHaveLength(2);

    // The fresh answer is a demotion. The fingerprint changes, so the cached shell/panels are dropped and the page is
    // resolved again for the new authority (the re-resolve reuses the fresh answer: no third session request).
    await resolveRead(1, EDITOR_SESSION);
    expect(hoisted.schemaRequests).toHaveLength(3);
    expect(hoisted.schemaRequests[2]?.url).toContain(encodeURIComponent("/admin/content"));
    expect(hoisted.reads).toHaveLength(2);

    await respondSchema(2, 200, pageBody("content"));
    expect(specLabel()).toBe("content");
  });
});
