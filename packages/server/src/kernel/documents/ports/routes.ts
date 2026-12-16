import type { DocumentDTO, DocumentEnvironment } from "./common";

/**
 * The validated `data` of a `route` platform document.
 *
 * A route is one public path in one locale: a layout and an optional content entry render there. It is not a
 * content entry and never shares a document row with authored `page` content.
 */
export interface RouteData {
  path: string;
  locale: string;
  layoutRef: string;
  contentRef: string | null;
}

export type RouteDTO = Omit<DocumentDTO, "type" | "data"> & {
  type: "route";
  data: RouteData;
};

/** The published route a storefront URL resolves to. */
export interface ResolvedRoute {
  routeId: string;
  path: string;
  locale: string;
  layoutRef: string;
  contentRef: string | null;
}

export interface CreateRouteInput {
  path: string;
  /** Defaults to the tenant's default locale. Canonicalized before storage. */
  locale?: string;
  layoutRef: string;
  contentRef?: string | null;
}

export interface UpdateRouteInput {
  path?: string;
  locale?: string;
  layoutRef?: string;
  contentRef?: string | null;
}

/**
 * Type-scoped read for the storefront hot path.
 *
 * The lookup is executed by the store with an index on `(org_id, environment, path, locale)` over published `route`
 * rows; it must never list documents and filter them in application memory.
 */
export interface RouteDocumentStore {
  findPublishedRouteByPath(
    orgId: string,
    path: string,
    locale: string,
    environment?: DocumentEnvironment,
  ): Promise<DocumentDTO | null>;
}

export interface RouteService {
  resolveByUrl(orgId: string, url: string, locale: string): Promise<ResolvedRoute | null>;
  listRoutes(orgId: string): Promise<RouteDTO[]>;
  getRoute(orgId: string, id: string): Promise<RouteDTO | null>;
  createRoute(orgId: string, input: CreateRouteInput): Promise<RouteDTO>;
  updateRoute(orgId: string, id: string, input: UpdateRouteInput): Promise<RouteDTO>;
  deleteRoute(orgId: string, id: string): Promise<void>;
}
