import { describe, expect, it } from "vitest";
import {
  canonicalLocaleTag,
  checkGeneralLocaleSettingsWrite,
  localePrefixOwner,
  localeUrlPrefix,
  localizedRouteUrl,
  normalizeLocalizedPath,
  parseLocaleList,
  parseLocalizedRoutePath,
  pathConflictsWithLocalePrefix,
  resolveConfiguredSiteLocales,
  resolveSiteLocaleConfig,
  stripLocalePrefix,
} from "./locale-routing";

describe("locale normalization", () => {
  it("canonicalizes BCP 47 tags and drops unusable entries", () => {
    expect(canonicalLocaleTag(" fr-ca ")).toBe("fr-CA");
    expect(canonicalLocaleTag("not a locale")).toBeNull();
    expect(parseLocaleList(["en-us", "fr-CA", "fr-ca", "fr CA", ""])).toEqual({
      locales: ["en-US", "fr-CA"],
      invalid: ["fr CA", ""],
    });
  });

  it("uses a lowercase URL prefix independent of storage casing", () => {
    expect(localeUrlPrefix("fr-CA")).toBe("fr-ca");
  });
});

describe("localized route URLs", () => {
  const locales = ["en-US", "fr-CA", "de-DE"];
  const defaultLocale = "en-US";

  it("keeps the default locale unprefixed and prefixes every other locale", () => {
    expect(localizedRouteUrl("/test", "en-US", defaultLocale)).toBe("/test");
    expect(localizedRouteUrl("/test", "fr-CA", defaultLocale)).toBe("/fr-ca/test");
    expect(localizedRouteUrl("/a-propos", "fr-CA", defaultLocale)).toBe("/fr-ca/a-propos");
    expect(localizedRouteUrl("/", "fr-CA", defaultLocale)).toBe("/fr-ca");
    expect(localizedRouteUrl("/", "en-US", defaultLocale)).toBe("/");
  });

  it("parses an unprefixed path as the default locale", () => {
    expect(parseLocalizedRoutePath("/test", { locales, defaultLocale })).toEqual({
      locale: "en-US",
      path: "/test",
      localeExplicit: false,
      usedDefaultPrefix: false,
      canonicalPath: "/test",
      needsCanonicalRedirect: false,
    });
  });

  it("parses a non-default prefix and keeps the relative path", () => {
    expect(parseLocalizedRoutePath("/fr-ca/a-propos", { locales, defaultLocale })).toEqual({
      locale: "fr-CA",
      path: "/a-propos",
      localeExplicit: true,
      usedDefaultPrefix: false,
      canonicalPath: "/fr-ca/a-propos",
      needsCanonicalRedirect: false,
    });
  });

  it("redirects the default locale's prefixed spelling and non-canonical prefix casing", () => {
    expect(parseLocalizedRoutePath("/en-us/test", { locales, defaultLocale })).toMatchObject({
      locale: "en-US",
      path: "/test",
      usedDefaultPrefix: true,
      canonicalPath: "/test",
      needsCanonicalRedirect: true,
    });
    expect(parseLocalizedRoutePath("/FR-ca/test", { locales, defaultLocale })).toMatchObject({
      locale: "fr-CA",
      path: "/test",
      canonicalPath: "/fr-ca/test",
      needsCanonicalRedirect: true,
    });
  });

  it("treats an unenabled prefix as an ordinary default-locale path", () => {
    expect(parseLocalizedRoutePath("/es-ES/test", { locales, defaultLocale })).toMatchObject({
      locale: "en-US",
      path: "/es-ES/test",
      localeExplicit: false,
    });
  });

  it("normalizes duplicate/trailing slashes but flags the canonical redirect", () => {
    expect(normalizeLocalizedPath("//fr-ca//test//")).toBe("/fr-ca/test");
    expect(parseLocalizedRoutePath("/fr-ca/test/", { locales, defaultLocale })).toMatchObject({
      canonicalPath: "/fr-ca/test",
      needsCanonicalRedirect: true,
    });
    expect(parseLocalizedRoutePath("/fr-ca/", { locales, defaultLocale })).toMatchObject({
      path: "/",
      canonicalPath: "/fr-ca",
      needsCanonicalRedirect: true,
    });
  });

  it("names prefix owners and detects reserved first segments", () => {
    expect(localePrefixOwner("/fr-ca/test", locales)).toBe("fr-CA");
    expect(localePrefixOwner("/test", locales)).toBeNull();
    expect(pathConflictsWithLocalePrefix("/fr-ca/test", "fr-CA")).toBe(true);
    expect(pathConflictsWithLocalePrefix("/", "fr-CA")).toBe(false);
  });

  it("strips a preview locale prefix without touching ordinary default-locale paths", () => {
    expect(stripLocalePrefix("/fr-ca/test", "fr-CA")).toBe("/test");
    expect(stripLocalePrefix("/fr-ca", "fr-CA")).toBe("/");
    expect(stripLocalePrefix("/FR-ca/test", "fr-CA")).toBe("/test");
    expect(stripLocalePrefix("/test", "fr-CA")).toBeNull();
  });
});

describe("site locale read view", () => {
  it("is total and includes the default in the enabled list", () => {
    expect(resolveSiteLocaleConfig({ locales: ["fr-CA"], defaultLocale: "en-US" })).toEqual({
      locales: ["fr-CA", "en-US"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    expect(
      resolveSiteLocaleConfig({
        locales: ["en-US", "fr-CA"],
        defaultLocale: "fr-CA",
        missingLocalePolicy: "not_found",
      }),
    ).toEqual({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    expect(
      resolveSiteLocaleConfig({
        locales: ["en-US"],
        defaultLocale: "en-US",
        missingLocalePolicy: "redirect",
      }),
    ).toMatchObject({ missingLocalePolicy: "redirect" });
  });
});

describe("configured site locale read (no synthesis)", () => {
  it("returns the stored canonical locales and an explicit default only when it is enabled", () => {
    expect(
      resolveConfiguredSiteLocales({
        locales: ["fr-ca", "en-US"],
        defaultLocale: "fr-ca",
        missingLocalePolicy: "redirect",
      }),
    ).toEqual({
      locales: ["fr-CA", "en-US"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    // No stored default: null, never locales[0] or en-US.
    expect(resolveConfiguredSiteLocales({ locales: ["en-US"] })).toEqual({
      locales: ["en-US"],
      defaultLocale: null,
      missingLocalePolicy: "not_found",
    });
    // Stored default not in the enabled list: null (the readiness rule requires it present).
    expect(
      resolveConfiguredSiteLocales({ locales: ["en-US"], defaultLocale: "fr-CA" }),
    ).toMatchObject({ locales: ["en-US"], defaultLocale: null });
    // Invalid default: null.
    expect(
      resolveConfiguredSiteLocales({ locales: ["en-US"], defaultLocale: "not a locale" }),
    ).toMatchObject({ defaultLocale: null });
    // An absent row is unconfigured, not English.
    expect(resolveConfiguredSiteLocales({})).toEqual({
      locales: [],
      defaultLocale: null,
      missingLocalePolicy: "not_found",
    });
  });
});

describe("general settings locale write guard", () => {
  const current = {
    locales: ["en-US", "fr-CA"],
    defaultLocale: "en-US",
    missingLocalePolicy: "redirect" as const,
  };

  it("accepts unchanged locale fields and a valid policy change", () => {
    expect(
      checkGeneralLocaleSettingsWrite(current, {
        locales: ["en-US", "fr-CA"],
        defaultLocale: "en-US",
      }),
    ).toEqual({ ok: true });
    expect(
      checkGeneralLocaleSettingsWrite(current, {
        locales: ["en-US", "fr-CA"],
        missingLocalePolicy: "not_found",
      }),
    ).toEqual({ ok: true, missingLocalePolicy: "not_found" });
  });

  it("refuses default and enabled-list changes, and invalid input", () => {
    expect(checkGeneralLocaleSettingsWrite(current, { defaultLocale: "fr-CA" })).toMatchObject({
      ok: false,
      code: "default_locale_requires_migration",
    });
    expect(checkGeneralLocaleSettingsWrite(current, { locales: ["en-US"] })).toMatchObject({
      ok: false,
      code: "locales_require_locale_endpoint",
    });
    expect(
      checkGeneralLocaleSettingsWrite(current, { locales: ["en-US", "not a locale"] }),
    ).toMatchObject({ ok: false, code: "validation_error" });
    expect(
      checkGeneralLocaleSettingsWrite(current, { missingLocalePolicy: "serve_default" }),
    ).toMatchObject({ ok: false, code: "validation_error" });
  });

  it("refuses setting a default through general settings on an unconfigured tenant", () => {
    const unconfigured = {
      locales: [],
      defaultLocale: null,
      missingLocalePolicy: "not_found" as const,
    };
    // General settings must not become an initial-set writer either: the locale endpoint owns it.
    expect(checkGeneralLocaleSettingsWrite(unconfigured, { defaultLocale: "en-US" })).toMatchObject(
      {
        ok: false,
        code: "default_locale_requires_migration",
      },
    );
    expect(checkGeneralLocaleSettingsWrite(unconfigured, {})).toEqual({ ok: true });
  });
});
