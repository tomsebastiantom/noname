import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TenantAuthConfig,
  TenantIntegrations,
  TenantSeoConfig,
  TenantSettingsDTO,
  TenantSettingsService,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import type { EdgeSlugCache } from "../edge/slug-cache";
import type { EvidenceAuditInput } from "../evidence/ports";
import {
  createSiteDomainService,
  SITE_DOMAIN_CHANGED_ACTION,
  type SiteDirectoryProjection,
  type SiteDomainDeps,
} from "./site-domain";

/**
 * G1: one writer for the site slug, and a rename is not complete until the edge has forgotten the old
 * host. These cases pin the three things the old inline settings write never did: validation is a 400,
 * a competing claim is refused, and both `slug:<old>` and `slug:<new>` leave the edge cache.
 */

function view(overrides: Partial<TenantSettingsView> = {}): TenantSettingsView {
  return {
    id: "doc-1",
    orgId: "org-1",
    slug: "old-site",
    locales: ["en-US"],
    defaultLocale: "en-US",
    seo: {} as TenantSeoConfig,
    integrations: {} as TenantIntegrations,
    auth: { providers: [], idpIds: {}, allowPassword: true } as TenantAuthConfig,
    branding: {},
    extensions: [],
    publishableKey: "pk_test_1",
    ...overrides,
  };
}

function harness(options: {
  stored?: Partial<TenantSettingsView>;
  owners?: Record<string, string>;
  directory?: { slug: string } | null;
  purge?: (slugs: readonly string[]) => Promise<string[]>;
}) {
  let current = view(options.stored);
  const upserts: Array<Record<string, unknown>> = [];
  const audits: EvidenceAuditInput[] = [];
  const directoryUpserts: Array<{ orgId: string; slug: string }> = [];
  const owners = options.owners ?? { "old-site": "org-1", "new-site": "org-1" };

  const settings: Pick<TenantSettingsService, "get" | "upsert" | "resolveStoreSlug"> = {
    async get() {
      return current;
    },
    async upsert(_orgId, data) {
      upserts.push(data as unknown as Record<string, unknown>);
      current = { ...current, ...data, id: current.id ?? "doc-1" } as TenantSettingsView;
      return { ...current, id: current.id ?? "doc-1" } as TenantSettingsDTO;
    },
    async resolveStoreSlug(slug) {
      return owners[slug] ?? null;
    },
  };

  const purge = vi.fn(
    options.purge ?? (async (slugs: readonly string[]) => slugs.map((slug) => `slug:${slug}`)),
  );
  const cache: EdgeSlugCache = { purge };

  const directory: SiteDirectoryProjection = {
    async get(orgId) {
      if (options.directory === null) return null;
      return { orgId, slug: options.directory?.slug ?? "old-site" };
    },
    async upsert(input) {
      directoryUpserts.push(input);
      return input;
    },
  };

  const deps: SiteDomainDeps = {
    settings,
    audit: {
      async audit(input) {
        audits.push(input);
        return input;
      },
    },
    cache,
    directory,
  };

  return {
    service: createSiteDomainService(deps),
    upserts,
    audits,
    purge,
    directoryUpserts,
    current: () => current,
  };
}

function tenantChange(slug: string, overrides: Record<string, unknown> = {}) {
  return {
    orgId: "org-1",
    actorOrgId: "org-1",
    slug,
    actorId: "user-1",
    actorType: "user" as const,
    via: "tenant" as const,
    ...overrides,
  };
}

describe("site domain service", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("purges the old AND the new slug when the slug changes, and audits it on the tenant stream", async () => {
    const h = harness({});

    const result = await h.service.change(tenantChange("new-site"));

    expect(result).toEqual({ orgId: "org-1", slug: "new-site" });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ slug: "new-site" });
    // The stale-key bug: old resolves the old host to this org; new may hold a negative miss.
    expect(h.purge).toHaveBeenCalledTimes(1);
    expect(h.purge).toHaveBeenCalledWith(["old-site", "new-site"]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      orgId: "org-1",
      action: SITE_DOMAIN_CHANGED_ACTION,
      actorType: "user",
      actorId: "user-1",
      subjectType: "tenant.site",
      subjectId: "org-1",
      metadata: {
        previousSlug: "old-site",
        slug: "new-site",
        via: "tenant",
        edgeInvalidation: "purged",
        purged: ["slug:old-site", "slug:new-site"],
      },
    });
  });

  it("refuses a cross-tenant change from the tenant path", async () => {
    const h = harness({});

    await expect(
      h.service.change(tenantChange("new-site", { orgId: "org-2", actorOrgId: "org-1" })),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });

    expect(h.upserts).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
    expect(h.audits).toEqual([]);
  });

  it("allows the platform operator to rename another tenant, and records how it happened", async () => {
    const h = harness({ owners: { "old-site": "org-2", "new-site": "org-2" } });

    await h.service.change(
      tenantChange("new-site", {
        orgId: "org-2",
        actorOrgId: "platform",
        actorId: "operator-1",
        via: "platform",
      }),
    );

    expect(h.upserts).toHaveLength(1);
    expect(h.purge).toHaveBeenCalledWith(["old-site", "new-site"]);
    expect(h.audits[0]).toMatchObject({ orgId: "org-2", actorId: "operator-1" });
    expect(h.audits[0]?.metadata).toMatchObject({ via: "platform" });
  });

  it.each([
    ["www", "reserved by the shared vocabulary"],
    ["platform", "reserved for the operator console"],
    ["not a slug!", "not a slug"],
    ["UPPER", "normalizes first, so this one is accepted"],
  ])("validates %s", async (slug) => {
    const h = harness({});
    if (slug === "UPPER") {
      // A caller may send any case; normalization is the service's job, not the browser's.
      await expect(h.service.change(tenantChange(slug))).resolves.toMatchObject({ slug: "upper" });
      return;
    }
    await expect(h.service.change(tenantChange(slug))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
    });
    expect(h.upserts).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("refuses a slug another tenant already owns", async () => {
    const h = harness({ owners: { "taken-site": "org-2" } });

    await expect(h.service.change(tenantChange("taken-site"))).rejects.toMatchObject({
      code: "CONFLICT",
      httpStatus: 409,
    });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("does not audit or purge when the slug is unchanged, but repairs a stale directory projection", async () => {
    const h = harness({ stored: { slug: "old-site" }, directory: { slug: "stale-site" } });

    const result = await h.service.change(tenantChange("old-site"));

    expect(result).toEqual({ orgId: "org-1", slug: "old-site" });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
    expect(h.directoryUpserts).toEqual([{ orgId: "org-1", slug: "old-site" }]);
  });

  it("keeps the directory's provisioning row in step with the current public slug", async () => {
    const h = harness({ directory: { slug: "old-site" } });

    await h.service.change(tenantChange("new-site"));

    expect(h.directoryUpserts).toEqual([{ orgId: "org-1", slug: "new-site" }]);
  });

  it("writes the change to the audit stream even when the edge purge fails, then fails loudly", async () => {
    const h = harness({
      purge: async () => {
        throw new Error("edge unreachable");
      },
    });

    await expect(h.service.change(tenantChange("new-site"))).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
      details: {
        previousSlug: "old-site",
        slug: "new-site",
        keys: ["slug:old-site", "slug:new-site"],
      },
    });
    // The rename committed. An audit stream that hid it would be a worse lie than the failed purge.
    expect(h.upserts).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]?.metadata).toMatchObject({ edgeInvalidation: "failed" });
  });

  it("reads the slug without inventing one for an org that never saved settings", async () => {
    const h = harness({ stored: { id: null, slug: null } });

    await expect(h.service.read("org-1")).resolves.toEqual({ orgId: "org-1", slug: null });
  });
});
