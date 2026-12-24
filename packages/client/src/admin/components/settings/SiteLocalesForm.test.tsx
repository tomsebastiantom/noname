// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { SITE_LOCALES } from "@noname/documents";
import { siteLocalesLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { ApiFailureError } from "../../../lib/api";
import { handlers } from "../../../platform/handlers";
import { SiteLocalesForm } from "./SiteLocalesForm";

const mocks = vi.hoisted(() => ({
  loadSiteLocales: vi.fn(),
  saveSiteLocales: vi.fn(),
  previewDefaultLocale: vi.fn(),
  migrateDefaultLocale: vi.fn(),
}));

vi.mock("../../../documents/site-locales", () => mocks);

const SINGLE = {
  locales: ["en-US"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
  usage: { "en-US": { routes: 2, contentEntries: 1 } },
};

const TWO = {
  locales: ["en-US", "fr-CA"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
  usage: {
    "en-US": { routes: 1, contentEntries: 2 },
    "fr-CA": { routes: 1, contentEntries: 2 },
  },
};

const UNCONFIGURED = {
  locales: [],
  defaultLocale: null,
  missingLocalePolicy: "not_found" as const,
  repairNotes: ["No explicit default language is configured."],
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

// A published `admin_site_locales` panel seeded before the initial-set/picker labels existed:
// the new label props are absent and must fall back to the shipped copy.
const {
  addLocaleNoneAvailable: _addLocaleNoneAvailable,
  unconfiguredTitle: _unconfiguredTitle,
  unconfiguredHelp: _unconfiguredHelp,
  initialDefaultLabel: _initialDefaultLabel,
  initialDefaultPlaceholder: _initialDefaultPlaceholder,
  initialDefaultRequired: _initialDefaultRequired,
  initialSaveLabel: _initialSaveLabel,
  ...LEGACY_LOCALE_LABELS
} = siteLocalesLabels;

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderForm(
  orgId: string | null = null,
  labels: Record<string, unknown> = siteLocalesLabels,
): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <SiteLocalesForm
          props={{ ...(labels as typeof siteLocalesLabels), orgId }}
          emit={() => undefined}
        />
      </JSONUIProvider>,
    );
    await flush();
  });
}

function button(text: string): HTMLButtonElement {
  const found = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  if (!found) throw new Error(`button ${text} not rendered`);
  return found;
}

function controlByLabel(text: string): HTMLElement {
  const label = [...container.querySelectorAll("label")].find(
    (candidate) => candidate.textContent?.trim() === text,
  );
  const id = label?.getAttribute("for");
  const control = id ? document.getElementById(id) : null;
  if (!control) throw new Error(`control labelled ${text} not rendered`);
  return control;
}

function selectValue(labelText: string, value: string): void {
  const select = controlByLabel(labelText) as HTMLSelectElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")?.set;
  setter?.call(select, value);
  select.dispatchEvent(new Event("change", { bubbles: true }));
}

function optionTags(select: HTMLSelectElement): string[] {
  return [...select.options].map((option) => option.value);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mocks.loadSiteLocales.mockReset();
  mocks.saveSiteLocales.mockReset();
  mocks.previewDefaultLocale.mockReset();
  mocks.migrateDefaultLocale.mockReset();
  store = createStateStore({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SiteLocalesForm", () => {
  it("defaults the missing-page policy to 404 for a tenant that has not chosen, and lets it change", async () => {
    mocks.loadSiteLocales.mockResolvedValue({ ...SINGLE, missingLocalePolicy: "not_found" });
    await renderForm(null);

    const radios = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    expect(radios[1]?.checked).toBe(true);
    expect(radios[0]?.checked).toBe(false);

    await act(async () => {
      radios[0]?.click();
      await flush();
    });
    expect(radios[0]?.checked).toBe(true);
  });

  it("loads through the state store, then adds a supported locale with autonyms and saves it", async () => {
    mocks.loadSiteLocales.mockResolvedValue(SINGLE);
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null);

    expect(mocks.loadSiteLocales).toHaveBeenCalledWith(null);
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject(SINGLE);
    expect(container.textContent).toContain("English (United States)");
    // One locale means no "new default" select exists: there is nothing to choose.
    expect(container.querySelector("select")).not.toBeNull();

    const picker = controlByLabel(siteLocalesLabels.addLocaleLabel) as HTMLSelectElement;
    const tags = optionTags(picker);
    // The picker offers the supported registry minus what is already enabled, with autonyms.
    expect(tags).toEqual(["", ...SITE_LOCALES.filter((l) => l.tag !== "en-US").map((l) => l.tag)]);
    expect(
      [...picker.options].some(
        (option) => option.value === "fr-CA" && option.textContent === "Français (Canada)",
      ),
    ).toBe(true);

    await act(async () => {
      selectValue(siteLocalesLabels.addLocaleLabel, "fr-CA");
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.addLocaleButtonLabel).click();
      await flush();
    });
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");

    const radios = container.querySelectorAll<HTMLInputElement>('input[type="radio"]');
    await act(async () => {
      radios[1]?.click();
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.saveLabel).click();
      await flush();
    });

    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      { locales: ["en-US", "fr-CA"], missingLocalePolicy: "not_found" },
      null,
    );
    // A configured tenant's save never carries `defaultLocale`: that change belongs to the migration.
    expect(mocks.saveSiteLocales.mock.calls[0]?.[0]).not.toHaveProperty("defaultLocale");
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      locales: ["en-US", "fr-CA"],
      missingLocalePolicy: "not_found",
    });
    expect(container.textContent).toContain(siteLocalesLabels.savedMessage);
  });

  it("keeps an existing stored locale outside the registry readable and saveable", async () => {
    mocks.loadSiteLocales.mockResolvedValue({
      locales: ["en-US", "de-AT"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["en-US", "de-AT", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null);

    const picker = controlByLabel(siteLocalesLabels.addLocaleLabel) as HTMLSelectElement;
    expect(optionTags(picker)).not.toContain("de-AT");
    expect(optionTags(picker)).not.toContain("en-US");
    expect(container.textContent).toContain("de-AT");

    await act(async () => {
      selectValue(siteLocalesLabels.addLocaleLabel, "fr-CA");
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.addLocaleButtonLabel).click();
      await flush();
    });
    // A legacy stored tag is kept and shown, but it is not a valid migration *target* (a new choice).
    const target = controlByLabel(siteLocalesLabels.defaultChangeSelectLabel) as HTMLSelectElement;
    expect(optionTags(target)).toEqual(["fr-CA"]);
    await act(async () => {
      button(siteLocalesLabels.saveLabel).click();
      await flush();
    });

    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      { locales: ["en-US", "de-AT", "fr-CA"], missingLocalePolicy: "not_found" },
      null,
    );
  });

  it("supports initial set for an unconfigured tenant and shows repair notes", async () => {
    mocks.loadSiteLocales.mockResolvedValue(UNCONFIGURED);
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["fr-CA", "de-DE"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null);

    expect(container.textContent).toContain(siteLocalesLabels.unconfiguredTitle);
    expect(container.textContent).toContain(siteLocalesLabels.unconfiguredHelp);
    expect(container.textContent).toContain("No explicit default language is configured.");
    // No guided migration before there is a configured default.
    expect(container.textContent).not.toContain(siteLocalesLabels.defaultChangeTitle);
    expect(mocks.previewDefaultLocale).not.toHaveBeenCalled();

    const initial = controlByLabel(siteLocalesLabels.initialDefaultLabel) as HTMLSelectElement;
    expect(initial.required).toBe(true);
    expect(initial.value).toBe("");
    expect(optionTags(initial)).toEqual(["", ...SITE_LOCALES.map((locale) => locale.tag)]);
    expect([...initial.options].find((option) => option.value === "fr-CA")?.textContent).toBe(
      "Français (Canada)",
    );

    // Saving without a default is refused client-side (and the server requires it too).
    await act(async () => {
      button(siteLocalesLabels.initialSaveLabel).click();
      await flush();
    });
    expect(mocks.saveSiteLocales).not.toHaveBeenCalled();
    expect(container.textContent).toContain(siteLocalesLabels.initialDefaultRequired);

    // Choosing the default enables it; another locale can be added afterwards.
    await act(async () => {
      selectValue(siteLocalesLabels.initialDefaultLabel, "fr-CA");
      await flush();
    });
    expect(container.textContent).toContain("Français (Canada) (fr-CA)");
    expect(container.textContent).toContain(siteLocalesLabels.defaultBadgeLabel);

    await act(async () => {
      selectValue(siteLocalesLabels.addLocaleLabel, "de-DE");
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.addLocaleButtonLabel).click();
      await flush();
    });

    await act(async () => {
      button(siteLocalesLabels.initialSaveLabel).click();
      await flush();
    });
    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      { locales: ["fr-CA", "de-DE"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" },
      null,
    );
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      defaultLocale: "fr-CA",
      locales: ["fr-CA", "de-DE"],
    });
  });

  it("previews URL changes and confirms the platform tenant's migration with the digest", async () => {
    mocks.loadSiteLocales.mockResolvedValue(TWO);
    mocks.previewDefaultLocale.mockResolvedValue(PREVIEW);
    mocks.migrateDefaultLocale.mockResolvedValue({
      ...TWO,
      defaultLocale: "fr-CA",
    });
    await renderForm("org-2");

    expect(mocks.loadSiteLocales).toHaveBeenCalledWith("org-2");

    await act(async () => {
      button(siteLocalesLabels.defaultChangeReviewLabel).click();
      await flush();
    });
    expect(mocks.previewDefaultLocale).toHaveBeenCalledWith("fr-CA", "org-2");
    expect(store.get(ADMIN_STATE.siteLocales.preview)).toEqual(PREVIEW);
    expect(container.textContent).toContain("/en-us/about");
    expect(container.textContent).toContain(siteLocalesLabels.migrationChangesHeading);

    await act(async () => {
      button(siteLocalesLabels.migrationConfirmLabel).click();
      await flush();
    });

    expect(mocks.migrateDefaultLocale).toHaveBeenCalledWith(
      { defaultLocale: "fr-CA", digest: "digest" },
      "org-2",
    );
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({ defaultLocale: "fr-CA" });
    expect(store.get(ADMIN_STATE.siteLocales.preview)).toBeNull();
    expect(container.textContent).toContain(
      siteLocalesLabels.migrationSavedTemplate.replace("{locale}", "fr-CA"),
    );
  });

  it("shows conflicts from the preview and blocks confirmation", async () => {
    mocks.loadSiteLocales.mockResolvedValue(TWO);
    mocks.previewDefaultLocale.mockResolvedValue({
      ...PREVIEW,
      counts: { ...PREVIEW.counts, conflicts: 1, targetRoutesPromoted: 0 },
      conflicts: [
        {
          routeId: "r-fr",
          path: "/fr-ca/about",
          locale: "fr-CA",
          reason: "Collides with a reserved locale prefix",
        },
      ],
    });
    await renderForm(null);

    await act(async () => {
      button(siteLocalesLabels.defaultChangeReviewLabel).click();
      await flush();
    });

    expect(container.textContent).toContain(
      siteLocalesLabels.migrationConflictsTitleTemplate.replace("{count}", "1"),
    );
    expect(container.textContent).toContain("Collides with a reserved locale prefix");
    expect(button(siteLocalesLabels.migrationConfirmLabel).disabled).toBe(true);
  });

  it("shows the stale-preview notice when confirmation answers 409", async () => {
    mocks.loadSiteLocales.mockResolvedValue(TWO);
    mocks.previewDefaultLocale.mockResolvedValue(PREVIEW);
    mocks.migrateDefaultLocale.mockRejectedValue(
      new ApiFailureError("preview is stale", "CONFLICT", 409),
    );
    await renderForm(null);

    await act(async () => {
      button(siteLocalesLabels.defaultChangeReviewLabel).click();
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.migrationConfirmLabel).click();
      await flush();
    });

    expect(container.textContent).toContain(siteLocalesLabels.migrationStaleLabel);
    expect(store.get(ADMIN_STATE.siteLocales.migrationStale)).toBe(true);
  });

  it("shows the locale usage at its impact summary before a removal", async () => {
    mocks.loadSiteLocales.mockResolvedValue(TWO);
    const confirm = vi.fn().mockReturnValue(false);
    Object.defineProperty(window, "confirm", { configurable: true, value: confirm });
    await renderForm(null);

    expect(container.textContent).toContain(
      siteLocalesLabels.usageSummaryTemplate
        .replace("{routes}", "1")
        .replace("{contentEntries}", "2"),
    );
    const remove = [...container.querySelectorAll("button")].find(
      (candidate) =>
        candidate.textContent?.trim() === siteLocalesLabels.removeLabel && !candidate.disabled,
    );
    if (!remove) throw new Error("enabled remove button not rendered");
    await act(async () => {
      remove.click();
      await flush();
    });

    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("1 published route(s)"));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining("2 published content item(s)"));
  });

  it("keeps the initial-set form usable on an older published panel without the new labels", async () => {
    mocks.loadSiteLocales.mockResolvedValue(UNCONFIGURED);
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null, LEGACY_LOCALE_LABELS);

    // Fallbacks render the notice copy, the labelled required select and the save label.
    expect(container.textContent).toContain(siteLocalesLabels.unconfiguredTitle);
    expect(container.textContent).toContain(siteLocalesLabels.unconfiguredHelp);
    const initial = controlByLabel(siteLocalesLabels.initialDefaultLabel) as HTMLSelectElement;
    expect(
      [...initial.options].some(
        (option) =>
          option.value === "" && option.textContent === siteLocalesLabels.initialDefaultPlaceholder,
      ),
    ).toBe(true);

    // The save action still works and validates with the fallback alert copy.
    await act(async () => {
      button(siteLocalesLabels.initialSaveLabel).click();
      await flush();
    });
    expect(mocks.saveSiteLocales).not.toHaveBeenCalled();
    expect(container.textContent).toContain(siteLocalesLabels.initialDefaultRequired);

    await act(async () => {
      selectValue(siteLocalesLabels.initialDefaultLabel, "fr-CA");
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.initialSaveLabel).click();
      await flush();
    });
    expect(mocks.saveSiteLocales).toHaveBeenCalledWith(
      { locales: ["fr-CA"], defaultLocale: "fr-CA", missingLocalePolicy: "not_found" },
      null,
    );
  });

  it("shows the all-enabled fallback copy on an older published panel when every locale is enabled", async () => {
    mocks.loadSiteLocales.mockResolvedValue({
      locales: SITE_LOCALES.map((locale) => locale.tag),
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null, LEGACY_LOCALE_LABELS);

    expect(container.textContent).toContain(siteLocalesLabels.addLocaleNoneAvailable);
    expect((controlByLabel(siteLocalesLabels.addLocaleLabel) as HTMLSelectElement).disabled).toBe(
      true,
    );
  });
});
