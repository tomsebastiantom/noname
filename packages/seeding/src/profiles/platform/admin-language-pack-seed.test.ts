import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PERMISSIONS } from "@noname/auth";
import { type AdminLanguagePack, adminManifestSchema } from "@noname/contracts";
import {
  adminShellLabels,
  displayLanguageLabels,
  llmSettingsLabels,
  platformLlmAdminLabels,
  siteLocalesLabels,
} from "@noname/layout-defaults";
import { describe, expect, it } from "vitest";
import {
  type AdminLanguageVocabulary,
  applyAdminLanguageToManifest,
  createAdminLanguageService,
  resolveAdminLanguage,
} from "../../../../server/src/domains/platform-admin/admin-language";
import { createMemoryAdminLanguageStore } from "../../../../server/src/domains/platform-admin/admin-language-memory";
import { createPlatformAdminService } from "../../../../server/src/domains/platform-admin/service";
import { createMemoryPlatformAdminStore } from "../../../../server/src/domains/platform-admin/test-store";
import {
  ADMIN_LANGUAGE_PACKS_DIR,
  adminLanguageVocabularyFromSeeds,
  loadAdminLanguagePacks,
  seedAdminLanguagePacks,
  validateAdminLanguagePackFile,
} from "./admin-language-pack-seed";
import {
  ADMIN_PANEL_SEEDS,
  ADMIN_ROUTE_SEEDS,
  PLATFORM_ACCOUNT_PANEL_KEY,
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
    expect(pilot.panels?.["admin_panel.admin_account"]?.displayLanguage?.savedMessage).toContain(
      "enregistrée",
    );
    expect(
      pilot.panels?.["admin_panel.admin_account"]?.securityAdmin?.statusUnknownDescription,
    ).toContain("deux facteurs");
  });

  it("keeps every {placeholder} set identical to its base seed/label string (audit of all pack templates)", () => {
    const placeholders = (value: string): string[] =>
      [...value.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!).sort();
    const baseShell: Record<string, string> = adminShellLabels;
    const baseRouteTitle = (seedKey: string): string | undefined =>
      ADMIN_ROUTE_SEEDS.find((route) => route.seedKey === seedKey)?.title;
    const basePanelValue = (panelKey: string, elementId: string, propName: string): unknown => {
      const seed = ADMIN_PANEL_SEEDS.find((panel) => panel.seedKey === panelKey);
      if (!seed) return undefined;
      const elements = seed.spec?.elements as
        Record<string, { props?: Record<string, unknown> }> | undefined;
      const direct = elements?.[elementId]?.props?.[propName];
      if (direct !== undefined) return direct;
      // A few panel labels are supplied by `panelProps` from the seed title/description rather
      // than stored as literal spec props; resolve those too.
      if (propName === "title") return seed.title;
      if (propName === "description") return seed.description;
      return undefined;
    };

    let checked = 0;
    for (const pack of shippedPacks()) {
      if (pack.locale === "en-US") continue;
      const check = (label: string, baseValue: unknown, translated: string): void => {
        expect(typeof baseValue, `${label}: base seed string missing`).toBe("string");
        expect(placeholders(translated), `${label}: {placeholder} set`).toEqual(
          placeholders(String(baseValue)),
        );
        checked += 1;
      };
      for (const [key, value] of Object.entries(pack.shell ?? {})) {
        check(`shell.${key}`, baseShell[key], value);
      }
      for (const [key, override] of Object.entries(pack.routes ?? {})) {
        if (override.title !== undefined) {
          check(`routes.${key}.title`, baseRouteTitle(key), override.title);
        }
      }
      for (const [panelKey, elements] of Object.entries(pack.panels ?? {})) {
        for (const [elementId, props] of Object.entries(elements)) {
          for (const [propName, value] of Object.entries(props)) {
            check(
              `${panelKey}.${elementId}.${propName}`,
              basePanelValue(panelKey, elementId, propName),
              value,
            );
          }
        }
      }
    }
    // Every translated override string in the shipped packs is covered by the audit (the pilot
    // currently carries ~500; a drop-in owner pack only adds more). Catches dropped/renamed
    // `{token}` placeholders and stale template copy across all panels/routes/shell labels.
    expect(checked).toBeGreaterThan(400);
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
      PLATFORM_ACCOUNT_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
      PLATFORM_ONBOARDING_PANEL_KEY,
      "admin_home",
      "admin_account",
      "admin_platform",
      "admin_platform_llm",
      "admin_site_locales",
      "admin_access",
      "admin_routes",
      "admin_content",
      "admin_forms",
      "admin_integrations",
      "admin_ai",
    ]) {
      expect(
        panels[`admin_panel.${key}`],
        `panel ${key} is not translated by the pilot`,
      ).toBeDefined();
    }
    // The Integrations tab strip is flat string copy (not a nested config array), so the pilot
    // pack can translate its labels/descriptions like every other panel.
    const integrationsTabs = panels["admin_panel.admin_integrations"]?.integrationsTabs ?? {};
    expect(integrationsTabs.emailTabLabel).toBe("Courriel et livraison");
    expect(integrationsTabs.webhooksTabLabel).toBe("Webhooks");
    expect(String(integrationsTabs.oauthTabDescription)).toContain("Nango");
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
    // The pilot now covers the FULL tenant Languages form label set (all 53 `siteLocalesLabels`
    // keys — finding 8: the platform disclosure reads these through the manifest).
    expect(siteLocales.migrationSavedTemplate).toContain("{locale}");
    expect(siteLocales.migrationSummaryTemplate).toContain("{defaultRoutes}");
    expect(siteLocales.migrationReplacedTemplate).toContain("{target}");
    expect(siteLocales.usageSummaryTemplate).toContain("{routes}");
    expect(siteLocales.removeImpactTemplate).toContain("{contentEntries}");
    expect(siteLocales.repairWarningTitle).toBe(
      "Les paramètres de langue enregistrés ont dû être réparés",
    );
    expect(Object.keys(siteLocales).sort()).toEqual(Object.keys(siteLocalesLabels).sort());

    // The guided platform provider setup wizard copy follows the flat label keys:
    // the pilot translates the new wizard steps/buttons/helpers and keeps placeholders.
    const platformLlm = panels["admin_panel.admin_platform_llm"]?.platformLlm ?? {};
    expect(platformLlm.providerAddProviderLabel).toBe("Ajouter un fournisseur de plateforme");
    expect(platformLlm.providerAddKeyLabel).toBe("Ajouter une clé");
    expect(platformLlm.providerSetupTestLabel).toBe("Tester et récupérer les modèles");
    expect(platformLlm.providerSetupManualModelAddLabel).toBe("Ajouter un modèle manuel");
    expect(platformLlm.providerSetupSkipVerificationLabel).toBe(
      "Continuer avec des modèles manuels (clé non vérifiée)",
    );
    expect(String(platformLlm.providerSetupStepOfTemplate)).toContain("{step}");
    expect(String(platformLlm.providerSetupStepOfTemplate)).toContain("{total}");

    // Full platform-console panel (finding 9): every translatable prop of `platformTenants` and
    // `schedules` is translated; only behaviour paths (`onboardingHref`) stay excluded.
    expect(platformTenants.statusColumnHeader).toBe("Statut");
    expect(platformTenants.provisioningColumnHeader).toBe("Provisionnement");
    expect(platformTenants.releaseIdPlaceholder).toBe("uuid de version");
    expect(platformTenants.ackPrompt).toContain("verdict");
    expect(platformTenants.purgeConfirmMessage).toContain("irréversible");
    expect(String(platformTenants.historyFromTemplate)).toContain("{from}");
    expect(String(platformTenants.purgeStuckErrorTemplate)).toContain("{error}");
    // L2 walk-fix per-row invite copy: queued wording only (never "delivered").
    expect(String(platformTenants.inviteEmailQueuedMessage)).toContain(
      "mis en file pour livraison",
    );
    expect(String(platformTenants.inviteEmailNotQueuedMessage)).toContain(
      "n'a pas été mis en file pour livraison",
    );
    expect(JSON.stringify(platformTenants)).not.toContain("delivered");
    const schedules = panels["admin_panel.admin_platform"]?.schedules ?? {};
    expect(schedules.title).toBe("Planifications");
    expect(schedules.runNowLabel).toBe("Exécuter maintenant");
    expect(String(schedules.runDryNoticeTemplate)).toContain("{name}");
    expect(String(schedules.runDryNoticeTemplate)).toContain("{items}");
    expect(schedules.deleteConfirmMessage).toContain("historique");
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
    // L2 walk-fix: refresh status + queued/not-queued invite copy replace the delivered-era labels.
    expect(onboarding.refreshStatusLabel).toBe("Actualiser le statut");
    expect(onboarding.refreshingStatusLabel).toBe("Actualisation…");
    expect(String(onboarding.refreshFailedMessage)).toContain("statut de provisionnement");
    expect(String(onboarding.inviteEmailQueuedLabel)).toContain("mis en file pour livraison");
    expect(String(onboarding.inviteEmailNotQueuedMessage)).toContain(
      "n'a pas été mis en file pour livraison",
    );
    expect(onboarding.inviteEmailDeliveredLabel).toBeUndefined();
    expect(onboarding.inviteEmailNotDeliveredMessage).toBeUndefined();
    expect(JSON.stringify(onboarding)).not.toContain("delivered");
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
    // L2 walk-fix final: 53 translatable + 2 behaviour paths (`tenantListHref`,
    // `tenantLanguagesHrefTemplate`) = 55 flat props; L110 added the translatable
    // `stepNotificationTemplatesLabel` for the notification-template provisioning step.
    expect(onboardingTranslatable, "L2 walk-fix onboarding translatable label count").toHaveLength(
      54,
    );
    expect(onboarding.stepNotificationTemplatesLabel).toBe("Configuration de vos notifications");
    expect(Object.keys(onboarding).sort()).toEqual(onboardingTranslatable);
    // Full panels: the three language panels, L2's onboarding panel, the tenant Languages form,
    // and the whole platform console panel (`platformTenants` 55 + `schedules` 52 = 107 labels).
    const platformVocabulary = vocabulary.panels["admin_panel.admin_platform"] ?? {};
    const platformTranslatableCount = Object.values(platformVocabulary).reduce(
      (total, props) => total + Object.values(props).filter((kind) => kind === "string").length,
      0,
    );
    expect(platformTranslatableCount, "full admin_platform panel translatable labels").toBe(110);
    for (const key of [
      PLATFORM_ACCOUNT_PANEL_KEY,
      PLATFORM_ADMIN_LANGUAGE_SETTINGS_PANEL_KEY,
      PLATFORM_ONBOARDING_PANEL_KEY,
      "admin_site_locales",
      "admin_platform",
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
    // The tenant My account panel is only partially translated, but its display-language card is
    // fully translated because it is a new user-facing surface.
    expect(Object.keys(panels["admin_panel.admin_account"]?.displayLanguage ?? {}).sort()).toEqual(
      ["description", "title", ...Object.keys(displayLanguageLabels)].sort(),
    );
    // The removed separate language panels must not survive in the pilot pack.
    expect(panels).not.toHaveProperty("admin_panel.admin_account_language");
    expect(panels).not.toHaveProperty("admin_panel.admin_platform_language");
  });

  it("covers every flat AI & LLM label in the captured vocabulary and keeps admin_ai pack parity", () => {
    const pilot = frCA();
    const panelKey = "admin_panel.admin_ai";
    const vocabulary = adminLanguageVocabularyFromSeeds();
    const panelVocabulary = vocabulary.panels[panelKey] ?? {};
    const panelOverrides = pilot.panels?.[panelKey] ?? {};
    // The whole seeded panel: every element's translatable string props are present, and no pack
    // key targets a non-translatable prop.
    for (const [elementId, props] of Object.entries(panelVocabulary)) {
      const translatable = Object.entries(props)
        .filter(([, kind]) => kind === "string")
        .map(([propName]) => propName)
        .sort();
      expect(
        Object.keys(panelOverrides[elementId] ?? {}).sort(),
        `${panelKey}.${elementId}`,
      ).toEqual(translatable);
    }
    const llmSettings = panelOverrides.llmSettings ?? {};
    // Exact parity with the base label table (title/description included) — the pack must not miss
    // a label or carry a stale one after the value-map flattening.
    expect(Object.keys(llmSettings).sort()).toEqual(Object.keys(llmSettingsLabels).sort());
    for (const [key, value] of Object.entries(llmSettings)) {
      expect(String(value).trim(), `${panelKey}.llmSettings.${key} must be translated`).not.toBe(
        "",
      );
    }
    // D-040: the eight nested value maps are gone; the 20 enum labels are scalar string props.
    for (const removed of [
      "providerKindLabels",
      "providerScopeLabels",
      "providerStatusLabels",
      "fundingLabels",
      "credentialStatusLabels",
      "modelSourceLabels",
      "overrideStateLabels",
      "usageScopeLabels",
    ]) {
      expect(llmSettings, `${panelKey}.llmSettings.${removed}`).not.toHaveProperty(removed);
    }
    for (const scalar of [
      "providerKindOpenaiCompatibleLabel",
      "providerKindAnthropicLabel",
      "providerScopePlatformLabel",
      "providerScopeOrgLabel",
      "providerStatusActiveLabel",
      "providerStatusDisabledLabel",
      "fundingPlatformLabel",
      "fundingTenantLabel",
      "credentialStatusActiveLabel",
      "credentialStatusDisabledLabel",
      "credentialStatusRevokedLabel",
      "modelSourceFetchedLabel",
      "modelSourceManualLabel",
      "overrideStateNoneLabel",
      "overrideStateActiveLabel",
      "overrideStateDisabledLabel",
      "overrideStateExpiredLabel",
      "overrideStateTrialExpiredLabel",
      "usageScopeOrgLabel",
      "usageScopeOwnLabel",
    ]) {
      expect(String(llmSettings[scalar] ?? ""), `${panelKey}.llmSettings.${scalar}`).not.toBe("");
    }
  });

  it("keeps the platform LLM pack in exact parity with its base label table", () => {
    const pilot = frCA();
    const platformLlm = pilot.panels?.["admin_panel.admin_platform_llm"]?.platformLlm ?? {};
    // The platform console is a platform-owned surface: every flat label prop must be translated,
    // with no stale keys left behind (the same parity D-040 required for the tenant admin_ai pack).
    expect(Object.keys(platformLlm).sort()).toEqual(Object.keys(platformLlmAdminLabels).sort());
    for (const [key, value] of Object.entries(platformLlm)) {
      expect(String(value).trim(), `admin_platform_llm.platformLlm.${key}`).not.toBe("");
    }
    for (const [key, baseValue] of Object.entries(platformLlmAdminLabels)) {
      const placeholder = (set: string) =>
        [...set.matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort();
      expect(
        placeholder(String(platformLlm[key] ?? "")),
        `admin_platform_llm.platformLlm.${key} placeholders`,
      ).toEqual(placeholder(String(baseValue)));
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
    expect(accountOverrides.requestAccessLabel).toBeUndefined();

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
      Record<string, { props?: Record<string, unknown> }> | undefined;
    const props = elements?.accountAdmin?.props;
    // Translated key → pilot copy.
    expect(props?.identitySectionTitle).toBe("Vous");
    // Missing key → base source copy.
    expect(props?.requestAccessLabel).toBe("Need another area? Ask a store admin to grant it.");
    expect(props?.passwordResetUnavailableLabel).toBe(
      "No email on file — ask a store admin to set one.",
    );
    expect(props?.description).toContain("préférences de notification");
    // Personal notification preferences are translated inside My account now.
    const prefsProps = elements?.accountNotificationPrefs?.props;
    expect(prefsProps?.title).toBe("Préférences de notification");
    expect(prefsProps?.inboxLinkLabel).toBe("Voir la boîte de réception des notifications →");
    expect(prefsProps?.channelEmailLabel).toBe("E-mail");
    expect(prefsProps?.triggerAgentReviewRequestedLabel).toBe("Notifications de révision d'agents");
  });
});

describe("pack validation against the seeded vocabulary", () => {
  // Temp-dir I/O is ~0.1 s alone but can be starved past the global 15 s while the full parallel
  // suite is running on Windows; this is a load allowance, like the route-census probe's 60 s.
  const FILE_IO_TIMEOUT_MS = 60_000;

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
        Record<string, { props?: Record<string, unknown> }> | undefined;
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

  it(
    "rejects non-canonical or duplicate locales, missing base pack and invalid JSON files",
    () => {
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
    },
    FILE_IO_TIMEOUT_MS,
  );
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
    const locales = state.displayLanguage.options.map((option) => option.locale);
    // Base is always the first option; the pilot is eligible alongside it (owner drop-ins too).
    expect(state.displayLanguage.options[0]).toMatchObject({ locale: "en-US", isBase: true });
    expect(locales).toEqual(expect.arrayContaining(["en-US", "fr-CA"]));
    expect(state.displayLanguage.effectiveLocale).toBe("en-US");
  });
});

describe("manifest localization for the shared Languages disclosure (findings 8/9)", () => {
  const ORG = "platform-org";
  const TENANT = "tenant-org";
  const ACTOR = { actorType: "service" as const, actorId: "seed:test" };

  /**
   * Real seeded `admin_site_locales` panel + `/admin/settings/languages` tenant-surface route,
   * shipped packs seeded into the admin-language store, and a platform-admin service resolving the
   * caller's language per request — the same shape the bootstrap wires.
   */
  async function fixture() {
    const platformStore = createMemoryPlatformAdminStore();
    const languageMemory = createMemoryAdminLanguageStore();
    const languageService = createAdminLanguageService({ store: languageMemory.store });
    await seedAdminLanguagePacks(languageService, shippedPacks());
    const service = createPlatformAdminService({
      store: platformStore.store,
      adminLanguage: {
        resolveForManifest: ({ userId }) => languageService.resolveForManifest(userId),
      },
    });
    const seed = ADMIN_PANEL_SEEDS.find((panel) => panel.key === "admin_site_locales");
    if (!seed?.spec) throw new Error("admin_site_locales seed spec is missing");
    const panel = await service.createPanel(
      ORG,
      {
        title: seed.title,
        description: seed.description,
        renderMode: "spec",
        spec: seed.spec,
        contentRefs: [],
      },
      ACTOR,
      { key: seed.seedKey },
    );
    await service.publishPanel(ORG, panel.id, panel.revision, ACTOR);
    const route = await service.createRoute(
      ORG,
      {
        path: "/admin/settings/languages",
        panelRef: panel.id,
        title: "Languages",
        section: "Settings",
        order: 105,
        surface: "tenant",
        requiredPermissions: [PERMISSIONS.TENANT_MANAGE],
      },
      ACTOR,
      { key: "admin_route.languages" },
    );
    await service.publishRoute(ORG, route.id, route.revision, ACTOR);
    return { service, languageService };
  }

  it("carries French siteLocales labels on the tenant panel and on BOTH manifests; base caller gets base labels", async () => {
    const { service, languageService } = await fixture();
    await languageService.setUserPreference("u-fr", "fr-CA");
    const pilot = frCA();
    const frenchSiteLocales = pilot.panels?.["admin_panel.admin_site_locales"]?.siteLocales ?? {};
    // The pilot covers the full SiteLocalesForm label set: every key of the base bundle, all translated.
    expect(Object.keys(frenchSiteLocales).sort()).toEqual(Object.keys(siteLocalesLabels).sort());
    for (const [key, baseValue] of Object.entries(siteLocalesLabels)) {
      expect(frenchSiteLocales[key], `pilot siteLocales.${key}`).toBeTruthy();
      expect(frenchSiteLocales[key], `pilot siteLocales.${key} must be French`).not.toBe(baseValue);
    }

    // --- Tenant French caller: route → panelRef → localized `siteLocales` props. ---
    const tenantFr = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.TENANT_MANAGE],
      userId: "u-fr",
    });
    expect(adminManifestSchema.parse(tenantFr)).toBeTruthy();
    const languagesRoute = tenantFr.routes.find(
      (route) => route.path === "/admin/settings/languages",
    );
    expect(languagesRoute, "tenant manifest carries /admin/settings/languages").toBeDefined();
    const languagesPanel = tenantFr.panels.find((panel) => panel.id === languagesRoute?.panelRef);
    expect(languagesPanel, "route panelRef resolves in the manifest").toBeDefined();
    const tenantElements = languagesPanel?.spec?.elements as
      Record<string, { props?: Record<string, unknown> }> | undefined;
    const tenantProps = tenantElements?.siteLocales?.props ?? {};
    // Every label SiteLocalesForm consumes (the full base bundle) is present and French.
    expect(Object.keys(tenantProps).sort()).toEqual(Object.keys(siteLocalesLabels).sort());
    for (const [key, value] of Object.entries(frenchSiteLocales)) {
      expect(tenantProps[key], `tenant manifest panel siteLocales.${key}`).toBe(value);
    }
    expect(tenantProps.title).toBe("Langues");
    expect(tenantProps.saveLabel).toBe("Enregistrer les langues");
    // Both manifests carry the same resolved flat labels.
    expect(tenantFr.adminLanguage?.siteLocalesLabels).toEqual(frenchSiteLocales);

    // --- Platform French caller: no tenant route/panel, but the disclosure labels are present. ---
    const platformFr = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
      userId: "u-fr",
    });
    expect(adminManifestSchema.parse(platformFr)).toBeTruthy();
    expect(
      platformFr.routes.some((route) => route.path === "/admin/settings/languages"),
      "tenant-surface Languages route stays out of the platform manifest",
    ).toBe(false);
    expect(
      platformFr.panels.some((panel) => panel.id === languagesRoute?.panelRef),
      "tenant-surface Languages panel stays out of the platform manifest",
    ).toBe(false);
    expect(platformFr.adminLanguage?.siteLocalesLabels).toEqual(frenchSiteLocales);
    expect(platformFr.adminLanguage?.siteLocalesLabels?.title).toBe("Langues");
    expect(platformFr.adminLanguage?.siteLocalesLabels?.saveLabel).toBe("Enregistrer les langues");
    expect(Object.keys(platformFr.adminLanguage?.siteLocalesLabels ?? {}).sort()).toEqual(
      Object.keys(siteLocalesLabels).sort(),
    );
    // No seed keys, behaviour paths or orgId leak through the label map or the manifest.
    const platformLabelsJson = JSON.stringify(platformFr.adminLanguage?.siteLocalesLabels);
    expect(platformLabelsJson).not.toContain("seedKey");
    expect(platformLabelsJson).not.toContain("admin_panel.");
    expect(platformLabelsJson).not.toContain('"orgId"');
    expect(JSON.stringify(platformFr)).not.toContain("seedKey");
    expect(JSON.stringify(tenantFr)).not.toContain("seedKey");

    // --- Base caller: base English labels on both manifests and the panel. ---
    const tenantEn = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.TENANT_MANAGE],
      userId: "u-en",
    });
    expect(tenantEn.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    const enRoute = tenantEn.routes.find((route) => route.path === "/admin/settings/languages");
    const enElements = tenantEn.panels.find((panel) => panel.id === enRoute?.panelRef)?.spec
      ?.elements as Record<string, { props?: Record<string, unknown> }> | undefined;
    expect(enElements?.siteLocales?.props?.title).toBe("Languages");
    expect(enElements?.siteLocales?.props?.saveLabel).toBe("Save languages");
    expect(enElements?.siteLocales?.props?.savedMessage).toBe("Languages saved.");
    const platformEn = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
      userId: "u-en",
    });
    expect(platformEn.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });

    // --- Platform fallback reaches preference-less callers on both surfaces; an explicit base
    // preference still beats the French fallback on both. ---
    await languageService.setPlatformFallback("fr-CA", ACTOR);
    await languageService.setUserPreference("u-en", "en-US");
    const fallbackTenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.TENANT_MANAGE],
      userId: "u-nopref",
    });
    expect(fallbackTenant.adminLanguage?.siteLocalesLabels).toEqual(frenchSiteLocales);
    const fallbackPlatform = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
      userId: "u-nopref",
    });
    expect(fallbackPlatform.adminLanguage?.siteLocalesLabels).toEqual(frenchSiteLocales);
    const explicitBaseTenant = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: TENANT,
      permissions: [PERMISSIONS.TENANT_MANAGE],
      userId: "u-en",
    });
    expect(explicitBaseTenant.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
    const explicitBasePlatform = await service.manifest({
      platformOrgId: ORG,
      callerOrgId: ORG,
      permissions: [],
      userId: "u-en",
    });
    expect(explicitBasePlatform.adminLanguage?.siteLocalesLabels).toEqual({ ...siteLocalesLabels });
  });
});

describe("admin navigation label vocabulary and pilot pack", () => {
  it("validates navigation override keys against the seeded menu node ids and ships fr-CA menu translations", () => {
    const vocabulary = adminLanguageVocabularyFromSeeds();
    expect(vocabulary.navigation).toBeDefined();
    // The unlabelled primary group is recorded as structural (false); links and labelled groups are
    // labelable. A pack may not target the structural group.
    expect(vocabulary.navigation?.primary).toBe(false);
    expect(vocabulary.navigation?.settings).toBe(true);
    expect(vocabulary.navigation?.orders).toBe(true);
    expect(vocabulary.navigation?.["platform.account"]).toBe(true);

    const pilot = frCA();
    const labelableNodeIds = Object.entries(vocabulary.navigation ?? {})
      .filter(([, labelable]) => labelable)
      .map(([nodeId]) => nodeId)
      .sort();
    expect(Object.keys(pilot.navigation ?? {}).sort()).toEqual(labelableNodeIds);
    for (const [nodeId, label] of Object.entries(pilot.navigation ?? {})) {
      expect(label, `navigation.${nodeId}`).toBeTruthy();
    }
    expect(basePack().navigation ?? {}).toEqual({});

    const unknown = {
      ...pilot,
      navigation: { ...(pilot.navigation ?? {}), "not-a-node": "Inconnu" },
    };
    expect(() => validateAdminLanguagePackFile("unknown-nav.json", unknown)).toThrow(
      /unknown navigation node id/,
    );
    const structural = {
      ...pilot,
      navigation: { ...(pilot.navigation ?? {}), primary: "Principal" },
    };
    expect(() => validateAdminLanguagePackFile("structural-nav.json", structural)).toThrow(
      /structural unlabelled group/,
    );
    const baseNavigation = {
      ...basePack(),
      navigation: { settings: "Settings" },
    };
    expect(() => validateAdminLanguagePackFile("base-nav.json", baseNavigation)).toThrow(
      /must have empty overrides/,
    );
    // A blank navigation label is rejected (schema-level non-blank value).
    expect(() =>
      validateAdminLanguagePackFile("blank-nav.json", {
        ...pilot,
        navigation: { ...(pilot.navigation ?? {}), settings: "   " },
      }),
    ).toThrow();
  });
});
