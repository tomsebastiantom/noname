import {
  type RouteDto,
  type RouteListPageDto,
  type RouteListQuery,
  routeDtoSchema,
  routeRouteTable,
} from "@noname/contracts";
import { apiFetchDataOptionalParsed, apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl, parseCursorPage } from "../lib/pagination";

export type { RouteListQuery } from "@noname/contracts";

/** Client-side request input: every contract field is optional before the server applies defaults. */
export type RouteListQueryInput = Partial<RouteListQuery>;

/** One route document: a canonical public path + locale with its layout and optional content reference. */
export type RouteView = RouteDto;
export type RouteViewData = RouteView["data"];

/** The route id segment of `/admin/routes/:id`; the new path is not an id. */
export function routeIdFromPath(pathname: string): string {
  const match = pathname.match(/^\/admin\/routes\/?([^/]+)/);
  const segment = match?.[1]?.trim() ?? "";
  if (!segment || segment === "new") return "";
  return decodeURIComponent(segment);
}

export function isNewRoutePath(pathname: string): boolean {
  return /^\/admin\/routes\/new\/?$/.test(pathname);
}

/**
 * Public URL of a saved route in the visual editor (`?edit=true`). The editor overlays the route's
 * draft layout and content on the page it would render, which is how an operator reviews a page
 * before publishing it; the signed preview session supplies the route locale.
 */
export function routePreviewHref(path: string): string {
  const url = new URL(path.startsWith("/") ? path : `/${path}`, "http://route-preview.invalid");
  return `${url.pathname}?edit=true`;
}

/**
 * Build the standard route-list URL: `limit` + opaque `cursor` through the shared client helper,
 * with blank/absent filters omitted. Search is trimmed so whitespace-only text is no filter.
 */
export function routeListPageUrl(query: RouteListQueryInput = {}): string {
  return buildPageUrl(
    routeRouteTable.list.path,
    { limit: query.limit, cursor: query.cursor },
    {
      q: query.q?.trim() || undefined,
      status: query.status,
      layoutRef: query.layoutRef?.trim() || undefined,
      locale: query.locale?.trim() || undefined,
    },
  );
}

export function parseRouteListPage(value: unknown): RouteListPageDto {
  return parseCursorPage(routeDtoSchema, value);
}

/** One Routes page: use this as the shared CursorPager `fetchPage`. */
export async function listRoutesPage(
  query: RouteListQueryInput = {},
  options: { signal?: AbortSignal } = {},
): Promise<RouteListPageDto> {
  const init: RequestInit = options.signal ? { signal: options.signal } : {};
  return apiFetchDataParsed(routeListPageUrl(query), { parse: parseRouteListPage }, init);
}

export async function loadRoutingPage(id: string): Promise<RouteView | null> {
  return apiFetchDataOptionalParsed(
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

/** Browser-side mirror of the server's canonical route path rules. */
export function normalizeRoutePathInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (/[?#\s\\]/.test(trimmed)) return null;
  const prefixed = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const collapsed = prefixed.replace(/\/{2,}/g, "/");
  return collapsed.replace(/\/+$/, "") || "/";
}

export type RouteLocaleResult =
  | { ok: true; locale: string }
  | { ok: false; reason: "required" | "invalid" };

/** Canonical BCP 47 locale (same as the edge/API), or a named client-side validation failure. */
export function canonicalizeRouteLocaleInput(raw: string): RouteLocaleResult {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, reason: "required" };
  try {
    const canonical = Intl.getCanonicalLocales(trimmed)[0];
    return canonical ? { ok: true, locale: canonical } : { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

/** Human language name with the canonical code kept as the secondary, searchable value. */
export function formatRouteLocaleOption(locale: string): string {
  try {
    const display = new Intl.DisplayNames(undefined, { type: "language" }).of(locale);
    return display && display !== locale ? `${display} (${locale})` : locale;
  } catch {
    return locale;
  }
}
