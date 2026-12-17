import type {
  AdminDocumentVersionPageDto,
  AdminManifest,
  AdminPanelData,
  AdminPanelDto,
  AdminPanelDraft,
  AdminPanelPageDto,
  AdminPanelSaveInput,
  AdminRouteData,
  AdminRouteDraft,
  AdminRouteDto,
  AdminRoutePageDto,
  AdminRouteSaveInput,
  AdminRouteSurface,
} from "@noname/contracts";
import type { WriteAudit } from "@noname/auth";
import type {
  DocumentDTO,
  DocumentOpLog,
  DocumentStatus,
  DocumentVersionListRow,
} from "../../kernel/documents/ports";

/** Reserved platform-owned documents owned by this domain. */
export type PlatformAdminDocumentType = "admin_panel" | "admin_route";

/** Self-contained `(updatedAt, id)` keyset position used by both admin lists (DESC, DESC). */
export type PlatformAdminListCursorPosition = readonly [updatedAt: string, id: string];

/** Self-contained `(publishedAt, id)` keyset position used by the publication history list. */
export type PlatformAdminVersionCursorPosition = readonly [publishedAt: string, id: string];

export interface PlatformAdminListFilter {
  status: DocumentStatus | null;
  q: string | null;
  /** Only meaningful for admin_route lists; null means no surface filter. */
  surface: AdminRouteSurface | null;
}

export interface PlatformAdminListPageParams {
  limit: number;
  position: PlatformAdminListCursorPosition | null;
}

/** A list row with the exact microsecond `updated_at` literal the cursor stores (never the millisecond Date). */
export type PlatformAdminListRow = DocumentDTO & { cursorUpdatedAt: string };

export interface PlatformAdminVersionListPageParams {
  limit: number;
  position: PlatformAdminVersionCursorPosition | null;
}

/**
 * The durable document storage this domain needs.
 *
 * This is the shared `documents` table (and `document_versions` / `document_ops`), not a second store:
 * the physical adapter is the documents adapter's PostgreSQL storage. The API is narrow on purpose so
 * the platform-admin domain never reaches into tenant content/layout/route services.
 */
export interface PlatformAdminStore {
  listPlatformAdminRows(
    orgId: string,
    type: PlatformAdminDocumentType,
    filters: PlatformAdminListFilter,
    page: PlatformAdminListPageParams,
  ): Promise<PlatformAdminListRow[]>;
  /** All non-archived admin_route rows with this exact canonical path; used for surface-family duplicate checks. */
  listPlatformAdminRoutesByPath(orgId: string, path: string): Promise<DocumentDTO[]>;
  /** Published, live rows of one reserved admin type (manifest source). */
  listPublishedPlatformAdminRows(
    orgId: string,
    type: PlatformAdminDocumentType,
  ): Promise<DocumentDTO[]>;
  createPlatformAdminDraft(input: {
    orgId: string;
    type: PlatformAdminDocumentType;
    data: Record<string, unknown>;
  }): Promise<DocumentDTO>;
  /**
   * Compare-and-swap draft save. Returns null when the row is not at `expectedRevision` (or is missing).
   * Saving a published definition returns it to draft unless `keepPublished` is set (the system-route lock).
   * With `keepPublished` on a currently published row the new content is also recorded as a publication.
   */
  savePlatformAdminDraft(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
    data: Record<string, unknown>;
    keepPublished?: boolean;
    publishedBy?: string | null;
  }): Promise<DocumentDTO | null>;
  /** CAS publish: bumps the revision, flips to published and appends the immutable version snapshot. */
  publishPlatformAdminDocument(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
    publishedBy?: string | null;
  }): Promise<DocumentDTO | null>;
  /** CAS archive: bumps the revision and flips to archived. */
  archivePlatformAdminDocument(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
  }): Promise<DocumentDTO | null>;
  listPlatformAdminVersions(
    orgId: string,
    documentId: string,
    page: PlatformAdminVersionListPageParams,
  ): Promise<DocumentVersionListRow[]>;
  findDocumentById(orgId: string, id: string): Promise<DocumentDTO | null>;
  findDocumentsByIds(orgId: string, ids: string[]): Promise<DocumentDTO[]>;
  /** `document_ops` append-only write audit (lifecycle/patch entries through the existing op payload vocabulary). */
  recordDocumentOp: DocumentOpLog["recordDocumentOp"];
}

export interface PlatformAdminServiceDeps {
  store: PlatformAdminStore;
  cursorCodec?: import("../../kernel/http/pagination").CursorCodec;
  /** Override the registered panel-capability vocabulary (defaults to the product admin panel catalogue). */
  isKnownPanelKey?: (key: string) => boolean;
  /** Override kernel/vertical permission vocabulary (defaults to `@noname/auth`'s `isKnownPermission`). */
  isKnownPermission?: (key: string) => boolean;
}

export interface PlatformAdminSavePanelInput {
  orgId: string;
  id: string;
  input: AdminPanelSaveInput;
  actor: WriteAudit;
}

export interface PlatformAdminSaveRouteInput {
  orgId: string;
  id: string;
  input: AdminRouteSaveInput;
  actor: WriteAudit;
}

export interface PlatformAdminManifestInput {
  /** Org that owns the admin definitions (the platform org). */
  platformOrgId: string;
  /** Org resolved from the caller's verified token / org middleware. */
  callerOrgId: string;
  /** Effective kernel + vertical permissions of the caller. A route's declaration never adds to this. */
  permissions: readonly string[];
}

/**
 * The platform-admin domain. Every mutation is platform-org scoped and requires
 * `platform:admin_routes_manage` at the HTTP boundary; the service itself takes the org and actor
 * explicitly so it can be tested without a running guard. It never consults a tenant's content.
 */
export interface PlatformAdminService {
  /** Cursor codec bound to this service instance (the routes decode with the same one). */
  codec(): import("../../kernel/http/pagination").CursorCodec;
  listPanels(
    orgId: string,
    filter: PlatformAdminListFilter,
    page: PlatformAdminListPageParams,
  ): Promise<AdminPanelPageDto>;
  getPanel(orgId: string, id: string): Promise<AdminPanelDto | null>;
  createPanel(orgId: string, input: AdminPanelDraft, actor: WriteAudit): Promise<AdminPanelDto>;
  savePanel(input: PlatformAdminSavePanelInput): Promise<AdminPanelDto>;
  publishPanel(
    orgId: string,
    id: string,
    expectedRevision: number,
    actor: WriteAudit,
  ): Promise<AdminPanelDto>;
  archivePanel(
    orgId: string,
    id: string,
    expectedRevision: number,
    actor: WriteAudit,
  ): Promise<AdminPanelDto>;
  listPanelVersions(
    orgId: string,
    id: string,
    page: PlatformAdminVersionListPageParams,
  ): Promise<AdminDocumentVersionPageDto>;

  listRoutes(
    orgId: string,
    filter: PlatformAdminListFilter,
    page: PlatformAdminListPageParams,
  ): Promise<AdminRoutePageDto>;
  getRoute(orgId: string, id: string): Promise<AdminRouteDto | null>;
  createRoute(orgId: string, input: AdminRouteDraft, actor: WriteAudit): Promise<AdminRouteDto>;
  saveRoute(input: PlatformAdminSaveRouteInput): Promise<AdminRouteDto>;
  publishRoute(
    orgId: string,
    id: string,
    expectedRevision: number,
    actor: WriteAudit,
  ): Promise<AdminRouteDto>;
  archiveRoute(
    orgId: string,
    id: string,
    expectedRevision: number,
    actor: WriteAudit,
  ): Promise<AdminRouteDto>;
  listRouteVersions(
    orgId: string,
    id: string,
    page: PlatformAdminVersionListPageParams,
  ): Promise<AdminDocumentVersionPageDto>;

  manifest(input: PlatformAdminManifestInput): Promise<AdminManifest>;
}

export type { AdminPanelData, AdminRouteData };
