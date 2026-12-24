// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { adminLanguageLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { AdminLanguageForm } from "./AdminLanguageForm";

const mocks = vi.hoisted(() => ({
  loadAdminLanguage: vi.fn(),
  saveAdminLanguage: vi.fn(),
  loadPlatformAdminLanguage: vi.fn(),
  savePlatformAdminLanguage: vi.fn(),
}));

vi.mock("../../../documents/admin-language", () => mocks);

type Labels = AdminComponentProps<"AdminLanguageForm">;

const LABELS: Labels = {
  ...adminLanguageLabels,
  title: "Admin language",
  description:
    "This changes only the language of your admin interface. It does not change the public site.",
};

/** The refreshed copy a French preference delivers after the manifest reload. */
const FRENCH_LABELS: Labels = {
  ...LABELS,
  title: "Langue de l'administration",
  description:
    "Modifie uniquement la langue de votre interface d'administration. Le site public n'est pas modifié.",
  saveLabel: "Enregistrer la langue",
  savingLabel: "Enregistrement…",
  savedMessage: "Langue d'administration enregistrée.",
};

const OPTIONS = [
  { locale: "en-US", label: "English (United States)", isBase: true },
  { locale: "de-DE", label: "Deutsch (Deutschland)" },
  { locale: "fr-CA", label: "Français (Canada)" },
];

const BASE_STATE = {
  preference: null,
  effectiveLocale: "en-US",
  fallbackLocale: null,
  baseLocale: "en-US",
  options: OPTIONS,
};

function filled(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderForm(labels: Labels = LABELS): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <AdminLanguageForm props={{ ...labels }} emit={() => undefined} />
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

function select(): HTMLSelectElement {
  const found = container.querySelector<HTMLSelectElement>("select");
  if (!found) throw new Error("language select not rendered");
  return found;
}

function choose(selectElement: HTMLSelectElement, value: string): void {
  // Select by option index: happy-dom's `select.value = ""` can leave no option selected,
  // which makes React's change target report an undefined value.
  const index = [...selectElement.options].findIndex((option) => option.value === value);
  if (index < 0) throw new Error(`option '${value}' not rendered`);
  selectElement.selectedIndex = index;
  selectElement.dispatchEvent(new Event("change", { bubbles: true }));
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  for (const mock of Object.values(mocks)) mock.mockReset();
  store = createStateStore({});
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("AdminLanguageForm", () => {
  it("loads through the mount action, shows the effective language and saves a chosen pack", async () => {
    mocks.loadAdminLanguage.mockResolvedValue(BASE_STATE);
    mocks.saveAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
    });
    await renderForm();

    expect(mocks.loadAdminLanguage).toHaveBeenCalledTimes(1);
    expect(store.get(ADMIN_STATE.adminLanguage.loaded)).toMatchObject(BASE_STATE);
    expect(container.textContent).toContain(LABELS.title);
    expect(container.textContent).toContain(LABELS.description);
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "English (United States)",
        source: LABELS.sourceBaseLabel,
      }),
    );

    // Options: "Use platform default" + every seeded pack (never site languages).
    const selectElement = select();
    expect([...selectElement.options].map((option) => [option.value, option.textContent])).toEqual([
      ["", LABELS.usePlatformDefaultLabel],
      ["en-US", "English (United States)"],
      ["de-DE", "Deutsch (Deutschland)"],
      ["fr-CA", "Français (Canada)"],
    ]);
    // No change yet → save is disabled.
    expect(button(LABELS.saveLabel).disabled).toBe(true);

    await act(async () => {
      choose(selectElement, "fr-CA");
      await flush();
    });
    expect(button(LABELS.saveLabel).disabled).toBe(false);
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });

    expect(mocks.saveAdminLanguage).toHaveBeenCalledWith("fr-CA");
    expect(store.get(ADMIN_STATE.adminLanguage.loaded)).toMatchObject({
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
    });
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "Français (Canada)",
        source: LABELS.sourcePreferenceLabel,
      }),
    );
    // The saved form is not dirty anymore.
    expect(button(LABELS.saveLabel).disabled).toBe(true);
  });

  it("clears the preference to 'Use platform default' and shows the fallback source", async () => {
    mocks.loadAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
      fallbackLocale: "de-DE",
    });
    mocks.saveAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: null,
      effectiveLocale: "de-DE",
      fallbackLocale: "de-DE",
    });
    await renderForm();

    // Preference wins over the fallback, and the fallback note explains the chain.
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "Français (Canada)",
        source: LABELS.sourcePreferenceLabel,
      }),
    );
    expect(container.textContent).toContain(
      filled(LABELS.fallbackNoteTemplate, { language: "Deutsch (Deutschland)" }),
    );

    await act(async () => {
      choose(select(), "");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });

    expect(mocks.saveAdminLanguage).toHaveBeenCalledWith(null);
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "Deutsch (Deutschland)",
        source: LABELS.sourceFallbackLabel,
      }),
    );
    // No preference → the fallback note is no longer shown.
    expect(container.textContent).not.toContain(
      filled(LABELS.fallbackNoteTemplate, { language: "Deutsch (Deutschland)" }),
    );
  });

  it("hides the selector and save button when fewer than two packs are seeded, but still shows the effective language", async () => {
    mocks.loadAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      options: [{ locale: "en-US", label: "English (United States)", isBase: true }],
    });
    await renderForm();

    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "English (United States)",
        source: LABELS.sourceBaseLabel,
      }),
    );
    expect(container.textContent).toContain(LABELS.singlePackHint);
  });

  it("shows a load error without rendering the form", async () => {
    mocks.loadAdminLanguage.mockRejectedValue(new Error("Admin language is not configured"));
    await renderForm();

    expect(container.textContent).toContain("Admin language is not configured");
    expect(container.querySelector("select")).toBeNull();
  });

  it("shows a save error and keeps the prior loaded preference when the server refuses", async () => {
    mocks.loadAdminLanguage.mockResolvedValue(BASE_STATE);
    mocks.saveAdminLanguage.mockRejectedValue(new Error("Select a seeded admin language pack."));
    await renderForm();

    await act(async () => {
      choose(select(), "fr-CA");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });

    expect(container.textContent).toContain("Select a seeded admin language pack.");
    expect(container.textContent).not.toContain(LABELS.savedMessage);
    expect(store.get(ADMIN_STATE.adminLanguage.loaded)).toMatchObject({
      preference: null,
      effectiveLocale: "en-US",
    });
  });

  it("renders the save notice from the current labels in both switch directions (walk finding 7)", async () => {
    // English → French: the notice must not keep the English string captured at submit time; once
    // the refreshed French labels arrive, the already-shown alert re-renders from them.
    mocks.loadAdminLanguage.mockResolvedValue(BASE_STATE);
    mocks.saveAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
    });
    await renderForm(LABELS);
    await act(async () => {
      choose(select(), "fr-CA");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.saveAdminLanguage).toHaveBeenCalledWith("fr-CA");
    // Before the refresh the current labels are still English; the alert uses them.
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).toContain(LABELS.title);

    await renderForm(FRENCH_LABELS);
    expect(container.textContent).toContain(FRENCH_LABELS.savedMessage);
    expect(container.textContent).not.toContain(LABELS.savedMessage);
    expect(container.textContent).toContain(FRENCH_LABELS.title);

    // A subsequent edit clears the saved notice (useCatalogSubmit.reset on change).
    await act(async () => {
      choose(select(), "en-US");
      await flush();
    });
    expect(container.textContent).not.toContain(FRENCH_LABELS.savedMessage);

    // French → English: start with French labels/state, save a switch back to the base language.
    act(() => root.unmount());
    store = createStateStore({});
    root = createRoot(container);
    mocks.loadAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: "fr-CA",
      effectiveLocale: "fr-CA",
    });
    mocks.saveAdminLanguage.mockResolvedValue({
      ...BASE_STATE,
      preference: "en-US",
      effectiveLocale: "en-US",
    });
    await renderForm(FRENCH_LABELS);
    await act(async () => {
      choose(select(), "en-US");
      await flush();
    });
    await act(async () => {
      button(FRENCH_LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.saveAdminLanguage).toHaveBeenLastCalledWith("en-US");
    // Still the French labels at this instant → French notice (not a captured English one).
    expect(container.textContent).toContain(FRENCH_LABELS.savedMessage);
    expect(container.textContent).not.toContain(LABELS.savedMessage);

    await renderForm(LABELS);
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).not.toContain(FRENCH_LABELS.savedMessage);
  });
});
