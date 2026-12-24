import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { registerTenantPublishableKeyRoutes } from "./publishable-key";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

/**
 * Publishable-key rotation is an unrelated settings writer: it owns exactly one field.
 *
 * It used to spread the whole settings document it had read back into the upsert. On an unconfigured
 * tenant that echoed `locales: []` / `defaultLocale: null` (or, before the honesty fix, a synthesized
 * `en-US`) and `slug` through a key rotation — a second writer for fields the store's omit-preserve
 * rule is supposed to protect.
 */
function unconfiguredRow() {
  return {
    id: "ts-1",
    orgId: "org-1",
    slug: "yogastore",
    locales: [] as string[],
    defaultLocale: null as string | null,
    missingPolicy: "not_found",
    seo: {},
    integrations: {},
    auth: { providers: [], idpIds: {}, allowPassword: true },
    branding: {},
    extensions: [],
  };
}

function appFor(row = unconfiguredRow()) {
  let stored = row;
  const upsert = vi.fn(async (_orgId: string, patch: Record<string, unknown>) => {
    stored = { ...stored, ...patch };
    return stored;
  });
  const tenantSettings = {
    get: vi.fn(async () => stored),
    upsert,
    resolveStoreSlug: vi.fn(async (slug: string) => (slug === "yogastore" ? "org-1" : null)),
  };
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "user-1");
    await next();
  });
  registerTenantPublishableKeyRoutes(routes, { service: {} as never, tenantSettings } as never);
  return { routes, upsert, stored: () => stored };
}

describe("publishable-key rotation", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("writes only publishableKey — never locales, defaultLocale or slug — and leaves an unconfigured tenant unconfigured", async () => {
    const { routes, upsert, stored } = appFor();

    const response = await routes.request("/yogastore/publishable-key/rotate", { method: "POST" });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as { data: { publishableKey: string } };
    expect(payload.data.publishableKey).toMatch(/^pk_test_/);

    expect(upsert).toHaveBeenCalledTimes(1);
    const [, patch] = upsert.mock.calls[0] as [string, Record<string, unknown>];
    // The patch is the key and nothing else: the store preserves every omitted field.
    expect(Object.keys(patch)).toEqual(["publishableKey"]);
    expect(patch.publishableKey).toBe(payload.data.publishableKey);
    expect(patch).not.toHaveProperty("locales");
    expect(patch).not.toHaveProperty("defaultLocale");
    expect(patch).not.toHaveProperty("slug");

    // The tenant is still unconfigured: a key rotation never materializes a default or a slug change.
    expect(stored().locales).toEqual([]);
    expect(stored().defaultLocale).toBeNull();
    expect(stored().slug).toBe("yogastore");
  });

  it("requires tenant:manage", async () => {
    denyUnlessMock.mockResolvedValue(new Response(null, { status: 403 }));
    const { routes, upsert } = appFor();

    const response = await routes.request("/yogastore/publishable-key/rotate", { method: "POST" });

    expect(response.status).toBe(403);
    expect(denyUnlessMock).toHaveBeenCalledWith(expect.anything(), "tenant:manage");
    expect(upsert).not.toHaveBeenCalled();
  });
});
