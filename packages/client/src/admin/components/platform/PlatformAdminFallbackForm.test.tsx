// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import type { AdminComponentProps } from "@noname/catalog";
import { platformAdminFallbackLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../../../core/admin-state";
import { handlers } from "../../../platform/handlers";
import { PlatformAdminFallbackForm } from "./PlatformAdminFallbackForm";

const mocks = vi.hoisted(() => ({
  loadUserPreferences: vi.fn(),
  saveUserPreferences: vi.fn(),
  loadPlatformAdminLanguage: vi.fn(),
  savePlatformAdminLanguage: vi.fn(),
}));

vi.mock("../../../documents/user-preferences", () => mocks);

type Labels = AdminComponentProps<"PlatformAdminFallbackForm">;

const LABELS: Labels = {
  ...platformAdminFallbackLabels,
  title: "Admin fallback language",
  description:
    "The fallback language for admin UI labels on both admin surfaces. It never changes site content, site defaults or tenant languages.",
};

/** The refreshed copy a French fallback delivers after the manifest reload. */
const FRENCH_LABELS: Labels = {
  ...LABELS,
  title: "Langue de secours de l'administration",
  description:
    "Langue de secours des libellés de l'interface d'administration sur les deux surfaces d'administration. Elle ne modifie jamais le contenu du site, les langues par défaut ni les langues des locataires.",
  saveLabel: "Enregistrer la langue de secours",
  savingLabel: "Enregistrement…",
  savedMessage: "Langue de secours de la plateforme enregistrée.",
};

const OPTIONS = [
  { locale: "en-US", label: "English (United States)", isBase: true },
  { locale: "de-DE", label: "Deutsch (Deutschland)" },
  { locale: "fr-CA", label: "Français (Canada)" },
];

const NO_FALLBACK = {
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
        <PlatformAdminFallbackForm props={{ ...labels }} emit={() => undefined} />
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
  if (!found) throw new Error("fallback select not rendered");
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

describe("PlatformAdminFallbackForm", () => {
  it("loads through the mount action and sets/clears the platform fallback", async () => {
    mocks.loadPlatformAdminLanguage.mockResolvedValue(NO_FALLBACK);
    mocks.savePlatformAdminLanguage.mockResolvedValue({
      ...NO_FALLBACK,
      fallbackLocale: "fr-CA",
    });
    await renderForm();

    expect(mocks.loadPlatformAdminLanguage).toHaveBeenCalledTimes(1);
    expect(store.get(ADMIN_STATE.platformLanguage.loaded)).toMatchObject(NO_FALLBACK);
    const headings = [...container.querySelectorAll("h1, h2, h3, h4, h5, h6")].map(
      (node) => node.textContent?.trim() ?? "",
    );
    expect(headings).not.toContain(LABELS.title);
    expect(container.textContent).not.toContain(LABELS.description);
    expect(container.textContent).toContain(LABELS.effectiveNoneLabel);
    expect(container.textContent).toContain(LABELS.refreshNote);

    const selectElement = select();
    expect([...selectElement.options].map((option) => [option.value, option.textContent])).toEqual([
      ["", LABELS.useBaseLabel],
      ["en-US", "English (United States)"],
      ["de-DE", "Deutsch (Deutschland)"],
      ["fr-CA", "Français (Canada)"],
    ]);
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

    expect(mocks.savePlatformAdminLanguage).toHaveBeenCalledWith("fr-CA");
    expect(store.get(ADMIN_STATE.platformLanguage.loaded)).toMatchObject({
      fallbackLocale: "fr-CA",
    });
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, { language: "Français (Canada)" }),
    );
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(button(LABELS.saveLabel).disabled).toBe(true);

    // Clearing to "No fallback (base language)" sends null.
    mocks.savePlatformAdminLanguage.mockResolvedValue(NO_FALLBACK);
    await act(async () => {
      choose(select(), "");
      await flush();
    });
    await act(async () => {
      button(LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.savePlatformAdminLanguage).toHaveBeenLastCalledWith(null);
    expect(container.textContent).toContain(LABELS.effectiveNoneLabel);
  });

  it("shows the current fallback when loaded with one and hides the selector for fewer than two packs", async () => {
    mocks.loadPlatformAdminLanguage.mockResolvedValue({
      fallbackLocale: "de-DE",
      baseLocale: "en-US",
      options: [{ locale: "en-US", label: "English (United States)", isBase: true }],
    });
    await renderForm();

    expect(container.querySelector("select")).toBeNull();
    expect(container.querySelector("button")).toBeNull();
    // The effective fallback is shown; a locale with no matching option falls back to its tag.
    expect(container.textContent).toContain(
      filled(LABELS.effectiveTemplate, { language: "de-DE" }),
    );
    expect(container.textContent).toContain(LABELS.singlePackHint);
  });

  it("shows a load error without rendering the form, and a save error without a success message", async () => {
    mocks.loadPlatformAdminLanguage.mockRejectedValue(new Error("Forbidden"));
    await renderForm();
    expect(container.textContent).toContain("Forbidden");
    expect(container.querySelector("select")).toBeNull();

    // Fresh render with a working load then a refused save.
    act(() => root.unmount());
    store = createStateStore({});
    root = createRoot(container);
    mocks.loadPlatformAdminLanguage.mockResolvedValue(NO_FALLBACK);
    mocks.savePlatformAdminLanguage.mockRejectedValue(
      new Error("Select a seeded admin language pack."),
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
    expect(container.textContent).toContain("Select a seeded admin language pack.");
    expect(container.textContent).not.toContain(LABELS.savedMessage);
    expect(store.get(ADMIN_STATE.platformLanguage.loaded)).toMatchObject({ fallbackLocale: null });
  });

  it("renders the fallback save notice from the current labels in both switch directions (walk finding 7)", async () => {
    // English → French: set the fallback while labels are still English, then the refreshed French
    // labels arrive; the shown alert must re-render in French instead of keeping the English string.
    mocks.loadPlatformAdminLanguage.mockResolvedValue(NO_FALLBACK);
    mocks.savePlatformAdminLanguage.mockResolvedValue({
      ...NO_FALLBACK,
      fallbackLocale: "fr-CA",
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
    expect(mocks.savePlatformAdminLanguage).toHaveBeenCalledWith("fr-CA");
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).toContain(LABELS.saveLabel);

    await renderForm(FRENCH_LABELS);
    expect(container.textContent).toContain(FRENCH_LABELS.savedMessage);
    expect(container.textContent).not.toContain(LABELS.savedMessage);
    expect(container.textContent).toContain(FRENCH_LABELS.saveLabel);
    expect(container.textContent).not.toContain(LABELS.saveLabel);

    // A subsequent edit clears the saved notice (useCatalogSubmit.reset on change).
    await act(async () => {
      choose(select(), "");
      await flush();
    });
    expect(container.textContent).not.toContain(FRENCH_LABELS.savedMessage);

    // French → English: start with the French fallback + labels, clear the fallback, then the
    // refreshed English labels arrive; the alert must switch to the English copy.
    act(() => root.unmount());
    store = createStateStore({});
    root = createRoot(container);
    mocks.loadPlatformAdminLanguage.mockResolvedValue({
      ...NO_FALLBACK,
      fallbackLocale: "fr-CA",
    });
    mocks.savePlatformAdminLanguage.mockResolvedValue(NO_FALLBACK);
    await renderForm(FRENCH_LABELS);
    await act(async () => {
      choose(select(), "");
      await flush();
    });
    await act(async () => {
      button(FRENCH_LABELS.saveLabel).click();
      await flush();
    });
    expect(mocks.savePlatformAdminLanguage).toHaveBeenLastCalledWith(null);
    expect(container.textContent).toContain(FRENCH_LABELS.savedMessage);
    expect(container.textContent).not.toContain(LABELS.savedMessage);

    await renderForm(LABELS);
    expect(container.textContent).toContain(LABELS.savedMessage);
    expect(container.textContent).not.toContain(FRENCH_LABELS.savedMessage);
  });
});
