// @vitest-environment happy-dom

import {
  type ComponentRegistry,
  createStateStore,
  JSONUIProvider,
  type SetState,
} from "@json-render/react";
import { adminRoutesSpec } from "@noname/layout-defaults/specs";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  listRoutesPage: vi.fn(),
  savePreviewSession: vi.fn(),
  listEnabledContentLocales: vi.fn(),
  siteLocaleData: {
    loadSiteLocales: vi.fn(),
    saveSiteLocales: vi.fn(),
    previewDefaultLocale: vi.fn(),
    migrateDefaultLocale: vi.fn(),
  },
}));

vi.mock("../../../auth/admin-access", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../auth/admin-access")>();
  return {
    ...actual,
    useAdminRouteState: () => ({
      state: "allowed",
      allowed: true,
      session: null,
      retry: () => undefined,
    }),
  };
});

vi.mock("../../../data/routing-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../data/routing-entries")>();
  return { ...actual, listRoutesPage: hoisted.listRoutesPage };
});

vi.mock("../../../data/preview-session", () => ({
  savePreviewSession: hoisted.savePreviewSession,
}));

vi.mock("../../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../documents/content-entries")>();
  return { ...actual, listEnabledContentLocales: hoisted.listEnabledContentLocales };
});

vi.mock("../../../documents/site-locales", () => hoisted.siteLocaleData);

import { handlers } from "../../../platform/handlers";
import { PageEntryAdmin } from "./PageEntryAdmin";

type PanelLabels = Parameters<typeof PageEntryAdmin>[0]["props"];

const LABELS = (() => {
  const spec = adminRoutesSpec as
    | { elements?: Record<string, { type?: unknown; props?: Record<string, unknown> }> }
    | undefined;
  const panel = Object.values(spec?.elements ?? {}).find(
    (element) => element.type === "PageEntryAdmin",
  );
  return (panel?.props ?? {}) as unknown as PanelLabels;
})();

const ROUTE = {
  id: "11111111-1111-4111-8111-111111111111",
  orgId: "org-1",
  type: "route",
  key: "11111111-1111-4111-8111-111111111111",
  version: 1,
  schemaVersion: 1,
  segment: "default",
  environment: "live",
  snapshotId: null,
  status: "published",
  baseVersion: null,
  data: { path: "/about", locale: "fr-CA", layoutRef: "home", contentRef: null },
  meta: {},
  collectionId: null,
  createdAt: "2026-12-22T00:00:00.000Z",
  updatedAt: "2026-12-22T00:00:00.000Z",
};

let container: HTMLDivElement;
let root: Root;
let store: ReturnType<typeof createStateStore>;
let openSpy: ReturnType<typeof vi.spyOn>;
const openedTab = {
  opener: {} as Window | null,
  location: { href: "" },
  close: vi.fn(),
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.history.replaceState(null, "", "/");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  store = createStateStore({});
  hoisted.listRoutesPage.mockReset().mockResolvedValue({ items: [ROUTE], nextCursor: null });
  hoisted.savePreviewSession.mockReset().mockResolvedValue(undefined);
  hoisted.listEnabledContentLocales.mockReset().mockResolvedValue({
    locales: ["en-US", "fr-CA"],
    defaultLocale: "en-US",
  });
  hoisted.siteLocaleData.loadSiteLocales.mockReset().mockResolvedValue({
    locales: ["en-US", "fr-CA"],
    defaultLocale: "en-US",
    missingLocalePolicy: "not_found",
  });
  openedTab.location.href = "";
  openedTab.close.mockReset();
  openSpy = vi.spyOn(window, "open").mockReturnValue(openedTab as unknown as Window);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  openSpy.mockRestore();
});

async function settle(): Promise<void> {
  for (let tick = 0; tick < 3; tick += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function renderRoutes(): Promise<HTMLButtonElement> {
  const actionHandlers = handlers(
    () => store.set.bind(store) as unknown as SetState,
    () => store.getSnapshot(),
  );
  await act(async () => {
    root.render(
      <JSONUIProvider registry={{} as ComponentRegistry} store={store} handlers={actionHandlers}>
        <PageEntryAdmin props={LABELS} emit={() => undefined} />
      </JSONUIProvider>,
    );
    await settle();
  });
  const button = [...container.querySelectorAll("button")].find(
    (candidate) => candidate.textContent === LABELS.previewLabel,
  );
  if (!button) throw new Error("route preview button not rendered");
  for (let attempt = 0; attempt < 20 && button.disabled; attempt += 1) await settle();
  expect(button.disabled).toBe(false);
  return button;
}

async function click(button: HTMLButtonElement): Promise<void> {
  await act(async () => {
    button.click();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await settle();
}

describe("PageEntryAdmin route preview", () => {
  it("mints the route locale and opens the route in the visual editor", async () => {
    const button = await renderRoutes();

    await click(button);

    expect(openSpy).toHaveBeenCalledWith("about:blank", "_blank");
    expect(hoisted.savePreviewSession).toHaveBeenCalledWith({
      environment: "live",
      snapshotId: null,
      audienceKey: null,
      locale: "fr-CA",
    });
    expect(openedTab.location.href).toBe("/fr-ca/about?edit=true");
  });

  it("closes the spare tab and shows the failure when the preview session cannot be minted", async () => {
    hoisted.savePreviewSession.mockRejectedValue(new Error("Preview session denied"));
    const button = await renderRoutes();

    await click(button);

    expect(openedTab.close).toHaveBeenCalled();
    expect(openedTab.location.href).toBe("");
    expect(container.textContent).toContain(LABELS.previewFailedMessage);
    expect(container.textContent).toContain("Preview session denied");
  });
});
