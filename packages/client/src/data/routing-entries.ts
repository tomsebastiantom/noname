import { pageRouteTable } from "@noname/contracts";
import { apiFetchDataParsed, apiFetchVoid } from "../lib/api";

export interface PageTreeEntry {
  id: string;
  slug: Record<string, string>;
  pageId: string;
}

export interface MainTreeView {
  id: string;
  status: string;
  pages: PageTreeEntry[];
}

export interface RoutingPageView {
  id: string;
  key: string;
  status: string;
  layoutRef: string;
  contentRef: string;
}

export const ROUTING_DEFAULT_LOCALE = "en-US";

export function routingPageKeyFromPath(pathname: string): string {
  const match = pathname.match(/^\/admin\/pages\/?([^/]+)/);
  const segment = match?.[1]?.trim() ?? "";
  if (!segment || segment === "tree") return "";
  return segment;
}

export async function loadMainTree(): Promise<MainTreeView | null> {
  // The table had the path and the schema all along; the client was spelling both (CON-01).
  return apiFetchDataParsed(pageRouteTable.mainTree.path, pageRouteTable.mainTree.response);
}

export async function saveMainTree(pages: PageTreeEntry[]): Promise<void> {
  await apiFetchVoid(pageRouteTable.upsertMainTree.path, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ pages }),
  });
}

export async function listRoutingPages(): Promise<RoutingPageView[]> {
  return apiFetchDataParsed(pageRouteTable.routingPages.path, pageRouteTable.routingPages.response);
}

export async function loadRoutingPage(pageKey: string): Promise<RoutingPageView | null> {
  return apiFetchDataParsed(
    pageRouteTable.routingPage.path.replace(":pageKey", encodeURIComponent(pageKey)),
    pageRouteTable.routingPage.response,
  );
}

export async function saveRoutingPage(input: {
  pageKey: string;
  layoutRef: string;
  contentRef?: string | null;
}): Promise<void> {
  await apiFetchVoid(
    pageRouteTable.upsertPage.path.replace(":pageKey", encodeURIComponent(input.pageKey)),
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        layoutRef: input.layoutRef,
        contentRef: input.contentRef ?? "",
      }),
    },
  );
}
