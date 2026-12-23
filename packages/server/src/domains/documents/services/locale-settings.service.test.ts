import { describe, expect, it } from "vitest";
import type { DocumentDTO, TenantSettingsService } from "../../../kernel/documents/ports";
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
    locales?: string[];
    defaultLocale?: string;
    missingLocalePolicy?: "redirect" | "not_found";
    routes?: DocumentDTO[];
    contentByLocale?: Record<string, number>;
  } = {},
) {
  let stored = {
    id: "settings-1",
    orgId: ORG,
    slug: null,
    locales: initial.locales ?? ["en-US", "fr-CA"],
    defaultLocale: initial.defaultLocale ?? "en-US",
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
  const settings = {
    get: async () => stored,
    getFresh: async () => stored,
    upsert: async (_orgId: string, data: Record<string, unknown>) => {
      lastUpsert = data;
      stored = { ...stored, ...data } as typeof stored;
      return stored;
    },
  } as unknown as TenantSettingsService;
  const storage = {
    async listRouteRows() {
      return [...rows.values()].map((entry) => ({
        ...entry,
        cursorUpdatedAt: String(entry.updatedAt.getTime() * 1000),
      }));
    },
  };
  return {
    locales: createSiteLocaleSettingsService(storage, settings, {
      countPublishedContentByLocale: async (_orgId, locale) =>
        initial.contentByLocale?.[locale] ?? 0,
    }),
    settings,
    lastUpsert: () => lastUpsert,
    rows,
    setLocales: (locales: string[]) => {
      stored = { ...stored, locales };
    },
    setDefaultLocale: (defaultLocale: string) => {
      stored = { ...stored, defaultLocale };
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

    expect(settings.locales).toEqual(["en-US", "fr-CA", "de-DE"]);
    expect(settings.defaultLocale).toBe("de-DE");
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
