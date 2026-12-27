import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  saveLayout: vi.fn(),
  publishLayout: vi.fn(),
  getLayoutForTemplate: vi.fn(),
  fetchSession: vi.fn(),
  loadLoginBrandingSettings: vi.fn(),
  listRoutesPage: vi.fn(),
  listEnabledContentLocales: vi.fn(),
}));

vi.mock("../../auth/session-snapshot", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../auth/session-snapshot")>();
  return { ...actual, readSessionSnapshot: hoisted.fetchSession };
});

vi.mock("../../documents/layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../documents/layout-entries")>();
  return {
    ...actual,
    saveLayout: hoisted.saveLayout,
    publishLayout: hoisted.publishLayout,
    getLayoutForTemplate: hoisted.getLayoutForTemplate,
  };
});

vi.mock("../../data/login-branding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/login-branding")>();
  return { ...actual, loadLoginBrandingSettings: hoisted.loadLoginBrandingSettings };
});

vi.mock("../../data/routing-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../data/routing-entries")>();
  return { ...actual, listRoutesPage: hoisted.listRoutesPage };
});

vi.mock("../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../documents/content-entries")>();
  return { ...actual, listEnabledContentLocales: hoisted.listEnabledContentLocales };
});

import { type LayoutAdminLoaded, layoutActions } from "./layout";

const SPEC_JSON = JSON.stringify({
  root: "main",
  elements: { main: { type: "StackBase", props: {}, children: [] } },
});

function loaded(status = "draft"): LayoutAdminLoaded {
  return {
    mode: "detail",
    loadedAt: 1,
    templateName: "home",
    segment: "default",
    layoutId: "layout-1",
    status,
    updatedAt: "2026-12-26T02:00:06.000Z",
    specJson: SPEC_JSON,
    contentRef: "",
    folderInput: "collection-1",
    canPublish: true,
    canManageAccess: false,
    canBrowseFolders: false,
    sessionUnavailable: false,
    usedByRoutes: [],
    usedByRoutesNextCursor: null,
    usedByRoutesError: null,
    defaultLocale: "en-US",
  };
}

function savedRow(status: "draft" | "published", updatedAt: string) {
  return {
    id: "layout-1",
    key: "home",
    segment: "default",
    status,
    version: 2,
    updatedAt,
    data: { spec: JSON.parse(SPEC_JSON), contentRef: null },
  };
}

describe("layout action server response", () => {
  beforeEach(() => {
    hoisted.saveLayout.mockReset();
    hoisted.publishLayout.mockReset();
    hoisted.getLayoutForTemplate.mockReset();
    hoisted.fetchSession.mockReset();
    hoisted.loadLoginBrandingSettings.mockReset();
    hoisted.listRoutesPage.mockReset().mockResolvedValue({ items: [], nextCursor: null });
    hoisted.listEnabledContentLocales.mockReset().mockResolvedValue({
      locales: ["en-US"],
      defaultLocale: "en-US",
    });
  });

  it("returns the saved DTO and mirrors its status/updatedAt into loaded state", async () => {
    const row = savedRow("published", "2026-12-26T03:00:00.000Z");
    hoisted.saveLayout.mockResolvedValue(row);
    const setState = vi.fn();
    const state = { [ADMIN_STATE.layout.loaded]: loaded("draft") };

    const result = await layoutActions.saveLayoutEntry(
      { id: "layout-1", specJson: SPEC_JSON, collectionId: "collection-1" },
      setState,
      state,
    );

    expect(result).toBe(row);
    expect(hoisted.saveLayout).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "layout-1",
        collectionId: "collection-1",
      }),
    );
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        status: "published",
        updatedAt: "2026-12-26T03:00:00.000Z",
      }),
    );
  });

  it("returns the published DTO and mirrors its status into loaded state", async () => {
    const row = savedRow("published", "2026-12-26T04:00:00.000Z");
    hoisted.publishLayout.mockResolvedValue(row);
    const setState = vi.fn();
    const state = { [ADMIN_STATE.layout.loaded]: loaded("draft") };

    const result = await layoutActions.publishLayoutEntry({ id: "layout-1" }, setState, state);

    expect(result).toBe(row);
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({ status: "published" }),
    );
  });

  it("maps one session read to the layout permission flags", async () => {
    hoisted.fetchSession.mockResolvedValue({
      permissions: ["layout:publish", "scope:manage"],
    });
    hoisted.getLayoutForTemplate.mockResolvedValue({
      ...savedRow("published", "2026-12-26T02:00:06.000Z"),
      collectionId: "collection-1",
    });
    const setState = vi.fn();

    await layoutActions.loadLayoutAdmin({ templateName: "home", segment: "default" }, setState);

    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        canPublish: true,
        canManageAccess: true,
        canBrowseFolders: true,
        sessionUnavailable: false,
      }),
    );
  });

  it("marks a failed session read as unknown, not as a denied permission set", async () => {
    hoisted.fetchSession.mockRejectedValue(new Error("HTTP 503"));
    hoisted.getLayoutForTemplate.mockResolvedValue(
      savedRow("published", "2026-12-26T02:00:06.000Z"),
    );
    const setState = vi.fn();

    await layoutActions.loadLayoutAdmin({ templateName: "home", segment: "default" }, setState);

    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        canPublish: false,
        canManageAccess: false,
        canBrowseFolders: false,
        sessionUnavailable: true,
      }),
    );
  });

  it("loads the routes that use the layout and the tenant default locale", async () => {
    hoisted.fetchSession.mockResolvedValue({ permissions: ["layout:publish"] });
    hoisted.getLayoutForTemplate.mockResolvedValue(
      savedRow("published", "2026-12-26T02:00:06.000Z"),
    );
    hoisted.listRoutesPage.mockResolvedValue({
      items: [
        {
          id: "route-1",
          status: "published",
          data: { path: "/about", locale: "en-US" },
        },
      ],
      nextCursor: "cursor-2",
    });
    hoisted.listEnabledContentLocales.mockResolvedValue({
      locales: ["en-US"],
      defaultLocale: "en-US",
    });
    const setState = vi.fn();

    await layoutActions.loadLayoutAdmin({ templateName: "home", segment: "default" }, setState);

    expect(hoisted.listRoutesPage).toHaveBeenCalledWith({ layoutRef: "home", limit: 25 });
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        usedByRoutes: [{ id: "route-1", path: "/about", locale: "en-US", status: "published" }],
        usedByRoutesNextCursor: "cursor-2",
        usedByRoutesError: null,
        defaultLocale: "en-US",
      }),
    );
  });

  it("only treats routes as users of the default layout segment", async () => {
    hoisted.fetchSession.mockResolvedValue({ permissions: ["layout:publish"] });
    hoisted.getLayoutForTemplate.mockResolvedValue(
      savedRow("published", "2026-12-26T02:00:06.000Z"),
    );
    const setState = vi.fn();

    await layoutActions.loadLayoutAdmin({ templateName: "home", segment: "vip" }, setState);

    expect(hoisted.listRoutesPage).not.toHaveBeenCalled();
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({ usedByRoutes: [], defaultLocale: "en-US" }),
    );
  });

  it("refreshes only the session flags without touching the loaded spec", async () => {
    hoisted.fetchSession.mockResolvedValue({
      permissions: ["layout:publish", "auth:manage"],
    });
    const setState = vi.fn();
    const state = {
      [ADMIN_STATE.layout.loaded]: {
        ...loaded("published"),
        sessionUnavailable: true,
        canPublish: false,
        canBrowseFolders: false,
      },
    };

    await layoutActions.refreshLayoutAdminSession({}, setState, state);

    expect(hoisted.getLayoutForTemplate).not.toHaveBeenCalled();
    expect(hoisted.fetchSession).toHaveBeenCalledWith({ fresh: true });
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        sessionUnavailable: false,
        canPublish: true,
        canBrowseFolders: true,
      }),
    );
  });

  it("loads login branding without a session read or an unused permission field", async () => {
    hoisted.loadLoginBrandingSettings.mockResolvedValue({
      layout: "centered",
      brandTitle: "",
      brandSubtitle: "",
      title: "Sign in",
      subtitle: "",
      logoUrl: "",
      footerText: "",
      errors: { refused: "", sessionExpired: "", unreachable: "", generic: "" },
    });
    const setState = vi.fn();

    await layoutActions.loadLoginBranding({ segment: "default" }, setState);

    expect(hoisted.fetchSession).not.toHaveBeenCalled();
    const loaded = setState.mock.calls.find(
      ([path]) => path === ADMIN_STATE.loginBranding.loaded,
    )?.[1] as Record<string, unknown>;
    expect(loaded).toMatchObject({ segment: "default", values: { layout: "centered" } });
    expect(loaded).not.toHaveProperty("canPublish");
  });
});
