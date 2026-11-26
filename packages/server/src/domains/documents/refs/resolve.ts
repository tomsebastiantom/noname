import { labelFromContentData } from "@noname/documents";
import { coerceScalarString } from "@noname/shared";
import { iconUrlFromAsset } from "../assets/icon-url";
import type {
  AssetDTO,
  ContentTypeSchema,
  DocumentDTO,
  DocumentEnvironment,
  DocumentStorage,
} from "../ports";

export interface ResolvedDocumentRef {
  documentId: string;
  type: string;
  key: string;
  status: string;
  label: string;
  imageUrl: string | null;
}

const MAX_BATCH = 50;

export interface ResolveRefsOptions {
  /** Defaults to `live`; a live read never resolves a preview row by id. */
  environment?: DocumentEnvironment;
  /** Required for preview: the snapshot whose copy of a reference wins over the live one. */
  snapshotId?: string | null;
}

export async function resolveDocumentRefs(
  storage: DocumentStorage,
  orgId: string,
  ids: string[],
  locale: string,
  defaultLocale: string,
  getAsset: (orgId: string, documentId: string) => Promise<AssetDTO | null>,
  options: ResolveRefsOptions = {},
): Promise<Record<string, ResolvedDocumentRef | null>> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, MAX_BATCH);
  const out: Record<string, ResolvedDocumentRef | null> = {};
  const environment = options.environment ?? "live";

  const schemaCache = new Map<string, ContentTypeSchema | null>();

  for (const documentId of unique) {
    const base = await storage.findDocumentById(orgId, documentId);
    if (!base || base.orgId !== orgId) {
      out[documentId] = null;
      continue;
    }
    // A live read must not resolve a preview row, even when it is reached by id.
    if (environment === "live" && base.environment !== "live") {
      out[documentId] = null;
      continue;
    }

    // Preview: the snapshot's copy of the referenced document wins; a reference the snapshot did
    // not include falls back to live, which is correct (it renders the unchanged document).
    let row = base;
    if (environment === "preview" && options.snapshotId) {
      const snapshotRow = await storage.findSnapshotDocument(
        orgId,
        options.snapshotId,
        base.type,
        base.key,
        base.segment,
      );
      row = snapshotRow ?? base;
    }

    if (row.type === "asset") {
      const asset = await getAsset(orgId, row.id);
      const data = (asset?.data ?? row.data) as Record<string, unknown>;
      out[documentId] = {
        documentId,
        type: "asset",
        key: row.key,
        status: row.status,
        label: coerceScalarString(data.fileName) || coerceScalarString(data.altText) || row.key,
        imageUrl: iconUrlFromAsset(asset ?? (row as AssetDTO)),
      };
      continue;
    }

    let schema = schemaCache.get(row.type);
    if (schema === undefined) {
      const typeDef = await storage.findContentTypeByName(orgId, row.type);
      schema = typeDef?.schema ?? null;
      schemaCache.set(row.type, schema);
    }

    out[documentId] = {
      documentId,
      type: row.type,
      key: row.key,
      status: row.status,
      label: labelFromContentData(schema, row.data, row.key, locale, defaultLocale),
      imageUrl: null,
    };
  }

  return out;
}

export function parseRefIdsParam(raw: string | undefined): string[] {
  if (!raw?.trim()) return [];
  return [
    ...new Set(
      raw
        .split(",")
        .map((id) => id.trim())
        .filter(Boolean),
    ),
  ].slice(0, MAX_BATCH);
}

/** @internal test helper */
export function resolveLabelForRow(
  row: DocumentDTO,
  schema: ContentTypeSchema | null,
  locale: string,
  defaultLocale: string,
): string {
  return labelFromContentData(schema, row.data, row.key, locale, defaultLocale);
}
