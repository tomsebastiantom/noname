import {
  isKnownPermission,
  PERMISSIONS,
  permissionsForServiceRoles,
  type WriteAudit,
} from "@noname/auth";
import { isTransparent } from "@noname/catalog/capabilities";
import {
  ADMIN_PANEL_DOCUMENT_TYPE,
  ADMIN_ROUTE_DOCUMENT_TYPE,
  type AdminDocumentVersionDto,
  type AdminManifestNavigation,
  type AdminManifestLanguage,
  type AdminManifestPanel,
  type AdminManifestRoute,
  type AdminPanelData,
  type AdminPanelDraft,
  type AdminPanelDto,
  type AdminRouteData,
  type AdminRouteDraft,
  type AdminRouteDto,
  type AdminRouteSurface,
  adminPanelDataSchema,
  adminPanelDraftSchema,
  adminPanelSaveSchema,
  adminRouteDataSchema,
  adminRouteDraftSchema,
  adminRoutePathsOverlap,
  adminRouteSaveSchema,
} from "@noname/contracts";
import { extensionAdminPanelEntries } from "@noname/extensions/admin-panels";
import { validateLayoutSpec } from "@noname/layout-defaults";
import type { z } from "zod";
import {
  buildDataPatchPayload,
  type DocumentOpEvent,
} from "../../kernel/documents/document-op-payload";
import type { DocumentDTO, DocumentVersionListRow } from "../../kernel/documents/ports";
import {
  ConflictError,
  DomainError,
  NotFoundError,
  ValidationError,
} from "../../kernel/errors/domain-error";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../kernel/http/pagination";
import { noteSwallowed } from "../../platform/swallowed";
import {
  assertTimestampIdCursorPosition,
  type TimestampIdCursorPosition,
} from "../documents/pagination";
import { filterSpecForPermissions, type Spec as RenderSpec } from "../edge/filter-spec";
import {
  applyAdminLanguageToManifest,
  applyAdminLanguageToNavigation,
  type ResolvedAdminLanguage,
} from "./admin-language";
import { projectAdminNavigation } from "./navigation";
import {
  isAdminPanelCapabilityAllowedOnSurface,
  isRegisteredAdminPanelCapability,
} from "./panel-capabilities";
import type {
  PlatformAdminListCursorPosition,
  PlatformAdminListFilter,
  PlatformAdminReads,
  PlatformAdminService,
  PlatformAdminServiceDeps,
  PlatformAdminSnapshotRecord,
  PlatformAdminVersionCursorPosition,
  PlatformAdminVersionListPageParams,
  PlatformAdminWriteAudit,
  PlatformAdminWriteTx,
} from "./ports";

export const PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND = "platform-admin.panels.list";
export const PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND = "platform-admin.routes.list";
export const PLATFORM_ADMIN_VERSIONS_CURSOR_KIND = "platform-admin.versions.list";

const LIST_SORT = "updatedAt:desc,id:desc";
const VERSION_SORT = "publishedAt:desc,id:desc";
const LIST_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Stable canonical binding for one admin list query (limit is intentionally absent). */
export function platformAdminListFingerprint(
  type: "admin_panel" | "admin_route",
  filter: PlatformAdminListFilter,
): string {
  return pageCursorFingerprint({
    filters: {
      type,
      status: filter.status,
      q: filter.q,
      surface: type === ADMIN_ROUTE_DOCUMENT_TYPE ? filter.surface : null,
    },
    sort: LIST_SORT,
  });
}

export function platformAdminVersionsFingerprint(orgId: string, documentId: string): string {
  return pageCursorFingerprint({
    filters: { orgId, documentId, type: "admin_versions" },
    sort: VERSION_SORT,
  });
}

/** The codec authenticates primitives; this collection owns `[updatedAtLiteral, id]`. */
export function assertPlatformAdminListCursorPosition(
  raw: readonly unknown[],
): PlatformAdminListCursorPosition {
  if (
    raw.length !== 2 ||
    typeof raw[0] !== "string" ||
    !LIST_TIMESTAMP_RE.test(raw[0]) ||
    typeof raw[1] !== "string" ||
    !UUID_RE.test(raw[1])
  ) {
    throw new InvalidCursorError("malformed");
  }
  return [raw[0], raw[1]] as const;
}

/** Publication history owns the exact UTC `(publishedAt, id)` position. */
export function assertPlatformAdminVersionCursorPosition(
  raw: readonly unknown[],
): PlatformAdminVersionCursorPosition {
  const position = assertTimestampIdCursorPosition(raw) satisfies TimestampIdCursorPosition;
  if (!UUID_RE.test(position[1])) throw new InvalidCursorError("malformed");
  return position;
}

function revisionOf(row: DocumentDTO): number {
  return typeof row.revision === "number" && Number.isInteger(row.revision) && row.revision >= 1
    ? row.revision
    : 1;
}

function issueFromZod(error: z.ZodError, fallbackField: string): ValidationError {
  const issue = error.issues[0];
  return new ValidationError(
    issue?.path.join(".") || fallbackField,
    issue?.message ?? "invalid platform admin definition",
  );
}

function revisionConflict(expected: number, current: number): DomainError {
  return new DomainError(
    `The definition is at revision ${current}, not ${expected}; reload it before retrying.`,
    "REVISION_CONFLICT",
    409,
    { expectedRevision: expected, currentRevision: current },
  );
}

function registryInvalid(reason: string, details: Record<string, unknown>): DomainError {
  return new DomainError(
    "The published platform admin registry is inconsistent; refusing to serve or act on a partial definition.",
    "ADMIN_REGISTRY_INVALID",
    500,
    { reason, ...details },
  );
}

function storedPanelData(row: DocumentDTO): AdminPanelData {
  const parsed = adminPanelDataSchema.safeParse(row.data);
  if (!parsed.success) throw registryInvalid("invalid_admin_panel_row", { documentId: row.id });
  return parsed.data;
}

function storedRouteData(row: DocumentDTO): AdminRouteData {
  const parsed = adminRouteDataSchema.safeParse(row.data);
  if (!parsed.success) throw registryInvalid("invalid_admin_route_row", { documentId: row.id });
  return parsed.data;
}

function snapshotPanelData(snapshot: PlatformAdminSnapshotRecord): AdminPanelData {
  const parsed = adminPanelDataSchema.safeParse(snapshot.data);
  if (!parsed.success) {
    throw registryInvalid("invalid_admin_panel_snapshot", {
      documentId: snapshot.documentId,
      revision: snapshot.revision,
    });
  }
  return parsed.data;
}

function snapshotRouteData(snapshot: PlatformAdminSnapshotRecord): AdminRouteData {
  const parsed = adminRouteDataSchema.safeParse(snapshot.data);
  if (!parsed.success) {
    throw registryInvalid("invalid_admin_route_snapshot", {
      documentId: snapshot.documentId,
      revision: snapshot.revision,
    });
  }
  return parsed.data;
}

function panelDto(row: DocumentDTO, publishedRevision: number | null): AdminPanelDto {
  return {
    id: row.id,
    orgId: row.orgId,
    type: ADMIN_PANEL_DOCUMENT_TYPE,
    status: row.status,
    revision: revisionOf(row),
    publishedRevision,
    data: storedPanelData(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function routeDto(row: DocumentDTO, publishedRevision: number | null): AdminRouteDto {
  return {
    id: row.id,
    orgId: row.orgId,
    type: ADMIN_ROUTE_DOCUMENT_TYPE,
    status: row.status,
    revision: revisionOf(row),
    publishedRevision,
    data: storedRouteData(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizePanel(input: AdminPanelDraft): AdminPanelData {
  const candidate = {
    title: input.title.trim(),
    description: input.description?.trim() ? input.description.trim() : null,
    renderMode: input.renderMode,
    ...(input.renderMode === "spec" ? { spec: input.spec } : { panelKey: input.panelKey }),
    contentRefs: [...new Set(input.contentRefs ?? [])],
  };
  const parsed = adminPanelDataSchema.safeParse(candidate);
  if (!parsed.success) throw issueFromZod(parsed.error, "panel");
  return parsed.data;
}

function normalizeRoute(
  input: AdminRouteDraft,
  system: boolean,
  options: { nav?: boolean; profileMenu?: boolean; requiredExtension?: string } = {},
): AdminRouteData {
  const requiredAny = input.requiredAnyPermissions
    ? [...new Set(input.requiredAnyPermissions)]
    : undefined;
  const candidate = {
    path: input.path.trim(),
    panelRef: input.panelRef,
    title: input.title.trim(),
    section: input.section.trim(),
    order: input.order,
    icon: input.icon ?? null,
    surface: input.surface,
    requiredPermissions: [...new Set(input.requiredPermissions)],
    ...(requiredAny && requiredAny.length > 0 ? { requiredAnyPermissions: requiredAny } : {}),
    ...(options.nav === false ? { nav: false } : {}),
    ...(options.profileMenu === true ? { profileMenu: true } : {}),
    system,
    ...(options.requiredExtension ? { requiredExtension: options.requiredExtension } : {}),
  };
  const parsed = adminRouteDataSchema.safeParse(candidate);
  if (!parsed.success) throw issueFromZod(parsed.error, "route");
  return parsed.data;
}

function surfacesOverlap(a: AdminRouteSurface, b: AdminRouteSurface): boolean {
  const families = (surface: AdminRouteSurface): readonly string[] =>
    surface === "both" ? ["platform", "tenant"] : [surface];
  const mine = new Set(families(b));
  return families(a).some((family) => mine.has(family));
}

function isPlatformVisible(surface: AdminRouteSurface): boolean {
  return surface !== "tenant";
}

function satisfiesRoutePermissions(data: AdminRouteData, granted: ReadonlySet<string>): boolean {
  if (!data.requiredPermissions.every((permission) => granted.has(permission))) return false;
  const any = data.requiredAnyPermissions;
  if (any && any.length > 0 && !any.some((permission) => granted.has(permission))) return false;
  return true;
}

function knownExtensionNames(): ReadonlySet<string> {
  return new Set(extensionAdminPanelEntries().map(({ extension }) => extension));
}

function assertKnownExtension(data: AdminRouteData, isKnown: (key: string) => boolean): void {
  if (data.requiredExtension && !isKnown(data.requiredExtension)) {
    throw new ValidationError(
      "requiredExtension",
      `unknown extension '${data.requiredExtension}'; the route cannot require an extension nobody declares`,
    );
  }
}

/** Capability metadata owns the surface compatibility rule; no second list lives in the service. */
function assertCapabilityCompatibleWithRouteSurface(
  panel: AdminPanelData,
  surface: AdminRouteSurface,
): void {
  if (panel.renderMode !== "capability" || !panel.panelKey) return;
  if (!isAdminPanelCapabilityAllowedOnSurface(panel.panelKey, surface)) {
    throw new ValidationError(
      "surface",
      `admin panel capability '${panel.panelKey}' is not available on the '${surface}' surface`,
    );
  }
}

function hasVisibleContent(spec: Record<string, unknown>): boolean {
  const elements = spec.elements as Record<string, { type?: unknown }> | undefined;
  if (!elements) return false;
  return Object.values(elements).some(
    (element) => typeof element?.type === "string" && !isTransparent(element.type),
  );
}

function stringifyAnnotation(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch (cause) {
    noteSwallowed("platform-admin.stringify-annotation", cause);
    return "unserializable value";
  }
}

/** Reject executable-looking or pathologically large specs before the renderer ever sees them. */
function assertSpecLimits(spec: unknown): void {
  const size = JSON.stringify(spec).length;
  if (size > 200_000) {
    throw new ValidationError("spec", "spec is too large (max 200000 characters)");
  }
  const elements = (spec as { elements?: Record<string, unknown> }).elements ?? {};
  if (Object.keys(elements).length > 500) {
    throw new ValidationError("spec", "spec has too many elements (max 500)");
  }
  const visit = (value: unknown, depth: number): void => {
    if (depth > 32) throw new ValidationError("spec", "spec nesting is too deep (max 32)");
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (value && typeof value === "object") {
      for (const item of Object.values(value as Record<string, unknown>)) visit(item, depth + 1);
    }
  };
  visit(spec, 0);
}

/**
 * A live admin definition plus its internal seed identity (`documents.key`, e.g.
 * `admin_route.home` / `admin_panel.admin_account`). The key is used only for label-pack lookup and
 * is never serialized into the manifest (`seedKey` must not appear in manifest JSON).
 */
type LiveRoute = { revision: number; data: AdminRouteData; seedKey: string | null };
type LivePanel = { revision: number; data: AdminPanelData; seedKey: string | null };
type OperatorVisibleRoute = { id: string; data: AdminRouteData };

/**
 * The platform-controlled admin definition domain.
 *
 * A definition is one reserved `documents` row (`admin_panel`/`admin_route`). The row's `data` is
 * always the working draft; `revision` is the optimistic CAS token for every save/publish/archive.
 * Each publish writes an immutable snapshot into `document_versions`; the manifest and every
 * live-reference/lock decision read the latest snapshot, never a newer draft. Every mutation runs
 * in `store.withPlatformAdminTransaction`, which holds the per-org registry advisory lock and writes
 * the row change, its publication snapshot and its `document_ops` audit in one transaction.
 */
export function createPlatformAdminService(deps: PlatformAdminServiceDeps): PlatformAdminService {
  const { store } = deps;
  let processCodec: CursorCodec | null = deps.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  // pageFromRows only calls encode when a next page exists, so a first/final page must not
  // require key material (or an injected codec's resolution).
  const lazyCodec: CursorCodec = {
    encode: (input) => resolveCodec().encode(input),
    decode: (token, binding) => resolveCodec().decode(token, binding),
  };
  // A deployment override may narrow the shared registry, never widen it: both checks must pass.
  const isKnownPanelKey = deps.isKnownPanelKey;
  const isKnownPermissionKey = deps.isKnownPermission ?? isKnownPermission;
  const knownExtensions = knownExtensionNames();
  const operatorPermissions = new Set<string>(permissionsForServiceRoles(["platform_operator"]));

  function lookupRow(
    reads: PlatformAdminReads,
    orgId: string,
    id: string,
    type: "admin_panel" | "admin_route",
  ): Promise<DocumentDTO | null> {
    // Malformed ids must never reach a uuid column in SQL (that would be a 500, not a 404).
    if (!UUID_RE.test(id)) return Promise.resolve(null);
    return reads
      .findDocumentById(orgId, id)
      .then((row) => (row && row.orgId === orgId && row.type === type ? row : null));
  }

  async function requireRow(
    reads: PlatformAdminReads,
    orgId: string,
    id: string,
    type: "admin_panel" | "admin_route",
  ): Promise<DocumentDTO> {
    const row = await lookupRow(reads, orgId, id, type);
    if (!row) {
      throw new NotFoundError(type === ADMIN_PANEL_DOCUMENT_TYPE ? "AdminPanel" : "AdminRoute", id);
    }
    return row;
  }

  function writeAudit(
    operation: string,
    actor: WriteAudit,
    payload: DocumentOpEvent,
  ): PlatformAdminWriteAudit {
    return { operation, audit: actor, payload };
  }

  async function liveRouteData(
    reads: PlatformAdminReads,
    orgId: string,
  ): Promise<Map<string, LiveRoute>> {
    const rows = await reads.listPublishedPlatformAdminRows(orgId, ADMIN_ROUTE_DOCUMENT_TYPE);
    const snapshots = await reads.listLatestPlatformAdminSnapshots(
      orgId,
      ADMIN_ROUTE_DOCUMENT_TYPE,
    );
    const byId = new Map(snapshots.map((snapshot) => [snapshot.documentId, snapshot]));
    const result = new Map<string, LiveRoute>();
    for (const row of rows) {
      const snapshot = byId.get(row.id);
      if (!snapshot) {
        throw registryInvalid("published_admin_route_missing_snapshot", { documentId: row.id });
      }
      result.set(row.id, {
        revision: snapshot.revision,
        data: snapshotRouteData(snapshot),
        seedKey: row.key ?? null,
      });
    }
    return result;
  }

  async function livePanelData(
    reads: PlatformAdminReads,
    orgId: string,
  ): Promise<Map<string, LivePanel>> {
    const rows = await reads.listPublishedPlatformAdminRows(orgId, ADMIN_PANEL_DOCUMENT_TYPE);
    const snapshots = await reads.listLatestPlatformAdminSnapshots(
      orgId,
      ADMIN_PANEL_DOCUMENT_TYPE,
    );
    const byId = new Map(snapshots.map((snapshot) => [snapshot.documentId, snapshot]));
    const result = new Map<string, LivePanel>();
    for (const row of rows) {
      const snapshot = byId.get(row.id);
      if (!snapshot) {
        throw registryInvalid("published_admin_panel_missing_snapshot", { documentId: row.id });
      }
      result.set(row.id, {
        revision: snapshot.revision,
        data: snapshotPanelData(snapshot),
        seedKey: row.key ?? null,
      });
    }
    return result;
  }

  /**
   * Reverse compatibility guard: a live route's surface must remain compatible when the panel it
   * references changes capability. Forward route validation cannot catch a panel edit that happens
   * after the route was published.
   */
  async function assertPanelCapabilityCompatibleWithLiveRoutes(
    reads: PlatformAdminReads,
    orgId: string,
    panelId: string,
    panel: AdminPanelData,
  ): Promise<void> {
    if (panel.renderMode !== "capability" || !panel.panelKey) return;
    const liveRoutes = await liveRouteData(reads, orgId);
    for (const [routeId, route] of liveRoutes) {
      if (route.data.panelRef !== panelId) continue;
      if (isAdminPanelCapabilityAllowedOnSurface(panel.panelKey, route.data.surface)) continue;
      throw new DomainError(
        `Admin panel capability '${panel.panelKey}' is incompatible with published admin route '${route.data.path}' on the '${route.data.surface}' surface.`,
        "ADMIN_PANEL_CAPABILITY_INCOMPATIBLE",
        409,
        {
          panelId,
          routeId,
          routePath: route.data.path,
          panelKey: panel.panelKey,
          routeSurface: route.data.surface,
        },
      );
    }
  }

  function isOperatorVisible(data: AdminRouteData, panelIds: ReadonlySet<string>): boolean {
    return (
      isPlatformVisible(data.surface) &&
      // Anti-lockout is about operator navigation: a hidden route does not render a nav item.
      data.nav !== false &&
      satisfiesRoutePermissions(data, operatorPermissions) &&
      panelIds.has(data.panelRef)
    );
  }

  function operatorVisibleRoutes(
    routes: ReadonlyMap<string, LiveRoute>,
    panelIds: ReadonlySet<string>,
  ): OperatorVisibleRoute[] {
    const visible: OperatorVisibleRoute[] = [];
    for (const [id, route] of routes) {
      if (isOperatorVisible(route.data, panelIds)) visible.push({ id, data: route.data });
    }
    return visible;
  }

  function hasRouteManagerAccess(route: AdminRouteData): boolean {
    return route.requiredPermissions.includes(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE);
  }

  /**
   * Anti-lockout invariant in manifest terms: count routes a `platform_operator` would actually
   * receive in the platform manifest, then refuse a transition that removes the last platform
   * entry or the last route-manager entry from that operator-visible set.
   */
  function assertOperatorAccessPreserved(
    current: readonly OperatorVisibleRoute[],
    after: readonly OperatorVisibleRoute[],
  ): void {
    if (current.length > 0 && after.length === 0) {
      throw new DomainError(
        "The last operator-visible platform navigation route cannot be removed from the manifest.",
        "LAST_PLATFORM_ROUTE",
        409,
        { visibleBefore: current.length, visibleAfter: after.length },
      );
    }
    const hadManager = current.some((route) => hasRouteManagerAccess(route.data));
    const hasManager = after.some((route) => hasRouteManagerAccess(route.data));
    if (hadManager && !hasManager) {
      throw new DomainError(
        "The last operator-visible route-manager entry cannot be removed from the manifest.",
        "LAST_ROUTE_MANAGER_ACCESS",
        409,
        { visibleBefore: current.length, visibleAfter: after.length },
      );
    }
  }

  async function validatePanelReferences(
    reads: PlatformAdminReads,
    orgId: string,
    data: AdminPanelData,
    mode: "draft" | "publish",
  ): Promise<void> {
    if (data.renderMode === "spec") {
      const validation = validateLayoutSpec(data.spec);
      if (!validation.ok) {
        throw new ValidationError("spec", validation.issues.join("; "));
      }
      assertSpecLimits(data.spec);
    } else if (
      !data.panelKey ||
      !isRegisteredAdminPanelCapability(data.panelKey) ||
      (isKnownPanelKey !== undefined && !isKnownPanelKey(data.panelKey))
    ) {
      throw new ValidationError(
        "panelKey",
        `'${data.panelKey ?? ""}' is not a registered admin panel capability`,
      );
    }
    if (data.contentRefs.length === 0) return;
    const documents = await reads.findDocumentsByIds(orgId, data.contentRefs);
    const byId = new Map(documents.map((row) => [row.id, row]));
    for (const ref of data.contentRefs) {
      const target = byId.get(ref);
      if (
        !target ||
        target.orgId !== orgId ||
        target.type !== "content" ||
        target.environment !== "live" ||
        target.status === "archived"
      ) {
        throw new ValidationError(
          "contentRefs",
          `content '${ref}' does not exist as a platform content entry`,
        );
      }
      if (mode === "publish" && target.status !== "published") {
        throw new ValidationError("contentRefs", `content '${ref}' is not published`);
      }
    }
  }

  async function validateRouteDraft(
    reads: PlatformAdminReads,
    orgId: string,
    data: AdminRouteData,
    exceptId?: string,
  ): Promise<void> {
    for (const permission of data.requiredPermissions) {
      if (!isKnownPermissionKey(permission)) {
        throw new ValidationError(
          "requiredPermissions",
          `unknown permission '${permission}'; a route only declares a permission, it never grants one`,
        );
      }
    }
    for (const permission of data.requiredAnyPermissions ?? []) {
      if (!isKnownPermissionKey(permission)) {
        throw new ValidationError(
          "requiredAnyPermissions",
          `unknown permission '${permission}'; a route only declares a permission, it never grants one`,
        );
      }
    }
    assertKnownExtension(data, (key) => knownExtensions.has(key));
    const panel = await reads.findDocumentById(orgId, data.panelRef);
    if (
      !panel ||
      panel.orgId !== orgId ||
      panel.type !== ADMIN_PANEL_DOCUMENT_TYPE ||
      panel.status === "archived"
    ) {
      throw new ValidationError(
        "panelRef",
        `panel '${data.panelRef}' does not exist as an admin panel`,
      );
    }
    assertCapabilityCompatibleWithRouteSurface(storedPanelData(panel), data.surface);
    // Draft-path reservation against every open route draft. Semantic overlap (parameter names,
    // static-vs-parameter) is rejected here; publish re-checks against the live snapshots.
    const openRoutes = await reads.listOpenPlatformAdminRoutes(orgId);
    for (const row of openRoutes) {
      if (row.id === exceptId) continue;
      const other = storedRouteData(row);
      if (!surfacesOverlap(other.surface, data.surface)) continue;
      if (!adminRoutePathsOverlap(other.path, data.path)) continue;
      throw new ConflictError(
        `An admin route already exists for a path overlapping '${data.path}' on the ${other.surface} surface`,
        {
          path: data.path,
          conflictingPath: other.path,
          surface: data.surface,
          conflictingSurface: other.surface,
          conflictingId: row.id,
        },
      );
    }
  }

  async function validateRouteForPublish(
    tx: PlatformAdminWriteTx,
    orgId: string,
    data: AdminRouteData,
    routeId: string,
  ): Promise<void> {
    for (const permission of data.requiredPermissions) {
      if (!isKnownPermissionKey(permission)) {
        throw new ValidationError(
          "requiredPermissions",
          `unknown permission '${permission}'; a route only declares a permission, it never grants one`,
        );
      }
    }
    for (const permission of data.requiredAnyPermissions ?? []) {
      if (!isKnownPermissionKey(permission)) {
        throw new ValidationError(
          "requiredAnyPermissions",
          `unknown permission '${permission}'; a route only declares a permission, it never grants one`,
        );
      }
    }
    assertKnownExtension(data, (key) => knownExtensions.has(key));
    const panel = await tx.findDocumentById(orgId, data.panelRef);
    if (
      !panel ||
      panel.orgId !== orgId ||
      panel.type !== ADMIN_PANEL_DOCUMENT_TYPE ||
      panel.status === "archived"
    ) {
      throw new ValidationError(
        "panelRef",
        `panel '${data.panelRef}' does not exist as an admin panel`,
      );
    }
    if (panel.status !== "published") {
      throw new ValidationError("panelRef", `panel '${data.panelRef}' is not published`);
    }
    const panelSnapshot = await tx.getLatestPlatformAdminSnapshot(
      orgId,
      data.panelRef,
      ADMIN_PANEL_DOCUMENT_TYPE,
    );
    if (!panelSnapshot) {
      throw registryInvalid("published_admin_panel_missing_snapshot", {
        documentId: data.panelRef,
      });
    }
    assertCapabilityCompatibleWithRouteSurface(snapshotPanelData(panelSnapshot), data.surface);
    const liveRoutes = await liveRouteData(tx, orgId);
    for (const [otherId, other] of liveRoutes) {
      if (otherId === routeId) continue;
      if (!surfacesOverlap(other.data.surface, data.surface)) continue;
      if (!adminRoutePathsOverlap(other.data.path, data.path)) continue;
      throw new ConflictError(
        `A published admin route already serves a path overlapping '${data.path}' on the ${other.data.surface} surface`,
        {
          path: data.path,
          conflictingPath: other.data.path,
          surface: data.surface,
          conflictingSurface: other.data.surface,
          conflictingId: otherId,
        },
      );
    }
  }

  async function savePanel(input: {
    orgId: string;
    id: string;
    expectedRevision: number;
    data: AdminPanelData;
    actor: WriteAudit;
  }): Promise<AdminPanelDto> {
    return store.withPlatformAdminTransaction(input.orgId, async (tx) => {
      const existing = await requireRow(tx, input.orgId, input.id, ADMIN_PANEL_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("An archived admin panel cannot be modified; create a new one.", {
          id: input.id,
        });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== input.expectedRevision) {
        throw revisionConflict(input.expectedRevision, currentRevision);
      }
      const previous = storedPanelData(existing);
      await validatePanelReferences(tx, input.orgId, input.data, "draft");
      if (existing.status === "published") {
        await assertPanelCapabilityCompatibleWithLiveRoutes(tx, input.orgId, input.id, input.data);
      }
      const saved = await tx.savePlatformAdminDraft({
        orgId: input.orgId,
        id: input.id,
        type: ADMIN_PANEL_DOCUMENT_TYPE,
        expectedRevision: input.expectedRevision,
        data: input.data,
        audit: writeAudit(
          "platform_admin.panel.save",
          input.actor,
          buildDataPatchPayload(previous, input.data),
        ),
      });
      if (!saved) {
        const latest = await requireRow(tx, input.orgId, input.id, ADMIN_PANEL_DOCUMENT_TYPE);
        throw revisionConflict(input.expectedRevision, revisionOf(latest));
      }
      const snapshot = await tx.getLatestPlatformAdminSnapshot(
        input.orgId,
        input.id,
        ADMIN_PANEL_DOCUMENT_TYPE,
      );
      return panelDto(saved, snapshot?.revision ?? null);
    });
  }

  async function saveRoute(input: {
    orgId: string;
    id: string;
    expectedRevision: number;
    data: AdminRouteData;
    actor: WriteAudit;
  }): Promise<AdminRouteDto> {
    return store.withPlatformAdminTransaction(input.orgId, async (tx) => {
      const existing = await requireRow(tx, input.orgId, input.id, ADMIN_ROUTE_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("An archived admin route cannot be modified; create a new one.", {
          id: input.id,
        });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== input.expectedRevision) {
        throw revisionConflict(input.expectedRevision, currentRevision);
      }
      const previous = storedRouteData(existing);
      if (input.data.system !== previous.system) {
        throw new DomainError(
          "The system flag is assigned when the route is created and cannot be changed.",
          "ADMIN_ROUTE_SYSTEM_IMMUTABLE",
          409,
          { routeId: input.id },
        );
      }
      if (previous.system) {
        for (const field of [
          "path",
          "panelRef",
          "surface",
          "requiredPermissions",
          "requiredAnyPermissions",
          "requiredExtension",
          "nav",
        ] as const) {
          if (stringifyAnnotation(previous[field]) !== stringifyAnnotation(input.data[field])) {
            throw new DomainError(
              `System route field '${field}' is reserved and cannot be changed; only its presentation may be edited.`,
              "SYSTEM_ROUTE_LOCKED",
              409,
              { routeId: input.id, field },
            );
          }
        }
      }
      await validateRouteDraft(tx, input.orgId, input.data, input.id);
      const saved = await tx.savePlatformAdminDraft({
        orgId: input.orgId,
        id: input.id,
        type: ADMIN_ROUTE_DOCUMENT_TYPE,
        expectedRevision: input.expectedRevision,
        data: input.data,
        audit: writeAudit(
          "platform_admin.route.save",
          input.actor,
          buildDataPatchPayload(previous, input.data),
        ),
      });
      if (!saved) {
        const latest = await requireRow(tx, input.orgId, input.id, ADMIN_ROUTE_DOCUMENT_TYPE);
        throw revisionConflict(input.expectedRevision, revisionOf(latest));
      }
      const snapshot = await tx.getLatestPlatformAdminSnapshot(
        input.orgId,
        input.id,
        ADMIN_ROUTE_DOCUMENT_TYPE,
      );
      return routeDto(saved, snapshot?.revision ?? null);
    });
  }

  async function createRouteWithSystem(
    orgId: string,
    rawInput: AdminRouteDraft,
    actor: WriteAudit,
    system: boolean,
    seed?: { key?: string; id?: string },
  ): Promise<AdminRouteDto> {
    const parsed = adminRouteDraftSchema.safeParse(rawInput);
    if (!parsed.success) throw issueFromZod(parsed.error, "route");
    const data = normalizeRoute(parsed.data, system, {
      nav: parsed.data.nav,
      profileMenu: parsed.data.profileMenu,
      requiredExtension: parsed.data.requiredExtension,
    });
    return store.withPlatformAdminTransaction(orgId, async (tx) => {
      await validateRouteDraft(tx, orgId, data);
      const row = await tx.insertPlatformAdminDraft({
        orgId,
        type: ADMIN_ROUTE_DOCUMENT_TYPE,
        data,
        ...(seed?.key ? { key: seed.key } : {}),
        ...(seed?.id ? { id: seed.id } : {}),
        audit: writeAudit("platform_admin.route.create", actor, buildDataPatchPayload({}, data)),
      });
      return routeDto(row, null);
    });
  }

  return {
    codec: resolveCodec,

    async listPanels(orgId, filter, page) {
      const normalized: PlatformAdminListFilter = {
        status: filter.status,
        q: filter.q,
        surface: null,
      };
      const rows = await store.listPlatformAdminRows(orgId, ADMIN_PANEL_DOCUMENT_TYPE, normalized, {
        limit: page.limit,
        position: page.position,
      });
      const snapshots = new Map(
        (await store.listLatestPlatformAdminSnapshots(orgId, ADMIN_PANEL_DOCUMENT_TYPE)).map(
          (snapshot) => [snapshot.documentId, snapshot.revision],
        ),
      );
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: lazyCodec,
          kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
          fingerprint: platformAdminListFingerprint(ADMIN_PANEL_DOCUMENT_TYPE, normalized),
        },
      );
      return {
        items: built.items.map((row) => panelDto(row, snapshots.get(row.id) ?? null)),
        nextCursor: built.nextCursor,
      };
    },

    async getPanel(orgId, id) {
      const row = await lookupRow(store, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
      if (!row) return null;
      const snapshot = await store.getLatestPlatformAdminSnapshot(
        orgId,
        id,
        ADMIN_PANEL_DOCUMENT_TYPE,
      );
      return panelDto(row, snapshot?.revision ?? null);
    },

    async getPanelSeedKey(orgId, id) {
      const row = await lookupRow(store, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
      return row?.key ?? null;
    },

    async createPanel(orgId, rawInput, actor, seed) {
      const parsed = adminPanelDraftSchema.safeParse(rawInput);
      if (!parsed.success) throw issueFromZod(parsed.error, "panel");
      const data = normalizePanel(parsed.data);
      return store.withPlatformAdminTransaction(orgId, async (tx) => {
        await validatePanelReferences(tx, orgId, data, "draft");
        const row = await tx.insertPlatformAdminDraft({
          orgId,
          type: ADMIN_PANEL_DOCUMENT_TYPE,
          data,
          ...(seed?.key ? { key: seed.key } : {}),
          ...(seed?.id ? { id: seed.id } : {}),
          audit: writeAudit("platform_admin.panel.create", actor, buildDataPatchPayload({}, data)),
        });
        return panelDto(row, null);
      });
    },

    async savePanel({ orgId, id, input, actor }) {
      const parsed = adminPanelSaveSchema.safeParse(input);
      if (!parsed.success) throw issueFromZod(parsed.error, "panel");
      const data = normalizePanel(parsed.data);
      return savePanel({
        orgId,
        id,
        expectedRevision: parsed.data.expectedRevision,
        data,
        actor,
      });
    },

    async publishPanel(orgId, id, expectedRevision, actor) {
      return store.withPlatformAdminTransaction(orgId, async (tx) => {
        const existing = await requireRow(tx, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
        if (existing.status === "archived") {
          throw new ConflictError("An archived admin panel cannot be published.", { id });
        }
        const currentRevision = revisionOf(existing);
        if (currentRevision !== expectedRevision) {
          throw revisionConflict(expectedRevision, currentRevision);
        }
        const data = storedPanelData(existing);
        await validatePanelReferences(tx, orgId, data, "publish");
        await assertPanelCapabilityCompatibleWithLiveRoutes(tx, orgId, id, data);
        const published = await tx.publishPlatformAdminDocument({
          orgId,
          id,
          type: ADMIN_PANEL_DOCUMENT_TYPE,
          expectedRevision,
          publishedBy: actor.actorId,
          audit: writeAudit("platform_admin.panel.publish", actor, {
            opType: "lifecycle",
            action: "publish",
          }),
        });
        if (!published) {
          const latest = await requireRow(tx, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
          throw revisionConflict(expectedRevision, revisionOf(latest));
        }
        return panelDto(published, revisionOf(published));
      });
    },

    async archivePanel(orgId, id, expectedRevision, actor) {
      return store.withPlatformAdminTransaction(orgId, async (tx) => {
        const existing = await requireRow(tx, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
        if (existing.status === "archived") {
          throw new ConflictError("The admin panel is already archived.", { id });
        }
        const currentRevision = revisionOf(existing);
        if (currentRevision !== expectedRevision) {
          throw revisionConflict(expectedRevision, currentRevision);
        }
        const liveRoutes = await liveRouteData(tx, orgId);
        const inUse = [...liveRoutes.entries()].find(([, route]) => route.data.panelRef === id);
        if (inUse) {
          throw new DomainError(
            "This admin panel is referenced by a published admin route and cannot be archived.",
            "ADMIN_PANEL_IN_USE",
            409,
            { panelId: id, routeId: inUse[0] },
          );
        }
        const archived = await tx.archivePlatformAdminDocument({
          orgId,
          id,
          type: ADMIN_PANEL_DOCUMENT_TYPE,
          expectedRevision,
          audit: writeAudit("platform_admin.panel.archive", actor, {
            opType: "lifecycle",
            action: "archive",
          }),
        });
        if (!archived) {
          const latest = await requireRow(tx, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
          throw revisionConflict(expectedRevision, revisionOf(latest));
        }
        const snapshot = await tx.getLatestPlatformAdminSnapshot(
          orgId,
          id,
          ADMIN_PANEL_DOCUMENT_TYPE,
        );
        return panelDto(archived, snapshot?.revision ?? null);
      });
    },

    async listPanelVersions(orgId, id, page) {
      await requireRow(store, orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
      return listVersions(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE, page);
    },

    async listRoutes(orgId, filter, page) {
      const normalized: PlatformAdminListFilter = {
        status: filter.status,
        q: filter.q,
        surface: filter.surface,
      };
      const rows = await store.listPlatformAdminRows(orgId, ADMIN_ROUTE_DOCUMENT_TYPE, normalized, {
        limit: page.limit,
        position: page.position,
      });
      const snapshots = new Map(
        (await store.listLatestPlatformAdminSnapshots(orgId, ADMIN_ROUTE_DOCUMENT_TYPE)).map(
          (snapshot) => [snapshot.documentId, snapshot.revision],
        ),
      );
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: lazyCodec,
          kind: PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
          fingerprint: platformAdminListFingerprint(ADMIN_ROUTE_DOCUMENT_TYPE, normalized),
        },
      );
      return {
        items: built.items.map((row) => routeDto(row, snapshots.get(row.id) ?? null)),
        nextCursor: built.nextCursor,
      };
    },

    async getRoute(orgId, id) {
      const row = await lookupRow(store, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      if (!row) return null;
      const snapshot = await store.getLatestPlatformAdminSnapshot(
        orgId,
        id,
        ADMIN_ROUTE_DOCUMENT_TYPE,
      );
      return routeDto(row, snapshot?.revision ?? null);
    },

    async getRouteSeedKey(orgId, id) {
      const row = await lookupRow(store, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      return row?.key ?? null;
    },

    async createRoute(orgId, rawInput, actor, seed) {
      return createRouteWithSystem(orgId, rawInput, actor, false, seed);
    },

    async createSystemRoute(orgId, rawInput, actor, seed) {
      return createRouteWithSystem(orgId, rawInput, actor, true, seed);
    },

    async saveRoute({ orgId, id, input, actor }) {
      const parsed = adminRouteSaveSchema.safeParse(input);
      if (!parsed.success) throw issueFromZod(parsed.error, "route");
      const existing = await lookupRow(store, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      if (!existing) throw new NotFoundError("AdminRoute", id);
      const previousData = storedRouteData(existing);
      const data = normalizeRoute(parsed.data, previousData.system, {
        nav: parsed.data.nav ?? previousData.nav,
        profileMenu: parsed.data.profileMenu ?? previousData.profileMenu,
        requiredExtension: parsed.data.requiredExtension ?? previousData.requiredExtension,
      });
      if (parsed.data.requiredAnyPermissions === undefined && previousData.requiredAnyPermissions) {
        data.requiredAnyPermissions = previousData.requiredAnyPermissions;
      }
      return saveRoute({
        orgId,
        id,
        expectedRevision: parsed.data.expectedRevision,
        data,
        actor,
      });
    },

    async publishRoute(orgId, id, expectedRevision, actor) {
      return store.withPlatformAdminTransaction(orgId, async (tx) => {
        const existing = await requireRow(tx, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
        if (existing.status === "archived") {
          throw new ConflictError("An archived admin route cannot be published.", { id });
        }
        const currentRevision = revisionOf(existing);
        if (currentRevision !== expectedRevision) {
          throw revisionConflict(expectedRevision, currentRevision);
        }
        const data = storedRouteData(existing);
        await validateRouteForPublish(tx, orgId, data, id);
        const liveRoutes = await liveRouteData(tx, orgId);
        const livePanels = await livePanelData(tx, orgId);
        const panelIds = new Set(livePanels.keys());
        const current = operatorVisibleRoutes(liveRoutes, panelIds);
        const after = current.filter((route) => route.id !== id);
        if (isOperatorVisible(data, panelIds)) after.push({ id, data });
        assertOperatorAccessPreserved(current, after);
        const published = await tx.publishPlatformAdminDocument({
          orgId,
          id,
          type: ADMIN_ROUTE_DOCUMENT_TYPE,
          expectedRevision,
          publishedBy: actor.actorId,
          audit: writeAudit("platform_admin.route.publish", actor, {
            opType: "lifecycle",
            action: "publish",
          }),
        });
        if (!published) {
          const latest = await requireRow(tx, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
          throw revisionConflict(expectedRevision, revisionOf(latest));
        }
        return routeDto(published, revisionOf(published));
      });
    },

    async archiveRoute(orgId, id, expectedRevision, actor) {
      return store.withPlatformAdminTransaction(orgId, async (tx) => {
        const existing = await requireRow(tx, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
        if (existing.status === "archived") {
          throw new ConflictError("The admin route is already archived.", { id });
        }
        const currentRevision = revisionOf(existing);
        if (currentRevision !== expectedRevision) {
          throw revisionConflict(expectedRevision, currentRevision);
        }
        const draftData = storedRouteData(existing);
        if (draftData.system) {
          throw new DomainError(
            "Reserved system admin routes cannot be archived; they guarantee admin access.",
            "SYSTEM_ROUTE_LOCKED",
            409,
            { routeId: id },
          );
        }
        if (existing.status === "published") {
          const liveRoutes = await liveRouteData(tx, orgId);
          const livePanels = await livePanelData(tx, orgId);
          const panelIds = new Set(livePanels.keys());
          const current = operatorVisibleRoutes(liveRoutes, panelIds);
          const after = current.filter((route) => route.id !== id);
          assertOperatorAccessPreserved(current, after);
        }
        const archived = await tx.archivePlatformAdminDocument({
          orgId,
          id,
          type: ADMIN_ROUTE_DOCUMENT_TYPE,
          expectedRevision,
          audit: writeAudit("platform_admin.route.archive", actor, {
            opType: "lifecycle",
            action: "archive",
          }),
        });
        if (!archived) {
          const latest = await requireRow(tx, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
          throw revisionConflict(expectedRevision, revisionOf(latest));
        }
        const snapshot = await tx.getLatestPlatformAdminSnapshot(
          orgId,
          id,
          ADMIN_ROUTE_DOCUMENT_TYPE,
        );
        return routeDto(archived, snapshot?.revision ?? null);
      });
    },

    async listRouteVersions(orgId, id, page) {
      await requireRow(store, orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      return listVersions(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE, page);
    },

    async manifest(input) {
      const orgType =
        input.callerOrgId === input.platformOrgId ? ("platform" as const) : ("tenant" as const);
      // Manifest is a strict projection: every published row must have a valid snapshot and every
      // published route must reference a published panel. A broken invariant is a typed 500, never
      // a silently shortened manifest.
      const liveRoutes = await liveRouteData(store, input.platformOrgId);
      const livePanels = await livePanelData(store, input.platformOrgId);
      for (const [routeId, route] of liveRoutes) {
        if (!livePanels.has(route.data.panelRef)) {
          throw registryInvalid("published_admin_route_dangling_panel", {
            documentId: routeId,
            panelRef: route.data.panelRef,
          });
        }
      }
      const granted = new Set(input.permissions);
      let routes: AdminManifestRoute[] = [];
      const panels = new Map<string, AdminManifestPanel>();
      const projectedPanels = new Map<string, AdminManifestPanel | null>();
      /** Internal seed identity per projected route/panel; label-pack lookup only, never serialized. */
      const routeSeedKeys = new Map<string, string | null>();
      const panelSeedKeys = new Map<string, string | null>();
      let enabledExtensions: Promise<Set<string>> | null = null;
      const installedExtensions = () => {
        enabledExtensions ??= deps.extensionInstalls
          ? deps.extensionInstalls
              .enabledNames(input.callerOrgId)
              .then((names) => new Set(names))
              .catch((cause: unknown) => {
                noteSwallowed("platform-admin.manifest#extensions", cause);
                return new Set<string>();
              })
          : Promise.resolve(new Set<string>());
        return enabledExtensions;
      };
      const projectPanel = (panelId: string, panel: LivePanel): AdminManifestPanel | null => {
        if (projectedPanels.has(panelId)) return projectedPanels.get(panelId) ?? null;
        let result: AdminManifestPanel | null = {
          id: panelId,
          revision: panel.revision,
          ...panel.data,
        };
        if (panel.data.renderMode === "spec" && panel.data.spec) {
          const projected = filterSpecForPermissions(panel.data.spec as RenderSpec, granted);
          if (
            !projected.spec ||
            (projected.dropped.length > 0 && !hasVisibleContent(projected.spec))
          ) {
            result = null;
          } else {
            const parsed = adminPanelDataSchema.safeParse({
              ...panel.data,
              spec: projected.spec,
            });
            if (!parsed.success) {
              throw registryInvalid("invalid_projected_admin_panel", { documentId: panelId });
            }
            result = { id: panelId, revision: panel.revision, ...parsed.data };
          }
        }
        projectedPanels.set(panelId, result);
        return result;
      };
      for (const [id, route] of liveRoutes) {
        const data = route.data;
        const visible =
          orgType === "platform" ? isPlatformVisible(data.surface) : data.surface !== "platform";
        if (!visible) continue;
        if (!satisfiesRoutePermissions(data, granted)) continue;
        if (data.requiredExtension && !(await installedExtensions()).has(data.requiredExtension)) {
          continue;
        }
        const panel = livePanels.get(data.panelRef);
        if (!panel) {
          throw registryInvalid("published_admin_route_dangling_panel", {
            documentId: id,
            panelRef: data.panelRef,
          });
        }
        if (
          panel.data.renderMode === "capability" &&
          panel.data.panelKey &&
          !isAdminPanelCapabilityAllowedOnSurface(panel.data.panelKey, data.surface)
        ) {
          throw registryInvalid("admin_capability_surface_mismatch", {
            documentId: id,
            panelRef: data.panelRef,
            panelKey: panel.data.panelKey,
            surface: data.surface,
          });
        }
        const projectedPanel = projectPanel(data.panelRef, panel);
        if (!projectedPanel) continue;
        routes.push({ id, revision: route.revision, ...data });
        routeSeedKeys.set(id, route.seedKey);
        panels.set(data.panelRef, projectedPanel);
        panelSeedKeys.set(data.panelRef, panel.seedKey);
      }
      // Admin-UI language (M3, D8): resolve the caller's effective locale and apply pack overrides to
      // the ALREADY-PROJECTED routes/panels. A pack key for a projected-away element/panel is skipped
      // (never resurrected); the internal seed keys above are not copied into the manifest.
      let languageFields: {
        effectiveAdminLocale?: string;
        /** Contract DTO: preference/fallback/base + resolved `siteLocalesLabels` (finding 8). */
        adminLanguage?: AdminManifestLanguage;
        shell?: Record<string, string>;
      } = {};
      let resolvedLanguage: ResolvedAdminLanguage | null = null;
      if (deps.adminLanguage) {
        const resolved = await deps.adminLanguage.resolveForManifest({
          userId: input.userId ?? null,
        });
        resolvedLanguage = resolved;
        const merged = applyAdminLanguageToManifest({
          routes: routes.map((route) => ({
            seedKey: routeSeedKeys.get(route.id) ?? null,
            route,
          })),
          panels: [...panels.values()].map((panel) => ({
            seedKey: panelSeedKeys.get(panel.id) ?? null,
            panel,
          })),
          resolved,
        });
        routes = merged.routes;
        panels.clear();
        for (const panel of merged.panels) panels.set(panel.id, panel);
        languageFields = {
          effectiveAdminLocale: resolved.effectiveLocale,
          adminLanguage: {
            preference: resolved.preference,
            fallbackLocale: resolved.fallbackLocale,
            baseLocale: resolved.baseLocale,
            siteLocalesLabels: resolved.siteLocalesLabels,
          },
          shell: resolved.shell,
        };
      }
      routes.sort((a, b) => {
        if (a.section !== b.section) return a.section < b.section ? -1 : 1;
        if (a.order !== b.order) return a.order - b.order;
        if (a.path !== b.path) return a.path < b.path ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const panelList = [...panels.values()].sort((a, b) =>
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      );
      // Explicit platform-org navigation (RFC admin navigation, L140): projected AFTER the route
      // projection above using the localized route titles, then label-pack node overrides are
      // applied to the surviving nodes only (a pack cannot resurrect a pruned link/group/menu).
      let navigation: AdminManifestNavigation | undefined;
      if (deps.navigation) {
        const entries = await deps.navigation.listPublishedNavigationMenus(input.platformOrgId);
        let projectedNavigation = projectAdminNavigation({ entries, routes });
        if (resolvedLanguage) {
          projectedNavigation = applyAdminLanguageToNavigation(
            projectedNavigation,
            resolvedLanguage,
          );
        }
        navigation = projectedNavigation;
      }
      return {
        generatedAt: new Date().toISOString(),
        orgType,
        permissions: [...granted].sort(),
        ...languageFields,
        ...(navigation === undefined ? {} : { navigation }),
        routes,
        panels: panelList,
      };
    },
  };

  async function listVersions(
    orgId: string,
    documentId: string,
    type: "admin_panel" | "admin_route",
    page: PlatformAdminVersionListPageParams,
  ): Promise<{
    items: AdminDocumentVersionDto[];
    nextCursor: string | null;
  }> {
    const rows = await store.listPlatformAdminVersions(orgId, documentId, {
      limit: page.limit,
      position: page.position,
    });
    const built = pageFromRows(
      rows,
      page.limit,
      (row) => [row.cursorPublishedAt, row.id] as const,
      {
        codec: lazyCodec,
        kind: PLATFORM_ADMIN_VERSIONS_CURSOR_KIND,
        fingerprint: platformAdminVersionsFingerprint(orgId, documentId),
      },
    );
    return {
      items: built.items.map((row) => versionDto(row, type)),
      nextCursor: built.nextCursor,
    };
  }
}

function versionDto(
  row: DocumentVersionListRow,
  type: "admin_panel" | "admin_route",
): AdminDocumentVersionDto {
  return {
    id: row.id,
    documentId: row.documentId,
    type,
    revision: row.version,
    data: row.data,
    publishedAt: row.publishedAt.toISOString(),
    publishedBy: row.publishedBy,
  };
}
