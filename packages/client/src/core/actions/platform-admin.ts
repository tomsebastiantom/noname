import {
  type AdminDocumentVersionDto,
  type AdminPanelDto,
  type AdminRouteDto,
  type AdminRouteSurface,
  adminPanelDraftSchema,
  adminPanelDtoSchema,
  adminPanelListQuerySchema,
  adminPanelSaveSchema,
  adminRevisionCommandSchema,
  adminRouteDraftSchema,
  adminRouteDtoSchema,
  adminRouteListQuerySchema,
  adminRouteSaveSchema,
  platformAdminRouteTable,
  platformPath,
} from "@noname/contracts";
import { ZodError, z } from "zod";
import { ApiFailureError, apiFetchDataParsed } from "../../lib/api";
import { buildPageUrl, type CursorPagerState } from "../../lib/pagination";
import { isRegisteredAdminPanelCapability } from "../../platform/admin-panel-capabilities";
import { ADMIN_STATE } from "../admin-state";
import {
  ActionPager,
  applyPagerQuery,
  nextPagerPage,
  pageCursors,
  previousPagerPage,
} from "./action-pager";
import type { CatalogActionHandler, CatalogActionMap, CatalogSetState } from "./types";

/**
 * Platform-only admin panel/route manager actions.
 *
 * Every request goes through `platformAdminRouteTable` and parses its response with the contract schema.
 * Both list pages use the shared `CursorPager` (opaque forward cursor, visited-cursor history, query reset);
 * there is no offset handling here. Mutations send the reviewed `expectedRevision`, and the panel renders
 * the server's typed error code/message from `$state` instead of inventing copy.
 */
const STATE = ADMIN_STATE.platformAdmin;

export type PlatformAdminStatus = "draft" | "published" | "archived";
export type PlatformAdminRouteQuery = {
  q?: string;
  status?: PlatformAdminStatus;
  surface?: AdminRouteSurface;
};
export type PlatformAdminPanelQuery = { q?: string; status?: PlatformAdminStatus };
export type PlatformAdminResourceKind = "route" | "panel";
export type PlatformAdminVersionQuery = { kind: PlatformAdminResourceKind; id: string };

/** A server/transport error kept as data so the component can show the code alongside its message. */
export type PlatformAdminError = { code: string; message: string; status?: number };

export type PlatformAdminListState<T, Q> = {
  items: T[];
  nextCursor: string | null;
  pageCursors: Array<string | null>;
  query: Q;
  loading: boolean;
  refreshing: boolean;
  error: PlatformAdminError | null;
};

export type PlatformAdminVersionsState = {
  kind: PlatformAdminResourceKind;
  id: string;
  items: AdminDocumentVersionDto[];
  nextCursor: string | null;
  pageCursors: Array<string | null>;
  loading: boolean;
  refreshing: boolean;
  error: PlatformAdminError | null;
} | null;

export type PlatformAdminPanelReferenceState = {
  id: string;
  panel: AdminPanelDto | null;
  loading: boolean;
  error: PlatformAdminError | null;
} | null;

export type PlatformAdminSelection =
  | { kind: "route"; item: AdminRouteDto }
  | { kind: "panel"; item: AdminPanelDto };

export type PlatformAdminNotice = {
  kind: "created" | "saved" | "published" | "archived";
  title: string;
};

/** Stable fallback codes. A real server `ApiFailureError` keeps its own code and status. */
export const PLATFORM_ADMIN_ERROR_CODES = {
  routesLoad: "platformAdmin.routesLoadFailed",
  panelsLoad: "platformAdmin.panelsLoadFailed",
  versionsLoad: "platformAdmin.versionsLoadFailed",
  validation: "platformAdmin.validationFailed",
  create: "platformAdmin.createFailed",
  save: "platformAdmin.saveFailed",
  publish: "platformAdmin.publishFailed",
  archive: "platformAdmin.archiveFailed",
} as const;

export function platformAdminError(error: unknown, fallbackCode: string): PlatformAdminError {
  if (error instanceof ApiFailureError) {
    return { code: error.code, message: error.message, status: error.status };
  }
  if (error instanceof ZodError) {
    return {
      code: PLATFORM_ADMIN_ERROR_CODES.validation,
      message: error.issues
        .map((issue) => `${issue.path.map(String).join(".") || "field"}: ${issue.message}`)
        .join("; "),
    };
  }
  if (error instanceof Error && error.message) {
    return { code: fallbackCode, message: error.message };
  }
  return { code: fallbackCode, message: fallbackCode };
}

function mirrorList<T, Q>(
  setState: CatalogSetState,
  path: string,
  state: CursorPagerState<T, Q>,
  fallbackCode: string,
): void {
  const next: PlatformAdminListState<T, Q> = {
    items: [...state.items],
    nextCursor: state.nextCursor,
    pageCursors: pageCursors(state),
    query: state.query,
    loading: state.loading,
    refreshing: state.refreshing,
    error: state.error ? platformAdminError(state.error, fallbackCode) : null,
  };
  setState(path, next);
}

function mirrorVersions(
  state: CursorPagerState<AdminDocumentVersionDto, PlatformAdminVersionQuery>,
  setState: CatalogSetState,
): void {
  const next: PlatformAdminVersionsState = {
    kind: state.query.kind,
    id: state.query.id,
    items: [...state.items],
    nextCursor: state.nextCursor,
    pageCursors: pageCursors(state),
    loading: state.loading,
    refreshing: state.refreshing,
    error: state.error
      ? platformAdminError(state.error, PLATFORM_ADMIN_ERROR_CODES.versionsLoad)
      : null,
  };
  setState(STATE.versions, next);
}

const routesPager = new ActionPager<AdminRouteDto, PlatformAdminRouteQuery>(
  async ({ query, cursor, limit, signal }) => {
    const url = buildPageUrl(
      platformAdminRouteTable.listRoutes.path,
      { cursor, ...(limit !== undefined ? { limit } : {}) },
      { q: query.q, status: query.status, surface: query.surface },
    );
    const page = await apiFetchDataParsed(url, platformAdminRouteTable.listRoutes.response, {
      signal,
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) =>
    mirrorList(setState, STATE.routes, state, PLATFORM_ADMIN_ERROR_CODES.routesLoad),
);

const panelsPager = new ActionPager<AdminPanelDto, PlatformAdminPanelQuery>(
  async ({ query, cursor, limit, signal }) => {
    const url = buildPageUrl(
      platformAdminRouteTable.listPanels.path,
      { cursor, ...(limit !== undefined ? { limit } : {}) },
      { q: query.q, status: query.status },
    );
    const page = await apiFetchDataParsed(url, platformAdminRouteTable.listPanels.response, {
      signal,
    });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) =>
    mirrorList(setState, STATE.panels, state, PLATFORM_ADMIN_ERROR_CODES.panelsLoad),
);

const versionsPager = new ActionPager<AdminDocumentVersionDto, PlatformAdminVersionQuery>(
  async ({ query, cursor, limit, signal }) => {
    const table =
      query.kind === "route"
        ? platformAdminRouteTable.routeVersions
        : platformAdminRouteTable.panelVersions;
    const url = buildPageUrl(
      platformPath(table, { id: query.id }),
      { cursor, ...(limit !== undefined ? { limit } : {}) },
      {},
    );
    const page = await apiFetchDataParsed(url, table.response, { signal });
    return { items: page.items, nextCursor: page.nextCursor };
  },
  (state, setState) => mirrorVersions(state, setState),
);

function parseRouteQuery(params: unknown): PlatformAdminRouteQuery {
  const parsed = adminRouteListQuerySchema.parse(params ?? {});
  return {
    ...(parsed.q !== undefined ? { q: parsed.q } : {}),
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
    ...(parsed.surface !== undefined ? { surface: parsed.surface } : {}),
  };
}

function parsePanelQuery(params: unknown): PlatformAdminPanelQuery {
  const parsed = adminPanelListQuerySchema.parse(params ?? {});
  return {
    ...(parsed.q !== undefined ? { q: parsed.q } : {}),
    ...(parsed.status !== undefined ? { status: parsed.status } : {}),
  };
}

function currentRouteQuery(): PlatformAdminRouteQuery {
  return routesPager.current?.getState().query ?? {};
}

function currentPanelQuery(): PlatformAdminPanelQuery {
  return panelsPager.current?.getState().query ?? {};
}

async function refreshRoutes(setState: CatalogSetState): Promise<void> {
  const pager = routesPager.attach(setState, currentRouteQuery());
  // List order is updatedAt DESC: a save/publish/archive moves the row, so an old page cursor
  // could skip or duplicate records. Every mutation returns to the first page of the same query.
  await pager.loadFirst();
}

async function refreshPanels(setState: CatalogSetState): Promise<void> {
  const pager = panelsPager.attach(setState, currentPanelQuery());
  await pager.loadFirst();
}

async function runMutation(
  setState: CatalogSetState,
  fallbackCode: string,
  work: () => Promise<void>,
): Promise<void> {
  setState(STATE.busy, true);
  setState(STATE.error, null);
  setState(STATE.notice, null);
  try {
    await work();
  } catch (error) {
    setState(STATE.error, platformAdminError(error, fallbackCode));
  } finally {
    setState(STATE.busy, false);
  }
}

function rememberRoute(setState: CatalogSetState, item: AdminRouteDto): void {
  setState(STATE.selection, { kind: "route", item } satisfies PlatformAdminSelection);
}

function rememberPanel(setState: CatalogSetState, item: AdminPanelDto): void {
  setState(STATE.selection, { kind: "panel", item } satisfies PlatformAdminSelection);
}

function jsonBody(body: unknown, method: string): RequestInit {
  return {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
}

function recordOf(params: unknown): Record<string, unknown> {
  return params !== null && typeof params === "object" ? (params as Record<string, unknown>) : {};
}

export const platformAdminActions = {
  loadPlatformAdminRoutes: (async (params: unknown, setState: CatalogSetState) => {
    let target: PlatformAdminRouteQuery | null = null;
    if (params !== undefined && params !== null) {
      try {
        target = parseRouteQuery(params);
      } catch (error) {
        setState(STATE.error, platformAdminError(error, PLATFORM_ADMIN_ERROR_CODES.validation));
        return;
      }
    }
    const pager = routesPager.attach(setState, target ?? currentRouteQuery());
    if (target) await applyPagerQuery(pager, target, "restart");
    else await pager.reload();
  }) satisfies CatalogActionHandler,

  nextPlatformAdminRoutesPage: (async (_params: unknown, setState: CatalogSetState) => {
    await nextPagerPage(routesPager, setState);
  }) satisfies CatalogActionHandler,

  previousPlatformAdminRoutesPage: (async (_params: unknown, setState: CatalogSetState) => {
    await previousPagerPage(routesPager, setState);
  }) satisfies CatalogActionHandler,

  loadPlatformAdminPanels: (async (params: unknown, setState: CatalogSetState) => {
    let target: PlatformAdminPanelQuery | null = null;
    if (params !== undefined && params !== null) {
      try {
        target = parsePanelQuery(params);
      } catch (error) {
        setState(STATE.error, platformAdminError(error, PLATFORM_ADMIN_ERROR_CODES.validation));
        return;
      }
    }
    const pager = panelsPager.attach(setState, target ?? currentPanelQuery());
    if (target) await applyPagerQuery(pager, target, "restart");
    else await pager.reload();
  }) satisfies CatalogActionHandler,

  loadPlatformAdminPanelReference: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = z.object({ id: z.string().uuid() }).safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    setState(STATE.panelReference, {
      id: parsed.data.id,
      panel: null,
      loading: true,
      error: null,
    } satisfies PlatformAdminPanelReferenceState);
    try {
      const panel = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.getPanel, { id: parsed.data.id }),
        platformAdminRouteTable.getPanel.response,
      );
      setState(STATE.panelReference, {
        id: parsed.data.id,
        panel,
        loading: false,
        error: null,
      } satisfies PlatformAdminPanelReferenceState);
    } catch (error) {
      setState(STATE.panelReference, {
        id: parsed.data.id,
        panel: null,
        loading: false,
        error: platformAdminError(error, PLATFORM_ADMIN_ERROR_CODES.panelsLoad),
      } satisfies PlatformAdminPanelReferenceState);
    }
  }) satisfies CatalogActionHandler,

  nextPlatformAdminPanelsPage: (async (_params: unknown, setState: CatalogSetState) => {
    await nextPagerPage(panelsPager, setState);
  }) satisfies CatalogActionHandler,

  previousPlatformAdminPanelsPage: (async (_params: unknown, setState: CatalogSetState) => {
    await previousPagerPage(panelsPager, setState);
  }) satisfies CatalogActionHandler,

  createPlatformAdminRoute: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = adminRouteDraftSchema.safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.create, async () => {
      const item = await apiFetchDataParsed(
        platformAdminRouteTable.createRoute.path,
        platformAdminRouteTable.createRoute.response,
        jsonBody(parsed.data, platformAdminRouteTable.createRoute.method),
      );
      rememberRoute(setState, item);
      setState(STATE.notice, {
        kind: "created",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshRoutes(setState);
    });
  }) satisfies CatalogActionHandler,

  savePlatformAdminRoute: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminRouteDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminRouteSaveSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.save, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.saveRoute, { id: parsedId.data }),
        platformAdminRouteTable.saveRoute.response,
        jsonBody(parsed.data, platformAdminRouteTable.saveRoute.method),
      );
      rememberRoute(setState, item);
      setState(STATE.notice, {
        kind: "saved",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshRoutes(setState);
    });
  }) satisfies CatalogActionHandler,

  publishPlatformAdminRoute: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminRouteDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminRevisionCommandSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.publish, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.publishRoute, { id: parsedId.data }),
        platformAdminRouteTable.publishRoute.response,
        jsonBody(parsed.data, platformAdminRouteTable.publishRoute.method),
      );
      rememberRoute(setState, item);
      setState(STATE.notice, {
        kind: "published",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshRoutes(setState);
    });
  }) satisfies CatalogActionHandler,

  archivePlatformAdminRoute: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminRouteDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminRevisionCommandSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.archive, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.archiveRoute, { id: parsedId.data }),
        platformAdminRouteTable.archiveRoute.response,
        jsonBody(parsed.data, platformAdminRouteTable.archiveRoute.method),
      );
      rememberRoute(setState, item);
      setState(STATE.notice, {
        kind: "archived",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshRoutes(setState);
    });
  }) satisfies CatalogActionHandler,

  createPlatformAdminPanel: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = adminPanelDraftSchema.safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    if (
      parsed.data.renderMode === "capability" &&
      !isRegisteredAdminPanelCapability(parsed.data.panelKey ?? "")
    ) {
      setState(STATE.error, {
        code: PLATFORM_ADMIN_ERROR_CODES.validation,
        message: "panelKey: not a registered admin panel capability",
      });
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.create, async () => {
      const item = await apiFetchDataParsed(
        platformAdminRouteTable.createPanel.path,
        platformAdminRouteTable.createPanel.response,
        jsonBody(parsed.data, platformAdminRouteTable.createPanel.method),
      );
      rememberPanel(setState, item);
      setState(STATE.notice, {
        kind: "created",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshPanels(setState);
    });
  }) satisfies CatalogActionHandler,

  savePlatformAdminPanel: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminPanelDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminPanelSaveSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    if (
      parsed.data.renderMode === "capability" &&
      !isRegisteredAdminPanelCapability(parsed.data.panelKey ?? "")
    ) {
      setState(STATE.error, {
        code: PLATFORM_ADMIN_ERROR_CODES.validation,
        message: "panelKey: not a registered admin panel capability",
      });
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.save, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.savePanel, { id: parsedId.data }),
        platformAdminRouteTable.savePanel.response,
        jsonBody(parsed.data, platformAdminRouteTable.savePanel.method),
      );
      rememberPanel(setState, item);
      setState(STATE.notice, {
        kind: "saved",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshPanels(setState);
    });
  }) satisfies CatalogActionHandler,

  publishPlatformAdminPanel: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminPanelDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminRevisionCommandSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.publish, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.publishPanel, { id: parsedId.data }),
        platformAdminRouteTable.publishPanel.response,
        jsonBody(parsed.data, platformAdminRouteTable.publishPanel.method),
      );
      rememberPanel(setState, item);
      setState(STATE.notice, {
        kind: "published",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshPanels(setState);
    });
  }) satisfies CatalogActionHandler,

  archivePlatformAdminPanel: (async (params: unknown, setState: CatalogSetState) => {
    const { id, ...body } = recordOf(params);
    const parsedId = adminPanelDtoSchema.shape.id.safeParse(id);
    if (!parsedId.success) {
      setState(
        STATE.error,
        platformAdminError(parsedId.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const parsed = adminRevisionCommandSchema.safeParse(body);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    await runMutation(setState, PLATFORM_ADMIN_ERROR_CODES.archive, async () => {
      const item = await apiFetchDataParsed(
        platformPath(platformAdminRouteTable.archivePanel, { id: parsedId.data }),
        platformAdminRouteTable.archivePanel.response,
        jsonBody(parsed.data, platformAdminRouteTable.archivePanel.method),
      );
      rememberPanel(setState, item);
      setState(STATE.notice, {
        kind: "archived",
        title: item.data.title,
      } satisfies PlatformAdminNotice);
      await refreshPanels(setState);
    });
  }) satisfies CatalogActionHandler,

  loadPlatformAdminVersions: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = z
      .object({ kind: z.enum(["route", "panel"]), id: z.string().uuid() })
      .safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    const pager = versionsPager.attach(setState, parsed.data);
    // A publish prepends a snapshot; always return to the first page so it is visible.
    await applyPagerQuery(pager, parsed.data, "restart");
  }) satisfies CatalogActionHandler,

  nextPlatformAdminVersionsPage: (async (_params: unknown, setState: CatalogSetState) => {
    await nextPagerPage(versionsPager, setState);
  }) satisfies CatalogActionHandler,

  previousPlatformAdminVersionsPage: (async (_params: unknown, setState: CatalogSetState) => {
    await previousPagerPage(versionsPager, setState);
  }) satisfies CatalogActionHandler,

  selectPlatformAdminRoute: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = adminRouteDtoSchema.safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    setState(STATE.error, null);
    setState(STATE.notice, null);
    rememberRoute(setState, parsed.data);
  }) satisfies CatalogActionHandler,

  selectPlatformAdminPanel: (async (params: unknown, setState: CatalogSetState) => {
    const parsed = adminPanelDtoSchema.safeParse(params);
    if (!parsed.success) {
      setState(
        STATE.error,
        platformAdminError(parsed.error, PLATFORM_ADMIN_ERROR_CODES.validation),
      );
      return;
    }
    setState(STATE.error, null);
    setState(STATE.notice, null);
    rememberPanel(setState, parsed.data);
  }) satisfies CatalogActionHandler,

  clearPlatformAdminSelection: (async (_params: unknown, setState: CatalogSetState) => {
    setState(STATE.selection, null);
    setState(STATE.error, null);
    setState(STATE.notice, null);
  }) satisfies CatalogActionHandler,
} satisfies CatalogActionMap;

/** Dispose the module-scoped pagers between action tests (they also persist across component remounts). */
export function resetPlatformAdminPagersForTests(): void {
  routesPager.reset();
  panelsPager.reset();
  versionsPager.reset();
}
