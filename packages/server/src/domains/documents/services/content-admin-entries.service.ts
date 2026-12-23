import type { ContentAdminEntriesPageDto, ContentAdminEntryDto } from "@noname/contracts";
import type {
  ContentAdminCursorPosition,
  ContentAdminDirection,
  ContentAdminEntryRow,
  ContentAdminSearchStore,
  ContentAdminSort,
  DocumentStatus,
} from "../../../kernel/documents/ports";
import {
  type CursorCodec,
  type CursorPosition,
  cursorCodecFromEnv,
  InvalidCursorError,
  pageCursorFingerprint,
  pageFromRows,
} from "../../../kernel/http/pagination";

/** Stable collection kind for opaque admin-content cursors. */
export const CONTENT_ADMIN_ENTRIES_CURSOR_KIND = "content.admin.entries";

/** Normalised filter/search/sort passed to the store and fingerprinted into the cursor. */
export interface ContentAdminEntriesFilter {
  q: string | null;
  types: readonly string[];
  status: DocumentStatus | null;
  folderId: string | null;
  locale: string | null;
  sort: ContentAdminSort;
  direction: ContentAdminDirection;
}

/**
 * Canonical cursor binding: every filter, the search text and the effective sort+direction.
 * `limit` and `cursor` are deliberately absent (limit may change between pages; a cursor cannot
 * include itself). An equivalent type list in another order normalises to the same fingerprint.
 */
export function contentAdminEntriesFingerprint(filter: ContentAdminEntriesFilter): string {
  return pageCursorFingerprint({
    filters: {
      q: filter.q,
      // Type order is not semantically meaningful (the filter is an OR list); sort/dedupe so
      // equivalent requests share a cursor binding.
      types: [...new Set(filter.types)].sort(),
      status: filter.status,
      folderId: filter.folderId,
      locale: filter.locale,
    },
    sort: `${filter.sort}:${filter.direction}`,
  });
}

const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The codec authenticates the position tuple but treats it as opaque primitives; this collection
 * owns `[sortKey, id]` and refuses a wrong shape as a malformed cursor instead of letting a bad
 * cast reach Postgres as a 500.
 */
export function assertContentAdminCursorPosition(
  sort: ContentAdminSort,
  raw: readonly unknown[],
): ContentAdminCursorPosition {
  if (raw.length !== 2) throw new InvalidCursorError("malformed");
  const [key, id] = raw;
  if (typeof id !== "string" || !UUID_SHAPE.test(id)) {
    throw new InvalidCursorError("malformed");
  }
  if (sort === "relevance") {
    if (typeof key !== "number" || !Number.isFinite(key) || key < 0) {
      throw new InvalidCursorError("malformed");
    }
    return [key, id] as const;
  }
  if (sort === "type") {
    if (typeof key !== "string" || key.length > 1024 || !/^[a-z0-9_]+$/.test(key)) {
      throw new InvalidCursorError("malformed");
    }
    return [key, id] as const;
  }
  if (sort === "label") {
    // Labels are schema-derived display names: arbitrary text, bounded by the projection column.
    if (typeof key !== "string" || key.length > 4096) {
      throw new InvalidCursorError("malformed");
    }
    return [key, id] as const;
  }
  // updatedAt / createdAt: Postgres microseconds since the Unix epoch, carried as decimal text so
  // microsecond precision survives the JS number/Date boundary.
  if (typeof key !== "string" || !/^\d{1,20}$/.test(key)) {
    throw new InvalidCursorError("malformed");
  }
  return [key, id] as const;
}

function rowPosition(row: ContentAdminEntryRow, sort: ContentAdminSort): CursorPosition {
  if (sort === "relevance") return [row.rank, row.id] as const;
  if (sort === "type") return [row.type, row.id] as const;
  if (sort === "label") return [row.label, row.id] as const;
  if (sort === "updatedAt") return [row.cursorUpdatedAt, row.id] as const;
  return [row.cursorCreatedAt, row.id] as const;
}

function toDto(row: ContentAdminEntryRow): ContentAdminEntryDto {
  return {
    id: row.id,
    type: row.type,
    label: row.label,
    status: row.status,
    collectionId: row.collectionId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export interface ContentAdminEntriesService {
  /** The same deployment codec the HTTP parser uses; lazily resolved from env without a hardcoded key. */
  codec(): CursorCodec;
  list(
    orgId: string,
    filter: ContentAdminEntriesFilter,
    page: { limit: number; position: ContentAdminCursorPosition | null },
  ): Promise<ContentAdminEntriesPageDto>;
}

export function createContentAdminEntriesService(
  store: ContentAdminSearchStore,
  options: { cursorCodec?: CursorCodec } = {},
): ContentAdminEntriesService {
  let processCodec: CursorCodec | null = null;
  const resolveCodec = (): CursorCodec => {
    if (options.cursorCodec) return options.cursorCodec;
    if (!processCodec) processCodec = cursorCodecFromEnv();
    return processCodec;
  };
  return {
    codec: resolveCodec,
    async list(orgId, filter, page) {
      // The store returns at most `limit + 1`; the extra row is what makes nextCursor factual.
      const rows = await store.listEntries(orgId, filter, page);
      const items = rows.length <= page.limit ? rows : rows.slice(0, page.limit);
      if (rows.length <= page.limit) {
        return { items: items.map(toDto), nextCursor: null };
      }
      const built = pageFromRows(rows, page.limit, (row) => rowPosition(row, filter.sort), {
        codec: resolveCodec(),
        kind: CONTENT_ADMIN_ENTRIES_CURSOR_KIND,
        fingerprint: contentAdminEntriesFingerprint(filter),
      });
      return { items: built.items.map(toDto), nextCursor: built.nextCursor };
    },
  };
}
