import { PERMISSIONS, type WriteAudit } from "@noname/auth";
import {
  ADMIN_LANGUAGE_BASE_LOCALE,
  type AdminLanguagePack,
  type AdminManifestNavigation,
  adminManifestSchema,
} from "@noname/contracts";
import { adminShellLabels, siteLocalesLabels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import { ValidationError } from "../../kernel/errors/domain-error";
import {
  type AdminLanguageVocabulary,
  adminLanguageAutonym,
  adminLanguageOptions,
  adminLanguagePackIssues,
  applyAdminLanguageToManifest,
  applyAdminLanguageToNavigation,
  createAdminLanguageService,
  resolveAdminLanguage,
  validateAdminLanguagePack,
} from "./admin-language";
import { createMemoryAdminLanguageStore } from "./admin-language-memory";
import { createPlatformAdminService } from "./service";
import { createMemoryPlatformAdminStore } from "./test-store";

const ACTOR: WriteAudit = { actorType: "service", actorId: "test" };

/** Synthetic vocabulary covering every validation rule (not the shipped seed data). */
const VOCAB: AdminLanguageVocabulary = {
  baseLocale: ADMIN_LANGUAGE_BASE_LOCALE,
  shellKeys: ["title", "signOut"],
  routes: {
    "admin_route.home": { section: "Navigation" },
    "admin_route.routes": { section: "Navigation" },
    "admin_route.settings": { section: "Settings" },
    "admin_route.account": { section: "Account" },
    "admin_route.platform": { section: "Platform" },
  },
  panels: {
    "admin_panel.admin_home": {
      home: {
        title: "string",
        description: "string",
        action: "non-string",
        dynamicLabel: "dynamic",
        gone: "string",
      },
      siteDomain: { slugLabel: "string", orgId: "non-string" },
    },
  },
  navigation: {
    home: true,
    settings: true,
    primary: false,
    "platform.account": true,
  },
};

function pack(locale: string, rest: Omit<AdminLanguagePack, "locale"> = {}): AdminLanguagePack {
  return { locale, ...rest };
}

const BASE = pack("en-US");
const FR: AdminLanguagePack = pack("fr-CA", {
  shell: { title: "Administration", signOut: "Se déconnecter" },
  routes: {
    "admin_route.home": { title: "Tableau de bord", section: "Navigation" },
    "admin_route.routes": { title: "Routes", section: "Navigation" },
  },
  panels: {
    "admin_panel.admin_home": {
      home: { title: "Tableau de bord", description: "Description française" },
      siteDomain: { slugLabel: "Adresse du site" },
    },
  },
});
const DE: AdminLanguagePack = pack("de-DE", {
  shell: { title: "Verwaltung", signOut: "Abmelden" },
  routes: {
    "admin_route.home": { title: "Übersicht", section: "Navigation" },
    "admin_route.routes": { title: "Routen", section: "Navigation" },
    "admin_route.settings": { title: "Einstellungen", section: "Einstellungen" },
  },
  panels: {
    "admin_panel.admin_home": {
      home: { title: "Übersicht", description: "Deutsche Beschreibung" },
    },
  },
});

describe("resolveAdminLanguage precedence", () => {
  it("falls back to the base locale when no preference or fallback pack is seeded", () => {
    const resolved = resolveAdminLanguage({
      preference: null,
      fallbackLocale: null,
      packs: [BASE, FR],
    });
    expect(resolved.effectiveLocale).toBe("en-US");
    expect(resolved.preference).toBeNull();
    expect(resolved.fallbackLocale).toBeNull();
    expect(resolved.layers.map((layer) => layer.locale)).toEqual(["en-US"]);
    expect(resolved.shell).toEqual({ ...adminShellLabels });
  });

  it("resolves preference over platform fallback over base", () => {
    const pref = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: "de-DE",
      packs: [BASE, FR, DE],
    });
    expect(pref.effectiveLocale).toBe("fr-CA");
    expect(pref.preference).toBe("fr-CA");
    expect(pref.fallbackLocale).toBe("de-DE");
    expect(pref.layers.map((layer) => layer.locale)).toEqual(["fr-CA", "de-DE"]);
    expect(pref.shell.title).toBe("Administration");

    const fallback = resolveAdminLanguage({
      preference: null,
      fallbackLocale: "de-DE",
      packs: [BASE, FR, DE],
    });
    expect(fallback.effectiveLocale).toBe("de-DE");
    expect(fallback.preference).toBeNull();
    expect(fallback.layers.map((layer) => layer.locale)).toEqual(["de-DE"]);
    expect(fallback.shell.title).toBe("Verwaltung");
  });

  it("skips a stale preference/fallback whose pack disappeared", () => {
    const resolved = resolveAdminLanguage({
      preference: "ja-JP",
      fallbackLocale: "fr-CA",
      packs: [BASE, FR],
    });
    expect(resolved.preference).toBeNull();
    expect(resolved.fallbackLocale).toBe("fr-CA");
    expect(resolved.effectiveLocale).toBe("fr-CA");
    expect(resolved.layers.map((layer) => layer.locale)).toEqual(["fr-CA"]);

    const bothStale = resolveAdminLanguage({
      preference: "ja-JP",
      fallbackLocale: "de-DE",
      packs: [BASE],
    });
    expect(bothStale.effectiveLocale).toBe("en-US");
    expect(bothStale.preference).toBeNull();
    expect(bothStale.fallbackLocale).toBeNull();
  });

  it("does not turn an explicit base-language preference into the platform fallback pack", () => {
    const resolved = resolveAdminLanguage({
      preference: "en-US",
      fallbackLocale: "fr-CA",
      packs: [BASE, FR],
    });
    expect(resolved.effectiveLocale).toBe("en-US");
    expect(resolved.preference).toBe("en-US");
    expect(resolved.layers.map((layer) => layer.locale)).toEqual(["en-US"]);
    expect(resolved.shell.title).toBe("Admin");
  });

  it("does not apply a fallback pack beneath the fallback pack itself", () => {
    const resolved = resolveAdminLanguage({
      preference: null,
      fallbackLocale: "fr-CA",
      packs: [BASE, FR, DE],
    });
    expect(resolved.layers.map((layer) => layer.locale)).toEqual(["fr-CA"]);
  });

  it("ignores shell keys that are not flat base shell labels", () => {
    const rogue = pack("fr-CA", { shell: { title: "Administration", nav: "Nope" } });
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: [BASE, rogue],
    });
    expect(resolved.shell.nav).toBeUndefined();
    expect(resolved.shell.title).toBe("Administration");
    expect(Object.keys(resolved.shell).sort()).toEqual(Object.keys(adminShellLabels).sort());
  });
});

describe("shared siteLocalesLabels resolution", () => {
  it("resolves the shared Languages labels with first-layer-wins per-key fallback", () => {
    const withSiteLocales = (locale: string, props: Record<string, string>) =>
      pack(locale, { panels: { "admin_panel.admin_site_locales": { siteLocales: props } } });
    const frSite = withSiteLocales("fr-CA", {
      title: "Langues",
      saveLabel: "Enregistrer les langues",
    });
    const deSite = withSiteLocales("de-DE", {
      title: "Sprachen",
      saveLabel: "Sprachen speichern",
      loadingLabel: "Sprachen werden geladen…",
    });

    const pref = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: "de-DE",
      packs: [BASE, frSite, deSite],
    });
    // Preference wins per key; a missing key falls through the fallback pack; the rest stays base.
    expect(pref.siteLocalesLabels.title).toBe("Langues");
    expect(pref.siteLocalesLabels.saveLabel).toBe("Enregistrer les langues");
    expect(pref.siteLocalesLabels.loadingLabel).toBe("Sprachen werden geladen…");
    expect(pref.siteLocalesLabels.description).toBe(siteLocalesLabels.description);
    expect(Object.keys(pref.siteLocalesLabels).sort()).toEqual(
      Object.keys(siteLocalesLabels).sort(),
    );

    const fallback = resolveAdminLanguage({
      preference: null,
      fallbackLocale: "de-DE",
      packs: [BASE, frSite, deSite],
    });
    expect(fallback.siteLocalesLabels.title).toBe("Sprachen");
    expect(fallback.siteLocalesLabels.saveLabel).toBe("Sprachen speichern");
    expect(fallback.siteLocalesLabels.loadingLabel).toBe("Sprachen werden geladen…");
    expect(fallback.siteLocalesLabels.description).toBe(siteLocalesLabels.description);

    // Explicit base preference → base labels, never the fallback pack's overrides.
    const explicitBase = resolveAdminLanguage({
      preference: "en-US",
      fallbackLocale: "de-DE",
      packs: [BASE, frSite, deSite],
    });
    expect(explicitBase.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
  });

  it("ignores rogue/non-label keys in a pack's siteLocales block (result is exactly the 53 base labels)", () => {
    // Seed validation rejects these keys, but the manifest resolver must also be defensive for a
    // stored/legacy/hand-built pack: the flat label map may only contain known base label keys.
    const rogue = pack("fr-CA", {
      panels: {
        "admin_panel.admin_site_locales": {
          siteLocales: {
            title: "Langues",
            saveLabel: "Enregistrer les langues",
            orgId: "org-1",
            onboardingHref: "/admin/other",
            seedKey: "admin_panel.admin_site_locales",
            unknownLabel: "Inconnu",
          },
        },
      },
    });
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: [BASE, rogue],
    });
    expect(resolved.siteLocalesLabels).toEqual({
      ...siteLocalesLabels,
      title: "Langues",
      saveLabel: "Enregistrer les langues",
    });
    expect(Object.keys(resolved.siteLocalesLabels).sort()).toEqual(
      Object.keys(siteLocalesLabels).sort(),
    );
    for (const rogueKey of ["orgId", "onboardingHref", "seedKey", "unknownLabel"]) {
      expect(resolved.siteLocalesLabels, rogueKey).not.toHaveProperty(rogueKey);
    }
  });
});

describe("admin language options", () => {
  it("lists every seeded pack, base first, with autonyms and isBase on the base pack", () => {
    const options = adminLanguageOptions([FR, BASE, DE], "en-US");
    expect(options.map((option) => option.locale)).toEqual(["en-US", "de-DE", "fr-CA"]);
    expect(options[0]).toEqual({
      locale: "en-US",
      label: adminLanguageAutonym("en-US"),
      isBase: true,
    });
    expect(options.find((option) => option.locale === "fr-CA")?.label).toBe("Français (Canada)");
    expect(options.find((option) => option.locale === "fr-CA")?.isBase).toBeUndefined();
  });

  it("lists only seeded packs (never the tenant's site locales)", () => {
    expect(adminLanguageOptions([BASE], "en-US")).toEqual([
      { locale: "en-US", label: "English (United States)", isBase: true },
    ]);
  });
});

describe("admin language pack validation", () => {
  it("accepts a valid partial pack", () => {
    expect(validateAdminLanguagePack(FR, VOCAB)).toEqual(FR);
  });

  it("rejects unknown shell, route, panel, element and prop keys", () => {
    const issues = adminLanguagePackIssues(
      pack("fr-CA", {
        shell: { title: "Administration", unknownShell: "x" },
        routes: {
          "admin_route.home": { title: "Tableau de bord" },
          "admin_route.nope": { title: "Nope" },
        },
        panels: {
          "admin_panel.nope": { x: { title: "x" } },
          "admin_panel.admin_home": {
            nope: { title: "x" },
            home: { title: "Accueil", nopeProp: "x" },
          },
        },
      }),
      VOCAB,
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "shell.unknownShell" }),
        expect.objectContaining({ path: "routes.admin_route.nope" }),
        expect.objectContaining({ path: "panels.admin_panel.nope" }),
        expect.objectContaining({ path: "panels.admin_panel.admin_home.nope" }),
        expect.objectContaining({ path: "panels.admin_panel.admin_home.home.nopeProp" }),
      ]),
    );
  });

  it("rejects non-string and dynamic seed props and non-literal values", () => {
    const issues = adminLanguagePackIssues(
      pack("fr-CA", {
        shell: { title: "  " },
        panels: {
          "admin_panel.admin_home": {
            home: {
              action: "agir",
              dynamicLabel: "étiquette",
              title: "$state",
            },
          },
        },
      }),
      VOCAB,
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "shell.title" }),
        expect.objectContaining({ path: "panels.admin_panel.admin_home.home.action" }),
        expect.objectContaining({ path: "panels.admin_panel.admin_home.home.dynamicLabel" }),
        expect.objectContaining({ path: "panels.admin_panel.admin_home.home.title" }),
      ]),
    );
  });

  it("rejects translated path/surface/permissions at the schema boundary", () => {
    for (const routeOverride of [
      { title: "x", path: "/admin/hacked" },
      { title: "x", surface: "platform" },
      { title: "x", requiredPermissions: ["tenant:manage"] },
      { title: "x", nav: true },
    ]) {
      expect(() =>
        validateAdminLanguagePack(
          { locale: "fr-CA", routes: { "admin_route.home": routeOverride } },
          VOCAB,
        ),
      ).toThrow();
    }
  });

  it("requires the base pack to have empty overrides", () => {
    const issues = adminLanguagePackIssues(
      pack("en-US", {
        shell: { title: "Admin EN" },
        routes: { "admin_route.home": { title: "Home" } },
      }),
      VOCAB,
    );
    expect(issues.map((issue) => issue.path)).toEqual(
      expect.arrayContaining(["shell.title", "routes.admin_route.home"]),
    );
  });

  it("enforces one consistent translation per base section (sidebar grouping)", () => {
    // Only one Navigation route is moved to a translated section → the sidebar would split.
    const partial = adminLanguagePackIssues(
      pack("fr-CA", {
        routes: {
          "admin_route.home": { title: "Tableau de bord", section: "Menu" },
        },
      }),
      VOCAB,
    );
    expect(partial.map((issue) => issue.path)).toContain("routes.admin_route.routes.section");

    // Two different translations for the same base section.
    const conflicting = adminLanguagePackIssues(
      pack("fr-CA", {
        routes: {
          "admin_route.home": { title: "Accueil", section: "Menu" },
          "admin_route.routes": { title: "Routes", section: "Accueil" },
        },
      }),
      VOCAB,
    );
    expect(conflicting.some((issue) => /translated to both/.test(issue.message))).toBe(true);

    // Translating the whole section consistently is valid; a title-only override needs no section map,
    // and a route explicitly keeping its base section is consistent with the base grouping.
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", {
          routes: {
            "admin_route.home": { title: "Accueil", section: "Menu" },
            "admin_route.routes": { title: "Routes", section: "Menu" },
            "admin_route.settings": { title: "Paramètres" },
          },
        }),
        VOCAB,
      ),
    ).toEqual([]);
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", {
          routes: {
            "admin_route.home": { section: "Navigation" },
            "admin_route.routes": { section: "Navigation" },
            "admin_route.settings": { section: "Settings" },
          },
        }),
        VOCAB,
      ),
    ).toEqual([]);

    // A translated section for every route in it while another base section keeps its base label.
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", {
          routes: {
            "admin_route.home": { title: "Accueil", section: "Menu" },
            "admin_route.routes": { title: "Routes", section: "Menu" },
            "admin_route.settings": { title: "Paramètres", section: "Settings" },
          },
        }),
        VOCAB,
      ),
    ).toEqual([]);
  });

  it("rejects merging two base sections or reusing another base section's resulting label", () => {
    // All Account routes → "Platform" while Platform keeps its base label: the two resulting
    // sidebar groups would share the label "Platform" even though only Account was "translated".
    const relabelOntoBase = adminLanguagePackIssues(
      pack("fr-CA", {
        routes: {
          "admin_route.account": { title: "Mon compte", section: "Platform" },
        },
      }),
      VOCAB,
    );
    expect(relabelOntoBase).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: "routes.admin_route.account.section",
          message: expect.stringContaining("collides with base section 'Platform'"),
        }),
      ]),
    );

    // Navigation and Settings both → "Menu": two base sections would merge into one group.
    const mergeTwo = adminLanguagePackIssues(
      pack("fr-CA", {
        routes: {
          "admin_route.home": { section: "Menu" },
          "admin_route.routes": { section: "Menu" },
          "admin_route.settings": { section: "Menu" },
        },
      }),
      VOCAB,
    );
    expect(
      mergeTwo.some((issue) =>
        /already used by base section|merge into one sidebar group/.test(issue.message),
      ),
    ).toBe(true);

    // Translating two base sections to the same *new* label merges them just the same.
    const mergeTranslated = adminLanguagePackIssues(
      pack("fr-CA", {
        routes: {
          "admin_route.home": { section: "Menu" },
          "admin_route.routes": { section: "Menu" },
          "admin_route.settings": { section: "Menu" },
          "admin_route.account": { section: "Compte" },
          "admin_route.platform": { section: "Plateforme" },
        },
      }),
      VOCAB,
    );
    expect(
      mergeTranslated.some((issue) => /already used by base section/.test(issue.message)),
    ).toBe(true);

    // Distinct labels for every base section are accepted (including a translated Navigation).
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", {
          routes: {
            "admin_route.home": { section: "Menu" },
            "admin_route.routes": { section: "Menu" },
            "admin_route.settings": { section: "Réglages" },
            "admin_route.account": { section: "Compte" },
            "admin_route.platform": { section: "Plateforme" },
          },
        }),
        VOCAB,
      ),
    ).toEqual([]);

    // Identity translations for every base section are accepted too.
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", {
          routes: {
            "admin_route.home": { section: "Navigation" },
            "admin_route.routes": { section: "Navigation" },
            "admin_route.settings": { section: "Settings" },
            "admin_route.account": { section: "Account" },
            "admin_route.platform": { section: "Platform" },
          },
        }),
        VOCAB,
      ),
    ).toEqual([]);
  });
});

describe("applyAdminLanguageToManifest (after projection)", () => {
  const route = (id: string, title: string, section: string) => ({
    id,
    revision: 1,
    path: `/admin/${id}`,
    panelRef: "panel-1",
    title,
    section,
    order: 10,
    icon: null,
    surface: "tenant" as const,
    requiredPermissions: [],
    system: false,
  });

  const panel = {
    id: "panel-1",
    revision: 1,
    title: "Base panel",
    description: null,
    renderMode: "spec" as const,
    spec: {
      root: "panel",
      elements: {
        panel: { type: "StackBase", props: { direction: "column" } },
        home: {
          type: "TextBase",
          props: {
            title: "Base title",
            description: "Base description",
            dynamicLabel: { $state: "/x" },
          },
        },
        gone: { type: "TextBase", props: { title: "Removed element" } },
      },
    },
    contentRefs: [],
  };

  it("overrides route title/section and panel flat string props by seed key, without leaking seed keys", () => {
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: [BASE, FR],
    });
    const merged = applyAdminLanguageToManifest({
      routes: [
        { seedKey: "admin_route.home", route: route("r-home", "Dashboard", "Navigation") },
        { seedKey: "admin_route.routes", route: route("r-routes", "Routes", "Navigation") },
        { seedKey: null, route: route("r-custom", "Custom", "Navigation") },
      ],
      panels: [{ seedKey: "admin_panel.admin_home", panel }],
      resolved,
    });
    expect(merged.routes.map((item) => [item.title, item.section])).toEqual([
      ["Tableau de bord", "Navigation"],
      ["Routes", "Navigation"],
      ["Custom", "Navigation"],
    ]);
    const overridden = merged.panels[0]?.spec?.elements.home as {
      props: Record<string, unknown>;
    };
    expect(overridden.props.title).toBe("Tableau de bord");
    expect(overridden.props.description).toBe("Description française");
    // The dynamic prop is untouched, and the input panel is not mutated.
    expect(overridden.props.dynamicLabel).toEqual({ $state: "/x" });
    expect((panel.spec.elements.home.props as Record<string, unknown>).title).toBe("Base title");
    expect(JSON.stringify(merged)).not.toContain("seedKey");
    expect(JSON.stringify(merged)).not.toContain("admin_panel.admin_home");
  });

  it("skips absent elements/panels and removed props instead of resurrecting them", () => {
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: [BASE, FR],
    });
    const projected = {
      ...panel,
      spec: {
        root: "panel",
        elements: {
          panel: { type: "StackBase", props: { direction: "column" } },
          // `home` was projected away for this caller; `gone` prop was removed by an operator edit.
          other: { type: "TextBase", props: { title: "Other" } },
        },
      },
    };
    const merged = applyAdminLanguageToManifest({
      routes: [],
      panels: [{ seedKey: "admin_panel.admin_home", panel: projected }],
      resolved,
    });
    expect(JSON.stringify(merged.panels[0])).not.toContain("Tableau de bord");
    expect(JSON.stringify(merged.panels[0])).not.toContain("Description française");
    // An unknown panel seed key leaves the panel entirely as projected.
    const unknownKey = applyAdminLanguageToManifest({
      routes: [],
      panels: [{ seedKey: "admin_panel.operator_created", panel }],
      resolved,
    });
    expect(unknownKey.panels[0]).toBe(panel);
  });

  it("falls back per key: preference pack → fallback pack → base source", () => {
    const partialFr = pack("fr-CA", {
      shell: { title: "Administration" },
      routes: { "admin_route.home": { title: "Tableau de bord" } },
      panels: { "admin_panel.admin_home": { home: { title: "Tableau de bord" } } },
    });
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: "de-DE",
      packs: [BASE, partialFr, DE],
    });
    const merged = applyAdminLanguageToManifest({
      routes: [{ seedKey: "admin_route.home", route: route("r-home", "Dashboard", "Navigation") }],
      panels: [{ seedKey: "admin_panel.admin_home", panel }],
      resolved,
    });
    // Present in the preference pack → preference wins.
    expect(merged.routes[0]?.title).toBe("Tableau de bord");
    // Missing in the preference pack → fallback pack supplies it.
    const element = merged.panels[0]?.spec?.elements.home as { props: Record<string, unknown> };
    expect(element.props.title).toBe("Tableau de bord");
    expect(element.props.description).toBe("Deutsche Beschreibung");
    // Missing in every pack → base source.
    expect(element.props.dynamicLabel).toEqual({ $state: "/x" });
  });

  it("shows base source when the caller explicitly prefers the base locale over a fallback pack", () => {
    const resolved = resolveAdminLanguage({
      preference: "en-US",
      fallbackLocale: "fr-CA",
      packs: [BASE, FR],
    });
    const merged = applyAdminLanguageToManifest({
      routes: [{ seedKey: "admin_route.home", route: route("r-home", "Dashboard", "Navigation") }],
      panels: [{ seedKey: "admin_panel.admin_home", panel }],
      resolved,
    });
    expect(merged.routes[0]?.title).toBe("Dashboard");
    const element = merged.panels[0]?.spec?.elements.home as { props: Record<string, unknown> };
    expect(element.props.title).toBe("Base title");
    expect(element.props.description).toBe("Base description");
  });
});

describe("admin language service", () => {
  function serviceWith(options: Parameters<typeof createMemoryAdminLanguageStore>[0] = {}) {
    const memory = createMemoryAdminLanguageStore({
      packs: [BASE, FR],
      ...options,
    });
    const service = createAdminLanguageService({ store: memory.store });
    return { memory, service };
  }

  it("serves self state with the resolved chain and all seeded packs", async () => {
    const { service } = serviceWith({ fallbackLocale: "fr-CA" });
    const anonymousPreference = await service.getSelfState("u1");
    expect(anonymousPreference).toMatchObject({
      preferences: { displayLocale: null },
      displayLanguage: {
        fallbackLocale: "fr-CA",
        effectiveLocale: "fr-CA",
        baseLocale: "en-US",
      },
    });
    expect(anonymousPreference.displayLanguage.options.map((option) => option.locale)).toEqual([
      "en-US",
      "fr-CA",
    ]);

    const saved = await service.setUserPreference("u1", "en-US");
    expect(saved.preferences.displayLocale).toBe("en-US");
    expect(saved.displayLanguage.effectiveLocale).toBe("en-US");

    const cleared = await service.setUserPreference("u1", null);
    expect(cleared.preferences.displayLocale).toBeNull();
    expect(cleared.displayLanguage.effectiveLocale).toBe("fr-CA");
  });

  it("keeps two users' preferences independent and ignores another user's rows", async () => {
    const { memory, service } = serviceWith();
    await service.setUserPreference("u1", "fr-CA");
    const one = await service.getSelfState("u1");
    const two = await service.getSelfState("u2");
    expect(one.displayLanguage.effectiveLocale).toBe("fr-CA");
    expect(two.displayLanguage.effectiveLocale).toBe("en-US");
    expect(two.preferences.displayLocale).toBeNull();
    // Only u1's row exists; the preference is user-id keyed and never org-keyed.
    expect([...memory.preferences.keys()]).toEqual(["u1"]);
  });

  it("rejects non-seeded writes and reports a stale stored preference verbatim while resolving without it", async () => {
    const { memory, service } = serviceWith();
    await expect(service.setUserPreference("u1", "ja-JP")).rejects.toBeInstanceOf(ValidationError);
    await expect(service.setPlatformFallback("ja-JP", ACTOR)).rejects.toBeInstanceOf(
      ValidationError,
    );
    memory.setPreferenceRaw("u2", "ja-JP");
    const stale = await service.getSelfState("u2");
    expect(stale.preferences.displayLocale).toBe("ja-JP");
    expect(stale.displayLanguage.effectiveLocale).toBe("en-US");
    expect((await service.resolveForManifest("u2")).preference).toBeNull();
  });

  it("sets and clears the platform fallback, returning usable state", async () => {
    const { memory, service } = serviceWith();
    const initial = await service.getPlatformState();
    expect(initial).toMatchObject({ fallbackLocale: null, baseLocale: "en-US" });
    const set = await service.setPlatformFallback("fr-CA", ACTOR);
    expect(set.fallbackLocale).toBe("fr-CA");
    expect(memory.getFallbackValue()).toBe("fr-CA");
    const cleared = await service.setPlatformFallback(null, ACTOR);
    expect(cleared.fallbackLocale).toBeNull();
    expect(memory.getFallbackValue()).toBeNull();
    // A stale stored fallback is reported as none (resolution would skip it).
    const stale = createMemoryAdminLanguageStore({ packs: [BASE], fallbackLocale: "fr-CA" });
    const staleService = createAdminLanguageService({ store: stale.store });
    expect((await staleService.getPlatformState()).fallbackLocale).toBeNull();
  });

  it("upserts packs idempotently and refuses a non-empty base pack", async () => {
    const { memory, service } = serviceWith({ packs: [] });
    expect(await service.upsertPack(BASE, ACTOR)).toBe("created");
    expect(await service.upsertPack(BASE, ACTOR)).toBe("unchanged");
    expect(await service.upsertPack(FR, ACTOR)).toBe("created");
    expect(await service.upsertPack({ ...FR, shell: { title: "Admin FR" } }, ACTOR)).toBe(
      "updated",
    );
    expect((await service.listPacks()).map((item) => item.locale)).toEqual(["en-US", "fr-CA"]);
    expect(memory.packs.get("fr-CA")?.pack.shell?.title).toBe("Admin FR");
    await expect(
      service.upsertPack({ ...BASE, shell: { title: "Base override" } }, ACTOR),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      service.upsertPack({ ...BASE, navigation: { settings: "Settings" } }, ACTOR),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it("resolves a different effective shell for two users at the same moment (no shared cache)", async () => {
    const { service } = serviceWith({ fallbackLocale: "de-DE", packs: [BASE, FR] });
    await service.setUserPreference("u1", "fr-CA");
    const [one, two] = await Promise.all([
      service.resolveForManifest("u1"),
      service.resolveForManifest("u2"),
    ]);
    expect(one.effectiveLocale).toBe("fr-CA");
    expect(one.shell.title).toBe("Administration");
    // u2 has no preference and the stored fallback names no seeded pack → base source.
    expect(two.effectiveLocale).toBe("en-US");
    expect(two.shell.title).toBe("Admin");
  });
});

describe("manifest integration: labels change for admin UI only", () => {
  const TENANT_ORG = "tenant-org";
  const PLATFORM_ORG = "platform-org";

  async function fixture(
    languageOptions: Parameters<typeof createMemoryAdminLanguageStore>[0] = {},
  ) {
    const platformStore = createMemoryPlatformAdminStore();
    const memory = createMemoryAdminLanguageStore({ packs: [BASE, FR], ...languageOptions });
    const languageService = createAdminLanguageService({ store: memory.store });
    const service = createPlatformAdminService({
      store: platformStore.store,
      adminLanguage: {
        resolveForManifest: ({ userId }) => languageService.resolveForManifest(userId),
      },
    });
    const panel = await service.createPanel(
      PLATFORM_ORG,
      {
        title: "Dashboard",
        renderMode: "spec",
        spec: {
          root: "panel",
          elements: {
            panel: {
              type: "StackBase",
              props: { direction: "column", gap: 16, align: "stretch" },
              children: ["home", "siteDomain"],
            },
            home: {
              type: "NoAccessPanel",
              props: { title: "Dashboard", description: "Base description", hint: "Base hint" },
            },
            siteDomain: {
              type: "SiteDomainForm",
              props: {
                title: "Site domain",
                description: "Base site domain description",
                slugLabel: "Site address",
                slugPlaceholder: "your-store",
                hint: "Lowercase letters, numbers and hyphens.",
                saveLabel: "Save domain",
                savingLabel: "Saving…",
                loadingLabel: "Loading…",
                successMessage: "Site address saved.",
                renameMayHaveLanded: "The rename may have been saved.",
              },
            },
          },
        },
      },
      ACTOR,
      { key: "admin_panel.admin_home" },
    );
    await service.publishPanel(PLATFORM_ORG, panel.id, panel.revision, ACTOR);
    const route = await service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin",
        panelRef: panel.id,
        title: "Dashboard",
        section: "Navigation",
        order: 10,
        surface: "tenant",
        requiredPermissions: [],
      },
      ACTOR,
      { key: "admin_route.home" },
    );
    await service.publishRoute(PLATFORM_ORG, route.id, route.revision, ACTOR);
    const lockedRoute = await service.createRoute(
      PLATFORM_ORG,
      {
        path: "/admin/locked",
        panelRef: panel.id,
        title: "Locked",
        section: "Settings",
        order: 20,
        surface: "tenant",
        requiredPermissions: [PERMISSIONS.TENANT_MANAGE],
      },
      ACTOR,
      { key: "admin_route.settings" },
    );
    await service.publishRoute(PLATFORM_ORG, lockedRoute.id, lockedRoute.revision, ACTOR);
    return { service, languageService, memory };
  }

  it("returns resolved shell, effective locale and localized routes/panels for the caller", async () => {
    const { service, languageService } = await fixture();
    await languageService.setUserPreference("u-fr", "fr-CA");

    const fr = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-fr",
    });
    expect(adminManifestSchema.parse(fr)).toBeTruthy();
    expect(fr.effectiveAdminLocale).toBe("fr-CA");
    expect(fr.adminLanguage).toMatchObject({
      preference: "fr-CA",
      fallbackLocale: null,
      baseLocale: "en-US",
    });
    // The shared Languages labels ride in adminLanguage for both surfaces; this fixture's FR pack
    // does not override them, so they are the base bundle (full French coverage is tested with the
    // real seeded panel + shipped packs in the seeding suite).
    expect(fr.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    expect(fr.shell?.title).toBe("Administration");
    expect(fr.routes[0]?.title).toBe("Tableau de bord");
    const home = fr.panels[0]?.spec?.elements.home as { props: Record<string, unknown> };
    expect(home.props.title).toBe("Tableau de bord");
    expect(home.props.description).toBe("Description française");
    expect(JSON.stringify(fr)).not.toContain("seedKey");
    expect(JSON.stringify(fr)).not.toContain("admin_panel.admin_home");

    const en = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-en",
    });
    expect(en.effectiveAdminLocale).toBe("en-US");
    expect(en.routes[0]?.title).toBe("Dashboard");
    expect(en.shell?.title).toBe("Admin");
    const enElements = en.panels[0]?.spec?.elements as
      Record<string, { props?: Record<string, unknown> }> | undefined;
    expect(enElements?.home?.props?.title).toBe("Dashboard");
  });

  it("applies the platform fallback to a caller without a preference and lets the preference win", async () => {
    const { service, languageService } = await fixture();
    await languageService.setPlatformFallback("fr-CA", ACTOR);
    await languageService.setUserPreference("u-en", "en-US");

    const fallbackUser = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-nopref",
    });
    expect(fallbackUser.effectiveAdminLocale).toBe("fr-CA");
    expect(fallbackUser.adminLanguage).toMatchObject({
      preference: null,
      fallbackLocale: "fr-CA",
      baseLocale: "en-US",
    });
    expect(fallbackUser.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    expect(fallbackUser.routes[0]?.title).toBe("Tableau de bord");

    // Explicit base preference beats the platform fallback.
    const baseUser = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-en",
    });
    expect(baseUser.effectiveAdminLocale).toBe("en-US");
    expect(baseUser.routes[0]?.title).toBe("Dashboard");
    expect(baseUser.adminLanguage).toMatchObject({
      preference: "en-US",
      fallbackLocale: "fr-CA",
      baseLocale: "en-US",
    });
    // An explicit base preference is not overridden by the French fallback for the shared labels.
    expect(baseUser.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });

    // Clearing the fallback returns the no-preference caller to base source.
    await languageService.setPlatformFallback(null, ACTOR);
    const cleared = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-nopref",
    });
    expect(cleared.effectiveAdminLocale).toBe("en-US");
    expect(cleared.routes[0]?.title).toBe("Dashboard");
  });

  it("merges AFTER projection: pack keys for projected-away routes/elements are skipped", async () => {
    const { service, languageService } = await fixture();
    await languageService.setUserPreference("u-fr", "fr-CA");
    const fr = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
      userId: "u-fr",
    });
    // The TENANT_MANAGE route is projected away even though the pack names admin_route.settings.
    expect(fr.routes.map((item) => item.path)).toEqual(["/admin"]);
    // SiteDomainForm requires tenant:manage, so the caller without it never receives that element,
    // and the pack's `siteDomain.slugLabel` override is skipped rather than resurrecting it.
    const spec = fr.panels[0]?.spec as {
      elements: Record<string, { props?: Record<string, unknown> }>;
    };
    expect(spec.elements.siteDomain).toBeUndefined();
    expect(spec.elements.home).toBeDefined();
    expect(spec.elements.home?.props?.title).toBe("Tableau de bord");
    expect(JSON.stringify(fr)).not.toContain("Adresse du site");

    // A caller holding tenant:manage gets both the route and the gated element with its override.
    const admin = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [PERMISSIONS.TENANT_MANAGE],
      userId: "u-fr",
    });
    expect(admin.routes.map((item) => item.path)).toEqual(["/admin", "/admin/locked"]);
    const adminSpec = admin.panels[0]?.spec as {
      elements: Record<string, { props?: Record<string, unknown> }>;
    };
    expect(adminSpec.elements.siteDomain?.props?.slugLabel).toBe("Adresse du site");
  });

  it("keeps the manifest shape unchanged when no language resolver is injected", async () => {
    const platformStore = createMemoryPlatformAdminStore();
    const service = createPlatformAdminService({ store: platformStore.store });
    const manifest = await service.manifest({
      platformOrgId: PLATFORM_ORG,
      callerOrgId: TENANT_ORG,
      permissions: [],
    });
    expect(manifest).not.toHaveProperty("shell");
    expect(manifest).not.toHaveProperty("effectiveAdminLocale");
    expect(manifest).not.toHaveProperty("adminLanguage");
  });
});

describe("admin navigation label pack overrides", () => {
  it("validates navigation keys against the seeded node vocabulary and rejects structural groups", () => {
    expect(
      adminLanguagePackIssues(pack("fr-CA", { navigation: { home: "Accueil" } }), VOCAB),
    ).toEqual([]);
    expect(
      adminLanguagePackIssues(pack("fr-CA", { navigation: { unknown: "Inconnu" } }), VOCAB),
    ).toEqual([{ path: "navigation.unknown", message: "unknown navigation node id" }]);
    expect(
      adminLanguagePackIssues(pack("fr-CA", { navigation: { primary: "Principal" } }), VOCAB),
    ).toEqual([
      {
        path: "navigation.primary",
        message: "cannot label a structural unlabelled group",
      },
    ]);
    expect(
      adminLanguagePackIssues(pack("fr-CA", { navigation: { home: "$state" } }), VOCAB),
    ).toEqual([
      { path: "navigation.home", message: "must be literal text, not a $-dynamic expression" },
    ]);
    expect(adminLanguagePackIssues(pack("en-US", { navigation: { home: "Home" } }), VOCAB)).toEqual(
      [{ path: "navigation.home", message: "base pack 'en-US' must have empty overrides" }],
    );
    const noNavigationVocabulary: AdminLanguageVocabulary = { ...VOCAB, navigation: undefined };
    expect(
      adminLanguagePackIssues(
        pack("fr-CA", { navigation: { home: "Accueil" } }),
        noNavigationVocabulary,
      ),
    ).toEqual([{ path: "navigation.home", message: "unknown navigation node id" }]);
  });

  const ROUTE_A = "11111111-1111-4111-8111-111111111111";
  const ROUTE_B = "22222222-2222-4222-8222-222222222222";
  const ROUTE_C = "33333333-3333-4333-8333-333333333333";

  function sampleNavigation(): AdminManifestNavigation {
    return {
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "primary",
              kind: "group",
              children: [
                {
                  id: "home",
                  kind: "link",
                  label: "Dashboard",
                  target: { kind: "adminRoute", routeId: ROUTE_A },
                },
                {
                  id: "orders",
                  kind: "link",
                  label: "Orders",
                  target: { kind: "adminRoute", routeId: ROUTE_B },
                },
              ],
            },
            {
              id: "settings",
              kind: "group",
              label: "Settings",
              children: [
                {
                  id: "access",
                  kind: "link",
                  label: "Access",
                  target: { kind: "adminRoute", routeId: ROUTE_C },
                },
              ],
            },
          ],
        },
      ],
    };
  }

  it("applies node-id labels AFTER projection with first-layer-wins and never labels or resurrects a structural group", () => {
    const fr = pack("fr-CA", {
      navigation: {
        primary: "Principal",
        home: "Accueil",
        orders: "Commandes",
        settings: "Paramètres",
        // A key for a node the projection/seed does not carry cannot resurrect or affect anything.
        pruned: "Caché",
      },
    });
    const de = pack("de-DE", {
      navigation: {
        home: "Startseite",
        orders: "Bestellungen",
        settings: "Einstellungen",
        access: "Zugriff",
      },
    });
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: "de-DE",
      packs: [BASE, fr, de],
    });
    const applied = applyAdminLanguageToNavigation(sampleNavigation(), resolved);
    const sidebar = applied.menus[0]!;
    const primary = sidebar.nodes[0]!;
    expect(primary).toMatchObject({ id: "primary", kind: "group" });
    expect(primary).not.toHaveProperty("label");
    expect(primary.kind === "group" ? primary.children.map((node) => node.id) : []).toEqual([
      "home",
      "orders",
    ]);
    if (primary.kind === "group") {
      expect(primary.children[0]).toMatchObject({ id: "home", label: "Accueil" });
      expect(primary.children[1]).toMatchObject({ id: "orders", label: "Commandes" });
    }
    const settings = sidebar.nodes[1]!;
    expect(settings).toMatchObject({ id: "settings", label: "Paramètres" });
    if (settings.kind === "group") {
      // FR omitted `access`; the fallback DE pack labels it, proving first-layer-wins per key.
      expect(settings.children[0]).toMatchObject({ id: "access", label: "Zugriff" });
    }
    // A pack key for a removed/absent node cannot create it.
    expect(JSON.stringify(applied)).not.toContain("Caché");
    // Input trees are not mutated.
    expect(sampleNavigation().menus[0]?.nodes[0]).not.toHaveProperty("label");
  });

  it("has no effect for a pack entry naming a pruned route or removed group", () => {
    const fr = pack("fr-CA", {
      navigation: { settings: "Paramètres", access: "Accès", home: "Accueil" },
    });
    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: [BASE, fr],
    });
    const onlyHome: AdminManifestNavigation = {
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "primary",
              kind: "group",
              children: [
                {
                  id: "home",
                  kind: "link",
                  label: "Dashboard",
                  target: { kind: "adminRoute", routeId: ROUTE_A },
                },
              ],
            },
          ],
        },
      ],
    };
    const applied = applyAdminLanguageToNavigation(onlyHome, resolved);
    expect(applied).toEqual({
      menus: [
        {
          id: "admin.sidebar",
          nodes: [
            {
              id: "primary",
              kind: "group",
              children: [
                {
                  id: "home",
                  kind: "link",
                  label: "Accueil",
                  target: { kind: "adminRoute", routeId: ROUTE_A },
                },
              ],
            },
          ],
        },
      ],
    });
  });
});
