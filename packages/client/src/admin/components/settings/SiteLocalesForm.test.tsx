// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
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

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;

async function flush(): Promise<void> {
  for (let index = 0; index < 12; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderForm(orgId: string | null = null): Promise<void> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <SiteLocalesForm props={{ ...siteLocalesLabels, orgId }} emit={() => undefined} />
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

function setInput(placeholder: string, value: string): void {
  const input = container.querySelector<HTMLInputElement>(`input[placeholder="${placeholder}"]`);
  if (!input) throw new Error(`input ${placeholder} not rendered`);
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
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

  it("loads through the state store, then adds a locale and saves it with the chosen policy", async () => {
    mocks.loadSiteLocales.mockResolvedValue(SINGLE);
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderForm(null);

    expect(mocks.loadSiteLocales).toHaveBeenCalledWith(null);
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject(SINGLE);
    expect(container.textContent).toContain("en-US");
    // One locale means no "new default" select exists: there is nothing to choose.
    expect(container.querySelector("select")).toBeNull();

    await act(async () => {
      setInput(siteLocalesLabels.addLocalePlaceholder, "fr-ca");
      await flush();
    });
    await act(async () => {
      button(siteLocalesLabels.addLocaleButtonLabel).click();
      await flush();
    });
    expect(container.textContent).toContain("fr-CA");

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
    expect(store.get(ADMIN_STATE.siteLocales.loaded)).toMatchObject({
      locales: ["en-US", "fr-CA"],
      missingLocalePolicy: "not_found",
    });
    expect(container.textContent).toContain(siteLocalesLabels.savedMessage);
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
});
