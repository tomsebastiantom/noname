import { withWriteAudit } from "@noname/auth";
import {
  LAYOUT_CATALOGUE_VERSION,
  type LayoutDefault,
  layoutEntry,
  orgMayOwnLayout,
} from "@noname/layout-defaults";
import {
  buildLayoutDataPatchPayload,
  buildSpecPatchPayload,
} from "../../../kernel/documents/document-op-payload";
import {
  documentHistoryAudit,
  documentLifecycleOp,
} from "../../../kernel/documents/document-history";
import type {
  DocumentDTO,
  DocumentOpLog,
  DocumentRowStore,
  DocumentVersionHistory,
  DocumentVersionPageQuery,
  LayoutCursorPosition,
  LayoutDocumentService,
  LayoutDTO,
  LayoutFilters,
  LayoutListFilter,
  LayoutListPageQuery,
  LayoutListStore,
  ResolvedLayout,
} from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../../kernel/http/pagination";
import { flushEvents } from "../../../platform/aggregate-root";
import { LayoutDocument } from "../entity";
import { LayoutEvents } from "../events";
import { applyOverrides, deepClone } from "../merge";
import { LAYOUT_VERSIONS_CURSOR_KIND, layoutVersionsFingerprint } from "../pagination";
import { assertDocumentWritable, isPublished } from "../shared/document-status";
import { requireLayoutDocument, requirePublishedLayout } from "./document-guards";
import {
  readContentRef,
  readRenderAs,
  readShellRef,
  toLayoutEntity,
  validateLayoutMetadata,
  validateSpec,
  validateTemplateName,
} from "./layout-helpers";

/** The stores layouts actually read and write: the polymorphic row, the version history every publish appends to, and the op log (SRV-CX-02 increment 3). */
type LayoutStores = DocumentRowStore & DocumentVersionHistory & DocumentOpLog & LayoutListStore;

/**
 * Refuse an org copy of a build-owned layout (admin panels, login, shells).
 *
 * The writer and the reader consult the same rule — `orgMayOwnLayout` — so a row the reader ignores can never be
 * created, edited or published. Archiving stays available: it is how a legacy leftover row is cleaned up.
 */
function assertOrgMayOwnLayout(templateName: string): void {
  if (!orgMayOwnLayout(templateName)) {
    throw new ValidationError(
      "templateName",
      `"${templateName}" is a built-in layout: it ships with the app and cannot be copied, edited or published by an org`,
    );
  }
}

/** Stable collection kind for admin layout-list cursors. */
export const LAYOUT_LIST_CURSOR_KIND = "documents.layouts.list";

/**
 * Canonical cursor binding: every filter/search in a fixed key order. `limit` and `cursor` are
 * deliberately absent (limit may change between pages; a cursor cannot include itself).
 */
export function layoutListFingerprint(filter: LayoutListFilter): string {
  return pageCursorFingerprint({
    filters: {
      q: filter.q,
      templateName: filter.templateName,
      segment: filter.segment,
      status: filter.status,
    },
    sort: "templateName:asc,id:asc",
  });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The codec authenticates primitives; this collection owns `[templateName, id]`. */
export function assertLayoutCursorPosition(raw: readonly unknown[]): LayoutCursorPosition {
  if (raw.length !== 2) throw new InvalidCursorError("malformed");
  const [templateName, id] = raw;
  if (typeof templateName !== "string" || templateName.length === 0 || templateName.length > 512) {
    throw new InvalidCursorError("malformed");
  }
  if (typeof id !== "string" || !UUID_SHAPE.test(id)) throw new InvalidCursorError("malformed");
  return [templateName, id] as const;
}

function normalizeLayoutFilters(filters: LayoutFilters | undefined): LayoutListFilter {
  const text = (value: string | undefined) => {
    const trimmed = value?.trim();
    return trimmed ? trimmed : null;
  };
  return {
    templateName: text(filters?.templateName),
    segment: text(filters?.segment),
    status: filters?.status ?? null,
    q: text(filters?.q),
  };
}

export function createLayoutService(
  storage: LayoutStores,
  options: { cursorCodec?: CursorCodec } = {},
): LayoutDocumentService {
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  const lazyCodec: CursorCodec = {
    encode: (input) => resolveCodec().encode(input),
    decode: (token, binding) => resolveCodec().decode(token, binding),
  };

  return {
    codec: resolveCodec,

    async create(orgId, input) {
      validateTemplateName(input.templateName);
      assertOrgMayOwnLayout(input.templateName);
      validateSpec(input.spec);

      const audit = input.audit;
      const entity = LayoutDocument.create(
        orgId,
        input.templateName,
        input.segment || "default",
        input.spec,
        1,
        null,
        audit,
      );
      const data: Record<string, unknown> = { spec: entity.spec };
      if (input.renderAs) {
        data.renderAs = input.renderAs;
      }
      if (input.shellRef) {
        data.shellRef = input.shellRef;
      }
      validateLayoutMetadata(data);

      const createdPayload = {
        id: entity.id,
        orgId,
        templateName: entity.templateName,
        segment: entity.segment,
        version: entity.version,
        spec: entity.spec,
      };
      const saved = await storage.createDocument(
        {
          orgId,
          type: "layout",
          key: entity.templateName,
          segment: entity.segment,
          data,
          meta: input.meta,
          baseVersion: null,
          status: "draft",
          collectionId: input.collectionId ?? null,
        },
        // The announcement commits with the insert (SRV-C-03).
        () => ({
          topic: LayoutEvents.CREATED,
          payload: audit ? withWriteAudit(createdPayload, audit) : createdPayload,
        }),
        {
          operation: "create",
          audit: documentHistoryAudit(audit),
          payload: buildSpecPatchPayload(undefined, input.spec),
          ...(input.clientId ? { clientId: input.clientId } : {}),
          ...(input.clientSeq !== undefined ? { clientSeq: input.clientSeq } : {}),
        },
      );
      return saved as unknown as LayoutDTO;
    },

    async update(orgId, id, input, options) {
      const existing = await requireLayoutDocument(storage, id, orgId);
      assertDocumentWritable(existing);
      assertOrgMayOwnLayout(existing.key);
      if (options?.ifMatchUpdatedAt) {
        const expected = options.ifMatchUpdatedAt.replace(/^W\//, "").replace(/^"|"$/g, "");
        const actual = existing.updatedAt.toISOString();
        if (expected !== actual && expected !== String(existing.updatedAt.getTime())) {
          throw new ConflictError("Someone else saved this layout — refresh to see their changes", {
            id,
            updatedAt: actual,
          });
        }
      }
      validateSpec(input.spec);

      const audit = options?.audit;
      const entity = toLayoutEntity(existing as LayoutDTO);
      entity.update(input.spec, undefined, audit);
      const nextData: Record<string, unknown> = { ...existing.data, spec: input.spec };
      if (input.contentRef !== undefined) {
        if (input.contentRef === null) {
          delete nextData.contentRef;
        } else {
          nextData.contentRef = input.contentRef;
        }
      }
      if (input.renderAs !== undefined) {
        nextData.renderAs = input.renderAs;
      }
      if (input.shellRef !== undefined) {
        if (input.shellRef === null) {
          delete nextData.shellRef;
        } else {
          nextData.shellRef = input.shellRef;
        }
      }
      validateLayoutMetadata(nextData);
      const updatedPayload = {
        id,
        orgId,
        templateName: entity.templateName,
        segment: entity.segment,
        version: entity.version,
      };
      const historyOp =
        options?.recordHistory === false
          ? undefined
          : {
              operation: "update",
              audit: documentHistoryAudit(audit),
              payload: buildLayoutDataPatchPayload(
                existing.data as Record<string, unknown>,
                nextData,
                existing.updatedAt.toISOString(),
              ),
              ...(options?.clientId ? { clientId: options.clientId } : {}),
              ...(options?.clientSeq !== undefined ? { clientSeq: options.clientSeq } : {}),
            };
      const updated = await storage.updateDocument(
        orgId,
        id,
        nextData,
        existing.meta,
        input.collectionId,
        // The announcement commits with the update (SRV-C-03).
        {
          topic: LayoutEvents.UPDATED,
          payload: audit ? withWriteAudit(updatedPayload, audit) : updatedPayload,
        },
        historyOp,
      );
      return updated as unknown as LayoutDTO;
    },

    async addVariant(orgId, templateName, segment, overrides) {
      validateTemplateName(templateName);
      assertOrgMayOwnLayout(templateName);
      if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) {
        throw new ValidationError("overrides", "overrides must be an object of dot-path keys");
      }

      const publishedDefault = await requirePublishedLayout(
        storage,
        orgId,
        templateName,
        "default",
      );
      const baseVersion = publishedDefault.version;

      const merged = applyOverrides(
        deepClone(publishedDefault.data.spec as Record<string, unknown>),
        overrides,
      );

      const entity = LayoutDocument.create(
        orgId,
        templateName,
        segment,
        merged.spec,
        1,
        baseVersion,
      );

      const saved = await storage.createDocument(
        {
          orgId,
          type: "layout",
          key: templateName,
          segment,
          data: {
            spec: entity.spec,
            baseDocumentId: publishedDefault.id,
          },
          baseVersion,
          status: "draft",
        },
        undefined,
        {
          operation: "create",
          audit: documentHistoryAudit(undefined),
          payload: buildSpecPatchPayload(undefined, merged.spec),
        },
      );
      flushEvents(entity);
      return saved as unknown as LayoutDTO;
    },

    async get(orgId, id) {
      return requireLayoutDocument(storage, id, orgId) as Promise<LayoutDTO>;
    },

    /** What was live, and when (SRV-CX-03): one standard cursor page. */
    async listVersions(orgId: string, id: string, page: DocumentVersionPageQuery) {
      await requireLayoutDocument(storage, id, orgId);
      const rows = await storage.listVersions(orgId, id, page);
      return pageFromRows(rows, page.limit, (row) => [row.cursorPublishedAt, row.id] as const, {
        codec: lazyCodec,
        kind: LAYOUT_VERSIONS_CURSOR_KIND,
        fingerprint: layoutVersionsFingerprint(orgId, id),
      });
    },

    /** The version that was live at `at`, or null before the first publish. */
    async versionAt(orgId, id, at) {
      await requireLayoutDocument(storage, id, orgId);
      return storage.versionAt(orgId, id, at);
    },

    async list(orgId, filters: LayoutFilters, page: LayoutListPageQuery) {
      const normalized = normalizeLayoutFilters(filters);
      const rows = await storage.listLayoutRows(orgId, normalized, page);
      const built = pageFromRows(rows, page.limit, (row) => [row.key, row.id] as const, {
        codec: resolveCodec(),
        kind: LAYOUT_LIST_CURSOR_KIND,
        fingerprint: layoutListFingerprint(normalized),
      });
      return {
        items: built.items.map((row) => row as unknown as LayoutDTO),
        nextCursor: built.nextCursor,
      };
    },

    async publish(orgId, id, audit) {
      const existing = await requireLayoutDocument(storage, id, orgId);
      assertDocumentWritable(existing);
      assertOrgMayOwnLayout(existing.key);
      // Going live is the last gate before a visitor sees it, so it re-validates what is *stored* rather than trusting
      // that some earlier write did: a row from before this gate existed, or one written by a path that skipped it, would
      // otherwise be published unread (CAT-01).
      validateSpec(((existing.data ?? {}) as { spec?: Record<string, unknown> }).spec ?? {});
      validateLayoutMetadata(existing.data as Record<string, unknown>, { publishing: true });

      const layoutData = (existing.data ?? {}) as {
        templateName?: string;
        segment?: string;
        version?: number;
        spec?: Record<string, unknown>;
      };
      // The announcement commits with the status flip; the payload is the same one the entity used to apply (SRV-C-03).
      const published = await storage.publishDocument(
        orgId,
        id,
        {
          topic: LayoutEvents.PUBLISHED,
          payload: audit
            ? withWriteAudit(
                {
                  id,
                  orgId,
                  templateName: layoutData.templateName,
                  segment: layoutData.segment,
                  version: layoutData.version,
                  spec: layoutData.spec,
                },
                audit,
              )
            : {
                id,
                orgId,
                templateName: layoutData.templateName,
                segment: layoutData.segment,
                version: layoutData.version,
                spec: layoutData.spec,
              },
        },
        documentLifecycleOp("publish", audit),
      );
      return published as unknown as LayoutDTO;
    },

    async archive(orgId, id, audit) {
      const existing = await requireLayoutDocument(storage, id, orgId);
      // A build-owned row is a legacy leftover, never a working layout: archiving it is the cleanup path, so it is
      // allowed whatever its status. A tenant layout keeps the normal rule (only a published one is archived).
      if (!isPublished(existing) && orgMayOwnLayout(existing.key)) {
        throw new ValidationError("status", "Only published layouts can be archived");
      }
      const archived = await storage.archiveDocument(
        orgId,
        id,
        undefined,
        documentLifecycleOp("archive", audit),
      );
      const entity = toLayoutEntity(existing as LayoutDTO);
      entity.archive(audit);
      flushEvents(entity);
      return archived as unknown as LayoutDTO;
    },

    async resolve(orgId, templateName, segment, options) {
      const effectiveSegment = segment || "default";
      const environment = options?.environment ?? "live";
      const entry = layoutEntry(templateName);

      // Build-owned keys: the shared core is the only source. An org row for one of these is a legacy leftover and is
      // ignored here — `orgMayOwnLayout` is the single rule the reader and the writer both consult, so a copy the
      // writer refuses can never shadow the shipped words.
      if (entry && !orgMayOwnLayout(templateName)) {
        const surface = options?.surface ?? "tenant";
        if (!entry.surfaces.includes(surface)) return null;
        return resolvedFromCore(entry, effectiveSegment);
      }

      // Tenant-owned and tenant-created keys: the org document is the only source.
      const row = await storage.findDocument(
        orgId,
        "layout",
        templateName,
        effectiveSegment,
        environment,
      );
      if (!row) return null;
      // Live public reads resolve only a published row. Archived rows and unarchived (draft) rows
      // stop serving until a separate publish; the visual editor and signed page previews opt in
      // to the unpublished working row explicitly.
      if (environment === "live" && !options?.allowUnpublished && !isPublished(row)) return null;
      return toResolved(row);
    },
  };
}

function toResolved(row: DocumentDTO): ResolvedLayout | null {
  const rawSpec = row.data?.spec;
  if (!rawSpec || typeof rawSpec !== "object") return null;
  return {
    templateName: row.key,
    segment: row.segment,
    version: row.version,
    spec: rawSpec as Record<string, unknown>,
    renderAs: readRenderAs(row.data),
    contentRef: readContentRef(row.data),
    shellRef: readShellRef(row.data),
    conflicts: [],
  };
}

function resolvedFromCore(entry: LayoutDefault, segment: string): ResolvedLayout {
  return {
    templateName: entry.key,
    // Product keys do not support variants in v1; a variant lookup falls back to the base core.
    segment,
    version: LAYOUT_CATALOGUE_VERSION,
    spec: entry.spec,
    renderAs: entry.renderAs,
    contentRef: null,
    shellRef: entry.shellRef ?? null,
    conflicts: [],
  };
}
