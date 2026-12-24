import {
  platformOrgLocaleRouteTable,
  tenantPath,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchDataParsed } = vi.hoisted(() => ({ apiFetchDataParsed: vi.fn() }));
vi.mock("../lib/api", () => ({ apiFetchDataParsed }));

import {
  loadSiteLocales,
  migrateDefaultLocale,
  previewDefaultLocale,
  saveSiteLocales,
} from "./site-locales";

const SETTINGS = {
  locales: ["en-US", "fr-CA"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
};

beforeEach(() => {
  apiFetchDataParsed.mockReset();
});

describe("site locales wire boundary", () => {
  it("reads the signed-in tenant's locale settings", async () => {
    apiFetchDataParsed.mockResolvedValue(SETTINGS);

    await expect(loadSiteLocales()).resolves.toEqual(SETTINGS);
    expect(apiFetchDataParsed.mock.calls[0]?.[0]).toBe(tenantSettingsRouteTable.siteLocales.path);
  });

  it("addresses the platform override at the encoded org route", async () => {
    apiFetchDataParsed.mockResolvedValue(SETTINGS);

    await loadSiteLocales("org 2/x");

    expect(apiFetchDataParsed.mock.calls[0]?.[0]).toBe(
      tenantPath(platformOrgLocaleRouteTable.read, { orgId: "org 2/x" }),
    );
    expect(String(apiFetchDataParsed.mock.calls[0]?.[0])).toContain("org%202%2Fx");
  });

  it("PUTs the locale list and policy through the tenant settings route", async () => {
    apiFetchDataParsed.mockResolvedValue(SETTINGS);

    await saveSiteLocales({
      locales: ["en-US", "fr-CA"],
      missingLocalePolicy: "not_found",
    });

    const [url, , init] = apiFetchDataParsed.mock.calls[0] ?? [];
    expect(url).toBe(tenantSettingsRouteTable.updateSiteLocales.path);
    expect(init.method).toBe("PUT");
    expect(JSON.parse(String(init.body))).toEqual({
      locales: ["en-US", "fr-CA"],
      missingLocalePolicy: "not_found",
    });
  });

  it("previews the default-locale change with the target query and platform org route", async () => {
    apiFetchDataParsed.mockResolvedValue({});

    await previewDefaultLocale("fr-CA", "org-2");

    const url = new URL(String(apiFetchDataParsed.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.pathname).toBe(
      tenantPath(platformOrgLocaleRouteTable.previewDefaultLocale, { orgId: "org-2" }).split(
        "?",
      )[0],
    );
    expect(url.searchParams.get("defaultLocale")).toBe("fr-CA");
  });

  it("includes defaultLocale in an initial-set update and leaves it out of a configured save", async () => {
    apiFetchDataParsed.mockResolvedValue({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    await saveSiteLocales({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    const body = JSON.parse(String(apiFetchDataParsed.mock.calls[0]?.[2]?.body));
    expect(body).toEqual({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });

    apiFetchDataParsed.mockClear();
    await saveSiteLocales({ locales: ["en-US", "fr-CA"], missingLocalePolicy: "redirect" });
    expect(JSON.parse(String(apiFetchDataParsed.mock.calls[0]?.[2]?.body))).toEqual({
      locales: ["en-US", "fr-CA"],
      missingLocalePolicy: "redirect",
    });
  });

  it("POSTs the digest confirmation through the tenant migrate route", async () => {
    apiFetchDataParsed.mockResolvedValue({ ...SETTINGS, defaultLocale: "fr-CA" });

    await migrateDefaultLocale({ defaultLocale: "fr-CA", digest: "digest" });

    const [url, , init] = apiFetchDataParsed.mock.calls[0] ?? [];
    expect(url).toBe(tenantSettingsRouteTable.migrateDefaultLocale.path);
    expect(init.method).toBe("POST");
    expect(JSON.parse(String(init.body))).toEqual({
      defaultLocale: "fr-CA",
      digest: "digest",
    });
  });
});
