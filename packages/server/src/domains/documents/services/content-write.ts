import type {
  ContentTypeRegistry,
  ContentTypeSchema,
  DocumentDTO,
  DocumentRowStore,
  RefsReader,
  TenantSettingsStore,
} from "../../../kernel/documents/ports";

type ContentWriteStores = ContentTypeRegistry &
  DocumentRowStore &
  RefsReader &
  Pick<TenantSettingsStore, "getTenantSettings">;

import { documentIdFromRef } from "../../../kernel/documents/refs";
import { NotFoundError, ValidationError } from "../../../kernel/errors/domain-error";
import { deepClone } from "../merge";
import { canonicalLocale, canonicalLocaleList } from "../shared/content-publication";
import { resolveTenantLocales } from "../shared/locale";
import { type SettingsReader, storageSettingsReader } from "../shared/settings-reader";
import { documentTypeRuleFor } from "../validation/document-type-rules";
import { validateNavigationMenuFields } from "./navigation-field";

/**
 * Document ids are UUIDs (`documents.id`). A reference or media field reaches the store as a
 * free-form string from a form or an AI proposal, so it must be checked *before* the lookup:
 * passing `path/to/hero.jpg` to the uuid column fails inside Postgres with a raw `Failed query`
 * error instead of a field-level validation problem (D-027, found live on `generateContentDraft`).
 */
const DOCUMENT_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function buildContentData(
  schema: ContentTypeSchema,
  payload: Record<string, unknown>,
  existingData: Record<string, unknown> | undefined,
  locale: string | undefined,
  isCreate: boolean,
): { data?: Record<string, unknown>; errors: string[] } {
  const errors: string[] = [];
  const data: Record<string, unknown> = existingData ? deepClone(existingData) : {};

  for (const field of schema.fields) {
    const raw = payload[field.key];
    if (raw === undefined) {
      if (isCreate && field.required) {
        errors.push(`field '${field.key}' is required`);
      }
      continue;
    }

    if (field.isLocalizable) {
      if (!locale) {
        errors.push(`field '${field.key}' is localizable — write with ?locale=`);
        continue;
      }
      const map =
        data[field.key] && typeof data[field.key] === "object" && !Array.isArray(data[field.key])
          ? { ...(data[field.key] as Record<string, unknown>) }
          : {};
      map[locale] = raw;
      data[field.key] = map;
    } else {
      if (locale && !isCreate) {
        errors.push(`field '${field.key}' is not localizable — write without ?locale=`);
        continue;
      }
      data[field.key] = raw;
    }
  }

  for (const field of schema.fields) {
    if (field.required && data[field.key] === undefined) {
      errors.push(`field '${field.key}' is required`);
    }
  }

  return { data, errors };
}

/**
 * Locale keys already present in a stored draft (raw spelling). A locale disabled after content was
 * authored must not make every later save of the entry fail validation; its draft values stay in
 * place, remain unpublishable and are never read publicly. New writes to a disabled locale are
 * rejected explicitly against tenant settings above.
 */
function storedDraftLocaleKeys(
  schema: ContentTypeSchema,
  data: Record<string, unknown> | undefined,
): string[] {
  if (!data) return [];
  const keys = new Set<string>();
  for (const field of schema.fields) {
    if (!field.isLocalizable) continue;
    const raw = data[field.key];
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    for (const key of Object.keys(raw as Record<string, unknown>)) keys.add(key);
  }
  return [...keys];
}

export async function assertDocumentRefs(
  storage: ContentWriteStores,
  schema: ContentTypeSchema,
  data: Record<string, unknown>,
  orgId: string,
): Promise<void> {
  for (const field of schema.fields) {
    if (field.type === "media") {
      await checkDocumentRef(storage, orgId, field.key, data[field.key], "asset");
      continue;
    }
    if (field.type === "mediaList") {
      const value = data[field.key];
      if (!Array.isArray(value)) continue;
      for (const item of value) {
        await checkDocumentRef(storage, orgId, field.key, item, "asset");
      }
      continue;
    }
    if (field.type === "reference") {
      const targetType = field.references?.trim();
      if (!targetType) {
        throw new ValidationError(
          field.key,
          `reference field '${field.key}' must declare references (target content type)`,
        );
      }
      await checkDocumentRef(storage, orgId, field.key, data[field.key], targetType);
    }
  }
}

async function checkDocumentRef(
  storage: ContentWriteStores,
  orgId: string,
  fieldKey: string,
  value: unknown,
  expectedType: string,
): Promise<void> {
  if (value === undefined) return;
  const documentId = documentIdFromRef(value);
  if (!documentId) return;
  if (!DOCUMENT_ID_PATTERN.test(documentId)) {
    throw new ValidationError(
      fieldKey,
      `referenced document '${documentId}' is not a valid document id`,
    );
  }

  const found = await storage.findDocumentById(orgId, documentId);
  if (!found || found.orgId !== orgId) {
    throw new ValidationError(fieldKey, `referenced document '${documentId}' does not exist`);
  }
  if (found.type !== expectedType) {
    throw new ValidationError(
      fieldKey,
      `referenced document '${documentId}' is type '${found.type}', expected '${expectedType}'`,
    );
  }
}

export function validateFieldWritePermissions(
  fields: { key: string; permissions?: { read?: string[]; write?: string[] } }[],
  payload: Record<string, unknown>,
  role?: string,
): void {
  if (!role) return;
  for (const field of fields) {
    if (!(field.key in payload)) continue;
    const writeRoles = field.permissions?.write;
    if (writeRoles && writeRoles.length > 0 && !writeRoles.includes(role)) {
      throw new ValidationError(field.key, `role '${role}' cannot write field '${field.key}'`);
    }
  }
}

export function filterReadFields(
  doc: DocumentDTO,
  fields: { key: string; permissions?: { read?: string[] } }[],
  role?: string,
): DocumentDTO {
  if (!role) return doc;
  const restricted = fields.filter((f) => {
    const readRoles = f.permissions?.read;
    if (!readRoles?.length) return false;
    return !readRoles.includes(role);
  });
  if (restricted.length === 0) return doc;
  const filtered = { ...doc.data };
  for (const f of restricted) {
    delete filtered[f.key];
  }
  return { ...doc, data: filtered };
}

export interface ContentWriteValidator {
  validate(
    schema: ContentTypeSchema,
    data: Record<string, unknown>,
    locales: string[],
  ): { valid: boolean; errors?: string[] };
}

/** Shared create/update pipeline — permissions, locale merge, refs, schema validation. */
export async function prepareContentWrite(
  storage: ContentWriteStores,
  validator: ContentWriteValidator,
  orgId: string,
  type: string,
  payload: Record<string, unknown>,
  options: {
    locale?: string;
    role?: string;
    existingData?: Record<string, unknown>;
    isCreate: boolean;
    readSettings?: SettingsReader;
  },
): Promise<{ data: Record<string, unknown> }> {
  // A platform type (e.g. `redirect`) has no per-tenant content-type row: its rule set is registered where this
  // pipeline's validation lives, so a human write and an agent apply are validated by the same function.
  const typeRule = documentTypeRuleFor(type);
  if (typeRule) {
    if (options.locale) {
      throw new ValidationError(
        type,
        `'${type}' documents are not localizable — write the map without ?locale=`,
      );
    }
    const verdict = typeRule.validate(payload);
    if (!verdict.valid || !verdict.data) {
      throw new ValidationError(type, verdict.errors?.join("; ") || "invalid");
    }
    return { data: verdict.data };
  }

  const schemaRow = await storage.findContentTypeByName(orgId, type);
  if (!schemaRow) throw new NotFoundError("ContentType", type);

  validateFieldWritePermissions(schemaRow.schema.fields, payload, options.role);

  const { locales } = await resolveTenantLocales(
    storage,
    orgId,
    options.readSettings ?? storageSettingsReader(storage),
  );
  if (options.locale) {
    const enabled = canonicalLocaleList(locales);
    const requested = canonicalLocale(options.locale);
    if (!requested || !enabled.includes(requested)) {
      throw new ValidationError(
        "locale",
        `locale '${options.locale}' is not enabled for this tenant`,
      );
    }
  }

  const built = buildContentData(
    schemaRow.schema,
    payload,
    options.existingData,
    options.locale,
    options.isCreate,
  );
  if (built.errors.length) throw new ValidationError(type, built.errors.join("; "));

  await assertDocumentRefs(storage, schemaRow.schema, built.data!, orgId);

  const v = validator.validate(schemaRow.schema, built.data!, [
    ...locales,
    ...storedDraftLocaleKeys(schemaRow.schema, options.existingData),
  ]);
  if (!v.valid) throw new ValidationError(type, v.errors?.join("; ") || "invalid");

  return { data: validateNavigationMenuFields(schemaRow.schema, built.data!) };
}
