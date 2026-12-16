import type { ContentAdminEntryDto } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import type { ContentEntriesPageQuery } from "../../../documents/content-entries";
import { CursorPager } from "../../../lib/pagination";
import { type ContentListFilters, contentEntriesPagerQuery } from "./content-admin-url";

function row(index: number): ContentAdminEntryDto {
  return {
    id: `e${index}`,
    type: "page",
    label: `Entry ${index}`,
    status: "draft",
    collectionId: null,
    createdAt: "2026-12-16T10:00:00.000Z",
    updatedAt: "2026-12-16T10:00:00.000Z",
  };
}

function filters(overrides: Partial<ContentListFilters> = {}): ContentListFilters {
  return {
    q: "",
    types: [],
    status: "",
    folder: "",
    sort: "updated_desc",
    pageSize: 50,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

describe("Content entries list pager state", () => {
  it("uses the shared pager's first-page/Next/Previous cursors and resets to page one on filter change", async () => {
    const calls: {
      query: ContentEntriesPageQuery;
      cursor: string | null;
      signal: AbortSignal;
      response: ReturnType<
        typeof deferred<{ items: ContentAdminEntryDto[]; nextCursor: string | null }>
      >;
    }[] = [];
    const pager = new CursorPager<ContentAdminEntryDto, ContentEntriesPageQuery>({
      query: {},
      fetchPage: ({ query, cursor, signal }) => {
        const response = deferred<{ items: ContentAdminEntryDto[]; nextCursor: string | null }>();
        calls.push({ query, cursor, signal, response });
        return response.promise;
      },
    });

    const first = pager.setQuery(contentEntriesPagerQuery(filters()));
    expect(calls[0]?.cursor).toBeNull();
    calls[0]?.response.resolve({ items: [row(1)], nextCursor: "cursor-a" });
    await first;
    expect(pager.getState().pageIndex).toBe(0);
    expect(pager.getState().nextCursor).toBe("cursor-a");

    const next = pager.next();
    expect(calls[1]?.cursor).toBe("cursor-a");
    calls[1]?.response.resolve({ items: [row(2)], nextCursor: "cursor-b" });
    await next;
    expect(pager.getState().pageIndex).toBe(1);
    expect(pager.getState().previousCursors).toEqual([null]);

    // A filter change is a new query: cursor history disappears and the request starts at page one.
    const changed = pager.setQuery(
      contentEntriesPagerQuery(filters({ types: ["page"], status: "published", sort: "type_asc" })),
    );
    expect(calls[2]?.cursor).toBeNull();
    expect(calls[2]?.query).toEqual({
      types: ["page"],
      status: "published",
      sort: "type",
      direction: "asc",
      limit: 50,
    });
    expect(pager.getState().items).toEqual([]);
    expect(pager.getState().previousCursors).toEqual([]);
    expect(pager.getState().pageIndex).toBe(0);
    calls[2]?.response.resolve({ items: [row(3)], nextCursor: null });
    await changed;
    expect(pager.getState().items.map((item) => item.id)).toEqual(["e3"]);

    pager.dispose();
  });

  it("discards a late response from an older filter/search query", async () => {
    const calls: {
      query: ContentEntriesPageQuery;
      signal: AbortSignal;
      response: ReturnType<
        typeof deferred<{ items: ContentAdminEntryDto[]; nextCursor: string | null }>
      >;
    }[] = [];
    const pager = new CursorPager<ContentAdminEntryDto, ContentEntriesPageQuery>({
      query: {},
      fetchPage: ({ query, signal }) => {
        const response = deferred<{ items: ContentAdminEntryDto[]; nextCursor: string | null }>();
        calls.push({ query, signal, response });
        return response.promise;
      },
    });

    const stale = pager.setQuery(contentEntriesPagerQuery(filters({ q: "shoe" })));
    const fresh = pager.setQuery(contentEntriesPagerQuery(filters({ q: "sneaker" })));
    expect(calls[0]?.signal.aborted).toBe(true);
    calls[1]?.response.resolve({ items: [row(2)], nextCursor: null });
    await fresh;
    expect(pager.getState().items.map((item) => item.id)).toEqual(["e2"]);

    // The older request lands after the newer one; the generation guard must keep it out.
    calls[0]?.response.resolve({ items: [row(1)], nextCursor: "stale-cursor" });
    await stale;
    expect(pager.getState().items.map((item) => item.id)).toEqual(["e2"]);
    expect(pager.getState().query.q).toBe("sneaker");
    expect(pager.getState().nextCursor).toBeNull();

    pager.dispose();
  });

  it("resets to page one when only the page size changes", async () => {
    const calls: { query: ContentEntriesPageQuery; cursor: string | null }[] = [];
    const pager = new CursorPager<ContentAdminEntryDto, ContentEntriesPageQuery>({
      query: {},
      fetchPage: ({ query, cursor }) => {
        calls.push({ query, cursor });
        return Promise.resolve({
          items: [row(calls.length)],
          nextCursor: calls.length === 1 ? "cursor-a" : null,
        });
      },
    });
    await pager.setQuery(contentEntriesPagerQuery(filters()));
    await pager.next();
    expect(pager.getState().pageIndex).toBe(1);

    await pager.setQuery(contentEntriesPagerQuery(filters({ pageSize: 25 })));
    expect(calls[2]?.cursor).toBeNull();
    expect(calls[2]?.query.limit).toBe(25);
    expect(pager.getState().pageIndex).toBe(0);
    expect(pager.getState().previousCursors).toEqual([]);
    pager.dispose();
  });
});
