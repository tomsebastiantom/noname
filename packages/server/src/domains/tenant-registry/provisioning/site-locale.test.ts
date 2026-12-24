import { describe, expect, it, vi } from "vitest";
import type { SiteLocaleSettingsService } from "../../../kernel/documents/ports";
import { createSiteLocaleInitializer } from "./site-locale";

/**
 * The `site_locale` step's adapter: it must hand the locale service the record's slug alongside the
 * explicit default, preserve a configured default on legacy rows, and refuse to report the step done
 * unless both a default and a slug are stored (a ready, slug-less tenant is unresolvable by hostname).
 */
function service(options: {
  current?: { defaultLocale: string | null } | null;
  initialized?: {
    settings: { defaultLocale: string | null };
    initialized: boolean;
    slug: string | null;
  };
}) {
  const initialize = vi.fn(
    async () =>
      options.initialized ?? {
        settings: { defaultLocale: "fr-CA" },
        initialized: true,
        slug: "yogastore",
      },
  );
  const read = vi.fn(async () => ({ defaultLocale: options.current?.defaultLocale ?? null }));
  return {
    siteLocales: { read, initialize } as unknown as SiteLocaleSettingsService,
    read,
    initialize,
  };
}

describe("createSiteLocaleInitializer", () => {
  it("initializes the explicit default and writes the slug in the same call", async () => {
    const h = service({
      initialized: {
        settings: { defaultLocale: "fr-CA" },
        initialized: true,
        slug: "yogastore",
      },
    });
    const initializer = createSiteLocaleInitializer(h.siteLocales);

    await expect(
      initializer("org-1", { defaultLocale: "fr-CA", slug: "yogastore" }),
    ).resolves.toEqual({ defaultLocale: "fr-CA", initialized: true, slug: "yogastore" });
    expect(h.initialize).toHaveBeenCalledWith(
      "org-1",
      { defaultLocale: "fr-CA", slug: "yogastore" },
      { actorId: "tenant-provisioning", actorType: "service", via: "platform" },
    );
    expect(h.read).not.toHaveBeenCalled();
  });

  it("lets a legacy record continue only when an explicit default already exists, healing a missing slug", async () => {
    const h = service({
      current: { defaultLocale: "en-US" },
      initialized: {
        settings: { defaultLocale: "en-US" },
        initialized: false,
        slug: "legacy-site",
      },
    });
    const initializer = createSiteLocaleInitializer(h.siteLocales);

    await expect(
      initializer("org-legacy", { defaultLocale: null, slug: "legacy-site" }),
    ).resolves.toEqual({ defaultLocale: "en-US", initialized: false, slug: "legacy-site" });
    expect(h.read).toHaveBeenCalledWith("org-legacy");
    expect(h.initialize).toHaveBeenCalledWith(
      "org-legacy",
      { defaultLocale: "en-US", slug: "legacy-site" },
      { actorId: "tenant-provisioning", actorType: "service", via: "platform" },
    );
  });

  it("fails closed for a legacy record with no configured default", async () => {
    const h = service({ current: { defaultLocale: null } });
    const initializer = createSiteLocaleInitializer(h.siteLocales);

    await expect(
      initializer("org-legacy", { defaultLocale: null, slug: "legacy-site" }),
    ).rejects.toMatchObject({ code: "SERVICE_UNAVAILABLE" });
    expect(h.initialize).not.toHaveBeenCalled();
  });

  it("fails the step when no explicit default or no slug was stored", async () => {
    const noDefault = service({
      initialized: { settings: { defaultLocale: null }, initialized: true, slug: "yogastore" },
    });
    await expect(
      createSiteLocaleInitializer(noDefault.siteLocales)("org-1", {
        defaultLocale: "fr-CA",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({ code: "CONTRACT_VIOLATION" });

    const noSlug = service({
      initialized: { settings: { defaultLocale: "fr-CA" }, initialized: true, slug: null },
    });
    await expect(
      createSiteLocaleInitializer(noSlug.siteLocales)("org-1", {
        defaultLocale: "fr-CA",
        slug: "yogastore",
      }),
    ).rejects.toMatchObject({ code: "CONTRACT_VIOLATION" });
  });
});
