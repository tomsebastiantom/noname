import {
  contentRouteTable,
  contentTypeRouteTable,
  documentAssetRouteTable,
  documentRefRouteTable,
} from "@noname/contracts";
import {
  type ContentTypeSchema,
  DEFAULT_CONTENT_LOCALE,
  emptyRichTextDocument,
  parseRichTextFieldValue,
} from "@noname/documents";
import { coerceScalarString } from "@noname/shared";
import { apiFetchDataOptionalParsed, apiFetchDataParsed, apiFetchVoid } from "../lib/api";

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
  collectionId?: string | null;
  data: Record<string, unknown>;
}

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
  const rows = await apiFetchDataParsed(
    contentTypeRouteTable.list.path,
    contentTypeRouteTable.list.response,
  );
  return rows.map((row) => ({ name: row.name, schema: row.schema }));
}

export async function getContentType(name: string): Promise<ContentTypeSummary | null> {
  const row = await apiFetchDataOptionalParsed(
    fillPath(contentTypeRouteTable.get, { name }),
    contentTypeRouteTable.get.response,
  );
  return row ? { name: row.name, schema: row.schema } : null;
}

export async function listEntries(contentType: string): Promise<ContentEntryRow[]> {
  return apiFetchDataParsed(
    fillPath(contentRouteTable.list, { type: contentType }),
    contentRouteTable.list.response,
  );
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
}): Promise<void> {
  const locale = input.locale ?? DEFAULT_LOCALE;
  const headers = { "Content-Type": "application/json", ...clientOpHeaders() };
  const { localizable, global } = splitSavePayload(input.values, input.schema);

  if (Object.keys(localizable).length > 0) {
    await apiFetchVoid(
      fillPath(contentRouteTable.update, { type: input.contentType, id: input.id }, { locale }),
      { method: "PUT", headers, body: JSON.stringify(localizable) },
    );
  }

  const globalBody: Record<string, unknown> = { ...global };
  if (input.collectionId !== undefined) {
    globalBody.collectionId = input.collectionId;
  }

  if (Object.keys(globalBody).length > 0) {
    await apiFetchVoid(
      fillPath(contentRouteTable.update, { type: input.contentType, id: input.id }),
      {
        method: "PUT",
        headers,
        body: JSON.stringify(globalBody),
      },
    );
  }
}

export async function publishContentEntry(contentType: string, id: string): Promise<void> {
  await apiFetchVoid(fillPath(contentRouteTable.publish, { type: contentType, id }), {
    method: "PUT",
  });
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

export async function listAssets(): Promise<AssetSummary[]> {
  const rows = await apiFetchDataParsed(
    documentAssetRouteTable.list.path,
    documentAssetRouteTable.list.response,
  );
  return rows.map((row) => assetFromRow({ ...row, data: row.data ?? {} }));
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

export async function fetchRefBackrefs(documentId: string): Promise<InboundRefHit[]> {
  return apiFetchDataParsed(
    fillPath(documentRefRouteTable.backrefs, {}, { documentId }),
    documentRefRouteTable.backrefs.response,
  );
}

export async function deleteContentEntry(contentType: string, id: string): Promise<void> {
  await apiFetchVoid(fillPath(contentRouteTable.remove, { type: contentType, id }), {
    method: "DELETE",
  });
}
