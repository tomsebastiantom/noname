import type {
  ContentAdminEntryFilters,
  ContentAdminEntryRow,
  ContentAdminSearchPage,
  ContentAdminSearchStore,
} from "../../kernel/documents/ports";

export interface MemoryAdminRow extends ContentAdminEntryRow {
  searchText?: string;
}

export interface MemoryAdminRowInput {
  id: string;
  type?: string;
  label?: string;
  status?: ContentAdminEntryRow["status"];
  collectionId?: string | null;
  /** Optional cursor microseconds; defaults to the timestamp's millisecond precision * 1000. */
  cursorUpdatedAt?: string;
  cursorCreatedAt?: string;
  rank?: number;
  updatedAt?: string;
  createdAt?: string;
  searchText?: string;
}

export function adminRow(input: MemoryAdminRowInput): MemoryAdminRow {
  const updatedAt = new Date(input.updatedAt ?? "2026-12-16T00:00:00.000Z");
  const createdAt = new Date(input.createdAt ?? "2026-12-16T00:00:00.000Z");
  return {
    id: input.id,
    type: input.type ?? "page",
    label: input.label ?? `Label ${input.id}`,
    status: input.status ?? "draft",
    collectionId: input.collectionId ?? null,
    createdAt,
    updatedAt,
    cursorCreatedAt: input.cursorCreatedAt ?? (BigInt(createdAt.getTime()) * 1000n).toString(),
    cursorUpdatedAt: input.cursorUpdatedAt ?? (BigInt(updatedAt.getTime()) * 1000n).toString(),
    rank: input.rank ?? 0,
    searchText: input.searchText ?? "",
  };
}

function compareBig(a: string, b: string): number {
  const left = BigInt(a);
  const right = BigInt(b);
  return left < right ? -1 : left > right ? 1 : 0;
}

function compareKey(
  a: MemoryAdminRow,
  b: MemoryAdminRow,
  sort: ContentAdminEntryFilters["sort"],
): number {
  if (sort === "updatedAt") return compareBig(a.cursorUpdatedAt, b.cursorUpdatedAt);
  if (sort === "createdAt") return compareBig(a.cursorCreatedAt, b.cursorCreatedAt);
  if (sort === "type") return a.type < b.type ? -1 : a.type > b.type ? 1 : 0;
  return a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0;
}

function compareRows(
  a: MemoryAdminRow,
  b: MemoryAdminRow,
  filters: ContentAdminEntryFilters,
): number {
  const primary = compareKey(a, b, filters.sort);
  const ascending = primary !== 0 ? primary : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  return filters.direction === "desc" ? -ascending : ascending;
}

function pastPosition(
  row: MemoryAdminRow,
  filters: ContentAdminEntryFilters,
  position: NonNullable<ContentAdminSearchPage["position"]>,
): boolean {
  const [boundaryKey, boundaryId] = position;
  let primary: number;
  if (filters.sort === "updatedAt" || filters.sort === "createdAt" || filters.sort === "type") {
    const key =
      filters.sort === "updatedAt"
        ? row.cursorUpdatedAt
        : filters.sort === "createdAt"
          ? row.cursorCreatedAt
          : row.type;
    primary = key < String(boundaryKey) ? -1 : key > String(boundaryKey) ? 1 : 0;
  } else {
    primary = row.rank < Number(boundaryKey) ? -1 : row.rank > Number(boundaryKey) ? 1 : 0;
  }
  const full = primary !== 0 ? primary : row.id < boundaryId ? -1 : row.id > boundaryId ? 1 : 0;
  return filters.direction === "desc" ? full < 0 : full > 0;
}

/**
 * A tiny test-only store with the same keyset comparison the SQL row comparison expresses. It
 * lets the service/HTTP tests walk real pages across timestamp ties and head inserts without a
 * live database; the adapter test separately pins the rendered SQL for those same predicates.
 */
export function memoryContentAdminStore(seed: readonly MemoryAdminRow[] = []) {
  const rows: MemoryAdminRow[] = [...seed];
  const calls: Array<{
    orgId: string;
    filters: ContentAdminEntryFilters;
    page: ContentAdminSearchPage;
  }> = [];
  const store: ContentAdminSearchStore = {
    async listEntries(orgId, filters, page) {
      calls.push({ orgId, filters, page });
      const q = filters.q?.toLowerCase();
      const matching = rows
        .filter((row) => row.status === filters.status || !filters.status)
        .filter((row) => filters.types.length === 0 || filters.types.includes(row.type))
        .filter((row) => !filters.folderId || row.collectionId === filters.folderId)
        .filter(
          (row) =>
            !q ||
            row.label.toLowerCase().includes(q) ||
            (row.searchText ?? "").toLowerCase().includes(q),
        )
        .filter((row) => !page.position || pastPosition(row, filters, page.position))
        .sort((a, b) => compareRows(a, b, filters));
      return matching.slice(0, page.limit + 1);
    },
  };
  return { store, rows, calls };
}
