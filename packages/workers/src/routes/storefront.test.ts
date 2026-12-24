import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSite } from "../resolve-slug";
import { createStorefrontRoutes } from "./storefront";

vi.mock("../hmac", () => ({ hmacHeaders: vi.fn(async () => ({ "x-org-id": "org-1" })) }));
vi.mock("../resolve-slug", () => ({
  resolveSite: vi.fn(async () => ({ kind: "found", orgId: "org-1", servable: true })),
}));

const BOT_UA = "Googlebot/2.1 (+http://www.google.com/bot.html)";

/** A payload that satisfies `edgeSchemaResponseSchema` — the shape the origin actually answers. */
const VALID = {
  siteId: "org-1",
  layout: { root: "main", elements: {} },
  templateName: "home",
  renderAs: "standalone",
  shell: null,
  shellRef: null,
  flags: {},
  requestContext: { pageKey: "home", locale: "en-US" },
  experience: null,
  preview: null,
  previewMode: null,
  contentRef: null,
  dropped: [],
};

/**
 * Fake KV: the real cache module is exercised, so a stale entry goes through the same JSON round-trip a deployed
 * isolate would see. `vi.mock("../cache")` would have replaced the very code under test.
 */
function kvWith(entry: unknown) {
  const store = new Map<string, string>(
    entry === undefined ? [] : [["seeded", JSON.stringify(entry)]],
  );
  return {
    get: vi.fn(async (key: string) => (key === "seeded" ? JSON.parse(store.get("seeded")!) : null)),
    put: vi.fn(async () => undefined),
    delete: vi.fn(async () => undefined),
  };
}

function storefrontWith(
  data: unknown,
  kv: ReturnType<typeof kvWith> = kvWith(undefined),
  // Each test uses its own path: the real cache keeps an in-memory layer keyed by (site, path), so reusing one path
  // would let an earlier test's entry answer a later one.
  pathname = "/products",
  schemaStatus = 200,
) {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    // The redirect map read is a separate origin call on every storefront request (L44); this suite is about the
    // schema read, so it answers "no redirects" rather than handing the schema payload to the map parser.
    if (String(input).includes("/api/edge/redirects/"))
      return Response.json({ data: { rules: [] } });
    return Response.json({ data }, { status: schemaStatus });
  });
  vi.stubGlobal("fetch", fetchMock);
  const app = createStorefrontRoutes();
  const request = app.request(
    `http://yogastore.localhost${pathname}`,
    { headers: { "User-Agent": BOT_UA, "x-forwarded-host": "yogastore.localhost" } },
    { API_ORIGIN: "http://origin.test", WORKER_SERVER_SECRET: "s", KV: kv } as never,
  );
  return { request, fetchMock };
}

describe("bot storefront schema (WRK-06)", () => {
  beforeEach(() => vi.clearAllMocks());

  it("renders when the origin answers the contracted edge schema", async () => {
    const { request } = storefrontWith(VALID, undefined, "/valid");
    expect((await request).status).toBe(200);
  });

  // On the parent commit (7c4f92ef) only this case fails: the `as` cast let a payload missing `requestContext`/`dropped`
  // render as a page, so the drift was invisible. The other cases guard behaviour this change must not alter.
  it("refuses a drifted edge payload instead of rendering it", async () => {
    const { dropped: _dropped, requestContext: _requestContext, ...drifted } = VALID;

    const response = await storefrontWith(drifted, undefined, "/drifted").request;

    // 503 with its own code: the origin answered outside the contract, which retrying cannot fix — and the response
    // carries no Retry-After, because asking again will not help.
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "origin_contract_violation" });
    expect(response.headers.get("Retry-After")).toBeNull();
  });

  it("treats a success envelope without data as 'no storefront here'", async () => {
    const response = await storefrontWith(null, undefined, "/nothing-here").request;
    expect(response.status).toBe(404);
  });

  it("answers the locale redirect instruction as a real redirect for crawlers", async () => {
    const response = await storefrontWith(
      {
        ...VALID,
        layout: null,
        redirect: { to: "/about", status: 302 },
      },
      undefined,
      "/fr-ca/missing-locale",
    ).request;

    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/about");
  });

  it("answers a missing edge page as 404 instead of an upstream outage", async () => {
    const response = await storefrontWith(null, undefined, "/locale-missing", 404).request;
    expect(response.status).toBe(404);
  });

  it("ignores a cache entry from an older deploy and re-reads the origin", async () => {
    const drifted = { layout: { root: "main" }, templateName: "home" };
    const kv = kvWith(drifted);
    // Seed the exact key the route will look up.
    const { botSchemaCacheKey } = await import("../cache");
    const key = await botSchemaCacheKey("yogastore", "/stale-cache");
    kv.get.mockImplementation(async (asked: string) => (asked === key ? drifted : null));

    const { request, fetchMock } = storefrontWith(VALID, kv, "/stale-cache");
    const response = await request;

    // The stale entry is treated as a miss — proven by the origin being consulted, not by the status code alone.
    expect(fetchMock).toHaveBeenCalled();
    expect(response.status).toBe(200);
  });
});

/**
 * F4 D7 / L44: the redirect answer happens **before** the storefront/schema fallback.
 *
 * The ordering is the feature: a published rule for an old path must win over a page that happens to share it, and
 * must still answer when the storefront bundle is not deployed (here: no R2 object, which otherwise yields 503).
 */
describe("published redirect answers before the storefront", () => {
  const REDIRECT_HOST = "redirects.localhost";

  beforeEach(async () => {
    vi.clearAllMocks();
    const { forgetCached, redirectsCacheKey } = await import("../cache");
    forgetCached(redirectsCacheKey("redirects"));
  });

  function appWithOrigin(map: unknown, status = 200) {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/edge/redirects/")) return Response.json(map, { status });
      return Response.json({ data: null });
    });
    vi.stubGlobal("fetch", fetchMock);
    return { app: createStorefrontRoutes(), fetchMock };
  }

  const env = () =>
    ({
      API_ORIGIN: "http://origin.test",
      WORKER_SERVER_SECRET: "s",
      KV: kvWith(undefined),
      R2: { get: vi.fn(async () => null) },
    }) as never;

  const request = (app: ReturnType<typeof createStorefrontRoutes>, pathname: string) =>
    app.request(
      `http://${REDIRECT_HOST}${pathname}`,
      { headers: { "User-Agent": "Mozilla/5.0", "x-forwarded-host": REDIRECT_HOST } },
      env(),
    );

  it("answers the configured 301 with Location and does not touch the storefront bundle", async () => {
    const { app, fetchMock } = appWithOrigin({
      data: { rules: [{ from: "/old-home", to: "/", status: 301, enabled: true }] },
    });

    const response = await request(app, "/old-home");

    expect(response.status).toBe(301);
    expect(response.headers.get("Location")).toBe("/");
    expect(response.headers.get("x-noname-redirect")).toBe("hit");
    // Only the redirect map was read: the page path was never reached.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toContain("/api/edge/redirects/redirects");
  });

  it("answers a 308 for a path that would otherwise 404 with no bundle deployed", async () => {
    const { app } = appWithOrigin({
      data: { rules: [{ from: "/old-about", to: "/about", status: 308, enabled: true }] },
    });

    const response = await request(app, "/old-about");

    expect(response.status).toBe(308);
    expect(response.headers.get("Location")).toBe("/about");
  });

  it("keeps today's behaviour when nothing matches", async () => {
    const { app } = appWithOrigin({ data: { rules: [] } });

    const response = await request(app, "/products");

    // No bundle in R2 and no schema for a human visitor: the same 503 the route answered before this change.
    expect(response.status).toBe(503);
    expect(response.headers.get("Location")).toBeNull();
  });

  it("keeps today's behaviour when the map read fails", async () => {
    const { app } = appWithOrigin({ error: "boom" }, 503);
    vi.spyOn(console, "warn").mockImplementation(() => undefined);

    const response = await request(app, "/products");

    expect(response.status).toBe(503);
    expect(response.headers.get("Location")).toBeNull();
  });
});

describe("public HTML readiness gate", () => {
  const HUMAN_UA = "Mozilla/5.0";

  function humanApp() {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/edge/redirects/")) {
        return Response.json({ data: { rules: [] } });
      }
      return Response.json({ data: null });
    });
    vi.stubGlobal("fetch", fetchMock);
    const app = createStorefrontRoutes();
    const request = (pathname: string) =>
      app.request(
        `http://yogastore.localhost${pathname}`,
        { headers: { "User-Agent": HUMAN_UA, "x-forwarded-host": "yogastore.localhost" } },
        {
          API_ORIGIN: "http://origin.test",
          WORKER_SERVER_SECRET: "s",
          KV: kvWith(undefined),
          R2: { get: vi.fn(async () => null) },
        } as never,
      );
    return { request, fetchMock };
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(resolveSite).mockResolvedValue({ kind: "found", orgId: "org-1", servable: true });
  });

  it("returns a real 404 for a human public path on a tenant that is not ready (not the 200 shell)", async () => {
    vi.mocked(resolveSite).mockResolvedValue({
      kind: "found",
      orgId: "org-1",
      servable: false,
    });
    const { request, fetchMock } = humanApp();

    const response = await request("/products");

    expect(response.status).toBe(404);
    // No redirect map read and no bundle resolution for a non-servable public path.
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("returns a real 404 for an unknown storefront host instead of serving the shell", async () => {
    vi.mocked(resolveSite).mockResolvedValue({ kind: "missing" });
    const { request } = humanApp();
    expect((await request("/products")).status).toBe(404);
  });

  it("reports an origin outage on a public path as 503, not as a missing tenant", async () => {
    vi.mocked(resolveSite).mockResolvedValue({
      kind: "unavailable",
      failure: { code: "origin_unavailable", retryAfterSeconds: 15, detail: "HTTP 503" },
    });
    const { request } = humanApp();
    const response = await request("/products");
    expect(response.status).toBe(503);
    expect(response.headers.get("Retry-After")).toBe("15");
  });

  it("keeps login, admin, account, auth and signup paths reachable while not ready, and gates /f", async () => {
    vi.mocked(resolveSite).mockResolvedValue({
      kind: "found",
      orgId: "org-1",
      servable: false,
    });
    for (const path of [
      "/login",
      "/admin",
      "/admin/settings/languages",
      "/account/security",
      "/auth/callback",
      "/signup",
    ]) {
      const { request } = humanApp();
      const response = await request(path);
      // No R2 bundle in this fake: the shell path answers 503, which proves the readiness precheck let
      // the request through instead of turning it into a 404.
      expect(response.status).toBe(503);
    }
    expect(resolveSite).not.toHaveBeenCalled();

    // Public form pages are public site content (D14): not ready answers a real 404, never the shell.
    vi.mocked(resolveSite).mockClear();
    const formApp = humanApp();
    const formResponse = await formApp.request("/f/contact");
    expect(formResponse.status).toBe(404);
    expect(resolveSite).toHaveBeenCalled();
  });
});
