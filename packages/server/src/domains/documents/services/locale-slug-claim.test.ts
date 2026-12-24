import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  SiteSlugClaimer,
  TenantSettingsDTO,
  TenantSettingsStore,
  TenantSettingsUpsert,
} from "../../../kernel/documents/ports";
import { createSiteDomainService } from "../../tenant/site-domain";
import { mergeTenantSettingsData } from "../adapters/postgres";
import { DEFAULT_TENANT_AUTH } from "../tenant/auth-config";
import { createSiteLocaleSettingsService } from "./locale-settings.service";
import {
  createTenantSettingsService,
  resetTenantSettingsCacheForTests,
} from "./tenant-settings.service";

/**
 * Locale slug claims/repairs wired through the **real** site-domain chain, the real tenant-settings
 * service and an in-memory settings store.
 *
 * This is the cross-tenant and negative-cache evidence the walk defect needed:
 * - a claim writes the slug only when the settings document has none, and only the slug the tenant's
 *   directory row already holds — a different slug is refused, so a slugless tenant cannot steal
 *   another tenant's directory slug;
 * - the claim audits `tenant.slug.changed` (previousSlug: null), purges `slug:<new>` from the edge
 *   (the worker negative-caches a definite slug miss), and verifies the directory projection;
 * - `SiteDomainService.change` remains the only rename path, with its existing strictness intact.
 */
const ORG = "org-1";

function baseRow(overrides: Partial<TenantSettingsDTO> = {}): TenantSettingsDTO {
  return {
    id: "ts-1",
    orgId: ORG,
    slug: null,
    locales: [],
    defaultLocale: null,
    missingLocalePolicy: "not_found",
    seo: {},
    integrations: {},
    auth: { ...DEFAULT_TENANT_AUTH },
    branding: {},
    extensions: [],
    publishableKey: null,
    ...overrides,
  };
}

function harness(
  options: {
    row?: Partial<TenantSettingsDTO> | null;
    directorySlug?: string | null;
    otherOwners?: Record<string, string>;
  } = {},
) {
  let stored: TenantSettingsDTO | null =
    "row" in options && options.row !== null ? baseRow(options.row) : null;
  let directorySlug =
    "directorySlug" in options ? (options.directorySlug ?? null) : (stored?.slug ?? null);
  const owners = new Map<string, string>(Object.entries(options.otherOwners ?? {}));
  const directoryUpserts: Array<{ orgId: string; slug: string }> = [];
  const audits: Array<Record<string, unknown>> = [];
  const purged: string[] = [];

  const store: TenantSettingsStore = {
    async getTenantSettings() {
      return stored;
    },
    async findOrgIdByStoreSlug(slug) {
      if (stored?.slug === slug) return ORG;
      return owners.get(slug) ?? null;
    },
    async findOrgIdByOAuthConnectionId() {
      return null;
    },
    async upsertTenantSettings(orgId: string, data: TenantSettingsUpsert) {
      const base = stored ?? baseRow({ id: "ts-1", orgId });
      const merged = mergeTenantSettingsData(
        base as unknown as Record<string, unknown>,
        data as unknown as Record<string, unknown>,
      );
      stored = { ...base, ...merged, id: base.id, orgId } as TenantSettingsDTO;
      return stored;
    },
  };
  const settings = createTenantSettingsService(store);
  const directory = {
    async get(orgId: string) {
      return directorySlug === null ? null : { orgId, slug: directorySlug };
    },
    async upsert(input: { orgId: string; slug: string }) {
      directoryUpserts.push(input);
      directorySlug = input.slug;
      return input;
    },
  };
  const siteDomain = createSiteDomainService({
    settings,
    directory,
    cache: {
      assertReady: () => undefined,
      purge: async (slugs: readonly string[]) => {
        purged.push(...slugs.map((slug) => `slug:${slug}`));
        return slugs.map((slug) => `slug:${slug}`);
      },
    },
    audit: {
      async audit(input) {
        audits.unshift(input as unknown as Record<string, unknown>);
        return input;
      },
      async listAudit(orgId, subjectType, subjectId) {
        return audits
          .filter(
            (row) =>
              row.orgId === orgId &&
              (subjectType === undefined || row.subjectType === subjectType) &&
              (subjectId === undefined || row.subjectId === subjectId),
          )
          .map((row) => row as never);
      },
    },
  });
  const claimSlug: SiteSlugClaimer = async (input) => {
    const changed = await siteDomain.claim({
      orgId: input.orgId,
      actorOrgId: input.orgId,
      slug: input.slug,
      actorId: input.actor.actorId,
      actorType: input.actor.actorType,
      via: input.actor.via,
      ...(input.patch ? { patch: input.patch } : {}),
    });
    return { settings: changed.settings };
  };
  const locales = createSiteLocaleSettingsService({ listRouteRows: async () => [] }, settings, {
    claimSlug,
  });
  return {
    locales,
    settings,
    siteDomain,
    audits,
    purged,
    directoryUpserts,
    stored: () => stored,
    directorySlug: () => directorySlug,
  };
}

const serviceActor = {
  actorId: "tenant-provisioning",
  actorType: "service" as const,
  via: "platform" as const,
};
const operatorActor = {
  actorId: "operator-1",
  actorType: "user" as const,
  via: "platform" as const,
};

describe("locale slug claims through the site-domain chain", () => {
  beforeEach(() => {
    resetTenantSettingsCacheForTests();
  });
  afterEach(() => {
    resetTenantSettingsCacheForTests();
    vi.restoreAllMocks();
  });

  it("provisioning initialize claims the absent slug: settings + default, audit, slug purge, directory matches, resolvable", async () => {
    const h = harness({ row: null, directorySlug: "yogastore" });

    const result = await h.locales.initialize(
      ORG,
      { defaultLocale: "fr-CA", slug: " YogaStore " },
      serviceActor,
    );

    expect(result).toMatchObject({
      initialized: true,
      slug: "yogastore",
      settings: { locales: ["fr-CA"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" },
    });
    expect(h.stored()).toMatchObject({
      slug: "yogastore",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
    });
    expect(await h.settings.resolveStoreSlug("yogastore")).toBe(ORG);
    // The worker may have negative-cached `slug:yogastore` before the claim: the claim purges it.
    expect(h.purged).toEqual(["slug:yogastore"]);
    expect(h.audits).toHaveLength(1);
    expect(h.audits[0]).toMatchObject({
      action: "tenant.slug.changed",
      actorType: "service",
      actorId: "tenant-provisioning",
      metadata: {
        previousSlug: null,
        slug: "yogastore",
        via: "platform",
        edgeInvalidation: "requested",
        directorySync: "pending",
      },
    });
    // The directory already holds the claimed slug: it is verified, not overwritten with a second value.
    expect(h.directoryUpserts).toEqual([]);
    expect(h.directorySlug()).toBe("yogastore");
  });

  it("platform/tenant initial-set through update claims an absent slug with the locale patch in one write", async () => {
    const h = harness({ row: null, directorySlug: "yogastore" });

    const saved = await h.locales.update(
      ORG,
      {
        locales: ["fr-CA", "en-US"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "redirect",
        slug: "yogastore",
      },
      operatorActor,
    );

    expect(saved).toMatchObject({
      locales: ["fr-CA", "en-US"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    expect(h.stored()).toMatchObject({ slug: "yogastore", defaultLocale: "fr-CA" });
    expect(h.audits[0]).toMatchObject({
      action: "tenant.slug.changed",
      actorType: "user",
      actorId: "operator-1",
      metadata: { previousSlug: null, slug: "yogastore", via: "platform" },
    });
    expect(h.purged).toEqual(["slug:yogastore"]);
    expect(h.directoryUpserts).toEqual([]);
  });

  it("heals a missing slug on a configured tenant: only the slug is written, default/policy untouched, audited and purged", async () => {
    const h = harness({
      row: {
        slug: null,
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "redirect",
      },
      directorySlug: "yogastore",
    });

    const healed = await h.locales.initialize(
      ORG,
      { defaultLocale: "fr-CA", slug: "yogastore" },
      serviceActor,
    );

    expect(healed).toMatchObject({ initialized: false, slug: "yogastore" });
    expect(healed.settings).toMatchObject({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    expect(h.stored()).toMatchObject({
      slug: "yogastore",
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    expect(h.audits[0]).toMatchObject({
      action: "tenant.slug.changed",
      metadata: { previousSlug: null, slug: "yogastore" },
    });
    expect(h.purged).toEqual(["slug:yogastore"]);
  });

  it("refuses to claim another tenant's directory slug (cross-tenant ownership)", async () => {
    const h = harness({
      row: null,
      directorySlug: "org-one-site",
      otherOwners: { "other-tenant": "org-2" },
    });

    await expect(
      h.locales.initialize(ORG, { defaultLocale: "en-US", slug: "other-tenant" }, serviceActor),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining('directory holds slug "org-one-site"'),
      },
    });
    expect(h.stored()).toBeNull();
    expect(h.audits).toEqual([]);
    expect(h.purged).toEqual([]);
    expect(h.directoryUpserts).toEqual([]);
    // The other tenant's slug is untouched (still resolves to its owner).
    expect(await h.settings.resolveStoreSlug("other-tenant")).toBe("org-2");
  });

  it("refuses a slug claim when the tenant has no directory row (points at the domain endpoint)", async () => {
    const h = harness({ row: null, directorySlug: null });

    await expect(
      h.locales.update(
        ORG,
        { locales: ["en-US"], defaultLocale: "en-US", slug: "yogastore" },
        operatorActor,
      ),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining("/api/platform/tenants/org-1/domain"),
      },
    });
    expect(h.stored()).toBeNull();
    expect(h.audits).toEqual([]);
    expect(h.purged).toEqual([]);
  });

  it("refuses a locale slug repair when settings and directory disagree (no silent desync)", async () => {
    const h = harness({
      row: { slug: "old-site", locales: ["en-US"], defaultLocale: "en-US" },
      directorySlug: "other-site",
    });

    await expect(
      h.locales.update(ORG, { locales: ["en-US", "fr-CA"], slug: "old-site" }, operatorActor),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining('directory holds slug "other-site"'),
      },
    });
    expect(h.stored()).toMatchObject({ slug: "old-site", locales: ["en-US"] });
    expect(h.purged).toEqual([]);
    expect(h.audits).toEqual([]);
  });

  it("keeps rename strictness: the locale endpoint refuses a different slug, and the domain endpoint still renames", async () => {
    const h = harness({
      row: { slug: "old-site", locales: ["en-US"], defaultLocale: "en-US" },
      directorySlug: "old-site",
    });

    await expect(
      h.locales.update(ORG, { locales: ["en-US"], slug: "renamed-site" }, operatorActor),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "slug", message: expect.stringContaining("already set") },
    });
    expect(h.stored()?.slug).toBe("old-site");

    // Rename remains the site-domain's job: audited with previousSlug, both keys purged, directory synced.
    const renamed = await h.siteDomain.change({
      orgId: ORG,
      actorOrgId: ORG,
      slug: "renamed-site",
      actorId: "operator-1",
      actorType: "user",
      via: "platform",
    });
    expect(renamed.domain).toEqual({ orgId: ORG, slug: "renamed-site" });
    expect(h.stored()?.slug).toBe("renamed-site");
    expect(h.audits[0]).toMatchObject({
      action: "tenant.slug.changed",
      metadata: { previousSlug: "old-site", slug: "renamed-site", via: "platform" },
    });
    expect(h.purged).toEqual(["slug:old-site", "slug:renamed-site"]);
    expect(h.directorySlug()).toBe("renamed-site");
  });

  it("applies the shared slug rules through the chain: platform, reserved labels and bad shapes are refused without side effects", async () => {
    for (const slug of ["platform", "Platform", "admin", "Bad Slug"]) {
      const h = harness({
        row: null,
        directorySlug: slug.trim().toLowerCase(),
      });
      await expect(
        h.locales.initialize(ORG, { defaultLocale: "en-US", slug }, serviceActor),
      ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "slug" } });
      expect(h.stored()).toBeNull();
      expect(h.audits).toEqual([]);
      expect(h.purged).toEqual([]);
      expect(h.directoryUpserts).toEqual([]);
    }
  });

  it("refuses a slug already claimed by another org's settings row (uniqueness via the settings write)", async () => {
    const h = harness({
      row: null,
      // A stale/desynced directory row matching the requested slug cannot bypass the settings uniqueness claim.
      directorySlug: "taken-site",
      otherOwners: { "taken-site": "org-2" },
    });

    await expect(
      h.locales.initialize(ORG, { defaultLocale: "en-US", slug: "taken-site" }, serviceActor),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(h.stored()).toBeNull();
    expect(h.audits).toEqual([]);
    expect(h.purged).toEqual([]);
  });

  it("stale provisioning record after a rename: stored slug wins, directory match passes, re-purge, no audit/write", async () => {
    const h = harness({
      row: { slug: "renamed-site", locales: ["fr-CA"], defaultLocale: "fr-CA" },
      directorySlug: "renamed-site",
    });

    const result = await h.locales.initialize(
      ORG,
      { defaultLocale: "fr-CA", slug: "old-record-slug" },
      serviceActor,
    );

    expect(result).toMatchObject({ initialized: false, slug: "renamed-site" });
    expect(h.stored()).toMatchObject({ slug: "renamed-site", defaultLocale: "fr-CA" });
    expect(await h.settings.resolveStoreSlug("renamed-site")).toBe(ORG);
    // The legitimate rename case stays ready: the stored slug is re-converged (re-purged) against the
    // directory which already holds it; the stale record slug is ignored, never claimed.
    expect(h.purged).toEqual(["slug:renamed-site"]);
    expect(h.audits).toEqual([]);
    expect(h.directoryUpserts).toEqual([]);
    expect(await h.settings.resolveStoreSlug("old-record-slug")).toBeNull();
  });

  it("stale provisioning record with no default yet: initializes the locale while preserving the renamed slug", async () => {
    const h = harness({
      row: { slug: "renamed-site", locales: [], defaultLocale: null },
      directorySlug: "renamed-site",
    });

    const result = await h.locales.initialize(
      ORG,
      { defaultLocale: "fr-CA", slug: "old-record-slug" },
      serviceActor,
    );

    expect(result).toMatchObject({
      initialized: true,
      slug: "renamed-site",
      settings: { locales: ["fr-CA"], defaultLocale: "fr-CA" },
    });
    expect(h.stored()).toMatchObject({ slug: "renamed-site", defaultLocale: "fr-CA" });
    expect(h.purged).toEqual(["slug:renamed-site"]);
    // The slug already existed: this is an initial-set of the default plus re-convergence (repair),
    // not a new slug claim, so no second `tenant.slug.changed` audit is written.
    expect(h.audits).toEqual([]);
  });

  it("refuses a stale-record retry when a failed rename left settings and directory disagreeing", async () => {
    const h = harness({
      row: { slug: "renamed-site", locales: ["en-US"], defaultLocale: "en-US" },
      directorySlug: "old-site",
    });

    await expect(
      h.locales.initialize(ORG, { defaultLocale: "en-US", slug: "old-site" }, serviceActor),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining('directory holds slug "old-site"'),
      },
    });
    // A failed rename sync cannot slip through as ready; the operator repairs via the domain endpoint.
    expect(h.stored()).toMatchObject({ slug: "renamed-site" });
    expect(h.purged).toEqual([]);
    expect(h.audits).toEqual([]);
    const error = await h.locales
      .initialize(ORG, { defaultLocale: "en-US", slug: "old-site" }, serviceActor)
      .catch((cause: Error) => cause);
    expect((error as Error).message).toContain("/api/platform/tenants/org-1/domain");
  });

  it("refuses a stale-record retry when the tenant has no directory row", async () => {
    const h = harness({
      row: { slug: "renamed-site", locales: ["en-US"], defaultLocale: "en-US" },
      directorySlug: null,
    });

    await expect(
      h.locales.initialize(ORG, { defaultLocale: "en-US", slug: "old-site" }, serviceActor),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: {
        field: "slug",
        message: expect.stringContaining("no directory row"),
      },
    });
    expect(h.purged).toEqual([]);
    expect(h.audits).toEqual([]);
  });
});
