import type { WriteAudit } from "@noname/auth";
import type {
  AdminDocumentVersionPageDto,
  AdminManifest,
  AdminPanelData,
  AdminPanelDraft,
  AdminPanelDto,
  AdminPanelPageDto,
  AdminPanelSaveInput,
  AdminRouteData,
  AdminRouteDraft,
  AdminRouteDto,
  AdminRoutePageDto,
  AdminRouteSaveInput,
  AdminRouteSurface,
} from "@noname/contracts";
import type { DocumentOpEvent } from "../../kernel/documents/document-op-payload";
import type {
  DocumentDTO,
  DocumentStatus,
  DocumentVersionListRow,
} from "../../kernel/documents/ports";
import type { ResolvedAdminLanguage } from "./admin-language";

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

/** The latest immutable publication of one admin definition (a `document_versions` row). */
export interface PlatformAdminSnapshotRecord {
  documentId: string;
  /** The admin revision that went live (the document_versions `version` for this family). */
  revision: number;
  data: Record<string, unknown>;
  publishedAt: Date;
  publishedBy: string | null;
}

/** The audit entry a platform-admin mutation records inside the same transaction as the row write. */
export interface PlatformAdminWriteAudit {
  operation: string;
  audit: WriteAudit;
  payload: DocumentOpEvent;
}

/** Reads that both the long-lived store and the transaction-bound store offer. */
export interface PlatformAdminReads {
  findDocumentById(orgId: string, id: string): Promise<DocumentDTO | null>;
  findDocumentsByIds(orgId: string, ids: string[]): Promise<DocumentDTO[]>;
  /** Non-archived admin_route rows (current drafts) used for semantic path-collision checks. */
  listOpenPlatformAdminRoutes(orgId: string): Promise<DocumentDTO[]>;
  /** Published live rows of one reserved admin type (candidate live definitions). */
  listPublishedPlatformAdminRows(
    orgId: string,
    type: PlatformAdminDocumentType,
  ): Promise<DocumentDTO[]>;
  getLatestPlatformAdminSnapshot(
    orgId: string,
    documentId: string,
    type: PlatformAdminDocumentType,
  ): Promise<PlatformAdminSnapshotRecord | null>;
  /** Latest publication snapshot per document for one family. */
  listLatestPlatformAdminSnapshots(
    orgId: string,
    type: PlatformAdminDocumentType,
  ): Promise<PlatformAdminSnapshotRecord[]>;
}

/**
 * Transaction-bound platform-admin store.
 *
 * Every mutation — validation reads, reference/lock checks, CAS write, publication snapshot and
 * `document_ops` audit — runs inside one call to this interface from a transaction that holds the
 * per-org registry advisory lock. No check-then-act window spans two transactions.
 */
export interface PlatformAdminWriteTx extends PlatformAdminReads {
  insertPlatformAdminDraft(input: {
    orgId: string;
    type: PlatformAdminDocumentType;
    data: Record<string, unknown>;
    audit: PlatformAdminWriteAudit;
    /** Deterministic document identity / key for a server seed record. */
    id?: string;
    key?: string;
  }): Promise<DocumentDTO>;
  /**
   * Compare-and-swap draft save. Returns null when the row is absent, archived or not at
   * `expectedRevision`. The row's status is not changed: a published definition keeps its latest
   * immutable snapshot live while the working draft diverges.
   */
  savePlatformAdminDraft(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
    data: Record<string, unknown>;
    audit: PlatformAdminWriteAudit;
  }): Promise<DocumentDTO | null>;
  /** CAS publish: bumps revision, flips published and appends the immutable snapshot in this tx. */
  publishPlatformAdminDocument(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
    publishedBy?: string | null;
    audit: PlatformAdminWriteAudit;
  }): Promise<DocumentDTO | null>;
  /** CAS archive: bumps revision and flips archived in this tx (the latest snapshot is retained). */
  archivePlatformAdminDocument(input: {
    orgId: string;
    id: string;
    type: PlatformAdminDocumentType;
    expectedRevision: number;
    audit: PlatformAdminWriteAudit;
  }): Promise<DocumentDTO | null>;
}

/**
 * The durable document storage this domain needs.
 *
 * This is the shared PostgreSQL `documents` table (and `document_versions` / `document_ops`), not a
 * second store: the physical adapter is the documents adapter's PostgreSQL storage. Writes go
 * through `withPlatformAdminTransaction`, which owns the org/registry advisory lock.
 */
export interface PlatformAdminStore extends PlatformAdminReads {
  listPlatformAdminRows(
    orgId: string,
    type: PlatformAdminDocumentType,
    filters: PlatformAdminListFilter,
    page: PlatformAdminListPageParams,
  ): Promise<PlatformAdminListRow[]>;
  listPlatformAdminVersions(
    orgId: string,
    documentId: string,
    page: PlatformAdminVersionListPageParams,
  ): Promise<DocumentVersionListRow[]>;
  withPlatformAdminTransaction<T>(
    orgId: string,
    work: (tx: PlatformAdminWriteTx) => Promise<T>,
  ): Promise<T>;
}

export interface PlatformAdminServiceDeps {
  store: PlatformAdminStore;
  cursorCodec?: import("../../kernel/http/pagination").CursorCodec;
  /**
   * Optional deployment predicate that may further restrict the shared registered vocabulary; it can
   * never widen it (a key outside `ADMIN_PANEL_CAPABILITIES` is rejected regardless of this result).
   */
  isKnownPanelKey?: (key: string) => boolean;
  /** Override kernel/vertical permission vocabulary (defaults to `@noname/auth`'s `isKnownPermission`). */
  isKnownPermission?: (key: string) => boolean;
  /**
   * Enabled extension names for an org. The manifest uses it for routes declaring
   * `requiredExtension`; absent means "no extension installed" (fail closed).
   */
  extensionInstalls?: { enabledNames(orgId: string): Promise<string[]> };
  /**
   * Admin-UI language resolver for the manifest (M3, D8). When present, `manifest()` resolves the
   * caller's effective locale + pack layers per request and applies them AFTER surface, permission
   * and extension projection (pack overrides for projected-away elements/panels are skipped; seed
   * keys stay internal and are never serialized). Absent keeps the manifest shape unchanged for
   * tests/fixtures that do not inject it.
   */
  adminLanguage?: {
    resolveForManifest(input: { userId: string | null }): Promise<ResolvedAdminLanguage>;
  };
  /**
   * Published-only platform-org `navigation_menu` reader (RFC admin navigation, L140). When present,
   * `manifest()` emits the optional `navigation` payload projected from those entries. The reader is
   * server composition over the platform org's content storage: no drafts, no tenant HTTP calls.
   * Absent keeps the legacy manifest shape (tests/fixtures that do not seed navigation).
   */
  navigation?: PlatformAdminNavigationReader;
}

/** One published platform-org `navigation_menu` entry as stored in the shared published slice. */
export interface PlatformAdminNavigationEntry {
  /** Published content entry id; diagnostics only, never serialized into the manifest. */
  documentId: string;
  /** Published shared-slice data: `title`, `menu`, `nodes`. */
  data: Record<string, unknown>;
}

/** Reads published platform-org navigation entries; drafts and tenant content are never read. */
export interface PlatformAdminNavigationReader {
  listPublishedNavigationMenus(orgId: string): Promise<PlatformAdminNavigationEntry[]>;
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

/**
 * Server/seed-only metadata for create calls. `key` is stored in the document key column (unique
 * per org/type) and `id` makes the row identity deterministic. Neither is part of the public DTO.
 */
export interface PlatformAdminSeedOptions {
  key?: string;
  id?: string;
}

export interface PlatformAdminManifestInput {
  /** Org that owns the admin definitions (the platform org). */
  platformOrgId: string;
  /** Org resolved from the caller's verified token / org middleware. */
  callerOrgId: string;
  /** Effective kernel + vertical permissions of the caller. A route's declaration never adds to this. */
  permissions: readonly string[];
  /**
   * Verified caller subject (human manifest only). Used solely to read that user's own admin
   * language preference; resolution never accepts a target user id and never consults a tenant's
   * site locale settings.
   */
  userId?: string | null;
}

/**
 * The platform-admin domain. Every mutation is platform-org scoped, runs through the registry-locked
 * transaction, and requires `platform:admin_routes_manage` at the HTTP boundary; the service takes
 * the org and actor explicitly so it can be tested without a running guard. It never consults a
 * tenant's content.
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
  /** Server/seed-only: document key (seed identity) of a panel, or null when absent. */
  getPanelSeedKey(orgId: string, id: string): Promise<string | null>;
  createPanel(
    orgId: string,
    input: AdminPanelDraft,
    actor: WriteAudit,
    seed?: PlatformAdminSeedOptions,
  ): Promise<AdminPanelDto>;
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
  /** Server/seed-only: document key (seed identity) of a route, or null when absent. */
  getRouteSeedKey(orgId: string, id: string): Promise<string | null>;
  createRoute(
    orgId: string,
    input: AdminRouteDraft,
    actor: WriteAudit,
    seed?: PlatformAdminSeedOptions,
  ): Promise<AdminRouteDto>;
  /** Server/seed-only system designation; there is no HTTP route that lets a caller set `system`. */
  createSystemRoute(
    orgId: string,
    input: AdminRouteDraft,
    actor: WriteAudit,
    seed?: PlatformAdminSeedOptions,
  ): Promise<AdminRouteDto>;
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
