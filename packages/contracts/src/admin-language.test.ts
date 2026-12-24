import { describe, expect, it } from "vitest";
import {
  ADMIN_LANGUAGE_BASE_LOCALE,
  ADMIN_LANGUAGE_PATH,
  adminLanguageOptionSchema,
  adminLanguagePackSchema,
  adminLanguagePreferenceUpdateSchema,
  adminLanguageRouteTable,
  adminLanguageStateSchema,
  adminManifestLabelMapSchema,
  adminManifestLanguageSchema,
  adminManifestShellSchema,
  PLATFORM_ADMIN_LANGUAGE_PATH,
  platformAdminLanguageRouteTable,
  platformAdminLanguageSchema,
  platformAdminLanguageUpdateSchema,
} from "./admin-language";
import { adminManifestSchema } from "./platform-admin";

const VALID_PACK = {
  locale: "fr-CA",
  shell: { title: "Administration", signOut: "Se déconnecter" },
  routes: {
    "admin_route.home": { title: "Tableau de bord", section: "Navigation" },
    "admin_route.platform.llm": { title: "Plateforme LLM" },
  },
  panels: {
    "admin_panel.admin_account": {
      accountAdmin: { title: "Mon compte", description: "Votre compte." },
    },
  },
};

const OPTION = { locale: "en-US", label: "English (United States)", isBase: true };

describe("adminLanguagePackSchema", () => {
  it("accepts a valid pack keyed by stored route/panel seed keys and flat shell labels", () => {
    expect(adminLanguagePackSchema.parse(VALID_PACK)).toEqual(VALID_PACK);
    expect(adminLanguagePackSchema.parse({ locale: "en-US" })).toEqual({ locale: "en-US" });
    expect(adminLanguagePackSchema.parse({ locale: "en-US", shell: {} })).toEqual({
      locale: "en-US",
      shell: {},
    });
  });

  it("is strict: unknown top-level, route-override and panel-override fields are rejected", () => {
    expect(adminLanguagePackSchema.safeParse({ ...VALID_PACK, extra: true }).success).toBe(false);
    for (const routeOverride of [
      { title: "x", path: "/admin/other" },
      { title: "x", surface: "platform" },
      { title: "x", requiredPermissions: ["tenant:manage"] },
      { title: "x", nav: true },
      { title: "x", order: 1 },
    ]) {
      expect(
        adminLanguagePackSchema.safeParse({
          locale: "fr-CA",
          routes: { "admin_route.home": routeOverride },
        }).success,
      ).toBe(false);
    }
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        panels: { "admin_panel.admin_account": { accountAdmin: { title: { $state: "/x" } } } },
      }).success,
    ).toBe(false);
  });

  it("validates locale, key and value shapes", () => {
    expect(adminLanguagePackSchema.safeParse({ locale: "fr" }).success).toBe(true);
    expect(adminLanguagePackSchema.safeParse({ locale: "fr_CA" }).success).toBe(false);
    expect(adminLanguagePackSchema.safeParse({ locale: "fr-CA " }).success).toBe(false);
    expect(adminLanguagePackSchema.safeParse({ locale: "x" }).success).toBe(false);
    expect(
      adminLanguagePackSchema.safeParse({ locale: "fr-CA", routes: { home: { title: "x" } } })
        .success,
    ).toBe(false);
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        routes: { "admin_route.home": { title: "x" } },
      }).success,
    ).toBe(true);
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        panels: { admin_account: { x: { title: "y" } } },
      }).success,
    ).toBe(false);
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        panels: { "admin_panel.admin_account": { accountAdmin: { title: "" } } },
      }).success,
    ).toBe(false);
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        panels: { "admin_panel.admin_account": { accountAdmin: { title: "   " } } },
      }).success,
    ).toBe(false);
    // An empty route override is pointless and rejected.
    expect(
      adminLanguagePackSchema.safeParse({
        locale: "fr-CA",
        routes: { "admin_route.home": {} },
      }).success,
    ).toBe(false);
  });
});

describe("admin language DTOs", () => {
  it("parses the self state and platform fallback DTOs strictly", () => {
    const state = {
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
      fallbackLocale: "en-GB",
      baseLocale: "en-US",
      options: [OPTION, { locale: "fr-CA", label: "Français (Canada)" }],
    };
    expect(adminLanguageStateSchema.parse(state)).toEqual(state);
    expect(
      adminLanguageStateSchema.safeParse({ ...state, options: [{ locale: "en-US" }] }).success,
    ).toBe(false);
    expect(adminLanguageStateSchema.safeParse({ ...state, extra: true }).success).toBe(false);
    expect(adminLanguageOptionSchema.safeParse({ locale: "en-US", label: "English" }).success).toBe(
      true,
    );

    const platform = {
      fallbackLocale: null,
      baseLocale: "en-US",
      options: [OPTION],
    };
    expect(platformAdminLanguageSchema.parse(platform)).toEqual(platform);
    expect(platformAdminLanguageSchema.safeParse({ ...platform, extra: 1 }).success).toBe(false);
    expect(ADMIN_LANGUAGE_BASE_LOCALE).toBe("en-US");
  });

  it("accepts only {locale|null} for self updates and {fallbackLocale|null} for the fallback", () => {
    expect(adminLanguagePreferenceUpdateSchema.parse({ locale: "fr-CA" })).toEqual({
      locale: "fr-CA",
    });
    expect(adminLanguagePreferenceUpdateSchema.parse({ locale: null })).toEqual({ locale: null });
    expect(adminLanguagePreferenceUpdateSchema.safeParse({ locale: "" }).success).toBe(false);
    expect(
      adminLanguagePreferenceUpdateSchema.safeParse({ locale: "fr-CA", userId: "u" }).success,
    ).toBe(false);

    expect(platformAdminLanguageUpdateSchema.parse({ fallbackLocale: "fr-CA" })).toEqual({
      fallbackLocale: "fr-CA",
    });
    expect(platformAdminLanguageUpdateSchema.parse({ fallbackLocale: null })).toEqual({
      fallbackLocale: null,
    });
    expect(platformAdminLanguageUpdateSchema.safeParse({ fallbackLocale: "" }).success).toBe(false);
    expect(
      platformAdminLanguageUpdateSchema.safeParse({ fallbackLocale: "fr-CA", extra: 1 }).success,
    ).toBe(false);
  });
});

describe("admin manifest language fields", () => {
  const panelId = "11111111-1111-4111-8111-111111111111";
  const baseManifest = {
    generatedAt: "2026-12-24T00:00:00.000Z",
    orgType: "tenant" as const,
    routes: [
      {
        id: "22222222-2222-4222-8222-222222222222",
        revision: 1,
        path: "/admin",
        panelRef: panelId,
        title: "Dashboard",
        section: "Navigation",
        order: 10,
        icon: null,
        surface: "tenant" as const,
        requiredPermissions: [],
        system: false,
      },
    ],
    panels: [
      {
        id: panelId,
        revision: 1,
        title: "Dashboard",
        description: null,
        renderMode: "spec" as const,
        spec: { root: "main", elements: { main: { type: "TextBase" } } },
        contentRefs: [],
      },
    ],
  };

  it("keeps older manifests (no language fields) parsing", () => {
    expect(adminManifestSchema.parse(baseManifest)).toEqual(baseManifest);
  });

  it("accepts the new optional effectiveAdminLocale, adminLanguage (incl. siteLocalesLabels) and shell fields", () => {
    const manifest = {
      ...baseManifest,
      permissions: ["content:draft_write"],
      effectiveAdminLocale: "fr-CA",
      adminLanguage: {
        preference: "fr-CA",
        fallbackLocale: "en-US",
        baseLocale: "en-US",
        siteLocalesLabels: { title: "Langues", saveLabel: "Enregistrer les langues" },
      },
      shell: { title: "Administration", signOut: "Se déconnecter" },
    };
    expect(adminManifestSchema.parse(manifest)).toEqual(manifest);
    // `siteLocalesLabels` is optional inside `adminLanguage` so older servers/fixtures parse.
    expect(
      adminManifestSchema.parse({
        ...baseManifest,
        adminLanguage: { preference: null, fallbackLocale: null, baseLocale: "en-US" },
      }).adminLanguage,
    ).toEqual({ preference: null, fallbackLocale: null, baseLocale: "en-US" });
  });

  it("rejects malformed language fields and non-string shell/siteLocalesLabels values", () => {
    expect(
      adminManifestSchema.safeParse({
        ...baseManifest,
        adminLanguage: { preference: "fr-CA", fallbackLocale: null },
      }).success,
    ).toBe(false);
    expect(
      adminManifestSchema.safeParse({ ...baseManifest, adminLanguage: { ...{}, extra: 1 } })
        .success,
    ).toBe(false);
    expect(
      adminManifestSchema.safeParse({
        ...baseManifest,
        adminLanguage: {
          preference: null,
          fallbackLocale: null,
          baseLocale: "en-US",
          siteLocalesLabels: { title: 1 },
        },
      }).success,
    ).toBe(false);
    expect(
      adminManifestSchema.safeParse({
        ...baseManifest,
        adminLanguage: {
          preference: null,
          fallbackLocale: null,
          baseLocale: "en-US",
          siteLocalesLabels: { title: "Langues" },
          extra: true,
        },
      }).success,
    ).toBe(false);
    expect(adminManifestSchema.safeParse({ ...baseManifest, shell: { title: 1 } }).success).toBe(
      false,
    );
    expect(
      adminManifestLanguageSchema.safeParse({
        preference: null,
        fallbackLocale: null,
        baseLocale: "en-US",
        siteLocalesLabels: { title: "Langues" },
      }).success,
    ).toBe(true);
    expect(adminManifestShellSchema.safeParse({ title: "Administration" }).success).toBe(true);
    expect(adminManifestShellSchema.safeParse({ title: null }).success).toBe(false);
    expect(adminManifestLabelMapSchema.safeParse({ saveLabel: "Enregistrer" }).success).toBe(true);
    expect(adminManifestLabelMapSchema.safeParse({ saveLabel: null }).success).toBe(false);
  });
});

describe("admin language route tables", () => {
  it("describes GET/PUT /api/admin/language and GET/PUT /api/platform/admin/language", () => {
    expect(adminLanguageRouteTable.read).toMatchObject({
      method: "GET",
      path: ADMIN_LANGUAGE_PATH,
    });
    expect(adminLanguageRouteTable.update).toMatchObject({
      method: "PUT",
      path: ADMIN_LANGUAGE_PATH,
    });
    expect(platformAdminLanguageRouteTable.read).toMatchObject({
      method: "GET",
      path: PLATFORM_ADMIN_LANGUAGE_PATH,
    });
    expect(platformAdminLanguageRouteTable.update).toMatchObject({
      method: "PUT",
      path: PLATFORM_ADMIN_LANGUAGE_PATH,
    });
    expect(ADMIN_LANGUAGE_PATH).toBe("/api/admin/language");
    expect(PLATFORM_ADMIN_LANGUAGE_PATH).toBe("/api/platform/admin/language");
    expect(adminLanguageRouteTable.read.response.safeParse({}).success).toBe(false);
    expect(platformAdminLanguageRouteTable.update.response.safeParse({}).success).toBe(false);
  });
});
