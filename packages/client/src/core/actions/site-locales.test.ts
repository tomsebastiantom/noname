import { adminActionSchemas } from "@noname/catalog";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";

const mocks = vi.hoisted(() => ({
  loadSiteLocales: vi.fn(),
  saveSiteLocales: vi.fn(),
  previewDefaultLocale: vi.fn(),
  migrateDefaultLocale: vi.fn(),
}));

const contentEntriesMock = vi.hoisted(() => ({
  listEnabledContentLocales: vi.fn(),
}));

vi.mock("../../documents/site-locales", () => mocks);
vi.mock("../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../documents/content-entries")>();
  return {
    ...actual,
    listEnabledContentLocales: contentEntriesMock.listEnabledContentLocales,
  };
});

import { siteLocaleActions } from "./site-locales";

const SETTINGS = {
  locales: ["en-US", "fr-CA"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
};

const PREVIEW = {
  currentDefaultLocale: "en-US",
  targetDefaultLocale: "fr-CA",
  digest: "digest",
  counts: {
    totalRoutes: 2,
    defaultRoutesPrefixed: 1,
    targetRoutesPromoted: 1,
    routesUnchanged: 0,
    unprefixedUrlsReplaced: 1,
    unprefixedUrlsBecomingMissing: 0,
    conflicts: 0,
  },
  changes: [
    {
      routeId: "r-en",
      path: "/about",
      locale: "en-US",
      currentUrl: "/about",
      nextUrl: "/en-us/about",
      change: "default_prefixed" as const,
    },
  ],
  changesTruncated: false,
  conflicts: [],
};

function harness() {
  const writes = new Map<string, unknown>();
  return {
    writes,
    setState: (path: string, value: unknown) => {
      writes.set(path, value);
    },
  };
}

beforeEach(() => {
  mocks.loadSiteLocales.mockReset();
  mocks.saveSiteLocales.mockReset();
  mocks.previewDefaultLocale.mockReset();
  mocks.migrateDefaultLocale.mockReset();
  contentEntriesMock.listEnabledContentLocales.mockReset();
});

describe("site locale action handlers", () => {
  it("loads the route-admin locales through an action", async () => {
    contentEntriesMock.listEnabledContentLocales.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
    });
    const { writes, setState } = harness();

    await siteLocaleActions.loadRoutingLocales({}, setState);

    expect(contentEntriesMock.listEnabledContentLocales).toHaveBeenCalled();
    expect(writes.get(ADMIN_STATE.routingLocales.loaded)).toMatchObject({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
    });
    expect(writes.get(ADMIN_STATE.routingLocales.loading)).toBe(false);
  });

  it("loads the tenant settings with loadedAt and the platform org id", async () => {
    mocks.loadSiteLocales.mockResolvedValue(SETTINGS);
    const { writes, setState } = harness();

    await siteLocaleActions.loadSiteLocales({ orgId: "org-2" }, setState);

    expect(mocks.loadSiteLocales).toHaveBeenCalledWith("org-2");
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      ...SETTINGS,
      orgId: "org-2",
    });
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toEqual(
      expect.objectContaining({ loadedAt: expect.any(Number) }),
    );
    expect(writes.get(ADMIN_STATE.siteLocales.loading)).toBe(false);
    expect(writes.get(ADMIN_STATE.siteLocales.error)).toBeNull();
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
  });

  it("loads its own tenant through the tenant route when no org id is bound", async () => {
    mocks.loadSiteLocales.mockResolvedValue(SETTINGS);
    const { writes, setState } = harness();

    await siteLocaleActions.loadSiteLocales({}, setState);

    expect(mocks.loadSiteLocales).toHaveBeenCalledWith(null);
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({ orgId: null });
  });

  it("ignores a slow load that a newer tenant request superseded", async () => {
    let resolveFirst: ((value: typeof SETTINGS) => void) | undefined;
    mocks.loadSiteLocales
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirst = resolve;
          }),
      )
      .mockResolvedValueOnce({ ...SETTINGS, defaultLocale: "fr-CA" });
    const { writes, setState } = harness();

    const first = siteLocaleActions.loadSiteLocales({ orgId: "org-a" }, setState);
    await siteLocaleActions.loadSiteLocales({ orgId: "org-b" }, setState);
    resolveFirst?.(SETTINGS);
    await first;

    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      orgId: "org-b",
      defaultLocale: "fr-CA",
    });
    expect(writes.get(ADMIN_STATE.siteLocales.loading)).toBe(false);
  });

  it("writes a load failure to state and clears the previous settings", async () => {
    mocks.loadSiteLocales.mockRejectedValue(new Error("network down"));
    const { writes, setState } = harness();

    await siteLocaleActions.loadSiteLocales({}, setState);

    expect(writes.get(ADMIN_STATE.siteLocales.error)).toContain("network down");
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toBeNull();
    expect(writes.get(ADMIN_STATE.siteLocales.loading)).toBe(false);
  });

  it("saves locales/policy, writes the saved settings and clears the preview", async () => {
    mocks.saveSiteLocales.mockResolvedValue({
      ...SETTINGS,
      locales: ["en-US", "fr-CA", "de-DE"],
      missingLocalePolicy: "not_found",
    });
    const { writes, setState } = harness();

    await siteLocaleActions.saveSiteLocales(
      {
        orgId: "org-2",
        locales: ["en-US", "fr-CA", "de-DE"],
        missingLocalePolicy: "not_found",
      },
      setState,
    );

    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      {
        locales: ["en-US", "fr-CA", "de-DE"],
        missingLocalePolicy: "not_found",
      },
      "org-2",
    );
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      locales: ["en-US", "fr-CA", "de-DE"],
      missingLocalePolicy: "not_found",
      orgId: "org-2",
    });
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toEqual(
      expect.objectContaining({ loadedAt: expect.any(Number) }),
    );
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
    expect(writes.get(ADMIN_STATE.siteLocales.migrationStale)).toBe(false);
  });

  it("throws a save failure so useCatalogSubmit can surface it", async () => {
    mocks.saveSiteLocales.mockRejectedValue(new Error("save refused"));
    const { setState } = harness();

    await expect(
      siteLocaleActions.saveSiteLocales(
        { locales: ["en-US"], missingLocalePolicy: "redirect" },
        setState,
      ),
    ).rejects.toThrow("save refused");
  });

  it("forwards defaultLocale only when the caller sends an initial set", async () => {
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    const { writes, setState } = harness();

    await siteLocaleActions.saveSiteLocales(
      {
        orgId: "org-2",
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
      },
      setState,
    );

    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      { locales: ["fr-CA"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" },
      "org-2",
    );
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      orgId: "org-2",
    });
  });

  it("loads an unconfigured tenant's nullable default without inventing one", async () => {
    mocks.loadSiteLocales.mockResolvedValue({
      locales: [],
      defaultLocale: null,
      missingLocalePolicy: "not_found",
      repairNotes: ["No explicit default language is configured."],
    });
    const { writes, setState } = harness();

    await siteLocaleActions.loadSiteLocales({}, setState);

    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      locales: [],
      defaultLocale: null,
      missingLocalePolicy: "not_found",
      repairNotes: ["No explicit default language is configured."],
      orgId: null,
    });
  });

  it("previews the migration into shared state and forwards the org id", async () => {
    mocks.previewDefaultLocale.mockResolvedValue(PREVIEW);
    const { writes, setState } = harness();

    await siteLocaleActions.previewDefaultLocaleMigration(
      { orgId: "org-2", defaultLocale: "fr-CA" },
      setState,
    );

    expect(mocks.previewDefaultLocale).toHaveBeenCalledWith("fr-CA", "org-2");
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toEqual(PREVIEW);
    expect(writes.get(ADMIN_STATE.siteLocales.migrationStale)).toBe(false);
  });

  it("throws a preview failure instead of leaving the old preview on screen", async () => {
    mocks.previewDefaultLocale.mockRejectedValue(new Error("preview refused"));
    const { writes, setState } = harness();

    await expect(
      siteLocaleActions.previewDefaultLocaleMigration({ defaultLocale: "fr-CA" }, setState),
    ).rejects.toThrow("preview refused");
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
  });

  it("applies the migration with the digest, writes the saved settings and clears the preview", async () => {
    mocks.migrateDefaultLocale.mockResolvedValue({ ...SETTINGS, defaultLocale: "fr-CA" });
    const { writes, setState } = harness();

    await siteLocaleActions.applyDefaultLocaleMigration(
      { orgId: "org-2", defaultLocale: "fr-CA", digest: "digest" },
      setState,
    );

    expect(mocks.migrateDefaultLocale).toHaveBeenCalledWith(
      { defaultLocale: "fr-CA", digest: "digest" },
      "org-2",
    );
    expect(writes.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      defaultLocale: "fr-CA",
      orgId: "org-2",
    });
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
  });

  it("marks a stale-preview 409 and still throws so the submit hook reports it", async () => {
    const stale = new ApiFailureError("preview is stale", "CONFLICT", 409);
    mocks.migrateDefaultLocale.mockRejectedValue(stale);
    const { writes, setState } = harness();

    await expect(
      siteLocaleActions.applyDefaultLocaleMigration(
        { defaultLocale: "fr-CA", digest: "digest" },
        setState,
      ),
    ).rejects.toBe(stale);
    expect(writes.get(ADMIN_STATE.siteLocales.migrationStale)).toBe(true);
    expect(writes.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
  });

  it("does not mark a non-409 apply failure as stale", async () => {
    mocks.migrateDefaultLocale.mockRejectedValue(
      new ApiFailureError("not allowed", "FORBIDDEN", 403),
    );
    const { writes, setState } = harness();

    await expect(
      siteLocaleActions.applyDefaultLocaleMigration(
        { defaultLocale: "fr-CA", digest: "digest" },
        setState,
      ),
    ).rejects.toThrow("not allowed");
    expect(writes.get(ADMIN_STATE.siteLocales.migrationStale)).toBe(false);
  });

  it("is declared in the catalog action vocabulary", () => {
    const declared = new Set(Object.keys(adminActionSchemas));
    expect(Object.keys(siteLocaleActions).filter((name) => !declared.has(name))).toEqual([]);
  });

  it("declares defaultLocale on saveSiteLocales for initial sets and rejects a blank one", () => {
    const params = adminActionSchemas.saveSiteLocales.params;
    expect(params.safeParse({ locales: ["fr-CA"], missingLocalePolicy: "not_found" }).success).toBe(
      true,
    );
    expect(
      params.safeParse({
        locales: ["fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
      }).success,
    ).toBe(true);
    expect(
      params.safeParse({
        locales: ["fr-CA"],
        defaultLocale: "",
        missingLocalePolicy: "not_found",
      }).success,
    ).toBe(false);
    expect(adminActionSchemas.saveSiteLocales.description).toContain("initial default");
  });
});
