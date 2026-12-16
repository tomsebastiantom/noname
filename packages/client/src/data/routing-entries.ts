import { routeRouteTable } from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";

/** One route document: a canonical public path + locale with its layout and optional content reference. */
export interface RouteView {
  id: string;
  key: string;
  status: string;
  data: {
    path: string;
    locale: string;
    layoutRef: string;
    contentRef: string | null;
  };
}

export type RouteViewData = RouteView["data"];

export const ROUTING_DEFAULT_LOCALE = "en-US";

/** The route id segment of `/admin/pages/:id`; the tree path (if still linked) is not an id. */
export function routeIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/admin\/pages\/?([^/]+)/);
  const segment = match?.[1]?.trim() ?? "";
  if (!segment || segment === "tree") return "";
  return segment;
}

export async function listRoutingPages(): Promise<RouteView[]> {
  return apiFetchDataParsed(routeRouteTable.list.path, routeRouteTable.list.response);
}

export async function loadRoutingPage(id: string): Promise<RouteView | null> {
  return apiFetchDataParsed(
    routeRouteTable.get.path.replace(":id", encodeURIComponent(id)),
    routeRouteTable.get.response,
  );
}

export async function saveRoutingPage(input: {
  id?: string;
  path: string;
  locale: string;
  layoutRef: string;
  contentRef?: string | null;
}): Promise<RouteView> {
  const body = JSON.stringify({
    path: input.path,
    locale: input.locale,
    layoutRef: input.layoutRef,
    contentRef: input.contentRef ?? null,
  });
  const init: RequestInit = {
    method: input.id ? "PUT" : "POST",
    headers: { "Content-Type": "application/json" },
    body,
  };
  return input.id
    ? apiFetchDataParsed(
        routeRouteTable.update.path.replace(":id", encodeURIComponent(input.id)),
        routeRouteTable.update.response,
        init,
      )
    : apiFetchDataParsed(routeRouteTable.create.path, routeRouteTable.create.response, init);
}

export async function deleteRoutingPage(id: string): Promise<void> {
  await apiFetchVoid(routeRouteTable.remove.path.replace(":id", encodeURIComponent(id)), {
    method: "DELETE",
  });
}
