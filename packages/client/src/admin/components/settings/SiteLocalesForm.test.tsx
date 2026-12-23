// @vitest-environment happy-dom
import { siteLocalesLabels } from "@noname/layout-defaults";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SiteLocalesForm } from "./SiteLocalesForm";

const mocks = vi.hoisted(() => ({
  loadSiteLocales: vi.fn(),
  saveSiteLocales: vi.fn(),
  previewDefaultLocale: vi.fn(),
  migrateDefaultLocale: vi.fn(),
}));

vi.mock("./site-locales-client", () => ({
  loadSiteLocales: mocks.loadSiteLocales,
  saveSiteLocales: mocks.saveSiteLocales,
  previewDefaultLocale: mocks.previewDefaultLocale,
  migrateDefaultLocale: mocks.migrateDefaultLocale,
}));

const SINGLE = {
  locales: ["en-US"],
  defaultLocale: "en-US",
  missingLocalePolicy: "redirect" as const,
};

let container: HTMLDivElement;
let root: Root;

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
}

async function renderForm() {
  await act(async () => {
    root.render(
      <SiteLocalesForm props={{ ...siteLocalesLabels, orgId: null }} emit={() => undefined} />,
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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("SiteLocalesForm", () => {
  it("shows the fixed locale when there is no choice and saves an added locale + policy", async () => {
    mocks.loadSiteLocales.mockResolvedValue(SINGLE);
    mocks.saveSiteLocales.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "not_found",
    });
    await renderForm();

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
    expect(container.textContent).toContain(siteLocalesLabels.savedMessage);
  });

  it("previews URL changes and confirms the default-locale migration with the digest", async () => {
    mocks.loadSiteLocales.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "en-US",
      missingLocalePolicy: "redirect",
    });
    mocks.previewDefaultLocale.mockResolvedValue({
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
          change: "default_prefixed",
        },
      ],
      changesTruncated: false,
      conflicts: [],
    });
    mocks.migrateDefaultLocale.mockResolvedValue({
      locales: ["en-US", "fr-CA"],
      defaultLocale: "fr-CA",
      missingLocalePolicy: "redirect",
    });
    await renderForm();

    await act(async () => {
      button(siteLocalesLabels.defaultChangeReviewLabel).click();
      await flush();
    });
    expect(mocks.previewDefaultLocale).toHaveBeenCalledWith("fr-CA", null);
    expect(container.textContent).toContain("/en-us/about");
    expect(container.textContent).toContain(siteLocalesLabels.migrationChangesHeading);

    await act(async () => {
      button(siteLocalesLabels.migrationConfirmLabel).click();
      await flush();
    });

    expect(mocks.migrateDefaultLocale).toHaveBeenCalledWith(
      { defaultLocale: "fr-CA", digest: "digest" },
      null,
    );
    expect(container.textContent).toContain(
      siteLocalesLabels.migrationSavedTemplate.replace("{locale}", "fr-CA"),
    );
  });
});
