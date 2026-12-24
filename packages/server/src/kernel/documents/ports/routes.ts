import type { CursorCodec } from "../../http/pagination";
import type { DocumentDTO, DocumentEnvironment } from "./common";
import type {
  CreateRouteInput,
  ResolveRouteOptions,
  RouteDTO,
  RouteListFilter,
  RouteListPageQuery,
  RouteListRow,
  RouteResolution,
  UpdateRouteInput,
} from "./routes-types";

export type {
  CreateRouteInput,
  ResolvedRoute,
  ResolveRouteOptions,
  RouteCursorPosition,
  RouteData,
  RouteDTO,
  RouteListFilter,
  RouteListPageQuery,
  RouteListRow,
  RouteResolution,
  UpdateRouteInput,
} from "./routes-types";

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
