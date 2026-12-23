import { and, asc, desc, eq, gt, inArray, notInArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../../../drizzle";
import type {
  ContentAdminCursorPosition,
  ContentAdminEntryFilters,
  ContentAdminEntryRow,
  ContentAdminSearchPage,
  ContentAdminSearchStore,
  ContentTypeSchema,
} from "../../../kernel/documents/ports";
import {
  contentAdminEntries,
  contentCollections,
  documentPublications,
  documents,
  documentTypes,
} from "../schema";
import { contentAdminProjectionText } from "../shared/content-admin-projection";
import { RESERVED_CONTENT_TYPE_NAMES } from "../validation/document-type-rules";

type DbOrTx = Database | Parameters<Parameters<Database["transaction"]>[0]>[0];
type DocumentRow = typeof documents.$inferSelect;

const DEFAULT_LOCALE = "en-US";
const PROJECTION_BATCH = 500;

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

/**
 * The one schema lookup that decides whether a document belongs in the admin Content read model.
 *
 * Platform names are refused here as well as at content-type registration: a corrupted/legacy
 * `document_types` row must not be able to project a `route`, `layout` or other platform row into
 * the Entries workspace. Returning null makes every caller remove/omit the projection row.
 */
async function contentSchemaFor(
  db: DbOrTx,
  orgId: string,
  type: string,
): Promise<ContentTypeSchema | null> {
  if (RESERVED_CONTENT_TYPE_NAMES.includes(type)) return null;
  const [row] = await db
    .select({ schema: documentTypes.schema })
    .from(documentTypes)
    .where(and(eq(documentTypes.orgId, orgId), eq(documentTypes.name, type)))
    .limit(1);
  return row ? (row.schema as unknown as ContentTypeSchema) : null;
}

/** The tenant default locale is the label locale, mirroring the old admin reader's default. */
async function tenantDefaultLocale(db: DbOrTx, orgId: string): Promise<string> {
  const [row] = await db
    .select({ data: documents.data })
    .from(documents)
    .where(
      and(
        eq(documents.orgId, orgId),
        eq(documents.type, "tenant_settings"),
        eq(documents.key, "default"),
      ),
    )
    .limit(1);
  const value = (row?.data as Record<string, unknown> | undefined)?.defaultLocale;
  return typeof value === "string" && value.trim() ? value : DEFAULT_LOCALE;
}

function projectionValues(
  row: DocumentRow,
  schema: ContentTypeSchema,
  defaultLocale: string,
): typeof contentAdminEntries.$inferInsert {
  const data = (row.data ?? {}) as Record<string, unknown>;
  const { label, searchText } = contentAdminProjectionText(
    schema,
    data,
    row.key,
    defaultLocale,
    defaultLocale,
  );
  return {
    documentId: row.id,
    orgId: row.orgId,
    type: row.type,
    status: row.status,
    collectionId: row.collectionId ?? null,
    label,
    searchText,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function upsertProjection(
  db: DbOrTx,
  value: typeof contentAdminEntries.$inferInsert,
): Promise<void> {
  await db
    .insert(contentAdminEntries)
    .values(value)
    .onConflictDoUpdate({
      target: contentAdminEntries.documentId,
      set: {
        orgId: value.orgId,
        type: value.type,
        status: value.status,
        collectionId: value.collectionId ?? null,
        label: value.label,
        searchText: value.searchText,
        createdAt: value.createdAt,
        updatedAt: value.updatedAt,
      },
    });
}

/**
 * Refresh the one projection row for a live document, or drop a stale row after delete/demote.
 * Every content-writing adapter transaction calls this after the `documents` mutation so the
 * list/search projection commits with the draft (immediate correctness, no queue/lag).
 */
export async function refreshContentAdminProjection(
  db: DbOrTx,
  orgId: string,
  documentId: string,
): Promise<void> {
  const [row] = await db
    .select()
    .from(documents)
    .where(and(eq(documents.orgId, orgId), eq(documents.id, documentId)))
    .limit(1);
  if (row?.environment !== "live") {
    await db
      .delete(contentAdminEntries)
      .where(
        and(eq(contentAdminEntries.orgId, orgId), eq(contentAdminEntries.documentId, documentId)),
      );
    return;
  }
  const schema = await contentSchemaFor(db, orgId, row.type);
  if (!schema) {
    await db
      .delete(contentAdminEntries)
      .where(
        and(eq(contentAdminEntries.orgId, orgId), eq(contentAdminEntries.documentId, documentId)),
      );
    return;
  }
  const defaultLocale = await tenantDefaultLocale(db, orgId);
  await upsertProjection(db, projectionValues(row, schema, defaultLocale));
}

/** Rebuild every live projection row of one tenant content type after a schema change. */
export async function refreshContentAdminProjectionsForType(
  db: DbOrTx,
  orgId: string,
  type: string,
): Promise<void> {
  const schema = await contentSchemaFor(db, orgId, type);
  if (!schema) {
    await db
      .delete(contentAdminEntries)
      .where(and(eq(contentAdminEntries.orgId, orgId), eq(contentAdminEntries.type, type)));
    return;
  }
  const defaultLocale = await tenantDefaultLocale(db, orgId);
  let after: string | null = null;
  for (;;) {
    const conditions: SQL[] = [
      eq(documents.orgId, orgId),
      eq(documents.type, type),
      eq(documents.environment, "live"),
    ];
    if (after) conditions.push(gt(documents.id, after));
    const rows = await db
      .select()
      .from(documents)
      .where(and(...conditions))
      .orderBy(asc(documents.id))
      .limit(PROJECTION_BATCH);
    for (const row of rows) {
      await upsertProjection(db, projectionValues(row, schema, defaultLocale));
    }
    if (rows.length < PROJECTION_BATCH) return;
    const last = rows[rows.length - 1];
    if (!last) return;
    after = last.id;
  }
}

/**
 * Rebuild every projection row of one tenant after its default locale changes (labels are rendered
 * at the default locale with the existing locale fallback).
 */
export async function refreshContentAdminProjectionsForOrg(
  db: DbOrTx,
  orgId: string,
): Promise<void> {
  const schemaRows = await db
    .select({ name: documentTypes.name, schema: documentTypes.schema })
    .from(documentTypes)
    .where(eq(documentTypes.orgId, orgId));
  const schemas = new Map<string, ContentTypeSchema>();
  for (const row of schemaRows) {
    if (RESERVED_CONTENT_TYPE_NAMES.includes(row.name)) continue;
    schemas.set(row.name, row.schema as unknown as ContentTypeSchema);
  }
  if (schemas.size === 0) {
    await db.delete(contentAdminEntries).where(eq(contentAdminEntries.orgId, orgId));
    return;
  }
  const defaultLocale = await tenantDefaultLocale(db, orgId);
  const names = [...schemas.keys()];
  let after: string | null = null;
  for (;;) {
    const conditions: SQL[] = [
      eq(documents.orgId, orgId),
      eq(documents.environment, "live"),
      inArray(documents.type, names),
    ];
    if (after) conditions.push(gt(documents.id, after));
    const rows = await db
      .select()
      .from(documents)
      .where(and(...conditions))
      .orderBy(asc(documents.id))
      .limit(PROJECTION_BATCH);
    for (const row of rows) {
      const schema = schemas.get(row.type);
      if (schema) await upsertProjection(db, projectionValues(row, schema, defaultLocale));
    }
    if (rows.length < PROJECTION_BATCH) return;
    const last = rows[rows.length - 1];
    if (!last) return;
    after = last.id;
  }
}

function rankExpression(filters: ContentAdminEntryFilters): SQL | null {
  if (!filters.q) return null;
  return sql`ts_rank_cd(${contentAdminEntries.searchVector}, websearch_to_tsquery('simple', ${filters.q}))::double precision`;
}

/**
 * The SQL predicate for the admin query: org scope, filters/search, platform-name refusal and the
 * keyset row comparison. Exported so the adapter tests can pin the rendered SQL and parameters
 * without a database (the same pattern as the forms submissions SQL tests).
 */
export function contentAdminEntriesWhere(
  orgId: string,
  filters: ContentAdminEntryFilters,
  position: ContentAdminCursorPosition | null,
): SQL {
  const conditions: SQL[] = [
    eq(contentAdminEntries.orgId, orgId),
    notInArray(contentAdminEntries.type, [...RESERVED_CONTENT_TYPE_NAMES]),
  ];
  if (filters.types.length > 0) {
    conditions.push(inArray(contentAdminEntries.type, [...filters.types]));
  }
  if (filters.status) conditions.push(eq(contentAdminEntries.status, filters.status));
  if (filters.locale) {
    conditions.push(sql`EXISTS (
      SELECT 1 FROM ${documentPublications}
      WHERE ${documentPublications.documentId} = ${contentAdminEntries.documentId}
        AND ${documentPublications.orgId} = ${orgId}
        AND ${documentPublications.scope} = 'locale'
        AND ${documentPublications.locale} = ${filters.locale}
    )`);
  }
  if (filters.folderId) {
    // The requested collection plus every descendant in the same org (`UNION`, not `UNION ALL`, so
    // a malformed parent cycle terminates). `folder` is a collection id, validated as a UUID by the
    // contract; this predicate is bound as a parameter, never interpolated.
    conditions.push(sql`${contentAdminEntries.collectionId} IN (
      WITH RECURSIVE content_admin_folder_tree(id) AS (
        SELECT ${contentCollections.id} FROM ${contentCollections}
        WHERE ${contentCollections.orgId} = ${orgId} AND ${contentCollections.id} = ${filters.folderId}::uuid
        UNION
        SELECT child.id FROM ${contentCollections} AS child
        JOIN content_admin_folder_tree AS tree ON child.parent_id = tree.id
        WHERE child.org_id = ${orgId}
      )
      SELECT id FROM content_admin_folder_tree
    )`);
  }
  if (filters.q) {
    const pattern = `%${escapeLike(filters.q)}%`;
    conditions.push(
      sql`(${contentAdminEntries.searchVector} @@ websearch_to_tsquery('simple', ${filters.q}) OR ${contentAdminEntries.label} ILIKE ${pattern} ESCAPE '\\')`,
    );
  }
  if (position) {
    const id = position[1];
    const boundary = position[0];
    const isDesc = filters.direction === "desc";
    if (filters.sort === "relevance") {
      if (typeof boundary !== "number" || !Number.isFinite(boundary)) {
        throw new TypeError("relevance cursor position must be a finite number");
      }
      const rank = rankExpression(filters);
      conditions.push(
        isDesc
          ? sql`(${rank}, ${contentAdminEntries.documentId}) < (${boundary}::double precision, ${id}::uuid)`
          : sql`(${rank}, ${contentAdminEntries.documentId}) > (${boundary}::double precision, ${id}::uuid)`,
      );
    } else if (filters.sort === "type") {
      const boundaryType = String(boundary);
      conditions.push(
        isDesc
          ? sql`(${contentAdminEntries.type}, ${contentAdminEntries.documentId}) < (${boundaryType}::text, ${id}::uuid)`
          : sql`(${contentAdminEntries.type}, ${contentAdminEntries.documentId}) > (${boundaryType}::text, ${id}::uuid)`,
      );
    } else if (filters.sort === "label") {
      const boundaryLabel = String(boundary);
      conditions.push(
        isDesc
          ? sql`(${contentAdminEntries.label}, ${contentAdminEntries.documentId}) < (${boundaryLabel}::text, ${id}::uuid)`
          : sql`(${contentAdminEntries.label}, ${contentAdminEntries.documentId}) > (${boundaryLabel}::text, ${id}::uuid)`,
      );
    } else {
      const sortColumn =
        filters.sort === "updatedAt"
          ? contentAdminEntries.updatedAt
          : contentAdminEntries.createdAt;
      // Microseconds are carried as text because JS Date truncates Postgres timestamp precision to
      // milliseconds; the boundary is reconstructed without consulting the (possibly deleted or
      // moved) boundary row.
      const boundaryTimestamp = sql`(timestamptz 'epoch' + (${String(boundary)}::bigint * interval '1 microsecond'))`;
      conditions.push(
        isDesc
          ? sql`(${sortColumn}, ${contentAdminEntries.documentId}) < (${boundaryTimestamp}, ${id}::uuid)`
          : sql`(${sortColumn}, ${contentAdminEntries.documentId}) > (${boundaryTimestamp}, ${id}::uuid)`,
      );
    }
  }
  return and(...conditions) as SQL;
}

/** ORDER BY mirrors the keyset comparison exactly, including the unique id tie-breaker. */
export function contentAdminEntriesOrderBy(filters: ContentAdminEntryFilters): SQL[] {
  const id = contentAdminEntries.documentId;
  const isDesc = filters.direction === "desc";
  if (filters.sort === "relevance") {
    const rank = rankExpression(filters);
    if (!rank) throw new TypeError("relevance sort requires a non-empty q");
    return isDesc ? [desc(rank), desc(id)] : [asc(rank), asc(id)];
  }
  if (filters.sort === "type") {
    return isDesc
      ? [desc(contentAdminEntries.type), desc(id)]
      : [asc(contentAdminEntries.type), asc(id)];
  }
  if (filters.sort === "label") {
    return isDesc
      ? [desc(contentAdminEntries.label), desc(id)]
      : [asc(contentAdminEntries.label), asc(id)];
  }
  const sortColumn =
    filters.sort === "updatedAt" ? contentAdminEntries.updatedAt : contentAdminEntries.createdAt;
  return isDesc ? [desc(sortColumn), desc(id)] : [asc(sortColumn), asc(id)];
}

export function createPostgresContentAdminSearchStore(db: Database): ContentAdminSearchStore {
  return {
    async listEntries(
      orgId: string,
      filters: ContentAdminEntryFilters,
      page: ContentAdminSearchPage,
    ): Promise<ContentAdminEntryRow[]> {
      const rank = filters.sort === "relevance" ? rankExpression(filters) : null;
      const rows = await db
        .select({
          id: contentAdminEntries.documentId,
          type: contentAdminEntries.type,
          label: contentAdminEntries.label,
          status: contentAdminEntries.status,
          collectionId: contentAdminEntries.collectionId,
          createdAt: contentAdminEntries.createdAt,
          updatedAt: contentAdminEntries.updatedAt,
          cursorCreatedAt: sql<string>`((extract(epoch from ${contentAdminEntries.createdAt}) * 1000000)::bigint)::text`,
          cursorUpdatedAt: sql<string>`((extract(epoch from ${contentAdminEntries.updatedAt}) * 1000000)::bigint)::text`,
          cursorRank: rank ? sql<string>`(${rank})::text` : sql<string>`'0'::text`,
        })
        .from(contentAdminEntries)
        .innerJoin(
          documentTypes,
          and(
            eq(documentTypes.orgId, contentAdminEntries.orgId),
            eq(documentTypes.name, contentAdminEntries.type),
          ),
        )
        .where(contentAdminEntriesWhere(orgId, filters, page.position))
        .orderBy(...contentAdminEntriesOrderBy(filters))
        .limit(page.limit + 1);
      return rows.map((row) => {
        const { cursorRank, ...rest } = row;
        return { ...rest, collectionId: row.collectionId ?? null, rank: Number(cursorRank) };
      });
    },
  };
}
