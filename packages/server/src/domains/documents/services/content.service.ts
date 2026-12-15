import { withWriteAudit } from "@noname/auth";
import {
  buildDataPatchPayload,
  type DocumentOpPayload,
} from "../../../kernel/documents/document-op-payload";
import type {
  AssetDTO,
  ContentContentOpts,
  ContentDocumentService,
  ContentDocumentStore,
  ContentSnapshotStore,
  ContentTypeRegistry,
  DocumentDTO,
  DocumentOpLog,
  DocumentRowStore,
  RefsReader,
  TenantSettingsStore,
} from "../../../kernel/documents/ports";

type ContentStores = ContentTypeRegistry &
  DocumentRowStore &
  ContentDocumentStore &
  ContentSnapshotStore &
  DocumentOpLog &
  RefsReader &
  Pick<TenantSettingsStore, "getTenantSettings">;

import { ValidationError } from "../../../kernel/errors/domain-error";
import { flushEvents } from "../../../platform/aggregate-root";
import { ContentDocument } from "../entity";
import { ContentEvents } from "../events";
import { contentSearchMeta } from "../shared/content-search-meta";
import { extractCollectionFromBody } from "../shared/document-collection";
import { pickLocalizedValue, resolveTenantLocales } from "../shared/locale";
import { resolveRichTextFieldValue } from "../shared/richtext-field-resolve";
import { type SettingsReader, storageSettingsReader } from "../shared/settings-reader";
import { type DocumentTypeRule, documentTypeRuleFor } from "../validation/document-type-rules";
import { contentValidator } from "../validation/validator";
import { filterReadFields, prepareContentWrite } from "./content-write";
import { requireContentEntry } from "./document-guards";

export interface ContentServiceOptions {
  onContentPublished?: (orgId: string, type: string, id: string) => Promise<void>;
  getAsset?: (orgId: string, documentId: string) => Promise<AssetDTO | null>;
  /** Cached tenant-settings reader (one lookup per request); defaults to a direct storage read. */
  getSettings?: SettingsReader;
  /**
   * Last chance to reshape data before it is persisted (SRV-ID-04).
   *
   * The auth-provider content type uses it to move credentials into the secret store and leave a `secretRef`; a hook rather than a special case here, because the content service
   * must not know which content types hold secrets.
   */
  beforePersist?: (
    orgId: string,
    type: string,
    data: Record<string, unknown>,
    actorId: string,
  ) => Promise<Record<string, unknown>>;
}

export function createContentService(
  storage: ContentStores,
  validator: typeof contentValidator = contentValidator,
  options: ContentServiceOptions = {},
): ContentDocumentService {
  const readSettings = options.getSettings ?? storageSettingsReader(storage);

  /** Runs the configured write hook when there is one; identity otherwise. */
  async function persistReady(
    orgId: string,
    type: string,
    data: Record<string, unknown>,
    actorId: string | undefined,
  ): Promise<Record<string, unknown>> {
    if (!options.beforePersist) return data;
    return options.beforePersist(orgId, type, data, actorId ?? "system");
  }

  /**
   * A platform type's write (F4 D7): validate with the type's **registered** rule set, then upsert its singleton row.
   *
   * This is why a `redirect` map needs no second service and no applier change: the human route and the agent
   * applier both call `create`/`updateById` here, so both are validated by `prepareContentWrite` and both record the
   * op with the caller's own audit. A redirect-specific writer would be the second source of truth the decision
   * rejected.
   */
  async function writePlatformDocument(
    orgId: string,
    type: string,
    rule: DocumentTypeRule,
    payload: Record<string, unknown>,
    existing: DocumentDTO | null,
    opts: ContentContentOpts | undefined,
  ): Promise<DocumentDTO> {
    const { data } = await prepareContentWrite(storage, validator, orgId, type, payload, {
      locale: opts?.locale,
      role: opts?.role,
      existingData: existing?.data,
      isCreate: existing === null,
      readSettings,
    });

    const audit = opts?.audit;
    const persistedData = await persistReady(orgId, type, data, audit?.actorId);

    if (existing) {
      const updatedPayload = { id: existing.id, orgId, type, data: persistedData };
      const updated = await storage.updateDocument(
        orgId,
        existing.id,
        persistedData,
        existing.meta,
        undefined,
        {
          topic: rule.events.updated,
          payload: audit ? withWriteAudit(updatedPayload, audit) : updatedPayload,
        },
      );
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: updated.id,
          operation: "update",
          audit,
          payload: buildDataPatchPayload(
            existing.data as Record<string, unknown>,
            persistedData,
            existing.updatedAt.toISOString(),
          ),
          clientId: opts?.clientId,
          clientSeq: opts?.clientSeq,
        });
      }
      return updated;
    }

    const createdPayload = { orgId, type, key: rule.key, data: persistedData };
    const saved = await storage.createDocument(
      {
        orgId,
        type,
        key: rule.key,
        segment: "default",
        data: persistedData,
        status: "draft",
      },
      () => ({
        topic: rule.events.created,
        payload: audit ? withWriteAudit(createdPayload, audit) : createdPayload,
      }),
    );
    if (audit) {
      await storage.recordDocumentOp({
        orgId,
        documentId: saved.id,
        operation: "create",
        audit,
        payload: buildDataPatchPayload(undefined, persistedData),
        clientId: opts?.clientId,
        clientSeq: opts?.clientSeq,
      });
    }
    return saved;
  }

  return {
    async create(orgId, type, data, opts) {
      const typeRule = documentTypeRuleFor(type);
      if (typeRule) {
        // `create` is an upsert for a singleton type: applying the same map twice must not leave two rows, and the
        // agent's draft payload says `operation: "create"` even when a map already exists.
        const existing = await storage.findDocument(orgId, type, typeRule.key);
        return writePlatformDocument(orgId, type, typeRule, data, existing, opts);
      }

      const { collectionId, data: contentData } = extractCollectionFromBody(data);
      const { data: builtData } = await prepareContentWrite(
        storage,
        validator,
        orgId,
        type,
        contentData,
        {
          locale: opts?.locale,
          role: opts?.role,
          isCreate: true,
          readSettings,
        },
      );

      const schemaRow = await storage.findContentTypeByName(orgId, type);
      const audit = opts?.audit;
      const persistedData = await persistReady(orgId, type, builtData, audit?.actorId);
      const meta = schemaRow !== null ? contentSearchMeta(schemaRow.schema, persistedData) : {};
      const entity = ContentDocument.create(orgId, type, persistedData, audit);
      const createdPayload = { id: entity.id, orgId, type, data: entity.data };
      const saved = await storage.createDocument(
        {
          orgId,
          type,
          key: entity.id,
          data: entity.data,
          status: "draft",
          collectionId,
          meta,
        },
        // The announcement commits with the insert; the payload is the one the entity applied, audit included (SRV-C-03).
        () => ({
          topic: ContentEvents.CREATED,
          payload: audit ? withWriteAudit(createdPayload, audit) : createdPayload,
        }),
      );
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: saved.id,
          operation: "create",
          audit,
          payload: buildDataPatchPayload(undefined, persistedData),
        });
      }
      return saved;
    },

    findByType: async (orgId, type, page) => {
      const rows = await storage.listDocuments(orgId, {
        type,
        ...(page?.limit !== undefined ? { limit: page.limit } : {}),
        ...(page?.offset !== undefined ? { offset: page.offset } : {}),
      });
      return rows;
    },

    countPublishedByType: (orgId, type) =>
      storage.countDocuments(orgId, { type, status: "published" }),

    search: async (orgId, type, query) => {
      const trimmed = query.trim();
      if (!trimmed) return [];
      return storage.findDocumentsBySearchText(orgId, type, trimmed);
    },

    findById: async (orgId, id, opts) => {
      const found = await storage.findDocumentById(orgId, id);
      // Tenant boundary. A document id belonging to another org must be
      // indistinguishable from a missing one, and this is enforced here rather
      // than trusting every caller to re-check it.
      if (!found || found.orgId !== orgId) return null;
      const schema = await storage.findContentTypeByName(orgId, found.type);
      if (!schema) return found;
      return filterReadFields(found, schema.schema.fields, opts?.role);
    },

    async updateById(orgId, type, id, data, opts) {
      const typeRule = documentTypeRuleFor(type);
      if (typeRule) {
        const current = await requireContentEntry(storage, orgId, type, id);
        return writePlatformDocument(orgId, type, typeRule, data, current, opts);
      }

      const existing = await requireContentEntry(storage, orgId, type, id);
      const { collectionId, data: contentData } = extractCollectionFromBody(data);

      const { data: builtData } = await prepareContentWrite(
        storage,
        validator,
        orgId,
        type,
        contentData,
        {
          locale: opts?.locale,
          role: opts?.role,
          existingData: existing.data,
          isCreate: false,
        },
      );

      const schemaRow = await storage.findContentTypeByName(orgId, type);
      const audit = opts?.audit;
      const persistedData = await persistReady(orgId, type, builtData, audit?.actorId);
      const meta =
        schemaRow !== null
          ? contentSearchMeta(schemaRow.schema, persistedData, existing.meta)
          : existing.meta;

      const updatedPayload = { id: existing.id, orgId, type, data: persistedData };
      const updated = await storage.updateDocument(
        orgId,
        existing.id,
        builtData,
        meta,
        collectionId !== undefined ? collectionId : undefined,
        // The announcement commits with the update (SRV-C-03); the payload is the one the entity applied, audit included.
        {
          topic: ContentEvents.UPDATED,
          payload: audit ? withWriteAudit(updatedPayload, audit) : updatedPayload,
        },
      );
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: updated.id,
          operation: "update",
          audit,
          payload: buildDataPatchPayload(
            existing.data as Record<string, unknown>,
            persistedData,
            existing.updatedAt.toISOString(),
          ),
          clientId: opts?.clientId,
          clientSeq: opts?.clientSeq,
        });
      }
      return updated;
    },

    async deleteById(orgId, type, id, audit) {
      const existing = await requireContentEntry(storage, orgId, type, id);
      const entity = new ContentDocument(existing.id, orgId, type, existing.data, existing.status);
      entity.deleteEntry(audit);
      await storage.deleteDocument(orgId, existing.id);
      flushEvents(entity);
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: existing.id,
          operation: "delete",
          audit,
          payload: { opType: "lifecycle", action: "delete" } satisfies DocumentOpPayload,
        });
      }
    },

    async publish(orgId, type, id, audit) {
      const existing = await requireContentEntry(storage, orgId, type, id);
      // Going live is the last gate before a visitor follows a rule, so a platform type re-validates what is
      // **stored** rather than trusting that the write that produced it still validates (the layout publish gate
      // makes the same argument, CAT-01).
      const typeRule = documentTypeRuleFor(type);
      if (typeRule) {
        const verdict = typeRule.validate(existing.data);
        if (!verdict.valid) {
          throw new ValidationError(type, verdict.errors?.join("; ") || "invalid");
        }
      }
      // The announcement is handed to the writer so it commits with the status flip; the relay publishes it, which is why flushEvents is not called here (SRV-C-03).
      const published = await storage.publishDocument(orgId, existing.id, {
        topic: ContentEvents.PUBLISHED,
        payload: audit
          ? withWriteAudit({ orgId, id: existing.id, type, key: existing.key }, audit)
          : { orgId, id: existing.id, type, key: existing.key },
      });
      if (audit) {
        await storage.recordDocumentOp({
          orgId,
          documentId: existing.id,
          operation: "publish",
          audit,
          payload: { opType: "lifecycle", action: "publish" } satisfies DocumentOpPayload,
        });
      }
      if (options.onContentPublished) {
        await options.onContentPublished(orgId, type, id);
      }
      return published;
    },

    async resolve(orgId, type, id, locale, resolveOptions = {}) {
      const existing = await storage.findDocumentById(orgId, id);
      // Tenant boundary: see findById above.
      if (!existing || existing.orgId !== orgId || existing.type !== type) return null;

      // A preview session reads the preview environment: the snapshot's copy when one is named,
      // otherwise whatever preview row exists. The live row is a fallback only for an entry the
      // snapshot does not contain, which is the correct "unchanged content" case.
      let row = existing;
      if (resolveOptions.environment === "preview") {
        const snapshotRow = resolveOptions.snapshotId
          ? await storage.findSnapshotDocument(
              orgId,
              resolveOptions.snapshotId,
              existing.type,
              existing.key,
              existing.segment,
            )
          : null;
        row =
          snapshotRow ??
          (await storage.findDocument(
            orgId,
            existing.type,
            existing.key,
            existing.segment,
            "preview",
          )) ??
          existing;
      }

      const schema = await storage.findContentTypeByName(orgId, type);
      const { defaultLocale } = await resolveTenantLocales(storage, orgId, readSettings);

      const resolved: Record<string, unknown> = {};
      if (!schema) return row.data;

      for (const field of schema.schema.fields) {
        const value = row.data[field.key];
        if (value === undefined) continue;
        let resolvedValue: unknown;
        if (field.isLocalizable && value && typeof value === "object" && !Array.isArray(value)) {
          resolvedValue = pickLocalizedValue(value, locale, defaultLocale);
        } else {
          resolvedValue = value;
        }
        if (field.type === "richText" && options.getAsset) {
          resolvedValue = await resolveRichTextFieldValue(
            resolvedValue,
            orgId,
            locale,
            storage,
            options.getAsset,
            readSettings,
          );
        }
        resolved[field.key] = resolvedValue;
      }
      return resolved;
    },
  };
}
