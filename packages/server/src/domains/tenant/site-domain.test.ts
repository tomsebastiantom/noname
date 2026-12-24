import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  TenantAuthConfig,
  TenantIntegrations,
  TenantSeoConfig,
  TenantSettingsDTO,
  TenantSettingsService,
  TenantSettingsUpsert,
  TenantSettingsView,
} from "../../kernel/documents/ports";
import {
  ConflictError,
  ServiceUnavailableError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import type { EdgeSlugCache } from "../edge/slug-cache";
import type { EvidenceAuditEvent, EvidenceAuditInput } from "../evidence/ports";
import {
  createSiteDomainService,
  SITE_DOMAIN_CHANGED_ACTION,
  SITE_DOMAIN_INCOMPLETE_ACTION,
  type SiteDirectoryProjection,
  type SiteDomainDeps,
} from "./site-domain";

/**
 * G1: one writer for the site slug, and a rename is not complete until the edge has forgotten the old
 * host. The post-write chain is ordered **write → audit → purge → directory**, and every failure after
 * the write leaves a durable record plus a loud 503 — never a bare throw that skips the purge and the
 * audit and then looks like a successful no-op on retry.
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

function harness(
  options: {
    stored?: Partial<TenantSettingsView>;
    fresh?: Partial<TenantSettingsView>;
    directory?: { slug: string } | null;
    directoryUpsert?: () => Promise<unknown>;
    purge?: (slugs: readonly string[]) => Promise<string[]>;
    upsert?: (orgId: string, data: TenantSettingsUpsert) => Promise<TenantSettingsDTO>;
    audit?: (input: EvidenceAuditInput) => Promise<unknown>;
  } = {},
) {
  const events: string[] = [];
  let current = view({ ...options.stored, ...options.fresh });
  let cached = view(options.stored);
  const upserts: Array<Record<string, unknown>> = [];
  const audits: EvidenceAuditInput[] = [];
  const directoryUpserts: Array<{ orgId: string; slug: string }> = [];

  const settings: Pick<TenantSettingsService, "get" | "getFresh" | "upsert"> = {
    async get() {
      events.push("settings.get");
      return cached;
    },
    async getFresh() {
      events.push("settings.getFresh");
      return current;
    },
    async upsert(_orgId, data) {
      events.push("settings.upsert");
      if (options.upsert) return options.upsert(_orgId, data);
      upserts.push(data as unknown as Record<string, unknown>);
      current = { ...current, ...data, id: current.id ?? "doc-1" } as TenantSettingsView;
      cached = current;
      return { ...current, id: current.id ?? "doc-1" } as TenantSettingsDTO;
    },
  };

  const purge = vi.fn(
    options.purge ??
      (async (slugs: readonly string[]) => {
        return slugs.map((slug) => `slug:${slug}`);
      }),
  );
  const purgeWithOrder = vi.fn(async (slugs: readonly string[]) => {
    events.push("cache.purge");
    return purge(slugs);
  });
  const assertReady = vi.fn(() => {
    events.push("cache.assertReady");
  });
  const cache: EdgeSlugCache = { assertReady, purge: purgeWithOrder };

  const directory: SiteDirectoryProjection = {
    async get(orgId) {
      events.push("directory.get");
      if (options.directory === null) return null;
      return { orgId, slug: options.directory?.slug ?? "old-site" };
    },
    async upsert(input) {
      events.push("directory.upsert");
      if (options.directoryUpsert) return options.directoryUpsert();
      directoryUpserts.push(input);
      return input;
    },
  };

  return {
    service: createSiteDomainService({
      settings,
      cache,
      directory,
      audit: {
        async audit(input) {
          events.push(`audit:${input.action}`);
          if (options.audit) await options.audit(input);
          audits.unshift({
            ...input,
            id: `audit-${audits.length + 1}`,
            recordedAt: new Date(),
          } as EvidenceAuditEvent);
          return input;
        },
        // The production adapter returns newest first; the fake does the same because the repair path
        // depends on that order.
        async listAudit(orgId: string, subjectType?: string, subjectId?: string) {
          return audits.filter(
            (row) =>
              row.orgId === orgId &&
              (subjectType === undefined || row.subjectType === subjectType) &&
              (subjectId === undefined || row.subjectId === subjectId),
          );
        },
      },
    } satisfies SiteDomainDeps),
    events,
    upserts,
    audits,
    purge,
    assertReady,
    directoryUpserts,
    current: () => current,
    setFresh(next: TenantSettingsView) {
      current = next;
      cached = next;
    },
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

  it("writes, audits, purges BOTH slugs, then syncs the directory — in that order", async () => {
    const h = harness({});

    const result = await h.service.change(tenantChange("new-site"));

    expect(result.domain).toEqual({ orgId: "org-1", slug: "new-site" });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ slug: "new-site" });
    expect(h.purge).toHaveBeenCalledTimes(1);
    expect(h.purge).toHaveBeenCalledWith(["old-site", "new-site"]);
    expect(h.directoryUpserts).toEqual([{ orgId: "org-1", slug: "new-site" }]);

    // The order is the invariant: write → audit → purge → directory. A directory failure after the
    // write must not sit between the write and the purge.
    expect(h.events).toEqual([
      "cache.assertReady",
      "settings.getFresh",
      "settings.upsert",
      `audit:${SITE_DOMAIN_CHANGED_ACTION}`,
      "cache.purge",
      "directory.get",
      "directory.upsert",
    ]);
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
        edgeInvalidation: "requested",
        directorySync: "pending",
      },
    });
  });

  it("refuses a cross-tenant change from the tenant path before reading or writing", async () => {
    const h = harness({});

    await expect(
      h.service.change(tenantChange("new-site", { orgId: "org-2", actorOrgId: "org-1" })),
    ).rejects.toMatchObject({ code: "FORBIDDEN", httpStatus: 403 });

    expect(h.assertReady).not.toHaveBeenCalled();
    expect(h.events).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("fails closed before any state change when the edge cache is not configured", async () => {
    const h = harness({});
    h.assertReady.mockImplementation(() => {
      throw new ServiceUnavailableError(
        "Edge slug cache invalidation is not configured: EDGE_ORIGIN is not set",
      );
    });

    await expect(h.service.change(tenantChange("new-site"))).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
    });
    expect(h.events).toEqual([]);
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("refuses `platform` — the operator console is not a tenant", async () => {
    const h = harness({});

    await expect(h.service.change(tenantChange("platform"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      httpStatus: 400,
    });
    expect(h.events).toEqual(["cache.assertReady"]);
    expect(h.upserts).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("delegates validation and uniqueness to the settings write: a refused write changes nothing", async () => {
    for (const failure of [
      new ValidationError("slug", 'Store slug "www" is reserved'),
      new ConflictError('Store slug "taken" is already in use', { slug: "taken" }),
    ]) {
      const h = harness({
        upsert: async () => {
          throw failure;
        },
      });

      await expect(h.service.change(tenantChange("taken"))).rejects.toBe(failure);
      expect(h.audits).toEqual([]);
      expect(h.purge).not.toHaveBeenCalled();
    }
  });

  it("reads the current slug fresh, so a replica's 30 s cache cannot name the wrong previous slug", async () => {
    const h = harness({
      // The cache says the slug is still the old one from 30 s ago; the row says otherwise.
      stored: { slug: "stale-cached" },
      fresh: { slug: "old-site" },
    });

    await h.service.change(tenantChange("new-site"));

    expect(h.events.find((event) => event.startsWith("settings.get"))).toBe("settings.getFresh");
    expect(h.purge).toHaveBeenCalledWith(["old-site", "new-site"]);
  });

  it("writes the rest of the settings patch in the same upsert (one write, not two)", async () => {
    const h = harness({});

    const result = await h.service.change(
      tenantChange("new-site", { patch: { locales: ["fr-FR"], defaultLocale: "fr-FR" } }),
    );

    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ slug: "new-site", locales: ["fr-FR"] });
    expect(result.settings.slug).toBe("new-site");
  });

  it("does not echo locale fields on an unrelated rename (never materializes an implicit en-US)", async () => {
    // An unconfigured tenant: stored row has no explicit default. The old `...current` spread carried
    // `locales`/`defaultLocale` from the read back into the write, persisting the synthesized default.
    const h = harness({
      stored: { slug: "old-site", locales: [], defaultLocale: null },
      fresh: { slug: "old-site", locales: [], defaultLocale: null },
    });

    await h.service.change(tenantChange("new-site"));

    expect(h.upserts).toHaveLength(1);
    const written = h.upserts[0] as Record<string, unknown>;
    expect(written.slug).toBe("new-site");
    expect(written).not.toHaveProperty("locales");
    expect(written).not.toHaveProperty("defaultLocale");
  });

  it("writes the audit before purging: an audit failure leaves a committed rename and no purge", async () => {
    const h = harness({
      audit: async () => {
        throw new Error("audit store unavailable");
      },
    });

    await expect(h.service.change(tenantChange("new-site"))).rejects.toThrow(/audit store/);
    expect(h.upserts).toHaveLength(1);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("purges BOTH keys even when the directory projection fails, and records the failure", async () => {
    const h = harness({
      directory: { slug: "old-site" },
      directoryUpsert: async () => {
        throw new Error("tenant_directory_slug_uq");
      },
    });

    await expect(h.service.change(tenantChange("new-site"))).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      httpStatus: 503,
    });

    // The P0: a directory failure after the write must not skip the purge.
    expect(h.purge).toHaveBeenCalledWith(["old-site", "new-site"]);
    expect(h.audits.map((row) => row.action)).toEqual([
      SITE_DOMAIN_INCOMPLETE_ACTION,
      SITE_DOMAIN_CHANGED_ACTION,
    ]);
    // Newest first in the fake; the incomplete row carries the directory outcome.
    expect(h.audits[0]?.metadata).toMatchObject({
      edgeInvalidation: "purged",
      directorySync: "failed",
    });
    expect(h.audits[1]?.metadata).toMatchObject({ edgeInvalidation: "requested" });
  });

  it("records a failed purge and lets a retry converge by purging the recovered old slug", async () => {
    let attempts = 0;
    const h = harness({
      purge: async (slugs) => {
        attempts += 1;
        if (attempts === 1) throw new ServiceUnavailableError("edge down");
        return slugs.map((slug) => `slug:${slug}`);
      },
    });

    await expect(h.service.change(tenantChange("new-site"))).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      // The 503 must say the rename committed and name the keys — the port's own error is context-free.
      message: expect.stringContaining("Site slug changed"),
      details: {
        previousSlug: "old-site",
        slug: "new-site",
        keys: ["slug:old-site", "slug:new-site"],
        reason: "edge down",
      },
    });
    expect(h.audits.map((row) => row.action)).toEqual([
      SITE_DOMAIN_INCOMPLETE_ACTION,
      SITE_DOMAIN_CHANGED_ACTION,
    ]);
    expect(h.audits[0]?.metadata).toMatchObject({
      edgeInvalidation: "failed",
      directorySync: "pending",
    });

    // The retry is the no-op branch (the slug already changed). It recovers `old-site` from the
    // durable failure row, so the edge key that was never purged is finally deleted.
    const retried = await h.service.change(tenantChange("new-site"));

    expect(retried.domain).toEqual({ orgId: "org-1", slug: "new-site" });
    expect(h.purge).toHaveBeenCalledTimes(2);
    expect(h.purge).toHaveBeenLastCalledWith(["old-site", "new-site"]);
  });

  it("records a failed repair purge instead of answering a bare 503", async () => {
    const h = harness({
      stored: { slug: "old-site" },
      purge: async () => {
        throw new ServiceUnavailableError("edge down");
      },
    });

    await expect(
      h.service.change(tenantChange("old-site", { patch: { locales: ["de-DE"] } })),
    ).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      message: expect.stringContaining("Site domain is unchanged"),
      details: { slug: "old-site", keys: ["slug:old-site"], reason: "edge down" },
    });

    // The patch was already written by the retry; the failure is recorded for the next attempt.
    expect(h.upserts).toHaveLength(1);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: SITE_DOMAIN_INCOMPLETE_ACTION,
      metadata: { edgeInvalidation: "failed", directorySync: "pending" },
    });
  });

  it("no-op: does not re-write the document, but re-purges the slug and repairs a stale projection", async () => {
    const h = harness({ stored: { slug: "old-site" }, directory: { slug: "stale-site" } });

    const result = await h.service.change(tenantChange("old-site"));

    expect(result.domain).toEqual({ orgId: "org-1", slug: "old-site" });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.purge).toHaveBeenCalledWith(["old-site"]);
    expect(h.directoryUpserts).toEqual([{ orgId: "org-1", slug: "old-site" }]);
  });

  it("no-op with a patch still writes the patch, once, with the unchanged slug", async () => {
    const h = harness({ stored: { slug: "old-site" } });

    await h.service.change(tenantChange("old-site", { patch: { locales: ["de-DE"] } }));

    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ slug: "old-site", locales: ["de-DE"] });
    expect(h.audits).toEqual([]);
    expect(h.purge).toHaveBeenCalledWith(["old-site"]);
  });

  it("reads the current slug without inventing one for an org that never saved settings", async () => {
    const h = harness({ stored: { id: null, slug: null } });

    await expect(h.service.read("org-1")).resolves.toEqual({ orgId: "org-1", slug: null });
  });
});

/**
 * Claiming an absent slug (locale initial-set/repair, provisioning site-init) is not a rename, but it
 * still has to go through the same chain: the directory row must already hold the claimed slug, the
 * write is audited (`previousSlug: null`), `slug:<new>` is purged from the edge (a slug probed before
 * the claim can be negative-cached by the worker), and the directory projection is verified/synced.
 * A mismatch/desync or an absent directory row is refused and points at the site-domain endpoint.
 */
describe("site domain slug claim", () => {
  const claimInput = (slug: string, overrides: Record<string, unknown> = {}) => ({
    orgId: "org-1",
    actorOrgId: "org-1",
    slug,
    actorId: "tenant-provisioning",
    actorType: "service" as const,
    via: "platform" as const,
    ...overrides,
  });

  it("claims the directory's slug: one upsert with the locale patch, audit, purge slug:<new>, directory matches", async () => {
    const h = harness({
      stored: { slug: null },
      fresh: { slug: null },
      directory: { slug: "new-site" },
    });

    const result = await h.service.claim(
      claimInput("new-site", {
        patch: { locales: ["fr-CA"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" },
      }),
    );

    expect(result.domain).toEqual({ orgId: "org-1", slug: "new-site" });
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toEqual({
      slug: "new-site",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: "tenant.slug.changed",
      actorType: "service",
      actorId: "tenant-provisioning",
      metadata: {
        previousSlug: null,
        slug: "new-site",
        via: "platform",
        edgeInvalidation: "requested",
        directorySync: "pending",
      },
    });
    expect(h.purge).toHaveBeenCalledTimes(1);
    expect(h.purge).toHaveBeenCalledWith(["new-site"]);
    // The directory already holds the claimed slug: no second value is projected.
    expect(h.directoryUpserts).toEqual([]);
    // Write → audit → purge (before the directory read of the sync check).
    const auditAt = h.events.indexOf("audit:tenant.slug.changed");
    const purgeAt = h.events.indexOf("cache.purge");
    expect(h.events.indexOf("settings.upsert")).toBeLessThan(auditAt);
    expect(auditAt).toBeLessThan(purgeAt);
  });

  it("refuses a claim whose slug differs from the tenant's directory slug, and writes nothing", async () => {
    const h = harness({
      stored: { slug: null },
      fresh: { slug: null },
      directory: { slug: "directory-site" },
    });

    await expect(h.service.claim(claimInput("requested-site"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining('directory holds slug "directory-site"'),
      },
    });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
    expect(h.directoryUpserts).toEqual([]);
  });

  it("refuses a claim when the tenant has no directory row, pointing at the domain endpoint", async () => {
    const h = harness({ stored: { slug: null }, fresh: { slug: null }, directory: null });

    await expect(h.service.claim(claimInput("new-site"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining("/api/platform/tenants/org-1/domain"),
      },
    });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("refuses a claim that would rename an existing settings slug", async () => {
    const h = harness({
      stored: { slug: "old-site" },
      fresh: { slug: "old-site" },
      directory: { slug: "old-site" },
    });

    await expect(h.service.claim(claimInput("other-site"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "slug", message: expect.stringContaining("already set") },
    });
    expect(h.upserts).toEqual([]);
    expect(h.audits).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("refuses a claim when the directory disagrees with an already-stored slug (desync surfaced)", async () => {
    const h = harness({
      stored: { slug: "old-site" },
      fresh: { slug: "old-site" },
      directory: { slug: "other-site" },
    });

    await expect(h.service.claim(claimInput("old-site"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining('directory holds slug "other-site"'),
      },
    });
    expect(h.upserts).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("converges an already-claimed slug on retry: re-purges slug:<current>, writes the patch once, no duplicate audit", async () => {
    const h = harness({
      stored: { slug: "old-site" },
      fresh: { slug: "old-site" },
      directory: { slug: "old-site" },
    });

    const result = await h.service.claim(
      claimInput("old-site", { patch: { locales: ["fr-CA"], defaultLocale: "fr-CA" } }),
    );

    expect(result.domain).toEqual({ orgId: "org-1", slug: "old-site" });
    expect(h.upserts).toEqual([{ slug: "old-site", locales: ["fr-CA"], defaultLocale: "fr-CA" }]);
    expect(h.audits).toEqual([]);
    expect(h.purge).toHaveBeenCalledWith(["old-site"]);
    expect(h.directoryUpserts).toEqual([]);
  });

  it("refuses a cross-tenant claim on the tenant path before reading or writing", async () => {
    const h = harness({
      stored: { slug: null },
      fresh: { slug: null },
      directory: { slug: "new-site" },
    });

    await expect(
      h.service.claim(claimInput("new-site", { via: "tenant", actorOrgId: "org-2" })),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(h.events).toEqual([]);
  });

  it("refuses `platform` — the operator console is not a tenant", async () => {
    const h = harness({
      stored: { slug: null },
      fresh: { slug: null },
      directory: { slug: "platform" },
    });

    await expect(h.service.claim(claimInput("platform"))).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "slug" },
    });
    expect(h.upserts).toEqual([]);
    expect(h.purge).not.toHaveBeenCalled();
  });

  it("points tenant callers at PUT /api/tenants/domain and platform callers at the operator override", async () => {
    for (const directory of [{ slug: "directory-site" }, null] as const) {
      const platform = harness({
        stored: { slug: null },
        fresh: { slug: null },
        directory: directory ? { slug: directory.slug } : null,
      });
      const platformError = await platform.service
        .claim(claimInput("requested-site"))
        .catch((cause: Error) => cause);
      expect((platformError as Error).message).toContain("PUT /api/platform/tenants/org-1/domain");

      const tenant = harness({
        stored: { slug: null },
        fresh: { slug: null },
        directory: directory ? { slug: directory.slug } : null,
      });
      const tenantError = await tenant.service
        .claim(claimInput("requested-site", { via: "tenant", actorOrgId: "org-1" }))
        .catch((cause: Error) => cause);
      expect((tenantError as Error).message).toContain("PUT /api/tenants/domain");
      expect((tenantError as Error).message).not.toContain("/api/platform");
      expect(tenant.upserts).toEqual([]);
      expect(tenant.purge).not.toHaveBeenCalled();
    }
  });
});
