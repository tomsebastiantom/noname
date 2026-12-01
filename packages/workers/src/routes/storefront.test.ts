import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStorefrontRoutes } from "./storefront";

vi.mock("../hmac", () => ({ hmacHeaders: vi.fn(async () => ({ "x-org-id": "org-1" })) }));
vi.mock("../resolve-slug", () => ({
  resolveSite: vi.fn(async () => ({ kind: "resolved", orgId: "org-1" })),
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
) {
  const fetchMock = vi.fn(async () => Response.json({ data }));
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
