// Unified documents domain ports.
//
// `content`, `content_type`, `tenant_settings`, `layout`, `asset`, `page`,
// `page_tree` are separate document-TYPES. They keep SEPARATE TypeScript
// DTOs/ports, separate versions, separate statuses, and separate event names —
// only the storage table is shared. A generic `DocumentStorage` implements every
// type behind one interface so the shared machinery lives once.

import type { WriteAudit } from "@noname/auth";
import type {
  CatalogManifestRemote,
  ContentFieldSchema,
  ContentTypeSchema,
  FieldType,
} from "@noname/documents";
import type { CommsProviderName } from "@noname/shared";

import type { ContentEntryRef, MediaRef } from "./refs";

export type DocumentType =
  | "content"
  | "content_type"
  | "page"
  | "page_tree"
  | "tenant_settings"
  | "asset"
  | "layout"
  | "backend-logic";

export type DocumentStatus = "draft" | "published" | "archived";

export interface DocumentDTO {
  id: string;
  orgId: string;
  type: string;
  key: string;
  version: number;
  segment: string;
  /** `live` or `preview` (PREVIEW-IMPLEMENTATION-PLAN P0). Reads default to `live`. */
  environment: DocumentEnvironment;
  /** The preview changeset this row was published into; null for live rows and drafts. */
  snapshotId: string | null;
  status: DocumentStatus;
  // Layout variant lineage (version of default this overrides was based on).
  // Null for content / layout default.
  baseVersion: number | null;
  data: Record<string, unknown>;
  meta: Record<string, unknown>;
  collectionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

/** Append-only edit log row (`document_ops`). */
export interface DocumentOpDTO {
  id: string;
  orgId: string;
  documentId: string;
  serverVersion: number;
  operation: string;
  actorType: string;
  actorId: string;
  onBehalfOf: string | null;
  taskId: string | null;
  clientId: string | null;
  clientSeq: number | null;
  payload: Record<string, unknown> | null;
  createdAt: Date;
}

export type ContentEntryDTO = DocumentDTO;

// ---------------------------------------------------------------------------
// CONTENT TYPE SCHEMA — schema-first content modeling (@noname/documents).
// ---------------------------------------------------------------------------

export type { ContentFieldSchema, ContentTypeSchema, FieldType };
/** @deprecated Use ContentFieldSchema from @noname/documents */
export type FieldDefinition = ContentFieldSchema;

export interface ContentTypeDTO {
  id: string;
  orgId: string;
  name: string;
  schema: ContentTypeSchema;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// TENANT SETTINGS — per-tenant locale + SEO + integrations config.
// ---------------------------------------------------------------------------

export type { ContentEntryRef, MediaRef };

export interface TenantSeoConfig {
  metaTitleTemplate?: string;
  metaDescription?: string;
  ogImage?: MediaRef;
  twitterCard?: string;
  canonicalDomain?: string;
}

export interface TenantLlmIntegration {
  provider?: "openai" | "anthropic";
  allowPlatformFallback?: boolean;
}

export interface TenantCommsIntegration {
  emailProvider?: CommsProviderName;
  fromEmail?: string;
  fromName?: string;
  /** Mailgun verified sending domain (e.g. mg.example.com). Not a secret. */
  mailgunDomain?: string;
}

export interface TenantOAuthConnection {
  connectionId: string;
}

export interface TenantIntegrations {
  googleAnalyticsId?: string | null;
  facebookPixelId?: string | null;
  hotjarId?: string | null;
  tiktokPixelId?: string | null;
  llm?: TenantLlmIntegration;
  comms?: TenantCommsIntegration;
  /** Nango OAuth pointers keyed by integration unique_key — tokens stay in Nango. */
  nango?: Record<string, TenantOAuthConnection>;
}

export type TeamMemberRole = "admin" | "editor";

export interface TenantLoginConfig {
  layout?: "centered" | "split";
  title?: string | null;
  subtitle?: string | null;
}

export interface TenantAuthConfig {
  providers: string[];
  idpIds: Record<string, string>;
  allowPassword: boolean;
  allowSignUp?: boolean;
  allowPasswordReset?: boolean;
  requireMfaForAdmin?: boolean;
  providerLabels?: Record<string, string>;
  /** Media refs — same shape as content `icon` / SEO `ogImage` fields. URLs resolved at read time. */
  providerIconAssets?: Record<string, MediaRef>;
  /** Login-page copy/layout; branding values are separate (see `TenantBrandingConfig`). */
  login?: TenantLoginConfig;
}

export interface TenantBrandingConfig {
  displayName?: string | null;
  brandSubtitle?: string | null;
  logoUrl?: string | null;
  footerText?: string | null;
}

export interface TenantSettingsDTO {
  id: string;
  orgId: string;
  slug: string | null;
  locales: string[];
  defaultLocale: string;
  seo: TenantSeoConfig;
  integrations: TenantIntegrations;
  auth: TenantAuthConfig;
  branding: TenantBrandingConfig;
  /**
   * Enabled first-party extension bundles (e.g. "commerce"). This is tenant configuration, not a
   * deployment artifact: the client mounts these at boot and the server uses them for extension
   * dispatch. It replaced the Redis-stored catalog manifest (`extensions` field) on 2026-11-28 —
   * see docs/2026-11-28/BOOTSTRAP-AND-MANIFEST.md.
   */
  extensions: string[];
  /**
   * The tenant's own Module-Federation remote entry (custom component catalog), written by the catalog
   * build worker. It is the fallback when no release pointer projects a `client_bundle`; releases win.
   * Not client-writable: the PUT route never accepts it.
   */
  privateEntry: CatalogManifestRemote | null;
  /**
   * Publishable key (`pk_test_*` / `pk_live_*`) for anonymous storefront
   * access. Public by design (sent by browsers) — capability is limited
   * server-side per explicit public path. Null until issued.
   * See PUBLIC-ACCESS-MODEL.md. Generic: not commerce/store-coupled.
   */
  publishableKey: string | null;
}

// ---------------------------------------------------------------------------
// CONTENT type — authored business data.
// ---------------------------------------------------------------------------

export interface ContentValidator {
  validate(
    schema: ContentTypeSchema | null,
    data: unknown,
    tenantLocales: string[],
    targetLocale?: string,
  ): { valid: boolean; errors?: string[] };
}

// ---------------------------------------------------------------------------
// LAYOUT type — json-render templates with per-segment variants.
// ---------------------------------------------------------------------------

export type LayoutStatus = "draft" | "published" | "archived";

export interface LayoutFilters {
  templateName?: string;
  segment?: string;
  status?: LayoutStatus;
}

export interface LayoutDTO extends DocumentDTO {
  type: "layout";
}

export type LayoutRenderAs = "standalone" | "shell" | "panel" | "editor";

export interface CreateLayoutInput {
  templateName: string;
  segment?: string;
  // default segment -> full spec; non-default -> override map.
  spec: Record<string, unknown>;
  baseVersion?: number | null;
  renderAs?: LayoutRenderAs;
  shellRef?: string | null;
  /** Server-owned provenance (catalogue seed / override origin). Not accepted from the public API. */
  meta?: Record<string, unknown>;
  collectionId?: string | null;
  audit?: WriteAudit;
  clientId?: string;
  clientSeq?: number;
}

export interface UpdateLayoutInput {
  spec: Record<string, unknown>;
  contentRef?: string | null;
  renderAs?: LayoutRenderAs;
  shellRef?: string | null;
  collectionId?: string | null;
}

export interface ResolvedLayout {
  templateName: string;
  segment: string;
  version: number;
  spec: Record<string, unknown>;
  contentRef: string | null;
  renderAs: LayoutRenderAs;
  shellRef: string | null;
  conflicts: string[];
}

// ---------------------------------------------------------------------------
// ASSET type — media metadata (binary lives in R2).
// ---------------------------------------------------------------------------

export interface AssetVariant {
  url: string;
  width: number | null;
  height: number | null;
  format?: string;
}

export interface AssetDTO extends DocumentDTO {
  type: "asset";
}

export interface UploadAssetInput {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  // Binary storage key (where the bytes live, e.g. R2 object key).
  storageKey: string;
  width?: number | null;
  height?: number | null;
  altText?: string | null;
  caption?: string | null;
  focalPoint?: { x: number; y: number } | null;
  variants?: Record<string, AssetVariant>;
  hash?: string;
}

// ---------------------------------------------------------------------------
// PAGE / PAGE_TREE types — routing layer.
// ---------------------------------------------------------------------------

export interface PageTreePageRef {
  id: string;
  slug: Record<string, string>;
  pageId: string;
}

export interface PageTreeDTO extends DocumentDTO {
  type: "page_tree";
}

export interface PageDTO extends DocumentDTO {
  type: "page";
}

export interface ResolvedRoute {
  pageId: string;
  layoutRef: string;
  contentRef: string;
  locale: string;
}

// ---------------------------------------------------------------------------
// Unified storage (type registry).
// ---------------------------------------------------------------------------

export type DocumentEnvironment = "live" | "preview";

export interface DocumentFilters {
  type?: string;
  segment?: string;
  environment?: DocumentEnvironment;
  status?: DocumentStatus;
  key?: string;
  collectionId?: string;
  limit?: number;
  offset?: number;
}

export interface PublicContentSearchField {
  key: string;
  isLocalizable: boolean;
}

export interface PublishedContentFilters {
  orgId: string;
  type: string;
  collectionId?: string;
  locale: string;
  defaultLocale: string;
  query?: string;
  searchFields: PublicContentSearchField[];
  limit: number;
  offset: number;
}

/** A preview changeset: the group a publish-to-preview writes and promote copies to live. */
export interface ContentSnapshotDTO {
  id: string;
  orgId: string;
  label: string;
  state: "open" | "promoted" | "discarded";
  createdBy: string;
  createdAt: Date;
  promotedAt: Date | null;
}

export interface CreateDocumentInput {
  orgId: string;
  type: string;
  key: string;
  data: Record<string, unknown>;
  segment?: string;
  /** Defaults to `live`; `preview` is the content seam's namespace. */
  environment?: DocumentEnvironment;
  status?: DocumentStatus;
  baseVersion?: number | null;
  meta?: Record<string, unknown>;
  collectionId?: string | null;
}

export interface DocumentStorage {
  // content type schema registry
  createContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;
  findContentTypes(orgId: string): Promise<ContentTypeDTO[]>;
  findContentTypeByName(orgId: string, name: string): Promise<ContentTypeDTO | null>;
  updateContentType(
    orgId: string,
    name: string,
    schema: ContentTypeSchema,
  ): Promise<ContentTypeDTO>;

  // tenant settings
  getTenantSettings(orgId: string): Promise<TenantSettingsDTO | null>;
  findOrgIdByStoreSlug(slug: string): Promise<string | null>;
  findOrgIdByOAuthConnectionId(connectionId: string): Promise<string | null>;
  upsertTenantSettings(orgId: string, data: TenantSettingsUpsert): Promise<TenantSettingsDTO>;

  // generic document CRUD (unified table)
  createDocument(input: CreateDocumentInput): Promise<DocumentDTO>;
  listDocuments(orgId: string, filters?: DocumentFilters): Promise<DocumentDTO[]>;
  listPublishedContent(filters: PublishedContentFilters): Promise<DocumentDTO[]>;
  // preview changesets (PREVIEW-IMPLEMENTATION-PLAN P0)
  createSnapshot(orgId: string, label: string, createdBy: string): Promise<ContentSnapshotDTO>;
  getSnapshot(orgId: string, id: string): Promise<ContentSnapshotDTO | null>;
  listSnapshots(orgId: string): Promise<ContentSnapshotDTO[]>;
  /**
   * Copy the given documents into `preview` under one snapshot. The drafts are **not** mutated.
   * Archives any previously published preview sibling of the same (type, key, segment).
   */
  publishToPreview(
    orgId: string,
    snapshotId: string,
    documentIds: string[],
  ): Promise<{ published: number }>;
  /** Copy the snapshot's documents to live in one transaction, then mark it promoted. */
  promoteSnapshot(orgId: string, snapshotId: string): Promise<{ promoted: number }>;

  findDocument(
    orgId: string,
    type: string,
    key: string,
    segment?: string,
    /** Defaults to `live`: a preview document must never be returned to a live read. */
    environment?: DocumentEnvironment,
  ): Promise<DocumentDTO | null>;
  /**
   * Document identity is `(orgId, id)`.
   *
   * Every read/write below takes `orgId` so the tenant boundary is enforced in
   * SQL: a document belonging to another org is indistinguishable from a missing
   * one. Previously these took only `id`, which meant tenancy held only by
   * convention — each of ~30 call sites had to remember to re-check `orgId`, and
   * two of them did not.
   */
  findDocumentById(orgId: string, id: string): Promise<DocumentDTO | null>;
  /**
   * The snapshot's copy of a document, matched by identity rather than id: a preview publish creates
   * a new preview row, so a reference stored as a live id must be mapped through (type, key, segment).
   */
  findSnapshotDocument(
    orgId: string,
    snapshotId: string,
    type: string,
    key: string,
    segment: string,
  ): Promise<DocumentDTO | null>;
  updateDocument(
    orgId: string,
    id: string,
    data: Record<string, unknown>,
    meta?: Record<string, unknown>,
    collectionId?: string | null,
  ): Promise<DocumentDTO>;
  findCollectionSlug(orgId: string, collectionId: string): Promise<string | null>;
  findCollectionIdBySlug(orgId: string, slug: string): Promise<string | null>;
  publishDocument(orgId: string, id: string): Promise<DocumentDTO>;
  archiveDocument(orgId: string, id: string): Promise<DocumentDTO>;
  deleteDocument(orgId: string, id: string): Promise<void>;
  findAssetByHash(orgId: string, hash: string): Promise<DocumentDTO | null>;
  findDocumentsWithDataMentioning(orgId: string, needle: string): Promise<DocumentDTO[]>;
  findDocumentsBySearchText(orgId: string, type: string, query: string): Promise<DocumentDTO[]>;
  recordDocumentOp(input: {
    orgId: string;
    documentId: string;
    operation: string;
    audit: WriteAudit;
    payload?: Record<string, unknown>;
    clientId?: string;
    clientSeq?: number;
  }): Promise<{ serverVersion: number } | null>;
  listDocumentOps(input: {
    orgId: string;
    documentId: string;
    fromVersion?: number;
    limit?: number;
  }): Promise<DocumentOpDTO[]>;
}

// ---------------------------------------------------------------------------
// Service interfaces.
// ---------------------------------------------------------------------------

export interface ContentTypeDocumentService {
  create(orgId: string, name: string, schema: ContentTypeSchema): Promise<ContentTypeDTO>;
  list(orgId: string): Promise<ContentTypeDTO[]>;
  get(orgId: string, name: string): Promise<ContentTypeDTO | null>;
  update(orgId: string, name: string, schema: ContentTypeSchema): Promise<ContentTypeDTO>;
}

/**
 * Settings write payload. `publishableKey` is optional so unrelated writers
 * (auth, integrations, seed) never need key-awareness — omit it to leave
 * the stored key untouched.
 */
export type TenantSettingsUpsert = Omit<
  TenantSettingsDTO,
  "id" | "orgId" | "publishableKey" | "branding" | "privateEntry" | "extensions"
> & {
  publishableKey?: string | null;
  /** Omitted by unrelated writers (auth, integrations) so branding is preserved. */
  branding?: TenantBrandingConfig;
  /** Omitted by unrelated writers so the enabled-extension list is preserved. */
  extensions?: string[];
  /** Written only by the catalog build worker; explicit `null` clears it. */
  privateEntry?: CatalogManifestRemote | null;
};

/**
 * Tenant settings as returned by `get()`.
 *
 * `get()` does not create a row, so a tenant that has never stored settings has no `id` to report.
 * Returning defaults with a fabricated id (or writing a row just to have one) would both be worse:
 * the first invents identity, the second turns a read into a write. Callers that only read config
 * fields are unaffected; only code that treated a non-empty `id` as proof the row exists needs care.
 */
export type TenantSettingsView = Omit<TenantSettingsDTO, "id"> & { id: string | null };

export interface TenantSettingsService {
  get(orgId: string): Promise<TenantSettingsView>;
  upsert(orgId: string, data: TenantSettingsUpsert): Promise<TenantSettingsDTO>;
  resolveStoreSlug(slug: string): Promise<string | null>;
  findOrgIdByOAuthConnectionId(connectionId: string): Promise<string | null>;
}

export interface ContentContentOpts {
  locale?: string;
  role?: string;
  audit?: WriteAudit;
  clientId?: string;
  clientSeq?: number;
}

export interface ContentDocumentService {
  create(
    orgId: string,
    type: string,
    data: Record<string, unknown>,
    opts?: ContentContentOpts,
  ): Promise<ContentEntryDTO>;
  findByType(orgId: string, type: string): Promise<ContentEntryDTO[]>;
  search(orgId: string, type: string, query: string): Promise<ContentEntryDTO[]>;
  findById(orgId: string, id: string, opts?: ContentContentOpts): Promise<ContentEntryDTO | null>;
  updateById(
    orgId: string,
    type: string,
    id: string,
    data: Record<string, unknown>,
    opts?: ContentContentOpts,
  ): Promise<ContentEntryDTO>;
  deleteById(orgId: string, type: string, id: string, audit?: WriteAudit): Promise<void>;
  publish(orgId: string, type: string, id: string, audit?: WriteAudit): Promise<ContentEntryDTO>;
  resolve(
    orgId: string,
    type: string,
    id: string,
    locale: string,
    /** Preview session: read the preview row (optionally the snapshot's copy) instead of the live one. */
    options?: { environment?: DocumentEnvironment; snapshotId?: string | null },
  ): Promise<Record<string, unknown> | null>;
}

export interface LayoutDocumentService {
  create(orgId: string, input: CreateLayoutInput): Promise<LayoutDTO>;
  update(
    orgId: string,
    id: string,
    input: UpdateLayoutInput,
    options?: {
      ifMatchUpdatedAt?: string;
      audit?: WriteAudit;
      clientId?: string;
      clientSeq?: number;
    },
  ): Promise<LayoutDTO>;
  addVariant(
    orgId: string,
    templateName: string,
    segment: string,
    overrides: Record<string, unknown>,
  ): Promise<LayoutDTO>;
  publish(orgId: string, id: string, audit?: WriteAudit): Promise<LayoutDTO>;
  archive(orgId: string, id: string, audit?: WriteAudit): Promise<LayoutDTO>;
  list(
    orgId: string,
    filters?: { templateName?: string; segment?: string; status?: LayoutStatus },
  ): Promise<LayoutDTO[]>;
  get(orgId: string, id: string): Promise<LayoutDTO | null>;
  resolve(
    orgId: string,
    templateName: string,
    segment: string,
    options?: { surface?: "tenant" | "platform"; environment?: DocumentEnvironment },
  ): Promise<ResolvedLayout | null>;
}

export interface AssetDocumentService {
  create(orgId: string, input: UploadAssetInput): Promise<AssetDTO>;
  get(orgId: string, assetId: string): Promise<AssetDTO | null>;
  list(orgId: string): Promise<AssetDTO[]>;
  update(orgId: string, assetId: string, data: Partial<UploadAssetInput>): Promise<AssetDTO>;
  archive(orgId: string, assetId: string): Promise<AssetDTO>;
  delete(orgId: string, assetId: string): Promise<void>;
  publish(orgId: string, assetId: string): Promise<AssetDTO>;
  findByHash(orgId: string, hash: string): Promise<AssetDTO | null>;
}

export interface UpsertPageInput {
  layoutRef: string;
  contentRef?: string | null;
}

export interface MainTreeView {
  id: string;
  status: string;
  pages: PageTreePageRef[];
}

export interface RoutingPageView {
  id: string;
  key: string;
  status: string;
  layoutRef: string;
  contentRef: string;
}

export interface PageTreeService {
  resolveByUrl(orgId: string, url: string, locale: string): Promise<ResolvedRoute | null>;
  getMainTree(orgId: string): Promise<MainTreeView | null>;
  listRoutingPages(orgId: string): Promise<RoutingPageView[]>;
  getRoutingPage(orgId: string, pageKey: string): Promise<RoutingPageView | null>;
  upsertMainTree(orgId: string, pages: PageTreePageRef[]): Promise<PageTreeDTO>;
  upsertPage(orgId: string, pageKey: string, input: UpsertPageInput): Promise<PageDTO>;
}

import type { InboundRefHit } from "./refs/inbound";
import type { ResolvedDocumentRef } from "./refs/resolve";

export interface DocumentService {
  contentTypes: ContentTypeDocumentService;
  tenantSettings: TenantSettingsService;
  content: ContentDocumentService;
  layout: LayoutDocumentService;
  assets: AssetDocumentService;
  pages: PageTreeService;
  resolveRefs(
    orgId: string,
    ids: string[],
    locale?: string,
    /** Preview resolves from the snapshot; the default (live) never returns a preview row. */
    options?: { environment?: DocumentEnvironment; snapshotId?: string | null },
  ): Promise<Record<string, ResolvedDocumentRef | null>>;
  findInboundRefs(orgId: string, documentId: string): Promise<InboundRefHit[]>;
}
