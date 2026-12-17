import {
  isKnownPermission,
  PERMISSIONS,
  type WriteAudit,
} from "@noname/auth";
import {
  ADMIN_PANEL_DOCUMENT_TYPE,
  ADMIN_ROUTE_DOCUMENT_TYPE,
  adminPanelDataSchema,
  adminPanelDraftSchema,
  adminPanelSaveSchema,
  adminRouteDataSchema,
  adminRouteDraftSchema,
  adminRouteSaveSchema,
  type AdminDocumentVersionDto,
  type AdminManifest,
  type AdminManifestPanel,
  type AdminManifestRoute,
  type AdminPanelData,
  type AdminPanelDto,
  type AdminPanelDraft,
  type AdminRouteData,
  type AdminRouteDto,
  type AdminRouteDraft,
  type AdminRouteSurface,
} from "@noname/contracts";
import { LAYOUT_CATALOGUE, validateLayoutSpec } from "@noname/layout-defaults";
import type { z } from "zod";
import {
  buildDataPatchPayload,
  type DocumentOpPayload,
} from "../../kernel/documents/document-op-payload";
import type {
  DocumentDTO,
  DocumentVersionListRow,
} from "../../kernel/documents/ports";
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
import type {
  PlatformAdminListCursorPosition,
  PlatformAdminListFilter,
  PlatformAdminListPageParams,
  PlatformAdminService,
  PlatformAdminServiceDeps,
  PlatformAdminVersionCursorPosition,
  PlatformAdminVersionListPageParams,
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

function panelDataOf(row: DocumentDTO): AdminPanelData {
  const parsed = adminPanelDataSchema.safeParse(row.data);
  if (!parsed.success) {
    throw new ValidationError(
      "admin_panel",
      `stored panel ${row.id} is invalid: ${parsed.error.issues[0]?.message ?? "unknown shape"}`,
    );
  }
  return parsed.data;
}

function routeDataOf(row: DocumentDTO): AdminRouteData {
  const parsed = adminRouteDataSchema.safeParse(row.data);
  if (!parsed.success) {
    throw new ValidationError(
      "admin_route",
      `stored route ${row.id} is invalid: ${parsed.error.issues[0]?.message ?? "unknown shape"}`,
    );
  }
  return parsed.data;
}

function panelDto(row: DocumentDTO): AdminPanelDto {
  return {
    id: row.id,
    orgId: row.orgId,
    type: ADMIN_PANEL_DOCUMENT_TYPE,
    status: row.status,
    revision: revisionOf(row),
    data: panelDataOf(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function routeDto(row: DocumentDTO): AdminRouteDto {
  return {
    id: row.id,
    orgId: row.orgId,
    type: ADMIN_ROUTE_DOCUMENT_TYPE,
    status: row.status,
    revision: revisionOf(row),
    data: routeDataOf(row),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function normalizePanel(input: AdminPanelDraft): AdminPanelData {
  const candidate = {
    title: input.title.trim(),
    description: input.description?.trim() ? input.description.trim() : null,
    renderMode: input.renderMode,
    ...(input.renderMode === "spec"
      ? { spec: input.spec }
      : { panelKey: input.panelKey }),
    contentRefs: [...new Set(input.contentRefs ?? [])],
  };
  const parsed = adminPanelDataSchema.safeParse(candidate);
  if (!parsed.success) throw issueFromZod(parsed.error, "panel");
  return parsed.data;
}

function normalizeRoute(input: AdminRouteDraft, systemFallback?: boolean): AdminRouteData {
  const candidate = {
    path: input.path.trim(),
    panelRef: input.panelRef,
    title: input.title.trim(),
    section: input.section.trim(),
    order: input.order,
    icon: input.icon ?? null,
    surface: input.surface,
    requiredPermissions: [...new Set(input.requiredPermissions)],
    system: input.system ?? systemFallback ?? false,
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

function stringifyAnnotation(value: unknown): string {
  try {
    return JSON.stringify(value);
  } catch {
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
 * The platform-controlled admin definition domain.
 *
 * A definition is one reserved `documents` row (`admin_panel`/`admin_route`). `revision` is the
 * optimistic concurrency token: every save, publish and archive bumps it. A draft save on a published
 * definition returns it to draft, so the manifest only ever serves what was explicitly published.
 * Publication snapshots live in the shared `document_versions` table and write audit in `document_ops`.
 */
export function createPlatformAdminService(deps: PlatformAdminServiceDeps): PlatformAdminService {
  const { store } = deps;
  let processCodec: CursorCodec | null = deps.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  const knownPanelKeys = new Set(
    LAYOUT_CATALOGUE.filter((entry) => entry.renderAs === "panel").map((entry) => entry.key),
  );
  const isKnownPanelKey = deps.isKnownPanelKey ?? ((key: string) => knownPanelKeys.has(key));
  const isKnownPermissionKey = deps.isKnownPermission ?? isKnownPermission;

  async function requireRow(
    orgId: string,
    id: string,
    type: "admin_panel" | "admin_route",
  ): Promise<DocumentDTO> {
    const row = await store.findDocumentById(orgId, id);
    if (!row || row.orgId !== orgId || row.type !== type) {
      throw new NotFoundError(type === ADMIN_PANEL_DOCUMENT_TYPE ? "AdminPanel" : "AdminRoute", id);
    }
    return row;
  }

  async function audit(
    orgId: string,
    documentId: string,
    operation: string,
    actor: WriteAudit,
    payload: DocumentOpPayload,
  ): Promise<void> {
    await store.recordDocumentOp({
      orgId,
      documentId,
      operation,
      audit: actor,
      payload,
    });
  }

  async function validatePanelReferences(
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
    } else if (!data.panelKey || !isKnownPanelKey(data.panelKey)) {
      throw new ValidationError(
        "panelKey",
        `'${data.panelKey ?? ""}' is not a registered admin panel capability`,
      );
    }
    if (data.contentRefs.length === 0) return;
    const documents = await store.findDocumentsByIds(orgId, data.contentRefs);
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

  async function validateRouteData(
    orgId: string,
    data: AdminRouteData,
    mode: "draft" | "publish",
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
    const panel = await store.findDocumentById(orgId, data.panelRef);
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
    if (mode === "publish" && panel.status !== "published") {
      throw new ValidationError("panelRef", `panel '${data.panelRef}' is not published`);
    }
    await assertPathAvailable(orgId, data.path, data.surface, exceptId);
  }

  async function assertPathAvailable(
    orgId: string,
    path: string,
    surface: AdminRouteSurface,
    exceptId?: string,
  ): Promise<void> {
    const rows = await store.listPlatformAdminRoutesByPath(orgId, path);
    for (const row of rows) {
      if (row.id === exceptId || row.type !== ADMIN_ROUTE_DOCUMENT_TYPE) continue;
      if (row.status === "archived" || row.orgId !== orgId) continue;
      const other = routeDataOf(row);
      if (!surfacesOverlap(other.surface, surface)) continue;
      throw new ConflictError(
        `An admin route already exists for '${path}' on the ${other.surface} surface`,
        { path, surface, conflictingId: row.id },
      );
    }
  }

  /**
   * Removing a published platform-visible route from the manifest is an anti-lockout action:
   * it may not remove the last platform navigation entry, nor the last route-manager entry.
   */
  async function assertMayHidePublishedRoute(orgId: string, row: DocumentDTO, data: AdminRouteData) {
    if (row.status !== "published" || !isPlatformVisible(data.surface)) return;
    const liveRows = (await store.listPublishedPlatformAdminRows(orgId, ADMIN_ROUTE_DOCUMENT_TYPE)).filter(
      (candidate) => candidate.id !== row.id,
    );
    const liveRoutes: AdminRouteData[] = [];
    for (const candidate of liveRows) {
      try {
        liveRoutes.push(routeDataOf(candidate));
      } catch (cause) {
        noteSwallowed("platform-admin.lock-scan", cause);
      }
    }
    const platformVisible = liveRoutes.filter((route) => isPlatformVisible(route.surface));
    if (platformVisible.length === 0) {
      throw new DomainError(
        "The last published platform navigation route cannot be archived or unpublished.",
        "LAST_PLATFORM_ROUTE",
        409,
        { routeId: row.id },
      );
    }
    if (
      data.requiredPermissions.includes(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE) &&
      !platformVisible.some((route) =>
        route.requiredPermissions.includes(PERMISSIONS.PLATFORM_ADMIN_ROUTES_MANAGE),
      )
    ) {
      throw new DomainError(
        "The last published route-manager entry cannot be archived or unpublished.",
        "LAST_ROUTE_MANAGER_ACCESS",
        409,
        { routeId: row.id },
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
    const existing = await requireRow(input.orgId, input.id, ADMIN_PANEL_DOCUMENT_TYPE);
    if (existing.status === "archived") {
      throw new ConflictError("An archived admin panel cannot be modified; create a new one.", {
        id: input.id,
      });
    }
    const currentRevision = revisionOf(existing);
    if (currentRevision !== input.expectedRevision) {
      throw revisionConflict(input.expectedRevision, currentRevision);
    }
    const previous = panelDataOf(existing);
    // A panel referenced by a published route must not silently disappear from the manifest: a
    // draft save would flip it to draft. Keep it published (the new revision is snapshotted and
    // live immediately) so an operator cannot hide live navigation — including reserved system
    // routes — just by editing the panel it points at.
    const keepPublished =
      existing.status === "published" &&
      (await store.listPublishedPlatformAdminRows(input.orgId, ADMIN_ROUTE_DOCUMENT_TYPE)).some(
        (route) => {
          try {
            return routeDataOf(route).panelRef === input.id;
          } catch (cause) {
            noteSwallowed("platform-admin.panel-save-in-use-scan", cause);
            return false;
          }
        },
      );
    await validatePanelReferences(
      input.orgId,
      input.data,
      keepPublished ? "publish" : "draft",
    );
    const saved = await store.savePlatformAdminDraft({
      orgId: input.orgId,
      id: input.id,
      type: ADMIN_PANEL_DOCUMENT_TYPE,
      expectedRevision: input.expectedRevision,
      data: input.data,
      keepPublished,
      ...(keepPublished ? { publishedBy: input.actor.actorId } : {}),
    });
    if (!saved) {
      const latest = await requireRow(input.orgId, input.id, ADMIN_PANEL_DOCUMENT_TYPE);
      throw revisionConflict(input.expectedRevision, revisionOf(latest));
    }
    await audit(
      input.orgId,
      input.id,
      "platform_admin.panel.save",
      input.actor,
      buildDataPatchPayload(previous, input.data),
    );
    return panelDto(saved);
  }

  async function saveRoute(input: {
    orgId: string;
    id: string;
    expectedRevision: number;
    data: AdminRouteData;
    actor: WriteAudit;
  }): Promise<AdminRouteDto> {
    const existing = await requireRow(input.orgId, input.id, ADMIN_ROUTE_DOCUMENT_TYPE);
    if (existing.status === "archived") {
      throw new ConflictError("An archived admin route cannot be modified; create a new one.", {
        id: input.id,
      });
    }
    const currentRevision = revisionOf(existing);
    if (currentRevision !== input.expectedRevision) {
      throw revisionConflict(input.expectedRevision, currentRevision);
    }
    const previous = routeDataOf(existing);
    const existingSystem = previous.system;
    if (input.data.system !== existingSystem) {
      throw new DomainError(
        "The system flag is assigned when the route is created and cannot be changed.",
        "ADMIN_ROUTE_SYSTEM_IMMUTABLE",
        409,
        { routeId: input.id },
      );
    }
    if (existingSystem) {
      for (const field of [
        "path",
        "panelRef",
        "surface",
        "requiredPermissions",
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
    const keepPublished = existingSystem && existing.status === "published";
    await validateRouteData(
      input.orgId,
      input.data,
      keepPublished ? "publish" : "draft",
      input.id,
    );
    if (!keepPublished) {
      await assertMayHidePublishedRoute(input.orgId, existing, previous);
    }
    const saved = await store.savePlatformAdminDraft({
      orgId: input.orgId,
      id: input.id,
      type: ADMIN_ROUTE_DOCUMENT_TYPE,
      expectedRevision: input.expectedRevision,
      data: input.data,
      keepPublished,
      ...(keepPublished ? { publishedBy: input.actor.actorId } : {}),
    });
    if (!saved) {
      const latest = await requireRow(input.orgId, input.id, ADMIN_ROUTE_DOCUMENT_TYPE);
      throw revisionConflict(input.expectedRevision, revisionOf(latest));
    }
    await audit(
      input.orgId,
      input.id,
      "platform_admin.route.save",
      input.actor,
      buildDataPatchPayload(previous, input.data),
    );
    return routeDto(saved);
  }

  return {
    codec: resolveCodec,

    async listPanels(orgId, filter, page) {
      const normalized: PlatformAdminListFilter = {
        status: filter.status,
        q: filter.q,
        surface: null,
      };
      const rows = await store.listPlatformAdminRows(
        orgId,
        ADMIN_PANEL_DOCUMENT_TYPE,
        normalized,
        { limit: page.limit, position: page.position },
      );
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: resolveCodec(),
          kind: PLATFORM_ADMIN_PANEL_LIST_CURSOR_KIND,
          fingerprint: platformAdminListFingerprint(ADMIN_PANEL_DOCUMENT_TYPE, normalized),
        },
      );
      return { items: built.items.map(panelDto), nextCursor: built.nextCursor };
    },

    async getPanel(orgId, id) {
      const row = await store.findDocumentById(orgId, id);
      if (!row || row.orgId !== orgId || row.type !== ADMIN_PANEL_DOCUMENT_TYPE) return null;
      return panelDto(row);
    },

    async createPanel(orgId, rawInput, actor) {
      const parsed = adminPanelDraftSchema.safeParse(rawInput);
      if (!parsed.success) throw issueFromZod(parsed.error, "panel");
      const data = normalizePanel(parsed.data);
      await validatePanelReferences(orgId, data, "draft");
      const row = await store.createPlatformAdminDraft({
        orgId,
        type: ADMIN_PANEL_DOCUMENT_TYPE,
        data,
      });
      await audit(
        orgId,
        row.id,
        "platform_admin.panel.create",
        actor,
        buildDataPatchPayload({}, data),
      );
      return panelDto(row);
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
      const existing = await requireRow(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("An archived admin panel cannot be published.", { id });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== expectedRevision) {
        throw revisionConflict(expectedRevision, currentRevision);
      }
      const data = panelDataOf(existing);
      await validatePanelReferences(orgId, data, "publish");
      const published = await store.publishPlatformAdminDocument({
        orgId,
        id,
        type: ADMIN_PANEL_DOCUMENT_TYPE,
        expectedRevision,
        publishedBy: actor.actorId,
      });
      if (!published) {
        const latest = await requireRow(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
        throw revisionConflict(expectedRevision, revisionOf(latest));
      }
      await audit(orgId, id, "platform_admin.panel.publish", actor, {
        opType: "lifecycle",
        action: "publish",
      });
      return panelDto(published);
    },

    async archivePanel(orgId, id, expectedRevision, actor) {
      const existing = await requireRow(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("The admin panel is already archived.", { id });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== expectedRevision) {
        throw revisionConflict(expectedRevision, currentRevision);
      }
      const publishedRoutes = await store.listPublishedPlatformAdminRows(
        orgId,
        ADMIN_ROUTE_DOCUMENT_TYPE,
      );
      const inUse = publishedRoutes.find((route) => {
        try {
          return routeDataOf(route).panelRef === id;
        } catch (cause) {
          noteSwallowed("platform-admin.panel-in-use-scan", cause);
          return false;
        }
      });
      if (inUse) {
        throw new DomainError(
          "This admin panel is referenced by a published admin route and cannot be archived.",
          "ADMIN_PANEL_IN_USE",
          409,
          { panelId: id, routeId: inUse.id },
        );
      }
      const archived = await store.archivePlatformAdminDocument({
        orgId,
        id,
        type: ADMIN_PANEL_DOCUMENT_TYPE,
        expectedRevision,
      });
      if (!archived) {
        const latest = await requireRow(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
        throw revisionConflict(expectedRevision, revisionOf(latest));
      }
      await audit(orgId, id, "platform_admin.panel.archive", actor, {
        opType: "lifecycle",
        action: "archive",
      });
      return panelDto(archived);
    },

    async listPanelVersions(orgId, id, page) {
      await requireRow(orgId, id, ADMIN_PANEL_DOCUMENT_TYPE);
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
      const built = pageFromRows(
        rows,
        page.limit,
        (row) => [row.cursorUpdatedAt, row.id] as const,
        {
          codec: resolveCodec(),
          kind: PLATFORM_ADMIN_ROUTE_LIST_CURSOR_KIND,
          fingerprint: platformAdminListFingerprint(ADMIN_ROUTE_DOCUMENT_TYPE, normalized),
        },
      );
      return { items: built.items.map(routeDto), nextCursor: built.nextCursor };
    },

    async getRoute(orgId, id) {
      const row = await store.findDocumentById(orgId, id);
      if (!row || row.orgId !== orgId || row.type !== ADMIN_ROUTE_DOCUMENT_TYPE) return null;
      return routeDto(row);
    },

    async createRoute(orgId, rawInput, actor) {
      const parsed = adminRouteDraftSchema.safeParse(rawInput);
      if (!parsed.success) throw issueFromZod(parsed.error, "route");
      const data = normalizeRoute(parsed.data);
      await validateRouteData(orgId, data, "draft");
      const row = await store.createPlatformAdminDraft({
        orgId,
        type: ADMIN_ROUTE_DOCUMENT_TYPE,
        data,
      });
      await audit(
        orgId,
        row.id,
        "platform_admin.route.create",
        actor,
        buildDataPatchPayload({}, data),
      );
      return routeDto(row);
    },

    async saveRoute({ orgId, id, input, actor }) {
      const parsed = adminRouteSaveSchema.safeParse(input);
      if (!parsed.success) throw issueFromZod(parsed.error, "route");
      const existing = await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      const systemFallback = "system" in existing.data ? Boolean(existing.data.system) : false;
      const data = normalizeRoute(parsed.data, systemFallback);
      return saveRoute({
        orgId,
        id,
        expectedRevision: parsed.data.expectedRevision,
        data,
        actor,
      });
    },

    async publishRoute(orgId, id, expectedRevision, actor) {
      const existing = await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("An archived admin route cannot be published.", { id });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== expectedRevision) {
        throw revisionConflict(expectedRevision, currentRevision);
      }
      const data = routeDataOf(existing);
      await validateRouteData(orgId, data, "publish", id);
      const published = await store.publishPlatformAdminDocument({
        orgId,
        id,
        type: ADMIN_ROUTE_DOCUMENT_TYPE,
        expectedRevision,
        publishedBy: actor.actorId,
      });
      if (!published) {
        const latest = await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
        throw revisionConflict(expectedRevision, revisionOf(latest));
      }
      await audit(orgId, id, "platform_admin.route.publish", actor, {
        opType: "lifecycle",
        action: "publish",
      });
      return routeDto(published);
    },

    async archiveRoute(orgId, id, expectedRevision, actor) {
      const existing = await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      if (existing.status === "archived") {
        throw new ConflictError("The admin route is already archived.", { id });
      }
      const currentRevision = revisionOf(existing);
      if (currentRevision !== expectedRevision) {
        throw revisionConflict(expectedRevision, currentRevision);
      }
      const data = routeDataOf(existing);
      if (data.system) {
        throw new DomainError(
          "Reserved system admin routes cannot be archived; they guarantee admin access.",
          "SYSTEM_ROUTE_LOCKED",
          409,
          { routeId: id },
        );
      }
      await assertMayHidePublishedRoute(orgId, existing, data);
      const archived = await store.archivePlatformAdminDocument({
        orgId,
        id,
        type: ADMIN_ROUTE_DOCUMENT_TYPE,
        expectedRevision,
      });
      if (!archived) {
        const latest = await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
        throw revisionConflict(expectedRevision, revisionOf(latest));
      }
      await audit(orgId, id, "platform_admin.route.archive", actor, {
        opType: "lifecycle",
        action: "archive",
      });
      return routeDto(archived);
    },

    async listRouteVersions(orgId, id, page) {
      await requireRow(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE);
      return listVersions(orgId, id, ADMIN_ROUTE_DOCUMENT_TYPE, page);
    },

    async manifest(input) {
      const orgType =
        input.callerOrgId === input.platformOrgId
          ? ("platform" as const)
          : ("tenant" as const);
      const [routeRows, panelRows] = await Promise.all([
        store.listPublishedPlatformAdminRows(input.platformOrgId, ADMIN_ROUTE_DOCUMENT_TYPE),
        store.listPublishedPlatformAdminRows(input.platformOrgId, ADMIN_PANEL_DOCUMENT_TYPE),
      ]);
      const granted = new Set(input.permissions);
      const panelsById = new Map(panelRows.map((row) => [row.id, row]));
      const routes: AdminManifestRoute[] = [];
      const panels = new Map<string, AdminManifestPanel>();
      for (const row of routeRows) {
        if (row.status !== "published" || row.environment !== "live") continue;
        let data: AdminRouteData;
        try {
          data = routeDataOf(row);
        } catch (cause) {
          noteSwallowed("platform-admin.manifest.invalid-route", cause);
          continue;
        }
        const visible =
          orgType === "platform" ? isPlatformVisible(data.surface) : data.surface !== "platform";
        if (!visible) continue;
        if (!data.requiredPermissions.every((permission) => granted.has(permission))) continue;
        const panelRow = panelsById.get(data.panelRef);
        if (!panelRow || panelRow.status !== "published" || panelRow.environment !== "live") {
          continue;
        }
        let panelData: AdminPanelData;
        try {
          panelData = panelDataOf(panelRow);
        } catch (cause) {
          noteSwallowed("platform-admin.manifest.invalid-panel", cause);
          continue;
        }
        routes.push({ id: row.id, revision: revisionOf(row), ...data });
        panels.set(panelRow.id, {
          id: panelRow.id,
          revision: revisionOf(panelRow),
          ...panelData,
        });
      }
      routes.sort((a, b) => {
        if (a.section !== b.section) return a.section < b.section ? -1 : 1;
        if (a.order !== b.order) return a.order - b.order;
        if (a.path !== b.path) return a.path < b.path ? -1 : 1;
        return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
      });
      const panelList = [...panels.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      return {
        generatedAt: new Date().toISOString(),
        orgType,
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
        codec: resolveCodec(),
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
