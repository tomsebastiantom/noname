import {
  adminContentRouteTable,
  assetDtoSchema,
  type ContentAdminEntriesPageDto,
  type ContentAdminEntryDirection,
  type ContentAdminEntryDto,
  type ContentAdminEntrySort,
  type ContentEntriesPageDto,
  type ContentEntryDto,
  type ContentPublishResultDto,
  contentAdminEntryDtoSchema,
  contentRouteTable,
  contentTypeRouteTable,
  documentAssetRouteTable,
  documentRefRouteTable,
  tenantSettingsRouteTable,
} from "@noname/contracts";
import {
  type ContentTypeSchema,
  DEFAULT_CONTENT_LOCALE,
  emptyRichTextDocument,
  parseRichTextFieldValue,
} from "@noname/documents";
import { coerceScalarString } from "@noname/shared";
import { apiFetchDataOptionalParsed, apiFetchDataParsed, apiFetchVoid } from "../lib/api";
import { buildPageUrl, parseCursorPage } from "../lib/pagination";

/** Fill a table path's parameters, and append a query when given (CON-01: no hand-spelled paths remain here). */
function fillPath(
  route: { path: string },
  params: Record<string, string>,
  query?: Record<string, string>,
): string {
  const filled = Object.entries(params).reduce(
    (path, [name, value]) => path.replace(`:${name}`, encodeURIComponent(value)),
    route.path,
  );
  if (!query) return filled;
  const search = Object.entries(query)
    .map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`)
    .join("&");
  return search ? `${filled}?${search}` : filled;
}

import { assetUrlFromData } from "../lib/asset-url";
import { clientOpHeaders } from "../lib/client-op";

export type { ContentFieldSchema, ContentTypeSchema } from "@noname/documents";

import { isEditableFieldType } from "@noname/documents";

export { documentIdFromFieldValue, entryLabel } from "@noname/documents";

export interface ContentTypeSummary {
  name: string;
  schema: ContentTypeSchema;
}

export interface ContentEntryRow {
  id: string;
  key: string;
  status: string;
  /** Optimistic draft revision, required by the publish API. */
  revision: number;
  collectionId?: string | null;
  data: Record<string, unknown>;
  /** Per-locale and shared publication state, present on admin reads. */
  publication?: NonNullable<ContentEntryDto["publication"]>;
}

export type ContentEntryPublication = NonNullable<ContentEntryDto["publication"]>;
export type ContentPublishResult = ContentPublishResultDto;

const DEFAULT_LOCALE = DEFAULT_CONTENT_LOCALE;

export function contentTypeFromPath(pathname: string): string {
  const match = pathname.match(/^\/admin\/content\/?([^/]*)/);
  return match?.[1]?.trim() ?? "";
}

export function fieldsFromResolved(resolved: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(resolved)) {
    if (value === null || value === undefined) {
      out[key] = "";
    } else if (typeof value === "object") {
      out[key] = JSON.stringify(value);
    } else {
      out[key] = String(value);
    }
  }
  return out;
}

export function splitSavePayload(
  values: Record<string, string>,
  schema: ContentTypeSchema,
): { localizable: Record<string, unknown>; global: Record<string, unknown> } {
  const localizable: Record<string, unknown> = {};
  const global: Record<string, unknown> = {};

  for (const field of schema.fields) {
    const raw = values[field.key] ?? "";
    if (raw === undefined || raw === "") {
      if (field.required) {
        // keep empty string so API validation can surface errors
      } else {
        continue;
      }
    }

    let parsed: unknown = raw;
    if (field.type === "number") {
      parsed = raw === "" ? 0 : Number(raw);
    } else if (field.type === "boolean") {
      parsed = raw === "true";
    } else if (field.type === "json") {
      if (raw === "") continue;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        parsed = raw;
      }
    } else if (field.type === "array" || field.type === "mediaList") {
      if (raw === "") continue;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        // Let the API produce the validation message; sending the raw text keeps it a 400, not a silent drop.
        parsed = raw;
      }
    } else if (field.type === "media" || field.type === "reference") {
      if (raw === "") continue;
      try {
        parsed = JSON.parse(raw) as unknown;
      } catch {
        parsed = { documentId: raw };
      }
    } else if (field.type === "richText") {
      if (raw === "") {
        if (field.required) parsed = emptyRichTextDocument();
        else continue;
      } else {
        parsed = parseRichTextFieldValue(raw) ?? raw;
      }
    }

    if (field.isLocalizable) {
      localizable[field.key] = parsed;
    } else {
      global[field.key] = parsed;
    }
  }

  return { localizable, global };
}

export function isEditableField(type: string): boolean {
  // Derived from the field-type registry: the hand-written list omitted enum/array/mediaList, so those
  // fields could not be authored at all.
  return isEditableFieldType(type);
}

export async function listContentTypes(): Promise<ContentTypeSummary[]> {
  // The type picker needs the tenant's complete type set. The server page is the only transport
  // shape; walk its factual nextCursor instead of silently taking a first page.
  const rows: Array<{
    name: string;
    schema: ContentTypeSummary["schema"];
  }> = [];
  let cursor: string | null = null;
  do {
    const page: {
      items: Array<{ name: string; schema: ContentTypeSummary["schema"] }>;
      nextCursor: string | null;
    } = await apiFetchDataParsed(
      buildPageUrl(contentTypeRouteTable.list.path, { limit: 200, cursor }),
      contentTypeRouteTable.list.response,
    );
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return rows.map((row) => ({ name: row.name, schema: row.schema }));
}

export async function getContentType(name: string): Promise<ContentTypeSummary | null> {
  const row = await apiFetchDataOptionalParsed(
    fillPath(contentTypeRouteTable.get, { name }),
    contentTypeRouteTable.get.response,
  );
  return row ? { name: row.name, schema: row.schema } : null;
}

/**
 * One standard cursor page of full content entries for one type (the admin Content workspace uses
 * the slim `listContentEntriesPage` instead). There is no offset, total or unbounded array shape.
 */
export async function listEntriesPage(
  contentType: string,
  query: {
    limit?: number;
    cursor?: string | null;
    /** Exact top-level data field/value filter; both must be provided together. */
    dataField?: string;
    dataValue?: string;
  } = {},
): Promise<ContentEntriesPageDto> {
  return apiFetchDataParsed(
    buildPageUrl(
      fillPath(contentRouteTable.list, { type: contentType }),
      { limit: query.limit, cursor: query.cursor },
      { dataField: query.dataField, dataValue: query.dataValue },
    ),
    contentRouteTable.list.response,
  );
}

/**
 * The Content entries master-list request (L10 client wire; UI adoption is L11).
 *
 * `types` is the OR-list of content types; the builder sends it as the contract's deterministic
 * comma-separated form. Omitted filter keys are absent from the URL. `cursor` is omitted on the
 * first page and only ever comes from a previous server `nextCursor` (never an offset).
 */
export interface ContentEntriesPageQuery {
  q?: string;
  types?: readonly string[];
  status?: "draft" | "published" | "archived";
  /** Collection id; the server includes the whole descendant folder subtree. */
  folder?: string;
  /** Only entries with a published slice in this locale. */
  locale?: string;
  sort?: ContentAdminEntrySort;
  direction?: ContentAdminEntryDirection;
  limit?: number;
  cursor?: string | null;
}

export function contentEntriesPageUrl(query: ContentEntriesPageQuery = {}): string {
  const q = query.q?.trim();
  const types = query.types ? [...new Set(query.types)].sort() : [];
  return buildPageUrl(
    adminContentRouteTable.entries.path,
    { limit: query.limit, cursor: query.cursor },
    {
      q: q || undefined,
      type: types.length > 0 ? types.join(",") : undefined,
      status: query.status,
      folder: query.folder,
      locale: query.locale,
      sort: query.sort,
      direction: query.direction,
    },
  );
}

/** Parse the unwrapped page through the shared strict cursor-page client helper. */
export function parseContentEntriesPage(value: unknown): ContentAdminEntriesPageDto {
  return parseCursorPage(contentAdminEntryDtoSchema, value);
}

/** One admin Content entries page: use this as a shared CursorPager `fetchPage`. */
export async function listContentEntriesPage(
  query: ContentEntriesPageQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<ContentAdminEntriesPageDto> {
  const init: RequestInit = options.signal ? { signal: options.signal } : {};
  return apiFetchDataParsed(contentEntriesPageUrl(query), { parse: parseContentEntriesPage }, init);
}

export type { ContentAdminEntryDto };

/** One entry with its draft revision and per-locale publication state. */
export async function getContentEntry(contentType: string, id: string): Promise<ContentEntryDto> {
  return apiFetchDataParsed(
    fillPath(contentRouteTable.get, { type: contentType, id }),
    contentRouteTable.get.response,
  );
}

/**
 * Tenant enabled locales in settings order, for new entries (an existing entry's `publication`
 * already lists the same enabled locales plus any disabled locale that still has draft/published data).
 */
export async function listEnabledContentLocales(): Promise<{
  locales: string[];
  defaultLocale: string;
}> {
  const settings = await apiFetchDataParsed(
    tenantSettingsRouteTable.tenantSettings.path,
    tenantSettingsRouteTable.tenantSettings.response,
  );
  const locales = [...new Set(settings.locales.map((locale) => locale.trim()).filter(Boolean))];
  const defaultLocale = settings.defaultLocale?.trim() || locales[0] || DEFAULT_CONTENT_LOCALE;
  return { locales, defaultLocale };
}

export async function loadEntryFields(
  contentType: string,
  id: string,
  locale = DEFAULT_LOCALE,
): Promise<Record<string, string>> {
  const resolved = await apiFetchDataParsed(
    fillPath(contentRouteTable.resolve, { type: contentType, id }, { locale }),
    contentRouteTable.resolve.response,
  );
  return fieldsFromResolved(resolved);
}

export async function saveContentEntry(input: {
  contentType: string;
  id: string;
  schema: ContentTypeSchema;
  values: Record<string, string>;
  locale?: string;
  collectionId?: string | null;
}): Promise<ContentEntryDto> {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const headers = { "Content-Type": "application/json", ...clientOpHeaders() };
  const { localizable, global } = splitSavePayload(input.values, input.schema);

  let saved: ContentEntryDto | null = null;

  if (Object.keys(localizable).length > 0) {
    saved = await apiFetchDataParsed(
      fillPath(contentRouteTable.update, { type: input.contentType, id: input.id }, { locale }),
      contentRouteTable.update.response,
      { method: "PUT", headers, body: JSON.stringify(localizable) },
    );
  }

  const globalBody: Record<string, unknown> = { ...global };
  if (input.collectionId !== undefined) {
    globalBody.collectionId = input.collectionId;
  }

  if (Object.keys(globalBody).length > 0) {
    saved = await apiFetchDataParsed(
      fillPath(contentRouteTable.update, { type: input.contentType, id: input.id }),
      contentRouteTable.update.response,
      {
        method: "PUT",
        headers,
        body: JSON.stringify(globalBody),
      },
    );
  }

  // Every draft save is a new revision. Callers that saved nothing still need the current row so
  // they can publish with an explicit revision.
  return saved ?? getContentEntry(input.contentType, input.id);
}

/**
 * Publishes selected locales (or all enabled locales) at the reviewed draft revision. The server
 * rejects disabled/unknown/invalid locales and a stale revision; it never drops a requested locale.
 */
export async function publishContentEntry(
  contentType: string,
  id: string,
  options: { locales?: string[]; all?: boolean; shared?: boolean; expectedRevision: number },
): Promise<ContentPublishResultDto> {
  const body: Record<string, unknown> = { expectedRevision: options.expectedRevision };
  if (options.shared === true) body.shared = true;
  else if (options.locales !== undefined) body.locales = options.locales;
  else body.all = options.all ?? true;
  return apiFetchDataParsed(
    fillPath(contentRouteTable.publish, { type: contentType, id }),
    contentRouteTable.publish.response,
    {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    },
  );
}

/** Archive a content entry (keeps the row and history; stops serving). */
export async function archiveContentEntry(
  contentType: string,
  id: string,
): Promise<ContentEntryDto> {
  return apiFetchDataParsed(
    fillPath(contentRouteTable.archive, { type: contentType, id }),
    contentRouteTable.archive.response,
    { method: "PUT" },
  );
}

export async function createContentEntry(input: {
  contentType: string;
  schema: ContentTypeSchema;
  values: Record<string, string>;
  locale?: string;
  collectionId?: string | null;
}): Promise<string> {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const headers = { "Content-Type": "application/json" };
  const { localizable, global } = splitSavePayload(input.values, input.schema);
  const body: Record<string, unknown> = { ...global, ...localizable };
  if (input.collectionId !== undefined) {
    body.collectionId = input.collectionId;
  }

  const created = await apiFetchDataParsed(
    fillPath(contentRouteTable.create, { type: input.contentType }, { locale }),
    contentRouteTable.create.response,
    { method: "POST", headers, body: JSON.stringify(body) },
  );
  return created.id;
}

export { DEFAULT_LOCALE as CONTENT_DEFAULT_LOCALE };

export interface AssetSummary {
  id: string;
  fileName: string;
  mimeType: string;
  url: string | null;
}

export interface AssetListQuery {
  limit?: number;
  cursor?: string | null;
}

export interface AssetPage {
  items: AssetSummary[];
  nextCursor: string | null;
}

function assetFromRow(row: {
  id: string;
  key: string;
  data?: Record<string, unknown>;
}): AssetSummary {
  const data = row.data ?? {};
  return {
    id: row.id,
    fileName: coerceScalarString(data.fileName, row.key),
    mimeType: coerceScalarString(data.mimeType),
    url: assetUrlFromData(data),
  };
}

/** One asset page: shared `limit`/`cursor` URL and shared strict cursor-page parser. */
export async function listAssets(
  query: AssetListQuery = {},
  options: { signal?: AbortSignal } = {},
): Promise<AssetPage> {
  const page = await apiFetchDataParsed(
    buildPageUrl(documentAssetRouteTable.list.path, {
      limit: query.limit,
      cursor: query.cursor,
    }),
    { parse: (value) => parseCursorPage(assetDtoSchema, value) },
    options.signal ? { signal: options.signal } : {},
  );
  return {
    items: page.items.map((row) => assetFromRow({ ...row, data: row.data ?? {} })),
    nextCursor: page.nextCursor,
  };
}

export async function uploadAsset(file: File): Promise<AssetSummary> {
  const form = new FormData();
  form.append("file", file);
  const asset = await apiFetchDataParsed(
    documentAssetRouteTable.upload.path,
    documentAssetRouteTable.upload.response,
    { method: "POST", body: form },
  );
  return assetFromRow(asset);
}

export async function getAsset(assetId: string): Promise<AssetSummary | null> {
  const asset = await apiFetchDataOptionalParsed(
    fillPath(documentAssetRouteTable.get, { assetId }),
    documentAssetRouteTable.get.response,
  );
  return asset ? assetFromRow(asset) : null;
}

export interface InboundRefHit {
  id: string;
  type: string;
  key: string;
  status: string;
  fieldPath: string;
}

export interface RefBackrefsPage {
  items: InboundRefHit[];
  nextCursor: string | null;
}

export async function fetchRefBackrefs(
  documentId: string,
  query: { limit?: number; cursor?: string | null } = {},
): Promise<RefBackrefsPage> {
  return apiFetchDataParsed(
    buildPageUrl(fillPath(documentRefRouteTable.backrefs, {}, { documentId }), {
      limit: query.limit,
      cursor: query.cursor,
    }),
    documentRefRouteTable.backrefs.response,
  );
}

export async function deleteContentEntry(contentType: string, id: string): Promise<void> {
  await apiFetchVoid(fillPath(contentRouteTable.remove, { type: contentType, id }), {
    method: "DELETE",
  });
}
