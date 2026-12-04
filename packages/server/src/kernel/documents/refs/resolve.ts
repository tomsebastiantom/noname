import { iconUrlFromAsset, labelFromContentData } from "@noname/documents";
import { coerceScalarString } from "@noname/shared";
import type {
  AssetDTO,
  AssetReadGrant,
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
  /**
   * Present only when the caller already passed a permission check. It is what lets a DRAFT asset resolve to a URL; without it a draft resolves to no image, which is the
   * safe default rather than an unauthorised link (EXT-02).
   */
  grant?: AssetReadGrant;
  /** Required for preview: the snapshot whose copy of a reference wins over the live one. */
  snapshotId?: string | null;
}

export async function resolveDocumentRefs(
  storage: DocumentStorage,
  orgId: string,
  ids: string[],
  locale: string,
  defaultLocale: string,
  getAsset: (orgId: string, documentId: string, grant?: AssetReadGrant) => Promise<AssetDTO | null>,
  options: ResolveRefsOptions = {},
): Promise<Record<string, ResolvedDocumentRef | null>> {
  const unique = [...new Set(ids.map((id) => id.trim()).filter(Boolean))].slice(0, MAX_BATCH);
  const out: Record<string, ResolvedDocumentRef | null> = {};
  const environment = options.environment ?? "live";

  const schemaCache = new Map<string, ContentTypeSchema | null>();

  // One query for every reference: the loop below used to await findDocumentById per id (N+1), and a
  // preview read added a second per-id lookup. Both are batched now.
  const bases = await storage.findDocumentsByIds(orgId, unique);
  const baseById = new Map(bases.map((row) => [row.id, row]));

  let snapshotByIdentity = new Map<string, DocumentDTO>();
  if (environment === "preview" && options.snapshotId) {
    const refs = bases.map((base) => ({
      type: base.type,
      key: base.key,
      segment: base.segment,
    }));
    const snapshotRows = await storage.findSnapshotDocuments(orgId, options.snapshotId, refs);
    snapshotByIdentity = new Map(
      snapshotRows.map((row) => [`${row.type}\u0000${row.key}\u0000${row.segment}`, row]),
    );
  }

  for (const documentId of unique) {
    const base = baseById.get(documentId);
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
      row = snapshotByIdentity.get(`${base.type}\u0000${base.key}\u0000${base.segment}`) ?? base;
    }

    if (row.type === "asset") {
      // Assets still use the injected single-row reader: only asset references take this branch, and
      // the caller supplies a cached reader where it matters.
      // The grant, when the caller has one, is what lets a DRAFT asset project a URL. Without it a draft resolves to no image at all, which is the safe default.
      const asset = await getAsset(orgId, row.id, options.grant);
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
