import {
  listRoutingPages,
  loadRoutingPage,
  type RouteView,
  saveRoutingPage,
} from "../../data/routing-entries";
import { ADMIN_STATE } from "../admin-state";
import type { CatalogActionHandler } from "./types";

export type RoutingPageLoaded = RouteView & { loadedAt: number };

/** Code for a route id that has no route document; `PageEntryAdmin` maps it to its not-found label props. */
export const ROUTING_PAGE_NOT_FOUND = "routing.pageNotFound";

function withPageLoadedAt(page: RouteView): RoutingPageLoaded {
  return { ...page, loadedAt: Date.now() };
}

export const routingActions = {
  listRoutingPages: (async (_params, setState) => {
    setState(ADMIN_STATE.routing.loading, true);
    setState(ADMIN_STATE.routing.error, null);
    try {
      setState(ADMIN_STATE.routing.pages, await listRoutingPages());
    } catch (err) {
      setState(ADMIN_STATE.routing.error, err instanceof Error ? err.message : String(err));
    } finally {
      setState(ADMIN_STATE.routing.loading, false);
    }
  }) satisfies CatalogActionHandler,

  loadRoutingPage: (async (params, setState) => {
    const { id } = params as { id: string };
    setState(ADMIN_STATE.routing.loading, true);
    setState(ADMIN_STATE.routing.error, null);
    try {
      const row = await loadRoutingPage(id);
      if (!row) {
        throw new Error(ROUTING_PAGE_NOT_FOUND);
      }
      setState(ADMIN_STATE.routing.currentPage, withPageLoadedAt(row));
    } catch (err) {
      setState(ADMIN_STATE.routing.error, err instanceof Error ? err.message : String(err));
    } finally {
      setState(ADMIN_STATE.routing.loading, false);
    }
  }) satisfies CatalogActionHandler,

  saveRoutingPage: (async (params, setState) => {
    const { id, path, locale, layoutRef, contentRef } = params as {
      id?: string;
      path: string;
      locale: string;
      layoutRef: string;
      contentRef?: string | null;
    };
    const row = await saveRoutingPage({ id, path, locale, layoutRef, contentRef });
    setState(ADMIN_STATE.routing.currentPage, withPageLoadedAt(row));
  }) satisfies CatalogActionHandler,
};
