import { Hono } from "hono";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TenantSettingsStore, TenantSettingsUpsert } from "../../../../kernel/documents/ports";
import { mergeTenantSettingsData, readAgentPolicies } from "../../adapters/postgres";
import {
  createTenantSettingsService,
  resetTenantSettingsCacheForTests,
} from "../../services/tenant-settings.service";
import { mergeAgentPolicies, registerTenantSettingsRoutes } from "./tenant-settings";

const { denyUnlessMock } = vi.hoisted(() => ({ denyUnlessMock: vi.fn() }));

vi.mock("../../../auth/http/middleware", () => ({ denyUnless: denyUnlessMock }));

function storedSettings(current: Record<string, unknown> = {}) {
  return {
    id: "settings-1",
    orgId: "org-1",
    publishableKey: null,
    slug: "yogastore",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {},
    integrations: {},
    extensions: ["commerce"],
    branding: {},
    auth: { providers: [], allowPassword: true, idpIds: {}, providerLabels: {} },
    ...current,
  };
}

function settings(current: Record<string, unknown> = {}) {
  const stored = storedSettings(current);
  return {
    get: vi.fn(async () => stored),
    // The adapter returns the stored row, so a PUT that changes one field still answers with every column.
    upsert: vi.fn(async (_orgId: string, next: Record<string, unknown>) => ({
      ...stored,
      ...next,
    })),
  };
}

function siteDomain(current: Record<string, unknown> = {}) {
  const stored = storedSettings(current);
  return {
    change: vi.fn(
      async (input: {
        orgId: string;
        slug: string;
        patch?: Record<string, unknown>;
      }): Promise<{ domain: { orgId: string; slug: string | null }; settings: unknown }> => ({
        domain: { orgId: input.orgId, slug: input.slug },
        // One write: the service composes the whole document from the patch and the slug.
        settings: { ...stored, ...input.patch, slug: input.slug },
      }),
    ),
  };
}

/**
 * The real settings service over a store fake that applies the adapter's one merge rule.
 *
 * The `settings()` fake above is right for testing routing, but it hides a service that manufactures
 * `slug: null`: the live defect (L47) lives in the service → store contract, so these tests use the
 * production write path and the real preserve-on-omitted rule.
 */
function realTenantSettings(overrides: Record<string, unknown> = {}) {
  let stored = storedSettings(overrides) as unknown as Record<string, unknown>;
  const store: TenantSettingsStore = {
    // The real adapter projects the stored jsonb through `readAgentPolicies` on read; the fake
    // store does the same so the route tests pin the old-field reset at this boundary too.
    getTenantSettings: async () =>
      ({ ...stored, agentPolicies: readAgentPolicies(stored.agentPolicies) }) as never,
    upsertTenantSettings: async (orgId, data: TenantSettingsUpsert) => {
      const merged = mergeTenantSettingsData(stored, data);
      stored = { id: "settings-1", orgId, ...merged };
      return stored as never;
    },
    findOrgIdByStoreSlug: async () => null,
    findOrgIdByOAuthConnectionId: async () => null,
  };
  return createTenantSettingsService(store);
}

/** The parts of the settings service the route uses, so both fakes and the real service fit. */
type SettingsRoute = {
  get(orgId: string): Promise<unknown>;
  upsert(orgId: string, data: never): Promise<unknown>;
};

function app(tenantSettings: SettingsRoute, domain?: ReturnType<typeof siteDomain>) {
  const routes = new Hono();
  routes.use("*", async (c, next) => {
    c.set("orgId", "org-1");
    c.set("userId", "user-1");
    await next();
  });
  registerTenantSettingsRoutes(routes, {
    service: { tenantSettings } as never,
    ...(domain ? { siteDomain: domain } : {}),
  } as never);
  return routes;
}

function put(routes: Hono, body: unknown) {
  return routes.request("/tenant_settings/default", {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("tenant settings extensions (EXT-04)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("refuses to write extensions through the settings document", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { extensions: ["commerce", "marketing"] });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "extensions_moved" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses the removed integrations.llm block instead of storing it as a second authority", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), {
      integrations: { llm: { provider: "openai", allowPlatformFallback: true } },
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "llm_settings_moved" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it.each([null, "llm", [], 42])(
    "refuses a non-object integrations value (%j) as validation_error instead of throwing",
    async (integrations) => {
      const tenantSettings = settings();

      const response = await put(app(tenantSettings), { integrations });

      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "validation_error" });
      expect(tenantSettings.upsert).not.toHaveBeenCalled();
    },
  );

  it("leaves the stored list alone while updating other settings", async () => {
    const tenantSettings = realTenantSettings({ extensions: ["commerce"] });

    const response = await put(app(tenantSettings), {
      seo: { metaTitleTemplate: "{title}" },
    });

    expect(response.status).toBe(200);
    const payload = (await response.json()) as {
      data: { extensions: string[]; defaultLocale: string; seo: { metaTitleTemplate?: string } };
    };
    expect(payload.data.extensions).toEqual(["commerce"]);
    expect(payload.data.defaultLocale).toBe("en-US");
    expect(payload.data.seo).toEqual({ metaTitleTemplate: "{title}" });
  });
});

describe("tenant locale settings boundary", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("refuses a default-locale change and points at the guided migration", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { defaultLocale: "fr-FR" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "default_locale_requires_migration" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses enabling a locale through the general settings write", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), {
      locales: ["en-US", "de-DE"],
    });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "locales_require_locale_endpoint" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses setting a default through general settings on an unconfigured tenant", async () => {
    const tenantSettings = settings({ locales: [], defaultLocale: null });

    const response = await put(app(tenantSettings), { defaultLocale: "en-US" });

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "default_locale_requires_migration" });
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("reads an unconfigured tenant as defaultLocale null and locales [] (no synthesized en-US)", async () => {
    const tenantSettings = settings({ locales: [], defaultLocale: null });

    const response = await app(tenantSettings).request("/tenant_settings/default");

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { locales: [], defaultLocale: null },
    });
  });

  it("stores the missing-locale policy without echoing the locale registry", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { missingLocalePolicy: "redirect" });

    expect(response.status).toBe(200);
    expect(tenantSettings.upsert).toHaveBeenCalledWith(
      "org-1",
      expect.objectContaining({ missingLocalePolicy: "redirect" }),
    );
    const data = tenantSettings.upsert.mock.calls[0]?.[1];
    expect(data).not.toHaveProperty("locales");
    expect(data).not.toHaveProperty("defaultLocale");
  });
});

describe("tenant settings slug write (G1)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
  });

  it("delegates the whole write to the site-domain service, so there is one upsert and not two", async () => {
    const tenantSettings = settings({ slug: "yogastore" });
    const domain = siteDomain({ slug: "yogastore" });

    const response = await put(app(tenantSettings, domain), {
      slug: "yogastore-new",
      seo: { metaTitleTemplate: "{title}" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { slug: "yogastore-new" } });
    expect(domain.change).toHaveBeenCalledWith({
      orgId: "org-1",
      actorOrgId: "org-1",
      slug: "yogastore-new",
      actorId: "user-1",
      actorType: "user",
      via: "tenant",
      patch: expect.objectContaining({
        seo: { metaTitleTemplate: "{title}" },
      }),
    });
    expect(domain.change.mock.calls[0]?.[0].patch).not.toHaveProperty("defaultLocale");
    // The P2: the route used to write the document again after the service had written the slug.
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
    // Two permission gates: the settings document, then the site identity it now carries.
    expect(denyUnlessMock).toHaveBeenCalledTimes(2);
    expect(denyUnlessMock.mock.calls[1]?.[1]).toBe("tenant:manage");
  });

  it("refuses a slug write when the site-domain service is not wired", async () => {
    const tenantSettings = settings();

    const response = await put(app(tenantSettings), { slug: "new-site" });

    expect(response.status).toBe(503);
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses a null slug: releasing a hostname has no replacement to purge", async () => {
    const tenantSettings = settings();
    const domain = siteDomain();

    const response = await put(app(tenantSettings, domain), { slug: null });

    expect(response.status).toBe(400);
    // A coded refusal, not a generic BAD_REQUEST: the client can tell "the slug is not a settings
    // field" from "your JSON was malformed", and the service refuses the same write as a backstop.
    expect(await response.json()).toMatchObject({ code: "slug_not_a_settings_field" });
    expect(domain.change).not.toHaveBeenCalled();
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
  });

  it("refuses the slug write when the caller may not manage the tenant", async () => {
    const tenantSettings = settings();
    const domain = siteDomain();
    denyUnlessMock
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(new Response(null, { status: 403 }));

    const response = await put(app(tenantSettings, domain), { slug: "new-site" });

    expect(response.status).toBe(403);
    expect(domain.change).not.toHaveBeenCalled();
  });
});

/**
 * Lane L47, the live reproduction: a settings PUT with **no** `slug` field must preserve the stored
 * one. On the parent the route built a slug-free patch, the service turned the omission into
 * `slug: null`, and the tenant's hostname stopped resolving ("org id required").
 *
 * These use the production service over the real merge rule, because a route test with a mocked
 * service cannot see the defect: the mocked `upsert` never manufactures the null.
 */
describe("tenant settings PUT without a slug (L47 live reproduction)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
    resetTenantSettingsCacheForTests();
  });

  it("keeps the stored slug and publishable key on an ordinary settings save", async () => {
    const tenantSettings = realTenantSettings({ publishableKey: "pk_test_keep" });

    const response = await put(app(tenantSettings), {
      branding: { displayName: "Keep me" },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: { slug: "yogastore", defaultLocale: "en-US", publishableKey: "pk_test_keep" },
    });
  });

  it("keeps the slug when init:nango:connect registers a provider connection (ISSUES E-05)", async () => {
    // The connect script PUTs exactly this shape: integrations only, no slug.
    const tenantSettings = realTenantSettings({ publishableKey: "pk_test_keep" });

    const response = await put(app(tenantSettings), {
      integrations: { nango: { stripe: { connectionId: "yogastore-stripe-test" } } },
    });

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      data: {
        slug: "yogastore",
        publishableKey: "pk_test_keep",
        integrations: { nango: { stripe: { connectionId: "yogastore-stripe-test" } } },
      },
    });
  });
});

/**
 * The two-level per-agent policy merge (F4 D5).
 *
 * `tenant_settings.agentPolicies` is a map of maps, so a one-level spread replaces a whole agent's entry: an operator
 * saving `{ analyst: { runsPerMinute: 2 } }` from a partial panel would drop that agent's monthly budget, and a panel
 * that renders one type would drop every other type. These cases pin the shape that makes "save what I changed" true,
 * and that an unrelated settings write cannot delete a tenant's caps.
 */
describe("mergeAgentPolicies", () => {
  it("merges one agent's fields without touching its other fields", () => {
    const merged = mergeAgentPolicies(
      { analyst: { actionsPerRun: 10 }, ops: { actionsPerRun: 4 } },
      { analyst: { actionsPerRun: 2 } },
    );
    expect(merged).toEqual({ analyst: { actionsPerRun: 2 }, ops: { actionsPerRun: 4 } });
  });

  it("keeps other agent types when one is written", () => {
    const merged = mergeAgentPolicies(
      { analyst: { actionsPerRun: 2 }, ops: { actionsPerRun: 4 } },
      { analyst: { actionsPerRun: 8 } },
    );
    expect(merged).toEqual({
      analyst: { actionsPerRun: 8 },
      ops: { actionsPerRun: 4 },
    });
  });

  it("preserves the stored map when the caller sends none", () => {
    const stored = { analyst: { actionsPerRun: 2 } };
    expect(mergeAgentPolicies(stored, undefined)).toEqual(stored);
    expect(mergeAgentPolicies(null, undefined)).toBeNull();
  });

  it("clears one agent type with an explicit null, and nothing else", () => {
    const merged = mergeAgentPolicies(
      { analyst: { actionsPerRun: 2 }, ops: { actionsPerRun: 4 } },
      { analyst: null },
    );
    expect(merged).toEqual({ ops: { actionsPerRun: 4 } });
  });
});

/**
 * DEF-L37-1 at the layer that has to be right: the console sends `{ agentPolicies: { <type>: null } }`, and that write
 * must delete exactly one key. The route used to declare the null entry out of its body type while its merge helper
 * honoured it; the client then never sent one (json-render drops a null action param), so the two halves of the clear
 * were each true on their own and the override survived. These cases drive the route, the real settings service and the
 * adapter's preserve-on-omitted merge rule together, with the null actually in the body.
 */
describe("agentPolicies clear through the route (DEF-L37-1)", () => {
  beforeEach(() => {
    denyUnlessMock.mockReset();
    denyUnlessMock.mockResolvedValue(undefined);
    resetTenantSettingsCacheForTests();
  });

  it("removes the cleared type and keeps every other override", async () => {
    const tenantSettings = realTenantSettings({
      agentPolicies: {
        automation: { actionsPerRun: 8 },
        analyst: { actionsPerRun: 4 },
      },
    });
    const routes = app(tenantSettings);

    const response = await put(routes, { agentPolicies: { automation: null } });

    expect(response.status).toBe(200);
    const written = (await response.json()) as { data: { agentPolicies: unknown } };
    expect(written.data.agentPolicies).toEqual({
      analyst: { actionsPerRun: 4 },
    });
    // A read after the write is what the panel renders: the key is gone from the stored document, not only from the
    // response that answered the write.
    const read = await routes.request("/tenant_settings/default", { method: "GET" });
    expect(
      ((await read.json()) as { data: { agentPolicies: unknown } }).data.agentPolicies,
    ).toEqual({
      analyst: { actionsPerRun: 4 },
    });
  });

  it("stores an empty map when the last override is cleared, so the type falls back", async () => {
    const tenantSettings = realTenantSettings({
      agentPolicies: { automation: { actionsPerRun: 8 } },
    });
    const routes = app(tenantSettings);

    const response = await put(routes, { agentPolicies: { automation: null } });

    expect(response.status).toBe(200);
    const written = (await response.json()) as { data: { agentPolicies: unknown } };
    // `{}` is the empty merge result; the adapter's preserve rule keeps it rather than restoring the old map.
    expect(written.data.agentPolicies).toEqual({});
  });
});

describe("deleted old limit authority in tenant settings", () => {
  it("rejects an invalid actionsPerRun before writing and leaves the stored policy alone", async () => {
    const tenantSettings = settings({ agentPolicies: { analyst: { actionsPerRun: 4 } } });
    const routes = app(tenantSettings);

    const invalidAgent = await put(routes, {
      agentPolicies: { analyst: { actionsPerRun: 0 } },
    });
    expect(invalidAgent.status).toBe(400);
    expect(tenantSettings.upsert).not.toHaveBeenCalled();
    expect(tenantSettings.get).not.toHaveBeenCalled();
  });

  it("ignores stored/dev old limit keys on read and strips them on write (ignored/reset, not a second authority)", async () => {
    const tenantSettings = realTenantSettings({
      agentBudget: { runCeiling: 150_000, monthlyBudget: 5_000_000 },
      agentRuntimePolicy: { maxConcurrentRuns: 3, runsPerMinute: 12 },
      agentPolicies: {
        analyst: { runCeiling: 50_000, runsPerMinute: 2 },
        ops: { actionsPerRun: 6 },
      },
    });
    const routes = app(tenantSettings);

    const read = await routes.request("/tenant_settings/default", { method: "GET" });
    const readBody = (await read.json()) as { data: Record<string, unknown> };
    expect(readBody.data).not.toHaveProperty("agentBudget");
    expect(readBody.data).not.toHaveProperty("agentRuntimePolicy");
    // Old-only entries are dropped on read (`analyst` had no actionsPerRun); valid overrides survive.
    expect(readBody.data.agentPolicies).toEqual({ ops: { actionsPerRun: 6 } });

    // A write sending only old limit fields stores no action-ceiling override: the old keys are gone.
    const oldWrite = await put(routes, {
      agentPolicies: { analyst: { runsPerMinute: 8, monthlyBudget: 50_000 } },
    });
    expect(oldWrite.status).toBe(200);
    const written = (await oldWrite.json()) as { data: { agentPolicies: unknown } };
    expect(written.data.agentPolicies).toEqual({ analyst: {}, ops: { actionsPerRun: 6 } });
    expect(written.data).not.toHaveProperty("agentBudget");
    expect(written.data).not.toHaveProperty("agentRuntimePolicy");
  });

  it("keeps the route free of agentBudget and agentRuntimePolicy writes", async () => {
    const tenantSettings = realTenantSettings();
    const routes = app(tenantSettings);
    const response = await put(routes, {
      agentBudget: { monthlyBudget: 1 },
      agentRuntimePolicy: { runsPerMinute: 1 },
    });
    expect(response.status).toBe(200);
    const written = (await response.json()) as { data: Record<string, unknown> };
    expect(written.data).not.toHaveProperty("agentBudget");
    expect(written.data).not.toHaveProperty("agentRuntimePolicy");
  });
});
