import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AdminLanguagePack } from "@noname/contracts";
import { adminShellLabels } from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  type AdminLanguageVocabulary,
  applyAdminLanguageToManifest,
  createAdminLanguageService,
  resolveAdminLanguage,
} from "../../../../server/src/domains/platform-admin/admin-language";
import { createMemoryAdminLanguageStore } from "../../../../server/src/domains/platform-admin/admin-language-memory";
import {
  ADMIN_LANGUAGE_PACKS_DIR,
  adminLanguageVocabularyFromSeeds,
  loadAdminLanguagePacks,
  seedAdminLanguagePacks,
  validateAdminLanguagePackFile,
} from "./admin-language-pack-seed";
import {
  ACCOUNT_LANGUAGE_PANEL_KEY,
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  PLATFORM_ADMIN_LANGUAGE_PANEL_KEY,
  PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
  PLATFORM_ONBOARDING_PANEL_KEY,
} from "./admin-registry-seed-data";

const MOJIBAKE = [/\u00c3/, /\u00e2\u20ac/, /\u00c2/, /\ufffd/];

function shippedPacks(): AdminLanguagePack[] {
  return loadAdminLanguagePacks();
}

function frCA(): AdminLanguagePack {
  const pack = shippedPacks().find((candidate) => candidate.locale === "fr-CA");
  if (!pack) throw new Error("fr-CA pilot pack is missing");
  return pack;
}

function basePack(): AdminLanguagePack {
  const pack = shippedPacks().find((candidate) => candidate.locale === "en-US");
  if (!pack) throw new Error("en-US base pack is missing");
  return pack;
}

describe("shipped admin language packs", () => {
  it("ships a valid empty base pack and a validated fr-CA pilot", () => {
    const packs = shippedPacks();
    const locales = packs.map((pack) => pack.locale);
    // The directory is a drop-in point for owner packs, so assert the base and pilot are present
    // (and that every loaded pack validated) rather than pinning an exact list of files.
    expect(locales).toEqual(expect.arrayContaining(["en-US", "fr-CA"]));
    expect(new Set(locales).size).toBe(locales.length);
    const base = basePack();
    expect(base.shell ?? {}).toEqual({});
    expect(base.routes ?? {}).toEqual({});
    expect(base.panels ?? {}).toEqual({});
  });

  it("keeps every pack JSON file clean UTF-8 (real accents, no mojibake or replacement chars)", () => {
    const files = readdirSync(ADMIN_LANGUAGE_PACKS_DIR).filter((name) => name.endsWith(".json"));
    expect(files).toEqual(expect.arrayContaining(["en-US.json", "fr-CA.json"]));
    for (const file of files) {
      const text = readFileSync(join(ADMIN_LANGUAGE_PACKS_DIR, file), "utf8");
      const marker = MOJIBAKE.find((pattern) => pattern.test(text));
      expect(marker, `${file} contains cp1252 mojibake`).toBeUndefined();
      expect(() => JSON.parse(text)).not.toThrow();
    }
    // A spot check that accented copy survived as UTF-8 rather than ASCII transliteration.
    const pilot = frCA();
    expect(pilot.shell?.signOut).toBe("Se déconnecter");
    expect(
      pilot.panels?.["admin_panel.admin_account_language"]?.adminLanguage?.savedMessage,
    ).toContain("enregistrée");
  });

  it("covers the whole base shell label set", () => {
    const pilot = frCA();
    expect(Object.keys(pilot.shell ?? {}).sort()).toEqual(Object.keys(adminShellLabels).sort());
    for (const [key, value] of Object.entries(pilot.shell ?? {})) {
      expect(value, `shell.${key}`).toBeTruthy();
    }
  });

  it("covers every seeded route's title and every base section consistently", () => {
    const pilot = frCA();
    const routes = pilot.routes ?? {};
    for (const seed of ADMIN_ROUTE_SEEDS) {
      const override = routes[seed.seedKey];
      expect(override, `${seed.seedKey} is not translated by the pilot`).toBeDefined();
      expect(override?.title, `${seed.seedKey}.title`).toBeTruthy();
      expect(override?.section, `${seed.seedKey}.section`).toBeTruthy();
    }
    // Every route in one base section maps to the same translated section.
    const byBase = new Map<string, Set<string>>();
    for (const seed of ADMIN_ROUTE_SEEDS) {
      const translated = routes[seed.seedKey]?.section ?? seed.section;
      const set = byBase.get(seed.section) ?? new Set<string>();
      set.add(translated);
      byBase.set(seed.section, set);
    }
    for (const [baseSection, translated] of byBase) {
      expect(
        [...translated],
        `section '${baseSection}' must map to one translated label`,
      ).toHaveLength(1);
    }
    // Navigation is a French cognate; the other sidebar sections visibly change.
    expect(byBase.get("Settings")?.size).toBe(1);
    expect([...(byBase.get("Settings") ?? [])][0]).toBe("Paramètres");
    expect([...(byBase.get("Platform") ?? [])][0]).toBe("Plateforme");
  });

  it("covers the new language/fallback panels and core panels, including every label of the new surfaces", () => {
    const pilot = frCA();
    const panels = pilot.panels ?? {};
    for (const key of [
      ACCOUNT_LANGUAGE_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
      PLATFORM_ONBOARDING_PANEL_KEY,
      "admin_home",
      "admin_account",
      "admin_platform",
      "admin_platform_llm",
      "admin_site_locales",
      "admin_users",
      "admin_routes",
      "admin_content",
      "admin_forms",
    ]) {
      expect(
        panels[`admin_panel.${key}`],
        `panel ${key} is not translated by the pilot`,
      ).toBeDefined();
    }
    // The onboarding route (L2) is translated and keeps the Platform section consistent.
    expect(pilot.routes?.["admin_route.platform.onboarding"]).toEqual({
      title: "Intégrer un locataire",
      section: "Plateforme",
    });
    // L2's new admin_platform labels are translated; its removed inline-create labels are not.
    const platformTenants = panels["admin_panel.admin_platform"]?.platformTenants ?? {};
    expect(platformTenants.onboardingLinkLabel).toBe("Intégrer un locataire");
    expect(String(platformTenants.inviteFailedNoticeTemplate)).toContain("{email}");
    expect(platformTenants.newTenantSlugLabel).toBeUndefined();
    expect(platformTenants.createLabel).toBeUndefined();
    // L2's unconfigured/initial-set Languages labels are translated; removed picker labels are not.
    const siteLocales = panels["admin_panel.admin_site_locales"]?.siteLocales ?? {};
    expect(siteLocales.unconfiguredTitle).toBe("Aucune langue par défaut");
    expect(siteLocales.addLocaleNoneAvailable).toBe(
      "Toutes les langues de site prises en charge sont déjà activées.",
    );
    expect(siteLocales.initialSaveLabel).toBe("Définir la langue par défaut");
    expect(siteLocales.addLocaleInvalid).toBeUndefined();
    expect(siteLocales.addLocaleDuplicate).toBeUndefined();
    expect(siteLocales.localeCodeHint).toBeUndefined();
    // L2's onboarding labels (incl. the review-round additions) are all translated, and the
    // optional behaviour-path props are never pack keys.
    const onboarding = panels["admin_panel.admin_platform_onboarding"]?.platformOnboarding ?? {};
    expect(onboarding.firstAdminEmailSelfMessage).toBe(
      "Utilisez le courriel du premier administrateur du locataire, pas le vôtre.",
    );
    expect(onboarding.firstAdminEmailInvalidMessage).toBe(
      "Saisissez une adresse courriel valide pour le premier administrateur.",
    );
    expect(onboarding.provisioningReadFailedMessage).toContain("n'a pas pu être lu");
    expect(onboarding.defaultLocaleUnconfirmedMessage).toContain("n'a pas encore confirmé");
    expect(onboarding.onboardingPath).toBeUndefined();
    expect(onboarding.tenantListHref).toBeUndefined();
    expect(onboarding.tenantLanguagesHrefTemplate).toBeUndefined();
    expect(platformTenants.onboardingHref).toBeUndefined();
    // The new language/onboarding panels are fully translated: every string label prop of the
    // seeded spec (structural/behaviour props such as hrefs/paths are excluded from the vocabulary).
    const vocabulary = adminLanguageVocabularyFromSeeds();
    const onboardingVocabulary =
      vocabulary.panels["admin_panel.admin_platform_onboarding"]?.platformOnboarding ?? {};
    const onboardingTranslatable = Object.entries(onboardingVocabulary)
      .filter(([, kind]) => kind === "string")
      .map(([propName]) => propName)
      .sort();
    expect(onboardingTranslatable, "L2 final onboarding translatable label count").toHaveLength(50);
    expect(Object.keys(onboarding).sort()).toEqual(onboardingTranslatable);
    for (const key of [
      ACCOUNT_LANGUAGE_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
      PLATFORM_ONBOARDING_PANEL_KEY,
    ]) {
      const seedKey = `admin_panel.${key}`;
      const elementVocabulary = vocabulary.panels[seedKey] ?? {};
      const panelOverrides = panels[seedKey] ?? {};
      for (const [elementId, props] of Object.entries(elementVocabulary)) {
        const translatable = Object.entries(props)
          .filter(([, kind]) => kind === "string")
          .map(([propName]) => propName)
          .sort();
        expect(
          Object.keys(panelOverrides[elementId] ?? {}).sort(),
          `${seedKey}.${elementId}`,
        ).toEqual(translatable);
      }
    }
  });

  it("covers the pilot's described scales and leaves some keys untranslated (missing-key fallback is the contract)", () => {
    const pilot = frCA();
    // The pilot is a seed fixture, not a claim of full translation: at least one seeded panel prop
    // stays in base copy so missing-key fallback is exercised on real shipped data.
    const seed = ADMIN_PANEL_SEEDS.find((panel) => panel.key === "admin_account");
    if (!seed?.spec) throw new Error("admin_account seed spec is missing");
    const accountOverrides = pilot.panels?.["admin_panel.admin_account"]?.accountAdmin ?? {};
    expect(accountOverrides.identitySectionTitle).toBe("Vous");
    expect(accountOverrides.notificationPreferencesLinkLabel).toBeUndefined();

    const resolved = resolveAdminLanguage({
      preference: "fr-CA",
      fallbackLocale: null,
      packs: shippedPacks(),
    });
    const panel = {
      id: "p-account",
      revision: 1,
      title: seed.title,
      description: seed.description,
      renderMode: "spec" as const,
      spec: seed.spec,
      contentRefs: [],
    };
    const merged = applyAdminLanguageToManifest({
      routes: [],
      panels: [{ seedKey: seed.seedKey, panel }],
      resolved,
    });
    const elements = merged.panels[0]?.spec?.elements as
      | Record<string, { props?: Record<string, unknown> }>
      | undefined;
    const props = elements?.accountAdmin?.props;
    // Translated key → pilot copy.
    expect(props?.identitySectionTitle).toBe("Vous");
    // Missing key → base source copy.
    expect(props?.notificationPreferencesLinkLabel).toBe("Open notification preferences");
    expect(props?.passwordResetUnavailableLabel).toBe(
      "No email on file — ask a store admin to set one.",
    );
  });
});

describe("pack validation against the seeded vocabulary", () => {
  it("rejects unknown shell/route/panel/element/prop keys, non-string props and translated structure", () => {
    const pilot = frCA();
    const base = basePack();

    expect(() =>
      validateAdminLanguagePackFile("unknown-shell.json", {
        ...pilot,
        shell: { ...(pilot.shell ?? {}), notAShellLabel: "x" },
      }),
    ).toThrow(/unknown shell label key/);

    expect(() =>
      validateAdminLanguagePackFile("unknown-route.json", {
        ...pilot,
        routes: { ...(pilot.routes ?? {}), "admin_route.does_not_exist": { title: "x" } },
      }),
    ).toThrow(/unknown route seed key/);

    expect(() =>
      validateAdminLanguagePackFile("unknown-panel.json", {
        ...pilot,
        panels: { ...(pilot.panels ?? {}), "admin_panel.does_not_exist": { x: { title: "x" } } },
      }),
    ).toThrow(/unknown panel seed key/);

    expect(() =>
      validateAdminLanguagePackFile("unknown-element.json", {
        ...pilot,
        panels: {
          "admin_panel.admin_account": { notAnElement: { title: "x" } },
        },
      }),
    ).toThrow(/unknown panel element id/);

    expect(() =>
      validateAdminLanguagePackFile("unknown-prop.json", {
        ...pilot,
        panels: { "admin_panel.admin_account": { accountAdmin: { notAProp: "x" } } },
      }),
    ).toThrow(/unknown or non-translatable panel prop/);

    // A real non-string seed prop: admin_home.home.setupItemLabels is a record, not copy.
    expect(() =>
      validateAdminLanguagePackFile("non-string.json", {
        ...pilot,
        panels: {
          "admin_panel.admin_home": { home: { setupItemLabels: "étiquettes" } },
        },
      }),
    ).toThrow(/non-string/);

    // Structural/config string props (MountAction.action, AccountSecurityForm.variant) are not copy.
    expect(() =>
      validateAdminLanguagePackFile("action.json", {
        ...pilot,
        panels: { "admin_panel.admin_account": { loadSecuritySession: { action: "x" } } },
      }),
    ).toThrow(/unknown or non-translatable panel prop/);
    expect(() =>
      validateAdminLanguagePackFile("variant.json", {
        ...pilot,
        panels: { "admin_panel.admin_account": { securityAdmin: { variant: "x" } } },
      }),
    ).toThrow(/unknown or non-translatable panel prop/);

    // Behaviour paths added/retained by L2 are not copy: onboarding href, tenant-list href and the
    // tenant-Languages deep-link template (optional-with-constants props; never pack-translated).
    for (const [panelKey, elementId, propName] of [
      ["admin_panel.admin_platform", "platformTenants", "onboardingHref"],
      ["admin_panel.admin_platform_onboarding", "platformOnboarding", "tenantListHref"],
      [
        "admin_panel.admin_platform_onboarding",
        "platformOnboarding",
        "tenantLanguagesHrefTemplate",
      ],
    ] as const) {
      expect(() =>
        validateAdminLanguagePackFile("path.json", {
          ...pilot,
          panels: { [panelKey]: { [elementId]: { [propName]: "/admin/other" } } },
        }),
      ).toThrow(/unknown or non-translatable panel prop/);
    }

    // Labels L2 removed from the seed (inline create form, old Languages picker) cannot be targeted.
    expect(() =>
      validateAdminLanguagePackFile("removed-create.json", {
        ...pilot,
        panels: {
          "admin_panel.admin_platform": { platformTenants: { newTenantSlugLabel: "Nouveau" } },
        },
      }),
    ).toThrow(/unknown or non-translatable panel prop/);
    for (const removed of ["addLocaleInvalid", "addLocaleDuplicate", "localeCodeHint"]) {
      expect(() =>
        validateAdminLanguagePackFile(`removed-${removed}.json`, {
          ...pilot,
          panels: { "admin_panel.admin_site_locales": { siteLocales: { [removed]: "x" } } },
        }),
      ).toThrow(/unknown or non-translatable panel prop/);
    }

    // Route structure fields are rejected by the strict contract schema.
    for (const routeOverride of [
      { title: "x", path: "/admin/other" },
      { title: "x", surface: "platform" },
      { title: "x", requiredPermissions: ["tenant:manage"] },
    ]) {
      expect(() =>
        validateAdminLanguagePackFile("structure.json", {
          ...pilot,
          routes: { "admin_route.home": routeOverride },
        }),
      ).toThrow();
    }

    // A non-empty base pack is rejected.
    expect(() =>
      validateAdminLanguagePackFile("base.json", {
        ...base,
        shell: { title: "Admin EN" },
      }),
    ).toThrow(/empty overrides/);
  });

  it("keeps behaviour/scope/value-default props out of the translatable vocabulary and rejects them in packs", () => {
    const pilot = frCA();
    const vocabulary = adminLanguageVocabularyFromSeeds();
    const seedProp = (panelKey: string, elementId: string, propName: string): unknown => {
      const panel = ADMIN_PANEL_SEEDS.find((candidate) => candidate.key === panelKey);
      const elements = panel?.spec?.elements as
        | Record<string, { props?: Record<string, unknown> }>
        | undefined;
      return elements?.[elementId]?.props?.[propName];
    };
    const behaviourProps: Array<{
      panelKey: string;
      elementId: string;
      propName: string;
      seedValue: unknown;
      packValue: string;
      why: string;
    }> = [
      {
        panelKey: "admin_layout",
        elementId: "layoutAdmin",
        propName: "segment",
        seedValue: "",
        packValue: "default",
        why: "layout/audience scope selector",
      },
      {
        panelKey: "admin_auth",
        elementId: "loginBranding",
        propName: "segment",
        seedValue: "default",
        packValue: "default",
        why: "branding audience/scope selector",
      },
      {
        panelKey: "admin_content",
        elementId: "contentAdmin",
        propName: "richTextLinkDefault",
        seedValue: "https://",
        packValue: "https://example.com/",
        why: "rich-text link value prefix inserted into the editor",
      },
      {
        panelKey: "admin_integrations",
        elementId: "webhookSubscriptions",
        propName: "eventTypesDefault",
        seedValue: "order.paid, *",
        packValue: "order.paid",
        why: "webhook subscription filter-value default",
      },
    ];
    for (const { panelKey, elementId, propName, seedValue, packValue, why } of behaviourProps) {
      const label = `${panelKey}.${elementId}.${propName} (${why})`;
      // Guard: the seed really carries the behaviour/scope/value-default prop...
      expect(seedProp(panelKey, elementId, propName), label).toEqual(seedValue);
      // ...but it is not in the translatable vocabulary (explicitly excluded by the seed helper)...
      expect(
        vocabulary.panels[`admin_panel.${panelKey}`]?.[elementId]?.[propName],
        label,
      ).toBeUndefined();
      // ...and a pack that targets it is rejected before any write.
      expect(() =>
        validateAdminLanguagePackFile(`${propName}.json`, {
          ...pilot,
          panels: { [`admin_panel.${panelKey}`]: { [elementId]: { [propName]: packValue } } },
        }),
      ).toThrow(/unknown or non-translatable panel prop/);
    }
    // The previously audited behaviour paths are absent from the vocabulary too.
    for (const [panelKey, elementId, propName] of [
      ["admin_panel.admin_platform", "platformTenants", "onboardingHref"],
      ["admin_panel.admin_platform_onboarding", "platformOnboarding", "tenantListHref"],
      [
        "admin_panel.admin_platform_onboarding",
        "platformOnboarding",
        "tenantLanguagesHrefTemplate",
      ],
    ] as const) {
      expect(
        vocabulary.panels[panelKey]?.[elementId]?.[propName],
        `${panelKey}.${elementId}.${propName}`,
      ).toBeUndefined();
    }
  });

  it("rejects a dynamic seed prop when the vocabulary marks one", () => {
    const pilot = frCA();
    const vocabulary: AdminLanguageVocabulary = adminLanguageVocabularyFromSeeds();
    const homeVocabulary = vocabulary.panels["admin_panel.admin_home"]!;
    const home = homeVocabulary.home!;
    const dynamicVocabulary: AdminLanguageVocabulary = {
      ...vocabulary,
      panels: {
        ...vocabulary.panels,
        "admin_panel.admin_home": {
          ...homeVocabulary,
          home: { ...home, title: "dynamic" },
        },
      },
    };
    expect(() =>
      validateAdminLanguagePackFile(
        "dynamic.json",
        {
          ...pilot,
          panels: { "admin_panel.admin_home": { home: { title: "Titre" } } },
        },
        dynamicVocabulary,
      ),
    ).toThrow(/dynamic/);
  });

  it("rejects an inconsistent section translation", () => {
    const pilot = frCA();
    // Translate only one route of the Navigation section into a new label.
    const routes = { ...(pilot.routes ?? {}) };
    const firstNavigation = ADMIN_ROUTE_SEEDS.find((route) => route.section === "Navigation")!;
    routes[firstNavigation.seedKey] = {
      ...(routes[firstNavigation.seedKey] ?? {}),
      section: "Menu",
    };
    expect(() => validateAdminLanguagePackFile("split.json", { ...pilot, routes })).toThrow(
      /every route in base section 'Navigation'/,
    );

    // Two different translations of one base section.
    const navigationSeeds = ADMIN_ROUTE_SEEDS.filter((route) => route.section === "Navigation");
    const conflicting = { ...(pilot.routes ?? {}) };
    conflicting[navigationSeeds[0]!.seedKey] = {
      ...(conflicting[navigationSeeds[0]!.seedKey] ?? {}),
      section: "Menu",
    };
    conflicting[navigationSeeds[1]!.seedKey] = {
      ...(conflicting[navigationSeeds[1]!.seedKey] ?? {}),
      section: "Accueil",
    };
    expect(() =>
      validateAdminLanguagePackFile("conflict.json", { ...pilot, routes: conflicting }),
    ).toThrow(/translated to both/);

    // Moving every Account route onto the Platform base label (Platform left untranslated) would
    // merge two resulting sidebar groups; the validator rejects the collision.
    const ontoBase = { ...(pilot.routes ?? {}) };
    for (const route of ADMIN_ROUTE_SEEDS.filter((candidate) => candidate.section === "Account")) {
      ontoBase[route.seedKey] = {
        ...(ontoBase[route.seedKey] ?? {}),
        section: "Platform",
      };
    }
    for (const route of ADMIN_ROUTE_SEEDS.filter((candidate) => candidate.section === "Platform")) {
      ontoBase[route.seedKey] = {
        ...(ontoBase[route.seedKey] ?? {}),
        section: "Platform",
      };
    }
    expect(() =>
      validateAdminLanguagePackFile("onto-base.json", { ...pilot, routes: ontoBase }),
    ).toThrow(/collides with base section 'Platform'/);

    // Translating Navigation and Settings to the same new label merges them just like a split.
    const mergedSections = { ...(pilot.routes ?? {}) };
    for (const route of ADMIN_ROUTE_SEEDS.filter((candidate) =>
      ["Navigation", "Settings"].includes(candidate.section),
    )) {
      mergedSections[route.seedKey] = {
        ...(mergedSections[route.seedKey] ?? {}),
        section: "Menu",
      };
    }
    expect(() =>
      validateAdminLanguagePackFile("merge.json", { ...pilot, routes: mergedSections }),
    ).toThrow(/already used by base section/);
  });

  it("rejects non-canonical or duplicate locales, missing base pack and invalid JSON files", () => {
    const dir = mkdtempSync(join(tmpdir(), "noname-admin-language-"));
    try {
      const write = (name: string, value: unknown) =>
        writeFileSync(join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
      const base = basePack();
      const pilot = frCA();

      // Missing base pack.
      write("fr-CA.json", pilot);
      expect(() => loadAdminLanguagePacks(dir)).toThrow(/base pack 'en-US' is required/);
      rmSync(join(dir, "fr-CA.json"));

      // Invalid JSON.
      write("en-US.json", "{ not json");
      expect(() => loadAdminLanguagePacks(dir)).toThrow(/invalid JSON/);
      rmSync(join(dir, "en-US.json"));

      // Non-canonical locale.
      write("en-US.json", base);
      write("bad.json", { ...pilot, locale: "fr-ca" });
      expect(() => loadAdminLanguagePacks(dir)).toThrow(/not canonical/);
      rmSync(join(dir, "bad.json"));

      // Duplicate locale in two files.
      write("fr-CA.json", pilot);
      write("fr-CA-copy.json", pilot);
      expect(() => loadAdminLanguagePacks(dir)).toThrow(/already defined by/);
      rmSync(join(dir, "fr-CA-copy.json"));

      // A clean directory loads and validates.
      expect(loadAdminLanguagePacks(dir).map((pack) => pack.locale)).toEqual(["en-US", "fr-CA"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("seedAdminLanguagePacks idempotency", () => {
  it("upserts packs idempotently, updates only changed packs and never invokes panel/route writes", async () => {
    const memory = createMemoryAdminLanguageStore();
    const service = createAdminLanguageService({ store: memory.store });
    const packs = shippedPacks();
    // Drop-in friendly: the shipped directory may contain extra owner packs; counts follow the
    // loaded set rather than assuming exactly base + pilot.
    const packCount = packs.length;
    const packLocales = packs.map((pack) => pack.locale).sort();

    const first = await seedAdminLanguagePacks(service, packs);
    expect(first).toMatchObject({ created: packCount, updated: 0, unchanged: 0 });
    expect([...memory.packs.keys()].sort()).toEqual(packLocales);

    // Second run: identical content, no writes, same summary shape.
    const frUpdatedAt = memory.packs.get("fr-CA")?.updatedAt.toISOString();
    const second = await seedAdminLanguagePacks(service, packs);
    expect(second).toMatchObject({ created: 0, updated: 0, unchanged: packCount });
    expect(second.packs).toEqual(
      packs.map((pack) => ({ locale: pack.locale, outcome: "unchanged" })),
    );
    expect(memory.packs.get("fr-CA")?.updatedAt.toISOString()).toBe(frUpdatedAt);

    // A changed pack updates only that row and reports it.
    const changed = packs.map((pack) =>
      pack.locale === "fr-CA"
        ? { ...pack, shell: { ...(pack.shell ?? {}), signOut: "Se déconnecter maintenant" } }
        : pack,
    );
    const third = await seedAdminLanguagePacks(service, changed);
    expect(third).toMatchObject({ created: 0, updated: 1, unchanged: packCount - 1 });
    expect(memory.packs.get("fr-CA")?.pack.shell?.signOut).toBe("Se déconnecter maintenant");
    expect(memory.packs.get("en-US")?.pack).toEqual(basePack());
  });

  it("seeds the shipped packs into a fresh store without touching the platform fallback setting", async () => {
    const memory = createMemoryAdminLanguageStore();
    const service = createAdminLanguageService({ store: memory.store });
    await seedAdminLanguagePacks(service, shippedPacks());
    expect(memory.getFallbackValue()).toBeNull();
    const state = await service.getSelfState("u-1");
    const locales = state.options.map((option) => option.locale);
    // Base is always the first option; the pilot is eligible alongside it (owner drop-ins too).
    expect(state.options[0]).toMatchObject({ locale: "en-US", isBase: true });
    expect(locales).toEqual(expect.arrayContaining(["en-US", "fr-CA"]));
    expect(state.effectiveLocale).toBe("en-US");
  });
});
