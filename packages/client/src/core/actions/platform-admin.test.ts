import type {
  AdminPanelData,
  AdminPanelDto,
  AdminRouteData,
  AdminRouteDto,
} from "@noname/contracts";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ apiFetchDataParsed: vi.fn() }));

vi.mock("../../lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/api")>();
  return { ...actual, apiFetchDataParsed: mocks.apiFetchDataParsed };
});

import { ApiFailureError } from "../../lib/api";
import { ADMIN_STATE } from "../admin-state";
import {
  PLATFORM_ADMIN_ERROR_CODES,
  platformAdminActions,
  resetPlatformAdminPagersForTests,
  type PlatformAdminListState,
  type PlatformAdminNotice,
  type PlatformAdminSelection,
} from "./platform-admin";

const ORG = "11111111-1111-4111-8111-111111111111";
const ROUTE_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ROUTE_ID_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const ROUTE_ID_3 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const PANEL_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const AT = "2026-12-17T00:00:00.000Z";
const STATE = ADMIN_STATE.platformAdmin;

const routeData = (overrides: Partial<AdminRouteData> = {}): AdminRouteData => ({
  path: "/admin/routes",
  panelRef: PANEL_ID,
  title: "Routes",
  section: "Settings",
  order: 10,
  icon: null,
  surface: "tenant",
  requiredPermissions: ["page:draft_write"],
  system: false,
  ...overrides,
});

type RouteOverrides = Partial<Omit<AdminRouteDto, "data">> & { data?: Partial<AdminRouteData> };
const routeDto = (overrides: RouteOverrides = {}): AdminRouteDto => {
  const { data: dataOverrides, ...rest } = overrides;
  return {
    id: ROUTE_ID,
    orgId: ORG,
    type: "admin_route",
    status: "draft",
    revision: 1,
    publishedRevision: null,
    createdAt: AT,
    updatedAt: AT,
    data: routeData(dataOverrides),
    ...rest,
  };
};

const panelData = (overrides: Partial<AdminPanelData> = {}): AdminPanelData => ({
  title: "Routes panel",
  description: null,
  renderMode: "capability",
  panelKey: "platform_admin_routes_manager",
  contentRefs: [],
  ...overrides,
});

type PanelOverrides = Partial<Omit<AdminPanelDto, "data">> & { data?: Partial<AdminPanelData> };
const panelDto = (overrides: PanelOverrides = {}): AdminPanelDto => {
  const { data: dataOverrides, ...rest } = overrides;
  return {
    id: PANEL_ID,
    orgId: ORG,
    type: "admin_panel",
    status: "draft",
    revision: 1,
    publishedRevision: null,
    createdAt: AT,
    updatedAt: AT,
    data: panelData(dataOverrides),
    ...rest,
  };
};

const routeDraft = (overrides: Partial<AdminRouteData> = {}) => {
  const { system: _system, ...draft } = routeData(overrides);
  return draft;
};

const panelDraft = (overrides: Partial<AdminPanelData> = {}) => {
  const { title, description, renderMode, spec, panelKey, contentRefs } = panelData(overrides);
  return {
    title,
    description,
    renderMode,
    ...(spec !== undefined ? { spec } : {}),
    ...(panelKey !== undefined ? { panelKey } : {}),
    contentRefs,
  };
};

function page<T>(items: T[], nextCursor: string | null) {
  return { items, nextCursor };
}

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

function callUrl(index: number): URL {
  return new URL(String(mocks.apiFetchDataParsed.mock.calls[index]?.[0]), "http://noname.invalid");
}

function callInit(index: number): RequestInit {
  // apiFetchDataParsed(url, responseSchema, init): the request init is the third argument.
  return (mocks.apiFetchDataParsed.mock.calls[index]?.[2] ?? {}) as RequestInit;
}

function callBody(index: number): Record<string, unknown> {
  const body = callInit(index).body;
  return typeof body === "string" ? (JSON.parse(body) as Record<string, unknown>) : {};
}

function routeList(state: Record<string, unknown>) {
  return state[STATE.routes] as PlatformAdminListState<AdminRouteDto, Record<string, unknown>>;
}

function panelList(state: Record<string, unknown>) {
  return state[STATE.panels] as PlatformAdminListState<AdminPanelDto, Record<string, unknown>>;
}

beforeEach(() => {
  resetPlatformAdminPagersForTests();
  mocks.apiFetchDataParsed.mockReset();
});

describe("platform admin route list: filters, cursor paging and reset", () => {
  it("starts at page one with server filters, follows the opaque cursor, and resets history on a new query", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([routeDto({ id: ROUTE_ID })], "cursor-2"))
      .mockResolvedValueOnce(page([routeDto({ id: ROUTE_ID_2 })], "cursor-3"))
      .mockResolvedValueOnce(
        page([routeDto({ id: ROUTE_ID_3, status: "published" })], null),
      );
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminRoutes(
      { q: "routes", status: "draft", surface: "platform" },
      setState,
    );
    expect(callUrl(0).pathname).toBe("/api/platform/admin/routes");
    expect(callUrl(0).searchParams.get("q")).toBe("routes");
    expect(callUrl(0).searchParams.get("status")).toBe("draft");
    expect(callUrl(0).searchParams.get("surface")).toBe("platform");
    expect(callUrl(0).searchParams.has("cursor")).toBe(false);

    await platformAdminActions.nextPlatformAdminRoutesPage({}, setState);
    expect(callUrl(1).searchParams.get("cursor")).toBe("cursor-2");
    expect(callUrl(1).searchParams.get("q")).toBe("routes");
    let list = routeList(state);
    expect(list.items.map((item) => item.id)).toEqual([ROUTE_ID_2]);
    expect(list.pageCursors).toEqual([null, "cursor-2"]);
    expect(list.nextCursor).toBe("cursor-3");

    await platformAdminActions.loadPlatformAdminRoutes({ status: "published" }, setState);
    expect(callUrl(2).searchParams.get("cursor")).toBe(null);
    expect(callUrl(2).searchParams.get("status")).toBe("published");
    expect(callUrl(2).searchParams.has("q")).toBe(false);
    list = routeList(state);
    expect(list.items.map((item) => item.id)).toEqual([ROUTE_ID_3]);
    expect(list.pageCursors).toEqual([null]);
    expect(list.query).toEqual({ status: "published" });
  });

  it("keeps the current page and cursor history when Next fails", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([routeDto()], "cursor-2"))
      .mockRejectedValueOnce(new Error("routes down"));
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminRoutes({}, setState);
    await platformAdminActions.nextPlatformAdminRoutesPage({}, setState);

    const list = routeList(state);
    expect(list.items.map((item) => item.id)).toEqual([ROUTE_ID]);
    expect(list.nextCursor).toBe("cursor-2");
    expect(list.pageCursors).toEqual([null]);
    expect(list.error).toMatchObject({ code: PLATFORM_ADMIN_ERROR_CODES.routesLoad });
  });
});

describe("platform admin panels: filters, cursor paging and reset", () => {
  it("uses the same cursor pager for panels and omits surface", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([panelDto({ id: PANEL_ID })], "p-cursor-2"))
      .mockResolvedValueOnce(page([panelDto({ id: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee" })], null))
      .mockResolvedValueOnce(page([panelDto({ id: "ffffffff-ffff-4fff-8fff-ffffffffffff", status: "archived" })], null));
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminPanels({ q: "Routes", status: "draft" }, setState);
    expect(callUrl(0).pathname).toBe("/api/platform/admin/panels");
    expect(callUrl(0).searchParams.get("q")).toBe("Routes");
    expect(callUrl(0).searchParams.get("status")).toBe("draft");

    await platformAdminActions.nextPlatformAdminPanelsPage({}, setState);
    expect(callUrl(1).searchParams.get("cursor")).toBe("p-cursor-2");
    let list = panelList(state);
    expect(list.pageCursors).toEqual([null, "p-cursor-2"]);

    await platformAdminActions.loadPlatformAdminPanels({}, setState);
    expect(callUrl(2).searchParams.has("cursor")).toBe(false);
    list = panelList(state);
    expect(list.pageCursors).toEqual([null]);
    expect(list.items[0]?.status).toBe("archived");
  });
});

describe("platform admin route mutations", () => {
  it("rejects an invalid draft before any request", async () => {
    const { state, setState } = harness();
    await platformAdminActions.createPlatformAdminRoute(
      { ...routeDraft(), path: "/admin/../escape" },
      setState,
    );
    expect(mocks.apiFetchDataParsed).not.toHaveBeenCalled();
    expect(state[STATE.error]).toMatchObject({
      code: PLATFORM_ADMIN_ERROR_CODES.validation,
    });
  });

  it("creates a draft and then saves it with the expected revision", async () => {
    const created = routeDto({ data: { title: "New route" }, revision: 1 });
    const saved = routeDto({ data: { title: "New route" }, revision: 2, status: "published" });
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce(page([created], null))
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(page([saved], null));
    const { state, setState } = harness();

    await platformAdminActions.createPlatformAdminRoute(
      { ...routeDraft({ title: "New route" }) },
      setState,
    );
    expect(callUrl(0).pathname).toBe("/api/platform/admin/routes");
    expect(callInit(0).method).toBe("POST");
    expect(callBody(0)).toMatchObject({ title: "New route", path: "/admin/routes" });
    expect(callUrl(1).pathname).toBe("/api/platform/admin/routes");
    const selection = state[STATE.selection] as PlatformAdminSelection;
    expect(selection).toMatchObject({ kind: "route", item: { id: ROUTE_ID } });
    expect(state[STATE.notice]).toMatchObject({ kind: "created", title: "New route" });
    expect(state[STATE.busy]).toBe(false);

    await platformAdminActions.savePlatformAdminRoute(
      {
        id: ROUTE_ID,
        ...routeDraft({ title: "New route" }),
        expectedRevision: 1,
      },
      setState,
    );
    expect(callUrl(2).pathname).toBe(`/api/platform/admin/routes/${ROUTE_ID}`);
    expect(callInit(2).method).toBe("PUT");
    expect(callBody(2)).toMatchObject({ title: "New route", expectedRevision: 1 });
    const updated = state[STATE.selection] as PlatformAdminSelection;
    expect(updated).toMatchObject({ kind: "route", item: { id: ROUTE_ID, revision: 2 } });
    expect(state[STATE.notice]).toMatchObject({ kind: "saved", title: "New route" });
  });

  it("rejects an invalid edit before any request", async () => {
    const { state, setState } = harness();
    await platformAdminActions.savePlatformAdminRoute(
      {
        id: ROUTE_ID,
        ...routeDraft({ path: "/admin//double" }),
        expectedRevision: 1,
      },
      setState,
    );
    expect(mocks.apiFetchDataParsed).not.toHaveBeenCalled();
    expect(state[STATE.error]).toMatchObject({
      code: PLATFORM_ADMIN_ERROR_CODES.validation,
    });
  });

  it("publishes and archives separately with reviewed revisions and typed server errors", async () => {
    const live = routeDto({ revision: 3, status: "published", publishedRevision: 3 });
    const archived = routeDto({
      revision: 4,
      status: "archived",
      publishedRevision: 3,
      data: { title: "Routes" },
    });
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([routeDto({ revision: 2 })], null))
      .mockResolvedValueOnce(live)
      .mockResolvedValueOnce(page([live], null))
      .mockResolvedValueOnce(archived)
      .mockResolvedValueOnce(page([archived], null))
      .mockRejectedValueOnce(new ApiFailureError("Revision conflict", "REVISION_CONFLICT", 409));
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminRoutes({}, setState);
    await platformAdminActions.publishPlatformAdminRoute(
      { id: ROUTE_ID, expectedRevision: 2 },
      setState,
    );
    expect(callUrl(1).pathname).toBe(`/api/platform/admin/routes/${ROUTE_ID}/publish`);
    expect(callInit(1).method).toBe("POST");
    expect(callBody(1)).toEqual({ expectedRevision: 2 });
    expect((state[STATE.selection] as PlatformAdminSelection).item.status).toBe("published");
    expect(state[STATE.notice]).toMatchObject({ kind: "published" });

    await platformAdminActions.archivePlatformAdminRoute(
      { id: ROUTE_ID, expectedRevision: 3 },
      setState,
    );
    expect(callUrl(3).pathname).toBe(`/api/platform/admin/routes/${ROUTE_ID}/archive`);
    expect(callInit(3).method).toBe("POST");
    expect(callBody(3)).toEqual({ expectedRevision: 3 });
    expect((state[STATE.selection] as PlatformAdminSelection).item.status).toBe("archived");
    expect(state[STATE.notice]).toMatchObject({ kind: "archived" });

    await platformAdminActions.publishPlatformAdminRoute(
      { id: ROUTE_ID, expectedRevision: 3 },
      setState,
    );
    expect(state[STATE.error]).toEqual({
      code: "REVISION_CONFLICT",
      message: "Revision conflict",
      status: 409,
    });
    expect(state[STATE.busy]).toBe(false);
  });

  it("returns to the first page after a mutation instead of reusing an old updatedAt cursor", async () => {
    const saved = routeDto({ revision: 2, data: { title: "Saved on page one" } });
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(page([routeDto({ revision: 1 })], "cursor-2"))
      .mockResolvedValueOnce(page([routeDto({ id: ROUTE_ID_2, revision: 1 })], null))
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(page([saved], null));
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminRoutes({}, setState);
    await platformAdminActions.nextPlatformAdminRoutesPage({}, setState);
    expect(routeList(state).pageCursors).toEqual([null, "cursor-2"]);

    await platformAdminActions.savePlatformAdminRoute(
      { id: ROUTE_ID, ...routeDraft(), expectedRevision: 1 },
      setState,
    );
    expect(callUrl(3).pathname).toBe("/api/platform/admin/routes");
    expect(callUrl(3).searchParams.has("cursor")).toBe(false);
    const list = routeList(state);
    expect(list.pageCursors).toEqual([null]);
    expect(list.items[0]?.revision).toBe(2);
  });
});

describe("platform admin panel mutations", () => {
  it("only accepts registered capabilities and otherwise validates against the contract", async () => {
    const { state, setState } = harness();
    await platformAdminActions.createPlatformAdminPanel(
      panelDraft({
        renderMode: "capability",
        panelKey: "not_a_registered_capability",
        spec: undefined,
      }),
      setState,
    );
    expect(mocks.apiFetchDataParsed).not.toHaveBeenCalled();
    expect(state[STATE.error]).toMatchObject({
      code: PLATFORM_ADMIN_ERROR_CODES.validation,
    });
  });

  it("creates, saves, publishes and archives a capability panel with expected revisions", async () => {
    const created = panelDto({
      data: { renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    });
    const saved = panelDto({
      revision: 2,
      data: { renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    });
    const published = panelDto({
      revision: 3,
      status: "published",
      publishedRevision: 3,
      data: { renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    });
    const archived = panelDto({
      revision: 4,
      status: "archived",
      publishedRevision: 3,
      data: { renderMode: "capability", panelKey: "platform_admin_routes_manager" },
    });
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(created)
      .mockResolvedValueOnce(page([created], null))
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(page([saved], null))
      .mockResolvedValueOnce(published)
      .mockResolvedValueOnce(page([published], null))
      .mockResolvedValueOnce(archived)
      .mockResolvedValueOnce(page([archived], null));
    const { state, setState } = harness();
    const draft = panelDraft({
      title: "Platform routes",
      renderMode: "capability",
      panelKey: "platform_admin_routes_manager",
      spec: undefined,
    });

    await platformAdminActions.createPlatformAdminPanel(draft, setState);
    expect(callUrl(0).pathname).toBe("/api/platform/admin/panels");
    expect(callInit(0).method).toBe("POST");
    expect(callBody(0)).toMatchObject({
      renderMode: "capability",
      panelKey: "platform_admin_routes_manager",
    });
    expect(callUrl(1).pathname).toBe("/api/platform/admin/panels");
    expect((state[STATE.selection] as PlatformAdminSelection).kind).toBe("panel");
    expect((state[STATE.notice] as PlatformAdminNotice).kind).toBe("created");

    await platformAdminActions.savePlatformAdminPanel(
      { id: PANEL_ID, ...draft, expectedRevision: 1 },
      setState,
    );
    expect(callUrl(2).pathname).toBe(`/api/platform/admin/panels/${PANEL_ID}`);
    expect(callInit(2).method).toBe("PUT");
    expect(callBody(2).expectedRevision).toBe(1);

    await platformAdminActions.publishPlatformAdminPanel(
      { id: PANEL_ID, expectedRevision: 2 },
      setState,
    );
    expect(callUrl(4).pathname).toBe(`/api/platform/admin/panels/${PANEL_ID}/publish`);
    expect(callBody(4)).toEqual({ expectedRevision: 2 });
    expect((state[STATE.selection] as PlatformAdminSelection).item.status).toBe("published");

    await platformAdminActions.archivePlatformAdminPanel(
      { id: PANEL_ID, expectedRevision: 3 },
      setState,
    );
    expect(callUrl(6).pathname).toBe(`/api/platform/admin/panels/${PANEL_ID}/archive`);
    expect(callBody(6)).toEqual({ expectedRevision: 3 });
    expect((state[STATE.selection] as PlatformAdminSelection).item.status).toBe("archived");
    expect((state[STATE.notice] as PlatformAdminNotice).kind).toBe("archived");
  });

  it("loads a referenced panel detail for the route editor's surface compatibility check", async () => {
    const referenced = panelDto({
      data: {
        title: "Platform routes",
        renderMode: "capability",
        panelKey: "platform_admin_routes_manager",
      },
    });
    mocks.apiFetchDataParsed.mockResolvedValueOnce(referenced);
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminPanelReference({ id: PANEL_ID }, setState);
    expect(callUrl(0).pathname).toBe(`/api/platform/admin/panels/${PANEL_ID}`);
    expect(state[STATE.panelReference]).toMatchObject({
      id: PANEL_ID,
      panel: { id: PANEL_ID, data: { panelKey: "platform_admin_routes_manager" } },
      loading: false,
      error: null,
    });
  });
});

describe("platform admin version history", () => {
  it("loads a version page through its cursor pager", async () => {
    mocks.apiFetchDataParsed
      .mockResolvedValueOnce(
        page(
          [
            {
              id: "11111111-2222-4333-8444-555555555555",
              documentId: ROUTE_ID,
              type: "admin_route",
              revision: 2,
              data: routeData(),
              publishedAt: AT,
              publishedBy: "operator-1",
            },
          ],
          "v-2",
        ),
      )
      .mockResolvedValueOnce(page([], null))
      .mockResolvedValueOnce(page([], null));
    const { state, setState } = harness();

    await platformAdminActions.loadPlatformAdminVersions(
      { kind: "route", id: ROUTE_ID },
      setState,
    );
    expect(callUrl(0).pathname).toBe(`/api/platform/admin/routes/${ROUTE_ID}/versions`);
    await platformAdminActions.nextPlatformAdminVersionsPage({}, setState);
    expect(callUrl(1).searchParams.get("cursor")).toBe("v-2");
    const versions = state[STATE.versions] as {
      kind: string;
      id: string;
      items: unknown[];
      pageCursors: Array<string | null>;
    };
    expect(versions.kind).toBe("route");
    expect(versions.id).toBe(ROUTE_ID);
    expect(versions.pageCursors).toEqual([null, "v-2"]);
    expect(versions.items).toEqual([]);

    // Reopening/refreshing history resets to page one after a publish prepends a snapshot.
    await platformAdminActions.loadPlatformAdminVersions(
      { kind: "route", id: ROUTE_ID },
      setState,
    );
    expect(callUrl(2).searchParams.has("cursor")).toBe(false);
    expect(
      (state[STATE.versions] as { pageCursors: Array<string | null> }).pageCursors,
    ).toEqual([null]);
  });
});
