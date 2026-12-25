// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { displayLanguageLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { DisplayLanguageForm } from "./DisplayLanguageForm";

const mocks = vi.hoisted(() => ({
  loadUserPreferences: vi.fn(),
  saveUserPreferences: vi.fn(),
  loadPlatformAdminLanguage: vi.fn(),
  savePlatformAdminLanguage: vi.fn(),
}));

vi.mock("../../../documents/user-preferences", () => mocks);

type Labels = AdminComponentProps<"DisplayLanguageForm">;

const LABELS: Labels = {
  ...displayLanguageLabels,
  title: "Display language",
  description:
    "This changes only the language of the admin interface you see. It affects only your account and never changes the public site.",
};

/** The refreshed copy a French preference delivers after the manifest reload. */
const FRENCH_LABELS: Labels = {
  ...LABELS,
  title: "Langue d'affichage",
  description:
    "Modifie uniquement la langue de l'interface d'administration que vous voyez. Cela n'affecte que votre compte et ne modifie jamais le site public.",
  saveLabel: "Enregistrer la langue",
  savingLabel: "Enregistrement…",
  savedMessage: "Langue d'affichage enregistrée.",
};

const OPTIONS = [
  { locale: "en-US", label: "English (United States)", isBase: true },
  { locale: "de-DE", label: "Deutsch (Deutschland)" },
  { locale: "fr-CA", label: "Français (Canada)" },
];

function state(
  displayLocale: string | null,
  effectiveLocale: string,
  fallbackLocale: string | null = null,
  options = OPTIONS,
) {
  return {
    preferences: { displayLocale },
    displayLanguage: {
      effectiveLocale,
      fallbackLocale,
      baseLocale: "en-US",
      options,
    },
  };
}

const BASE_STATE = state(null, "en-US");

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
        <DisplayLanguageForm props={{ ...labels }} emit={() => undefined} />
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

describe("DisplayLanguageForm", () => {
  it("loads through the mount action, shows the effective language and saves a chosen pack", async () => {
    mocks.loadUserPreferences.mockResolvedValue(BASE_STATE);
    mocks.saveUserPreferences.mockResolvedValue(state("fr-CA", "fr-CA"));
    await renderForm();

    expect(mocks.loadUserPreferences).toHaveBeenCalledTimes(1);
    expect(store.get(ADMIN_STATE.userPreferences.loaded)).toMatchObject(BASE_STATE);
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

    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: "fr-CA" });
    expect(store.get(ADMIN_STATE.userPreferences.loaded)).toMatchObject(state("fr-CA", "fr-CA"));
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
    mocks.loadUserPreferences.mockResolvedValue(state("fr-CA", "fr-CA", "de-DE"));
    mocks.saveUserPreferences.mockResolvedValue(state(null, "de-DE", "de-DE"));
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

    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: null });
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

  it("does not present a stale stored pack as the active preference but lets the user clear it", async () => {
    mocks.loadUserPreferences.mockResolvedValue(state("ja-JP", "en-US"));
    mocks.saveUserPreferences.mockResolvedValue(state(null, "en-US"));
    await renderForm();

    // The stale tag is not an active/selectable pack, so resolution and the card show the base/
    // fallback source. It stays visible as the selected disabled option so the user can clear it.
    expect(select().value).toBe("ja-JP");
    expect([...select().options].find((option) => option.value === "ja-JP")?.disabled).toBe(true);
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, {
        language: "English (United States)",
        source: LABELS.sourceBaseLabel,
      }),
    );
    expect(container.textContent).not.toContain(LABELS.sourcePreferenceLabel);
    expect(button(LABELS.saveLabel).disabled).toBe(true);

    await act(async () => {
      choose(select(), "");
      await flush();
    });
    expect(button(LABELS.saveLabel).disabled).toBe(false);
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: null });
  });

  it("hides the selector and save button when fewer than two packs are seeded, but still shows the effective language", async () => {
    mocks.loadUserPreferences.mockResolvedValue(
      state(null, "en-US", null, [
        { locale: "en-US", label: "English (United States)", isBase: true },
      ]),
    );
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
    mocks.loadUserPreferences.mockRejectedValue(new Error("User preferences are not configured"));
    await renderForm();

    expect(container.textContent).toContain("User preferences are not configured");
    expect(container.querySelector("select")).toBeNull();
  });

  it("shows a save error and keeps the prior loaded preference when the server refuses", async () => {
    mocks.loadUserPreferences.mockResolvedValue(BASE_STATE);
    mocks.saveUserPreferences.mockRejectedValue(
      new Error("Select a seeded display language pack."),
    );
    await renderForm();

    await act(async () => {
      choose(select(), "fr-CA");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });

    expect(container.textContent).toContain("Select a seeded display language pack.");
    expect(container.textContent).not.toContain(LABELS.savedMessage);
    expect(store.get(ADMIN_STATE.userPreferences.loaded)).toMatchObject(BASE_STATE);
  });

  it("renders the save notice from the current labels in both switch directions (walk finding 7)", async () => {
    // English → French: the notice must not keep the English string captured at submit time; once
    // the refreshed French labels arrive, the already-shown alert re-renders from them.
    mocks.loadUserPreferences.mockResolvedValue(BASE_STATE);
    mocks.saveUserPreferences.mockResolvedValue(state("fr-CA", "fr-CA"));
    await renderForm(LABELS);
    await act(async () => {
      choose(select(), "fr-CA");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.saveUserPreferences).toHaveBeenCalledWith({ displayLocale: "fr-CA" });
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
    mocks.loadUserPreferences.mockResolvedValue(state("fr-CA", "fr-CA"));
    mocks.saveUserPreferences.mockResolvedValue(state("en-US", "en-US"));
    await renderForm(FRENCH_LABELS);
    await act(async () => {
      choose(select(), "en-US");
      await flush();
    });
    await act(async () => {
      button(FRENCH_LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.saveUserPreferences).toHaveBeenLastCalledWith({ displayLocale: "en-US" });
    // Still the French labels at this instant → French notice (not a captured English one).
    expect(container.textContent).toContain(FRENCH_LABELS.savedMessage);
    expect(container.textContent).not.toContain(LABELS.savedMessage);

    await renderForm(LABELS);
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).not.toContain(FRENCH_LABELS.savedMessage);
  });
});
