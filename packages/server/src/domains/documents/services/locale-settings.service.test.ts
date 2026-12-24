import { describe, expect, it } from "vitest";
import type {
  DocumentDTO,
  SiteSlugClaimer,
  SiteSlugClaimInput,
  TenantSettingsService,
  TenantSettingsView,
} from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import { documentRow, ORG } from "../test-helpers";
import { createSiteLocaleSettingsService } from "./locale-settings.service";

function route(
  id: string,
  data: { path: string; locale: string },
  patch: Partial<DocumentDTO> = {},
): DocumentDTO {
  return {
    ...documentRow(id, "route", ORG),
    status: "published",
    data: { layoutRef: "home", contentRef: null, ...data },
    ...patch,
  };
}

function harness(
  initial: {
    slug?: string | null;
    locales?: string[];
    defaultLocale?: string | null;
    missingLocalePolicy?: "redirect" | "not_found";
    routes?: DocumentDTO[];
    contentByLocale?: Record<string, number>;
  } = {},
  options: { claimSlug?: SiteSlugClaimer; wireClaimer?: boolean } = {},
) {
  let stored = {
    id: "settings-1",
    orgId: ORG,
    slug: "slug" in initial ? (initial.slug ?? null) : null,
    locales: initial.locales ?? ["en-US", "fr-CA"],
    defaultLocale: "defaultLocale" in initial ? (initial.defaultLocale ?? null) : "en-US",
    missingLocalePolicy: initial.missingLocalePolicy ?? "not_found",
    seo: {},
    integrations: {},
    auth: { providers: [], idpIds: {}, allowPassword: true },
    branding: {},
    extensions: [],
    publishableKey: null,
  };
  const rows = new Map((initial.routes ?? []).map((entry) => [entry.id, entry]));
  let lastUpsert: Record<string, unknown> | null = null;
  const claimCalls: SiteSlugClaimInput[] = [];
  const settings = {
    get: async () => stored,
    getFresh: async () => stored,
    upsert: async (_orgId: string, data: Record<string, unknown>) => {
      lastUpsert = data;
      stored = { ...stored, ...data } as typeof stored;
      return stored;
    },
  } as unknown as TenantSettingsService;
  /**
   * The locale service never writes a slug itself: it calls the site-domain claimer (audit + edge
   * purge + directory check/sync). This fake applies the claimer's single upsert so the existing
   * assertions on the written payload still hold; the real chain is exercised by
   * `locale-slug-claim.test.ts`.
   */
  const claimSlug: SiteSlugClaimer =
    options.claimSlug ??
    (async (input) => {
      claimCalls.push(input);
      const patch = input.patch ?? {};
      if (Object.keys(patch).length > 0 || stored.slug === null) {
        const data = { ...patch, slug: input.slug };
        lastUpsert = data;
        stored = { ...stored, ...data } as typeof stored;
      }
      return { settings: stored as unknown as TenantSettingsView };
    });
  const storage = {
    async listRouteRows() {
      return [...rows.values()].map((entry) => ({
        ...entry,
        cursorUpdatedAt: String(entry.updatedAt.getTime() * 1000),
      }));
    },
  };
  const wireClaimer = options.wireClaimer !== false;
  return {
    locales: createSiteLocaleSettingsService(storage, settings, {
      countPublishedContentByLocale: async (_orgId, locale) =>
        initial.contentByLocale?.[locale] ?? 0,
      ...(wireClaimer ? { claimSlug } : {}),
    }),
    settings,
    claimCalls: () => claimCalls,
    lastUpsert: () => lastUpsert,
    rows,
    setLocales: (locales: string[]) => {
      stored = { ...stored, locales };
    },
    setDefaultLocale: (defaultLocale: string | null) => {
      stored = { ...stored, defaultLocale };
    },
    setSlug: (slug: string | null) => {
      stored = { ...stored, slug };
    },
  };
}

describe("site locale settings", () => {
  it("adds canonical locales and changes the missing-page policy without moving the default", async () => {
    const h = harness();

    const saved = await h.locales.update(ORG, {
      locales: ["en-US", "fr-ca", "de-de"],
      missingLocalePolicy: "not_found",
    });

    expect(saved).toMatchObject({
      locales: ["en-US", "fr-CA", "de-DE"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    expect(h.lastUpsert()).toEqual({
      locales: ["en-US", "fr-CA", "de-DE"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
  });

  it("refuses invalid tags, an empty list and removing the default locale", async () => {
    const h = harness();

    await expect(
      h.locales.update(ORG, { locales: ["en-US", "not a locale"] }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(h.locales.update(ORG, { locales: [] })).rejects.toBeInstanceOf(ValidationError);
    await expect(h.locales.update(ORG, { locales: ["fr-CA"] })).rejects.toMatchObject({
      details: { field: "locales" },
    });
    await expect(
      h.locales.update(ORG, { locales: ["en-US"], missingLocalePolicy: "bogus" as never }),
    ).rejects.toMatchObject({ details: { field: "missingLocalePolicy" } });
  });

  it("reports the live route and content impact for each enabled locale", async () => {
    const h = harness({
      routes: [
        route("en-1", { path: "/about", locale: "en-US" }),
        route("fr-1", { path: "/a-propos", locale: "fr-CA" }),
        route("fr-draft", { path: "/brouillon", locale: "fr-CA" }, { status: "draft" }),
      ],
      contentByLocale: { "fr-CA": 3 },
    });

    const settings = await h.locales.read(ORG);

    expect(settings.usage).toEqual({
      "en-US": { routes: 1, contentEntries: 0 },
      "fr-CA": { routes: 1, contentEntries: 3 },
    });
  });

  it("reports invalid stored locale configuration instead of silently repairing it", async () => {
    const h = harness({
      locales: ["en-US", "not a locale", "fr-ca", "fr-CA"],
      defaultLocale: "de-DE",
      missingLocalePolicy: "bogus" as never,
    });

    const settings = await h.locales.read(ORG);

    // The configured read never synthesises a default: `de-DE` was stored but not enabled, so no
    // default is configured until an explicit initial-set/migration writes one.
    expect(settings.locales).toEqual(["en-US", "fr-CA"]);
    expect(settings.defaultLocale).toBeNull();
    expect(settings.missingLocalePolicy).toBe("not_found");
    expect(settings.repairNotes).toEqual(
      expect.arrayContaining([
        expect.stringContaining("Invalid locale tag"),
        expect.stringContaining("Duplicate locale"),
        expect.stringContaining("unknown missing-page policy"),
        expect.stringContaining("default locale de-DE was not enabled"),
      ]),
    );
  });

  it("reports an unconfigured tenant as defaultLocale null without inventing a default", async () => {
    const h = harness({ locales: ["en-US"], defaultLocale: null });
    const settings = await h.locales.read(ORG);
    expect(settings.locales).toEqual(["en-US"]);
    expect(settings.defaultLocale).toBeNull();
    expect(settings.repairNotes ?? []).not.toEqual(
      expect.arrayContaining([expect.stringContaining("no default")]),
    );
  });

  it("initializes only an unconfigured tenant and is idempotent for retries", async () => {
    const h = harness({ locales: [], defaultLocale: null });

    const first = await h.locales.initialize(ORG, { defaultLocale: "fr-ca" });
    expect(first.initialized).toBe(true);
    expect(first.settings).toMatchObject({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    expect(h.lastUpsert()).toEqual({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    // A retry (or a different choice) never overwrites a configured default.
    const second = await h.locales.initialize(ORG, { defaultLocale: "de-DE" });
    expect(second.initialized).toBe(false);
    expect(second.settings.defaultLocale).toBe("fr-CA");
  });

  it("initializes through update only when no default exists, requiring defaultLocale there", async () => {
    const h = harness({ locales: [], defaultLocale: null });
    await expect(h.locales.update(ORG, { locales: ["fr-CA"] })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "defaultLocale" },
    });

    const saved = await h.locales.update(ORG, {
      locales: ["fr-CA", "en-US"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    expect(saved).toMatchObject({
      locales: ["fr-CA", "en-US"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
  });

  it("preserves a stored missing-locale policy on initialize (initial-set writes the default, not the policy)", async () => {
    // A tenant that stored `redirect` but has no default yet is still the tenant's policy choice: an
    // initial-set (provisioning/seed/platform repair) must not silently flip it to the platform default.
    const h = harness({ locales: [], defaultLocale: null, missingLocalePolicy: "redirect" });

    const result = await h.locales.initialize(ORG, { defaultLocale: "fr-CA" });

    expect(result.initialized).toBe(true);
    expect(result.settings).toMatchObject({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    expect(h.lastUpsert()).toEqual({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
  });

  it("preserves a stored missing-locale policy on initial-set through update, unless explicitly supplied", async () => {
    const redirect = harness({ locales: [], defaultLocale: null, missingLocalePolicy: "redirect" });
    const kept = await redirect.locales.update(ORG, {
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
    });
    expect(kept.missingLocalePolicy).toBe("redirect");
    expect(redirect.lastUpsert()).toMatchObject({ missingLocalePolicy: "redirect" });

    const explicit = harness({ locales: [], defaultLocale: null, missingLocalePolicy: "redirect" });
    const overridden = await explicit.locales.update(ORG, {
      locales: ["en-US"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    expect(overridden.missingLocalePolicy).toBe("not_found");
  });

  it("writes the public slug with the explicit default in one upsert when the settings have no slug", async () => {
    const h = harness({ slug: null, locales: [], defaultLocale: null });

    const result = await h.locales.initialize(ORG, { defaultLocale: "fr-ca", slug: "yogastore" });

    expect(result).toMatchObject({ initialized: true, slug: "yogastore" });
    expect(result.settings).toMatchObject({ locales: ["fr-CA"], defaultLocale: "fr-CA" });
    // One write: the slug and the explicit default land in the same settings upsert.
    expect(h.lastUpsert()).toEqual({
      slug: "yogastore",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    // The slug is claimed through the site-domain chain (audit/purge/directory), not written directly.
    expect(h.claimCalls()).toEqual([
      {
        orgId: ORG,
        slug: "yogastore",
        actor: { actorId: "locale-settings", actorType: "service", via: "platform" },
        patch: {
          locales: ["fr-CA"],
          defaultLocale: "fr-CA",
          missingLocalePolicy: "not_found",
        },
      },
    ]);
  });

  it("never overwrites an existing slug or configured default on initialize (idempotent retry)", async () => {
    const h = harness({ slug: "existing-site", locales: [], defaultLocale: null });

    const first = await h.locales.initialize(ORG, {
      defaultLocale: "fr-CA",
      slug: "new-slug",
    });
    expect(first).toMatchObject({ initialized: true, slug: "existing-site" });
    // The claimer is given the stored slug (never the record's older value), so the rename is
    // preserved while the directory/edge state is still verified/re-converged.
    expect(h.claimCalls()).toEqual([
      {
        orgId: ORG,
        slug: "existing-site",
        actor: { actorId: "locale-settings", actorType: "service", via: "platform" },
        patch: {
          locales: ["fr-CA"],
          defaultLocale: "fr-CA",
          missingLocalePolicy: "not_found",
        },
      },
    ]);
    expect(h.lastUpsert()).toEqual({
      slug: "existing-site",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    // Second run (provisioning retry) with another default/slug: nothing is rewritten; the stored
    // slug is re-converged through the claimer (repair/re-purge) without a second write.
    const second = await h.locales.initialize(ORG, { defaultLocale: "de-DE", slug: "other-slug" });
    expect(second).toMatchObject({ initialized: false, slug: "existing-site" });
    expect(second.settings.defaultLocale).toBe("fr-CA");
    expect(h.lastUpsert()).toEqual({
      slug: "existing-site",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    expect(h.claimCalls()).toHaveLength(2);
    expect(h.claimCalls()[1]).toMatchObject({ slug: "existing-site" });
    expect(h.claimCalls()[1]?.patch).toBeUndefined();
  });

  it("heals a missing slug on a configured tenant through initialize, touching only the slug", async () => {
    const h = harness({
      slug: null,
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });

    const healed = await h.locales.initialize(ORG, { defaultLocale: "fr-CA", slug: "yogastore" });

    expect(healed).toMatchObject({ initialized: false, slug: "yogastore" });
    expect(healed.settings).toMatchObject({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    // The configured default/locales/policy are not echoed or changed; only the missing slug is written.
    expect(h.lastUpsert()).toEqual({ slug: "yogastore" });
    expect(h.claimCalls()).toEqual([
      {
        orgId: ORG,
        slug: "yogastore",
        actor: { actorId: "locale-settings", actorType: "service", via: "platform" },
      },
    ]);
  });

  it("writes a missing slug during initial-set through update, and never overwrites an existing one", async () => {
    const fresh = harness({ slug: null, locales: [], defaultLocale: null });
    await fresh.locales.update(ORG, {
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      slug: "yogastore",
    });
    expect(fresh.lastUpsert()).toEqual({
      slug: "yogastore",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    const existing = harness({ slug: "existing-site", locales: [], defaultLocale: null });
    // A stored slug is never renamed here: a different value is refused (the site-domain endpoint owns
    // renames), so the initial-set write lands without touching the slug.
    await expect(
      existing.locales.update(ORG, {
        locales: ["en-US"],
        defaultLocale: "en-US",
        slug: "different-site",
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "slug" } });
    expect(existing.lastUpsert()).toBeNull();

    // Re-sending the stored slug is idempotent and initializes the default.
    await existing.locales.update(ORG, {
      locales: ["en-US"],
      defaultLocale: "en-US",
      slug: "existing-site",
    });
    expect(existing.lastUpsert()).toEqual({
      locales: ["en-US"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
      slug: "existing-site",
    });
  });

  it("refuses a slug change through update when a slug is already stored, and accepts re-sending it", async () => {
    const h = harness({ slug: "existing-site" });

    await expect(
      h.locales.update(ORG, { locales: ["en-US", "fr-CA"], slug: "other-site" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "slug" } });
    expect(h.lastUpsert()).toBeNull();

    const same = await h.locales.update(ORG, {
      locales: ["en-US", "fr-CA"],
      slug: "existing-site",
    });
    expect(same.defaultLocale).toBe("en-US");
    expect(h.lastUpsert()).toEqual({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
      slug: "existing-site",
    });
  });

  it("heals a missing slug on a configured tenant through update in the same locale upsert", async () => {
    const h = harness({ slug: null, locales: ["en-US"], defaultLocale: "en-US" });

    await h.locales.update(ORG, { locales: ["en-US", "fr-CA"], slug: "yogastore" });

    expect(h.lastUpsert()).toEqual({
      slug: "yogastore",
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
  });

  it("re-converges a stored slug equal to the input through the claimer (retry re-purges the edge key)", async () => {
    const h = harness({
      slug: "yogastore",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
    });

    const result = await h.locales.initialize(ORG, { defaultLocale: "fr-CA", slug: "yogastore" });

    expect(result).toMatchObject({ initialized: false, slug: "yogastore" });
    expect(h.claimCalls()).toHaveLength(1);
    expect(h.claimCalls()[0]).toMatchObject({
      orgId: ORG,
      slug: "yogastore",
      actor: { actorId: "locale-settings", actorType: "service", via: "platform" },
    });
    expect(h.claimCalls()[0]?.patch).toBeUndefined();
    // No second write: the repair branch purges/syncs through the claimer only.
    expect(h.lastUpsert()).toBeNull();
  });

  it("preserves a stored slug that differs from the provisioning record's slug on initialize", async () => {
    const h = harness({
      slug: "renamed-site",
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
    });

    const result = await h.locales.initialize(ORG, {
      defaultLocale: "fr-CA",
      slug: "old-record-slug",
    });

    expect(result).toMatchObject({ initialized: false, slug: "renamed-site" });
    // The stored slug is still re-converged against the directory (so a failed rename sync cannot
    // slip through as ready), but the record's older slug never replaces it.
    expect(h.claimCalls()).toEqual([
      {
        orgId: ORG,
        slug: "renamed-site",
        actor: { actorId: "locale-settings", actorType: "service", via: "platform" },
      },
    ]);
    expect(h.lastUpsert()).toBeNull();
  });

  it("refuses a slug write when no site-domain claimer is wired (never a second slug writer)", async () => {
    const h = harness({ slug: null, locales: [], defaultLocale: null }, { wireClaimer: false });

    await expect(
      h.locales.initialize(ORG, { defaultLocale: "en-US", slug: "yogastore" }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(h.lastUpsert()).toBeNull();
  });

  it("refuses a default change through update and keeps the guided migration as the only path", async () => {
    const h = harness();
    await expect(
      h.locales.update(ORG, { locales: ["en-US", "fr-CA"], defaultLocale: "fr-CA" }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "defaultLocale" } });
    // Re-sending the current default is an idempotent update, not a change.
    const saved = await h.locales.update(ORG, {
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
    });
    expect(saved.defaultLocale).toBe("en-US");
  });

  it("validates supported site locales for new choices while keepable legacy tags remain allowed", async () => {
    const h = harness({ locales: ["en-US", "sv-SE"], defaultLocale: "en-US" });

    // Keeping the already-stored `sv-SE` while adding a supported locale is allowed (no backfill).
    await expect(
      h.locales.update(ORG, { locales: ["en-US", "sv-SE", "fr-CA"] }),
    ).resolves.toMatchObject({ locales: ["en-US", "sv-SE", "fr-CA"] });
    // A brand-new unsupported tag is refused.
    await expect(
      h.locales.update(ORG, { locales: ["en-US", "sv-SE", "nb-NO"] }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR", details: { field: "locales" } });
    await expect(h.locales.update(ORG, { locales: ["en-US", "xx-YY"] })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "locales" },
    });
    // A migration target is a new choice too: a stored-but-unsupported tag cannot be promoted.
    await expect(h.locales.previewDefaultLocale(ORG, "sv-SE")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "defaultLocale" },
    });
  });

  it("refuses initial-set validation for an unsupported default or bad policy", async () => {
    const h = harness({ locales: [], defaultLocale: null });
    await expect(h.locales.initialize(ORG, { defaultLocale: "sv-SE" })).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "defaultLocale" },
    });
    await expect(
      h.locales.initialize(ORG, {
        defaultLocale: "fr-CA",
        locales: ["fr-CA"],
        missingLocalePolicy: "bogus" as never,
      }),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "missingLocalePolicy" },
    });
  });

  it("refuses a migration preview for an unconfigured tenant instead of guessing a default", async () => {
    const h = harness({ locales: ["en-US"], defaultLocale: null });
    await expect(h.locales.previewDefaultLocale(ORG, "en-US")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      details: { field: "defaultLocale" },
    });
  });

  it("refuses enabling a prefix that an existing default-locale path already uses", async () => {
    const h = harness({
      routes: [route("legacy-prefixed", { path: "/es-es/old", locale: "en-US" })],
    });

    await expect(
      h.locales.update(ORG, { locales: ["en-US", "fr-CA", "es-ES"] }),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it("refuses a locale save when a default route already carries a reserved prefix", async () => {
    const h = harness({
      routes: [route("legacy-default-prefix", { path: "/en-us/old", locale: "en-US" })],
    });

    await expect(h.locales.update(ORG, { locales: ["en-US", "fr-CA"] })).rejects.toBeInstanceOf(
      ConflictError,
    );
  });

  it("previews every URL role change, the switched URLs and the ones that become missing", async () => {
    const h = harness({
      routes: [
        route("en-about", { path: "/about", locale: "en-US" }),
        route("en-only", { path: "/only-english", locale: "en-US" }),
        route("fr-about", { path: "/about", locale: "fr-CA" }),
        route("fr-a-propos", { path: "/a-propos", locale: "fr-CA" }),
        route("de-contact", { path: "/contact", locale: "de-DE" }),
      ],
      locales: ["en-US", "fr-CA", "de-DE"],
    });

    const preview = await h.locales.previewDefaultLocale(ORG, "fr-CA");

    expect(preview.currentDefaultLocale).toBe("en-US");
    expect(preview.targetDefaultLocale).toBe("fr-CA");
    expect(preview.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(preview.counts).toEqual({
      totalRoutes: 5,
      defaultRoutesPrefixed: 2,
      targetRoutesPromoted: 2,
      routesUnchanged: 1,
      unprefixedUrlsReplaced: 1,
      unprefixedUrlsBecomingMissing: 1,
      conflicts: 0,
    });
    expect(preview.changes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          routeId: "en-about",
          currentUrl: "/about",
          nextUrl: "/en-us/about",
          change: "default_prefixed",
        }),
        expect.objectContaining({
          routeId: "fr-about",
          currentUrl: "/fr-ca/about",
          nextUrl: "/about",
          change: "target_promoted",
        }),
      ]),
    );
    expect(preview.changesTruncated).toBe(false);
    expect(preview.conflicts).toHaveLength(0);
  });

  it("names target routes whose path would be captured by a reserved prefix", async () => {
    const h = harness({
      routes: [
        route("target-own-prefix", { path: "/fr-ca/legacy", locale: "fr-CA" }),
        route("target-old-default-prefix", { path: "/en-us/legacy", locale: "fr-CA" }),
      ],
    });

    const preview = await h.locales.previewDefaultLocale(ORG, "fr-CA");

    expect(preview.conflicts.map((conflict) => conflict.routeId)).toEqual(
      expect.arrayContaining(["target-own-prefix", "target-old-default-prefix"]),
    );
    expect(preview.counts.conflicts).toBe(2);
  });

  it("applies the migration only with the reviewed digest, then serves the new default", async () => {
    const h = harness({
      routes: [
        route("en-about", { path: "/about", locale: "en-US" }),
        route("fr-about", { path: "/about", locale: "fr-CA" }),
      ],
    });
    const preview = await h.locales.previewDefaultLocale(ORG, "fr-CA");

    await expect(
      h.locales.migrateDefaultLocale(ORG, { defaultLocale: "fr-CA", digest: "stale" }),
    ).rejects.toBeInstanceOf(ConflictError);
    const saved = await h.locales.migrateDefaultLocale(ORG, {
      defaultLocale: "fr-CA",
      digest: preview.digest,
    });

    expect(saved.defaultLocale).toBe("fr-CA");
    expect(saved.locales).toEqual(["en-US", "fr-CA"]);
    expect((await h.locales.read(ORG)).defaultLocale).toBe("fr-CA");
  });

  it("refuses a migration with prefix conflicts even when the digest is current", async () => {
    const h = harness({
      routes: [route("target-own-prefix", { path: "/fr-ca/legacy", locale: "fr-CA" })],
    });
    const preview = await h.locales.previewDefaultLocale(ORG, "fr-CA");

    await expect(
      h.locales.migrateDefaultLocale(ORG, {
        defaultLocale: "fr-CA",
        digest: preview.digest,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
