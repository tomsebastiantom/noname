import { withWriteAudit } from "@noname/auth";
import type { DocumentPublishOpPayload } from "@noname/contracts";
import {
  buildDataPatchPayload,
  type DocumentOpEvent,
  jsonValuesEqual,
} from "../../../kernel/documents/document-op-payload";
import {
  documentHistoryAudit,
  documentLifecycleOp,
} from "../../../kernel/documents/document-history";
import type {
  AssetDTO,
  ContentContentOpts,
  ContentDocumentService,
  ContentDocumentStore,
  ContentEntryCursorPosition,
  ContentEntryListStore,
  ContentPublicationStore,
  ContentPublicationSummary,
  ContentSnapshotStore,
  ContentTypeRegistry,
  DocumentDTO,
  DocumentOpLog,
  DocumentRowStore,
  RefsReader,
  TenantSettingsStore,
} from "../../../kernel/documents/ports";
import { CONTENT_ENTRY_LIST_CURSOR_KIND } from "../../../kernel/documents/ports";
import {
  type CursorCodec,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../../kernel/http/pagination";

type ContentStores = ContentTypeRegistry &
  DocumentRowStore &
  ContentDocumentStore &
  ContentEntryListStore &
  ContentPublicationStore &
  ContentSnapshotStore &
  DocumentOpLog &
  RefsReader &
  Pick<TenantSettingsStore, "getTenantSettings">;

import { ConflictError, NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import { flushEvents } from "../../../platform/aggregate-root";
import { ContentDocument } from "../entity";
import { ContentEvents } from "../events";
import {
  buildPublishSlices,
  canonicalLocale,
  canonicalLocaleList,
  composePublishedContent,
  computeContentPublicationSummary,
  localizedDraftValue,
  missingRequiredForPublish,
} from "../shared/content-publication";
import { contentSearchMeta } from "../shared/content-search-meta";
import { extractCollectionFromBody } from "../shared/document-collection";
import { baseLocaleOf, pickLocalizedValue, resolveTenantLocales } from "../shared/locale";
import { resolveRichTextFieldValue } from "../shared/richtext-field-resolve";
import { type SettingsReader, storageSettingsReader } from "../shared/settings-reader";
import {
  type DocumentTypeRule,
  documentTypeRuleFor,
  isAdminRegistryDocumentType,
} from "../validation/document-type-rules";
import { assertDocumentWritable } from "../shared/document-status";
import { contentValidator } from "../validation/validator";
import { filterReadFields, prepareContentWrite } from "./content-write";
import { requireContentEntry } from "./document-guards";
import { validateNavigationMenuFields } from "./navigation-field";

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
  /** Test/deployment injection; production resolves the shared env-configured codec lazily. */
  cursorCodec?: CursorCodec;
}

/** Stable cursor binding for the per-type content-entry list, including its exact data filter. */
export function contentEntryListFingerprint(
  type: string,
  filter?: { field: string; value: string },
): string {
  return pageCursorFingerprint({
    filters: { type, ...(filter ? { dataField: filter.field, dataValue: filter.value } : {}) },
    sort: "createdAt:desc,id:asc",
  });
}

const MICROS_RE = /^\d{1,20}$/;
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Authenticated cursor payload is `[createdAtMicros, id]`; anything else is a malformed cursor. */
export function assertContentEntryCursorPosition(
  raw: readonly unknown[],
): ContentEntryCursorPosition {
  if (raw.length !== 2) throw new InvalidCursorError("malformed");
  const [createdAtMicros, id] = raw;
  if (typeof createdAtMicros !== "string" || !MICROS_RE.test(createdAtMicros)) {
    throw new InvalidCursorError("malformed");
  }
  if (typeof id !== "string" || !UUID_SHAPE.test(id)) throw new InvalidCursorError("malformed");
  return [createdAtMicros, id] as const;
}

export function createContentService(
  storage: ContentStores,
  validator: typeof contentValidator = contentValidator,
  options: ContentServiceOptions = {},
): ContentDocumentService {
  const readSettings = options.getSettings ?? storageSettingsReader(storage);
  let processCodec: CursorCodec | null = options.cursorCodec ?? null;
  const resolveCodec = (): CursorCodec => {
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };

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
   * Publication state for a batch of rows. Platform document types have no content-type schema, so
   * they simply carry no publication metadata.
   */
  async function summariesFor(
    orgId: string,
    type: string,
    rows: DocumentDTO[],
  ): Promise<Map<string, ContentPublicationSummary>> {
    const out = new Map<string, ContentPublicationSummary>();
    if (rows.length === 0) return out;
    const schemaRow = await storage.findContentTypeByName(orgId, type);
    if (!schemaRow) return out;
    const { locales, defaultLocale } = await resolveTenantLocales(storage, orgId, readSettings);
    const slices = await storage.listContentPublications(
      orgId,
      rows.map((row) => row.id),
    );
    for (const row of rows) {
      out.set(
        row.id,
        computeContentPublicationSummary(
          schemaRow.schema.fields,
          row.data,
          row.revision ?? 1,
          slices.filter((slice) => slice.documentId === row.id),
          locales,
          defaultLocale,
        ),
      );
    }
    return out;
  }

  async function decorateEntry(
    orgId: string,
    type: string,
    row: DocumentDTO,
  ): Promise<DocumentDTO> {
    const summaries = await summariesFor(orgId, type, [row]);
    const publication = summaries.get(row.id);
    return publication ? { ...row, publication } : row;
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
    if (existing) assertDocumentWritable(existing);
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
        {
          operation: "update",
          audit: documentHistoryAudit(audit),
          payload: buildDataPatchPayload(
            existing.data as Record<string, unknown>,
            persistedData,
            existing.updatedAt?.toISOString?.(),
          ),
          ...(opts?.clientId ? { clientId: opts.clientId } : {}),
          ...(opts?.clientSeq !== undefined ? { clientSeq: opts.clientSeq } : {}),
        },
      );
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
      {
        operation: "create",
        audit: documentHistoryAudit(audit),
        payload: buildDataPatchPayload(undefined, persistedData),
        ...(opts?.clientId ? { clientId: opts.clientId } : {}),
        ...(opts?.clientSeq !== undefined ? { clientSeq: opts.clientSeq } : {}),
      },
    );
    return saved;
  }

  return {
    async create(orgId, type, data, opts) {
      if (isAdminRegistryDocumentType(type)) throw new NotFoundError("ContentType", type);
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
        {
          operation: "create",
          audit: documentHistoryAudit(audit),
          payload: buildDataPatchPayload(undefined, persistedData),
        },
      );
      return decorateEntry(orgId, type, saved);
    },

    findByType: async (orgId, type, page) => {
      if (isAdminRegistryDocumentType(type)) return [];
      const rows = await storage.listDocuments(orgId, {
        type,
        ...(page?.limit !== undefined ? { limit: page.limit } : {}),
        ...(page?.offset !== undefined ? { offset: page.offset } : {}),
        ...(page?.environment !== undefined ? { environment: page.environment } : {}),
      });
      const summaries = await summariesFor(orgId, type, rows);
      return rows.map((row) => {
        const publication = summaries.get(row.id);
        return publication ? { ...row, publication } : row;
      });
    },

    listEntriesPage: async (orgId, type, request) => {
      if (isAdminRegistryDocumentType(type)) return { items: [], nextCursor: null };
      const binding = {
        kind: CONTENT_ENTRY_LIST_CURSOR_KIND,
        fingerprint: contentEntryListFingerprint(type, request.filter),
      };
      const position =
        request.cursor === null
          ? null
          : assertContentEntryCursorPosition(resolveCodec().decode(request.cursor, binding));
      const rows = await storage.listContentEntryRows(orgId, type, {
        limit: request.limit,
        position,
        ...(request.filter ? { filter: request.filter } : {}),
      });
      const built = pageFromRows(
        rows,
        request.limit,
        (row) => [row.cursorCreatedAt, row.id] as const,
        { codec: resolveCodec(), ...binding },
      );
      const entries: DocumentDTO[] = built.items.map(({ cursorCreatedAt: _cursor, ...row }) => row);
      const summaries = await summariesFor(orgId, type, entries);
      return {
        items: entries.map((row) => {
          const publication = summaries.get(row.id);
          return publication ? { ...row, publication } : row;
        }),
        nextCursor: built.nextCursor,
      };
    },

    countPublishedByType: (orgId, type) =>
      storage.countDocuments(orgId, { type, status: "published" }),

    search: async (orgId, type, query) => {
      if (isAdminRegistryDocumentType(type)) return [];
      const trimmed = query.trim();
      if (!trimmed) return [];
      const rows = await storage.findDocumentsBySearchText(orgId, type, trimmed);
      const summaries = await summariesFor(orgId, type, rows);
      return rows.map((row) => {
        const publication = summaries.get(row.id);
        return publication ? { ...row, publication } : row;
      });
    },

    findById: async (orgId, id, opts) => {
      const found = await storage.findDocumentById(orgId, id);
      // Tenant boundary. A document id belonging to another org must be
      // indistinguishable from a missing one, and this is enforced here rather
      // than trusting every caller to re-check it.
      if (!found || found.orgId !== orgId) return null;
      // The platform admin registry is not tenant content: its dedicated platform API owns it.
      if (isAdminRegistryDocumentType(found.type)) return null;
      const schema = await storage.findContentTypeByName(orgId, found.type);
      if (!schema) return found;
      const filtered = filterReadFields(found, schema.schema.fields, opts?.role);
      return decorateEntry(orgId, found.type, filtered);
    },

    async updateById(orgId, type, id, data, opts) {
      if (isAdminRegistryDocumentType(type)) throw new NotFoundError("ContentType", type);
      const typeRule = documentTypeRuleFor(type);
      if (typeRule) {
        const current = await requireContentEntry(storage, orgId, type, id);
        return writePlatformDocument(orgId, type, typeRule, data, current, opts);
      }

      const existing = await requireContentEntry(storage, orgId, type, id);
      assertDocumentWritable(existing);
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
          readSettings,
        },
      );

      const schemaRow = await storage.findContentTypeByName(orgId, type);
      const audit = opts?.audit;
      const persistedData = await persistReady(orgId, type, builtData, audit?.actorId);
      const meta =
        schemaRow !== null
          ? contentSearchMeta(schemaRow.schema, persistedData, existing.meta)
          : existing.meta;

      // A form save can issue a second write for the other field scope even when that scope did
      // not change. That is not a new draft revision and must not add an empty history row.
      if (
        jsonValuesEqual(existing.data, persistedData) &&
        (collectionId === undefined || collectionId === existing.collectionId)
      ) {
        return decorateEntry(orgId, type, existing);
      }

      const updatedPayload = { id: existing.id, orgId, type, data: persistedData };
      const updated = await storage.updateDocument(
        orgId,
        existing.id,
        persistedData,
        meta,
        collectionId !== undefined ? collectionId : undefined,
        // The announcement commits with the update (SRV-C-03); the payload is the one the entity applied, audit included.
        {
          topic: ContentEvents.UPDATED,
          payload: audit ? withWriteAudit(updatedPayload, audit) : updatedPayload,
        },
        {
          operation: "update",
          audit: documentHistoryAudit(audit),
          payload: buildDataPatchPayload(
            existing.data as Record<string, unknown>,
            persistedData,
            existing.updatedAt?.toISOString?.(),
          ),
          ...(opts?.clientId ? { clientId: opts.clientId } : {}),
          ...(opts?.clientSeq !== undefined ? { clientSeq: opts.clientSeq } : {}),
        },
      );
      return decorateEntry(orgId, type, updated);
    },

    async archive(orgId, type, id, audit) {
      if (isAdminRegistryDocumentType(type)) throw new NotFoundError("ContentType", type);
      const existing = await requireContentEntry(storage, orgId, type, id);
      if (existing.status === "archived") return decorateEntry(orgId, type, existing);
      const archived = await storage.archiveDocument(
        orgId,
        existing.id,
        undefined,
        documentLifecycleOp("archive", audit),
      );
      return decorateEntry(orgId, type, archived);
    },

    async deleteById(orgId, type, id, audit) {
      if (isAdminRegistryDocumentType(type)) throw new NotFoundError("ContentType", type);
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
          payload: { opType: "lifecycle", action: "delete" } satisfies DocumentOpEvent,
        });
      }
    },

    async publish(orgId, type, id, publishOptions = {}) {
      if (isAdminRegistryDocumentType(type)) throw new NotFoundError("ContentType", type);
      const existing = await requireContentEntry(storage, orgId, type, id);
      assertDocumentWritable(existing);
      const typeRule = documentTypeRuleFor(type);
      if (typeRule) {
        // Platform documents (the redirect map) are whole-row singletons, not localized content.
        const verdict = typeRule.validate(existing.data);
        if (!verdict.valid) {
          throw new ValidationError(type, verdict.errors?.join("; ") || "invalid");
        }
        const published = await storage.publishDocument(
          orgId,
          existing.id,
          {
            topic: ContentEvents.PUBLISHED,
            payload: publishOptions.audit
              ? withWriteAudit(
                  { orgId, id: existing.id, type, key: existing.key },
                  publishOptions.audit,
                )
              : { orgId, id: existing.id, type, key: existing.key },
          },
          documentLifecycleOp("publish", publishOptions.audit),
        );
        if (options.onContentPublished) {
          await options.onContentPublished(orgId, type, id);
        }
        return { entry: published, publishedLocales: [], sharedPublished: false };
      }

      const schemaRow = await storage.findContentTypeByName(orgId, type);
      if (!schemaRow) throw new NotFoundError("ContentType", type);
      const { locales: enabledInput, defaultLocale: defaultInput } = await resolveTenantLocales(
        storage,
        orgId,
        readSettings,
      );
      const enabled = canonicalLocaleList(enabledInput);

      const expectedRevision = publishOptions.expectedRevision;
      if (
        typeof expectedRevision !== "number" ||
        !Number.isInteger(expectedRevision) ||
        expectedRevision < 1
      ) {
        throw new ValidationError(
          "expectedRevision",
          "expectedRevision is required for a localized publish",
        );
      }
      const hasLocales = publishOptions.locales !== undefined;
      const wantsAll = publishOptions.all === true;
      const wantsShared = publishOptions.shared === true;
      if (Number(hasLocales) + Number(wantsAll) + Number(wantsShared) !== 1) {
        throw new ValidationError(
          "locales",
          "provide exactly one of an explicit locales selection, all: true, or shared: true",
        );
      }

      let selected: string[];
      if (wantsAll) {
        // "all" expands the tenant's enabled locales deterministically, in settings order.
        selected = enabled;
      } else if (hasLocales) {
        const requested = publishOptions.locales ?? [];
        if (!Array.isArray(requested) || requested.length === 0) {
          throw new ValidationError("locales", "locales must be a non-empty list");
        }
        const enabledSet = new Set(enabled);
        const seen = new Set<string>();
        selected = [];
        for (const raw of requested) {
          if (typeof raw !== "string") {
            throw new ValidationError("locales", "locales must be strings");
          }
          const canonical = canonicalLocale(raw);
          if (!canonical) throw new ValidationError("locales", `'${raw}' is not a valid locale`);
          if (!enabledSet.has(canonical)) {
            throw new ValidationError(
              "locales",
              `locale '${canonical}' is not enabled for this tenant`,
            );
          }
          if (!seen.has(canonical)) {
            seen.add(canonical);
            selected.push(canonical);
          }
        }
      } else {
        // Shared-only publish: the shared slice goes live without a locale carrier.
        selected = [];
      }
      if (wantsAll && selected.length === 0) {
        throw new ValidationError("locales", "no enabled locales to publish");
      }

      const currentRevision = existing.revision ?? 1;
      if (currentRevision !== expectedRevision) {
        throw new ConflictError(
          "The content entry changed since it was loaded — reload before publishing",
          { documentId: id, expectedRevision, currentRevision },
        );
      }

      // Per-locale completeness: every requested locale must carry its required localizable fields.
      // Shared required fields must exist once. An invalid requested locale rejects the whole
      // request (atomically) rather than being silently dropped.
      const missing = missingRequiredForPublish(schemaRow.schema.fields, existing.data, selected);
      const errors: string[] = [];
      const localePublishDrafts: Record<string, unknown>[] = [];
      for (const locale of selected) {
        const fields = missing.byLocale[locale] ?? [];
        if (fields.length) {
          errors.push(`${locale}: missing required fields (${fields.join(", ")})`);
        }
        // Validate the values that would go live for this locale against the schema: required-field
        // presence alone would let a value that became invalid (e.g. after a schema change) publish.
        const localeDraft: Record<string, unknown> = {};
        for (const field of schemaRow.schema.fields) {
          if (field.isLocalizable) {
            const value = localizedDraftValue(existing.data, field.key, locale);
            if (value.present) localeDraft[field.key] = { [locale]: value.value };
          } else if (existing.data[field.key] !== undefined) {
            localeDraft[field.key] = existing.data[field.key];
          }
        }
        localePublishDrafts.push(localeDraft);
        const verdict = validator.validate(schemaRow.schema, localeDraft, [locale]);
        if (!verdict.valid) {
          for (const error of verdict.errors ?? ["invalid value"]) {
            errors.push(`${locale}: ${error}`);
          }
        }
      }
      let sharedPublishDraft: Record<string, unknown> | null = null;
      if (wantsShared) {
        // The shared slice is validated on its own: the required shared fields and their schema
        // values. Localized fields are not part of this publish and may stay incomplete drafts.
        const sharedDraft: Record<string, unknown> = {};
        for (const field of schemaRow.schema.fields) {
          if (!field.isLocalizable && existing.data[field.key] !== undefined) {
            sharedDraft[field.key] = existing.data[field.key];
          }
        }
        sharedPublishDraft = sharedDraft;
        const verdict = validator.validate(schemaRow.schema, sharedDraft, []);
        if (!verdict.valid) {
          for (const error of verdict.errors ?? ["invalid value"]) {
            errors.push(`shared: ${error}`);
          }
        }
      }
      if (missing.shared.length) {
        errors.push(`shared: missing required fields (${missing.shared.join(", ")})`);
      }
      if (errors.length) {
        throw new ValidationError("locales", `cannot publish: ${errors.join("; ")}`);
      }
      // Normal schema/locale validation passed; run the navigation field capability on the exact
      // drafts that would go live, matching the write pipeline's post-schema order.
      for (const draft of localePublishDrafts) {
        validateNavigationMenuFields(schemaRow.schema, draft);
      }
      if (sharedPublishDraft !== null) {
        validateNavigationMenuFields(schemaRow.schema, sharedPublishDraft);
      }

      const currentSlices = await storage.listContentPublications(orgId, [id]);
      const before = computeContentPublicationSummary(
        schemaRow.schema.fields,
        existing.data,
        currentRevision,
        currentSlices,
        enabledInput,
        defaultInput,
      );
      const { shared, locales: localeSlices } = buildPublishSlices(
        schemaRow.schema.fields,
        existing.data,
        selected,
      );
      const sharedPublished = !before.shared.published || before.shared.hasDraftChanges;
      const result = await storage.publishContentLocales({
        orgId,
        documentId: id,
        documentType: type,
        expectedRevision,
        shared,
        locales: localeSlices,
        actorId: publishOptions.audit?.actorId ?? null,
        op: {
          operation: "publish",
          audit: documentHistoryAudit(publishOptions.audit),
          payload: {
            opType: "lifecycle",
            action: "publish",
            locales: selected,
            sharedPublished,
          } satisfies DocumentPublishOpPayload,
        },
      });
      if (options.onContentPublished) {
        await options.onContentPublished(orgId, type, id);
      }

      const stored = (await storage.findDocumentById(orgId, id)) ?? existing;
      const mergedSlices = [
        ...currentSlices.filter(
          (slice) =>
            !(
              slice.scope === "shared" ||
              (slice.scope === "locale" &&
                selected.includes(canonicalLocale(slice.locale) ?? slice.locale))
            ),
        ),
        ...result.slices,
      ];
      const publication = computeContentPublicationSummary(
        schemaRow.schema.fields,
        existing.data,
        result.revision,
        mergedSlices,
        enabledInput,
        defaultInput,
      );
      return {
        entry: { ...stored, revision: result.revision, status: result.status, publication },
        publishedLocales: selected,
        sharedPublished,
      };
    },

    async listPublished(orgId, type, listOptions) {
      if (isAdminRegistryDocumentType(type)) return [];
      const schemaRow = await storage.findContentTypeByName(orgId, type);
      const fields = (schemaRow?.schema.fields ?? []).map((field) => ({
        key: field.key,
        isLocalizable: field.isLocalizable,
      }));
      if (!schemaRow) return [];
      const { defaultLocale } = await resolveTenantLocales(storage, orgId, readSettings);
      return storage.listPublishedContent({
        orgId,
        type,
        locale: canonicalLocale(listOptions.locale) ?? listOptions.locale,
        defaultLocale: canonicalLocale(defaultLocale) ?? defaultLocale,
        searchFields: [],
        fields,
        limit: Math.min(Math.max(listOptions.limit ?? 24, 1), 101),
        ...(listOptions.cursor ? { cursor: listOptions.cursor } : {}),
      });
    },

    async resolve(orgId, type, id, locale, resolveOptions = {}) {
      if (isAdminRegistryDocumentType(type)) return null;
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

      // Preview and the admin editor's explicit `source: "draft"` read the working copy. A live
      // public read NEVER reads `row.data`; it composes the published shared + locale slices.
      const readsDraft =
        resolveOptions.environment === "preview" || resolveOptions.source === "draft";
      if (!schema) return row.data;
      // Only a published entry may compose its live slices. Archiving and unarchiving leave the
      // last published slices in `document_publications`, so the entry-level status is the gate
      // that keeps archived content unserved and stops unarchive silently resuming it.
      if (!readsDraft && row.status !== "published") return null;

      let sourceData: Record<string, unknown>;
      if (readsDraft) {
        sourceData = row.data;
      } else {
        const slices = await storage.listContentPublications(orgId, [id]);
        const requested = canonicalLocale(locale) ?? locale;
        const publishedDefault = canonicalLocale(defaultLocale) ?? defaultLocale;
        const requestedBase = baseLocaleOf(requested);
        const canServe = slices.some(
          (slice) =>
            slice.scope === "locale" &&
            ((canonicalLocale(slice.locale) ?? slice.locale) === requested ||
              (requestedBase !== null &&
                (canonicalLocale(slice.locale) ?? slice.locale) === requestedBase) ||
              (canonicalLocale(slice.locale) ?? slice.locale) === publishedDefault),
        );
        if (!canServe) return null;
        sourceData = composePublishedContent(
          schema.schema.fields,
          slices,
          requested,
          publishedDefault,
        );
      }

      const resolved: Record<string, unknown> = {};
      for (const field of schema.schema.fields) {
        const value = sourceData[field.key];
        if (value === undefined) continue;
        let resolvedValue: unknown;
        if (
          readsDraft &&
          field.isLocalizable &&
          value &&
          typeof value === "object" &&
          !Array.isArray(value)
        ) {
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
