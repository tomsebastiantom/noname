import { withWriteAudit } from "@noname/auth";
import { LAYOUT_CATALOGUE_VERSION, type LayoutDefault, layoutEntry } from "@noname/layout-defaults";
import {
  buildLayoutDataPatchPayload,
  buildSpecPatchPayload,
  type DocumentOpPayload,
} from "../../../kernel/documents/document-op-payload";
import type {
  DocumentDTO,
  DocumentOpLog,
  DocumentRowStore,
  DocumentVersionHistory,
  LayoutDocumentService,
  LayoutDTO,
  ResolvedLayout,
} from "../../../kernel/documents/ports";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import { flushEvents } from "../../../platform/aggregate-root";
import { LayoutDocument } from "../entity";
import { LayoutEvents } from "../events";
import { applyOverrides, deepClone } from "../merge";
import { isPublished } from "../shared/document-status";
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
type LayoutStores = DocumentRowStore & DocumentVersionHistory & DocumentOpLog;

export function createLayoutService(storage: LayoutStores): LayoutDocumentService {
  return {
    async create(orgId, input) {
      validateTemplateName(input.templateName);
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
      );
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: saved.id,
          operation: "create",
          audit,
          payload: buildSpecPatchPayload(undefined, input.spec),
          clientId: input.clientId,
          clientSeq: input.clientSeq,
        });
      }
      return saved as unknown as LayoutDTO;
    },

    async update(orgId, id, input, options) {
      const existing = await requireLayoutDocument(storage, id, orgId);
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
      );
      if (audit) {
        const payload = buildLayoutDataPatchPayload(
          existing.data as Record<string, unknown>,
          nextData,
          existing.updatedAt.toISOString(),
        );
        await storage.recordDocumentOp({
          orgId,
          documentId: id,
          operation: "update",
          audit,
          payload,
          clientId: options?.clientId,
          clientSeq: options?.clientSeq,
        });
      }
      return updated as unknown as LayoutDTO;
    },

    async addVariant(orgId, templateName, segment, overrides) {
      validateTemplateName(templateName);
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

      const saved = await storage.createDocument({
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
      });
      flushEvents(entity);
      return saved as unknown as LayoutDTO;
    },

    async get(orgId, id) {
      return requireLayoutDocument(storage, id, orgId) as Promise<LayoutDTO>;
    },

    /** What was live, and when (SRV-CX-03). */
    async listVersions(orgId, id) {
      await requireLayoutDocument(storage, id, orgId);
      return storage.listVersions(orgId, id);
    },

    /** The version that was live at `at`, or null before the first publish. */
    async versionAt(orgId, id, at) {
      await requireLayoutDocument(storage, id, orgId);
      return storage.versionAt(orgId, id, at);
    },

    async list(orgId, filters) {
      const rows = await storage.listDocuments(orgId, {
        type: "layout",
        segment: filters?.segment,
        status: filters?.status,
        key: filters?.templateName,
      });
      return rows as unknown as LayoutDTO[];
    },

    async publish(orgId, id, audit) {
      const existing = await requireLayoutDocument(storage, id, orgId);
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
      const published = await storage.publishDocument(orgId, id, {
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
      });
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: id,
          operation: "publish",
          audit,
          payload: { opType: "lifecycle", action: "publish" } satisfies DocumentOpPayload,
        });
      }
      return published as unknown as LayoutDTO;
    },

    async archive(orgId, id, audit) {
      const existing = await requireLayoutDocument(storage, id, orgId);
      if (!isPublished(existing)) {
        throw new ValidationError("status", "Only published layouts can be archived");
      }
      const archived = await storage.archiveDocument(orgId, id);
      const entity = toLayoutEntity(existing as LayoutDTO);
      entity.archive(audit);
      flushEvents(entity);
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: id,
          operation: "archive",
          audit,
          payload: { opType: "lifecycle", action: "archive" } satisfies DocumentOpPayload,
        });
      }
      return archived as unknown as LayoutDTO;
    },

    async resolve(orgId, templateName, segment, options) {
      const effectiveSegment = segment || "default";
      const environment = options?.environment ?? "live";
      const entry = layoutEntry(templateName);
      const row = await storage.findDocument(
        orgId,
        "layout",
        templateName,
        effectiveSegment,
        environment,
      );

      // Product-owned keys: an explicit published override wins; otherwise the shared core serves.
      // There is no org document for a product key in the new model.
      if (entry?.owner === "product") {
        const surface = options?.surface ?? "tenant";
        const override = row?.status === "published" ? toResolved(row) : null;
        if (override) return override;
        if (!entry.surfaces.includes(surface)) return null;
        return resolvedFromCore(entry, effectiveSegment);
      }

      // Tenant-owned and tenant-created keys: the org document is the only source.
      return row ? toResolved(row) : null;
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
