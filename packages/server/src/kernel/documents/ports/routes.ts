import type { CursorCodec } from "../../http/pagination";
import type { DocumentDTO, DocumentEnvironment, DocumentStatus } from "./common";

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
  /**
   * Stable identity shared by locale variants of the same page. Rows written before this field
   * existed fall back to their own document id until a translation is attached.
   */
  translationKey: string;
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
  translationKey: string;
}

export interface ResolveRouteOptions {
  /** Signed preview override; only the edge's preview path supplies this. */
  localeOverride?: string | null;
  /**
   * Whether this is a public resolution. Preview/editor turns this off so inspecting a draft never
   * navigates away from the editor's URL.
   */
  redirects?: boolean;
}

export type RouteResolution =
  | {
      kind: "route";
      route: ResolvedRoute;
      locale: string;
      path: string;
      canonicalUrl: string;
    }
  | {
      kind: "redirect";
      to: string;
      status: 301 | 302;
      reason: "canonical" | "missing_locale";
      locale: string;
      path: string;
    }
  | {
      kind: "not_found";
      locale: string;
      path: string;
      reason: "missing_route";
    };

export interface CreateRouteInput {
  path: string;
  /** Defaults to the tenant's default locale. Canonicalized before storage. */
  locale?: string;
  layoutRef: string;
  contentRef?: string | null;
  /** Omit for a new group; pass an existing route's key to create its translation variant. */
  translationKey?: string;
}

export interface UpdateRouteInput {
  path?: string;
  locale?: string;
  layoutRef?: string;
  contentRef?: string | null;
}

/** Normalised route-list filter/search; every member is part of the cursor fingerprint. */
export interface RouteListFilter {
  q: string | null;
  status: DocumentStatus | null;
  layoutRef: string | null;
  locale: string | null;
}

/**
 * Self-contained keyset position: `[updatedAtMicros, id]`. The timestamp is carried as Postgres
 * microseconds in decimal text so microsecond precision survives the JS Date/wire boundary.
 */
export type RouteCursorPosition = readonly [string, string];

/** A route row plus the exact cursor key the store ordered it by. */
export interface RouteListRow extends DocumentDTO {
  cursorUpdatedAt: string;
}

export interface RouteListPageQuery {
  limit: number;
  position: RouteCursorPosition | null;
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
  /**
   * Admin list page: at most `limit + 1` rows in the collection's total order
   * (`updated_at DESC, id DESC`), after the optional keyset position. The store owns the SQL
   * predicate/index; the service owns cursor encoding and the wire projection.
   */
  listRouteRows(
    orgId: string,
    filter: RouteListFilter,
    page: RouteListPageQuery,
  ): Promise<RouteListRow[]>;
}

export interface RouteService {
  /** Deployment codec used by the HTTP list parser; lazily resolved from env, never hardcoded. */
  codec(): CursorCodec;
  resolveUrl(orgId: string, url: string, options?: ResolveRouteOptions): Promise<RouteResolution>;
  listRoutes(
    orgId: string,
    filter: RouteListFilter,
    page: RouteListPageQuery,
  ): Promise<{ items: RouteDTO[]; nextCursor: string | null }>;
  getRoute(orgId: string, id: string): Promise<RouteDTO | null>;
  createRoute(orgId: string, input: CreateRouteInput): Promise<RouteDTO>;
  updateRoute(orgId: string, id: string, input: UpdateRouteInput): Promise<RouteDTO>;
  deleteRoute(orgId: string, id: string): Promise<void>;
}
