import type { CursorPage } from "@noname/contracts";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { buildPageUrl, type CursorPageFetch, CursorPager, parseCursorPage } from "./pagination";

type Row = { id: string };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("buildPageUrl", () => {
  it("omits cursor and limit on the first page and preserves filters", () => {
    expect(buildPageUrl("/api/workflows/runs", {}, { workflowId: "wf-1", status: "waiting" })).toBe(
      "/api/workflows/runs?workflowId=wf-1&status=waiting",
    );
  });

  it("appends limit and cursor after domain filters and keeps false/0/empty-string values", () => {
    expect(
      buildPageUrl(
        "/api/workflows/runs?existing=1&limit=999&cursor=stale",
        { limit: 50, cursor: "pc1.k1.opaque" },
        { workflowId: "wf-1", status: null, archived: false, page: 0, q: "" },
      ),
    ).toBe(
      "/api/workflows/runs?existing=1&workflowId=wf-1&archived=false&page=0&q=&limit=50&cursor=pc1.k1.opaque",
    );
  });

  it("does not let filters override the standard page parameters", () => {
    expect(
      buildPageUrl("/api/x", { cursor: "real" }, { limit: 999, cursor: "fake", q: "hi" }),
    ).toBe("/api/x?q=hi&cursor=real");
  });

  it("keeps an absolute URL absolute", () => {
    expect(buildPageUrl("https://example.test/api/x?limit=9", { limit: 5 }, { q: "a" })).toBe(
      "https://example.test/api/x?q=a&limit=5",
    );
  });

  it("rejects invalid limits and cursors before they reach the URL", () => {
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      expect(() => buildPageUrl("/api/x", { limit })).toThrow(RangeError);
    }
    expect(() => buildPageUrl("/api/x", { cursor: "" })).toThrow(RangeError);
  });
});

describe("parseCursorPage", () => {
  const itemSchema = z.object({ id: z.string() });

  it("parses the common cursor page shape", () => {
    expect(parseCursorPage(itemSchema, { items: [{ id: "a" }], nextCursor: "next" })).toEqual({
      items: [{ id: "a" }],
      nextCursor: "next",
    });
    expect(parseCursorPage(itemSchema, { items: [], nextCursor: null })).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  it("rejects stale page metadata and drifted items", () => {
    expect(() => parseCursorPage(itemSchema, { items: [], nextCursor: null, total: 10 })).toThrow();
    expect(() =>
      parseCursorPage(itemSchema, { items: [], nextCursor: null, hasMore: true }),
    ).toThrow();
    expect(() => parseCursorPage(itemSchema, { items: [{ id: 7 }], nextCursor: null })).toThrow();
  });
});

describe("CursorPager", () => {
  const pages: Record<string, CursorPage<Row>> = {
    first: { items: [{ id: "a" }], nextCursor: "c1" },
    c1: { items: [{ id: "b" }], nextCursor: "c2" },
    c2: { items: [{ id: "c" }], nextCursor: null },
  };

  it("paginates Next by nextCursor and Previous from stored cursor history", async () => {
    const fetcher = vi.fn(
      async (request: CursorPageFetch<{ status: string }>) => pages[request.cursor ?? "first"]!,
    );
    const pager = new CursorPager<Row, { status: string }>({
      query: { status: "all" },
      fetchPage: fetcher,
      limit: 2,
    });

    await pager.loadFirst();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "a" }],
      nextCursor: "c1",
      currentCursor: null,
      previousCursors: [],
      pageIndex: 0,
      loading: false,
      refreshing: false,
      error: null,
    });
    expect(fetcher.mock.calls[0]?.[0]).toMatchObject({ cursor: null, limit: 2 });

    await pager.next();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "b" }],
      nextCursor: "c2",
      currentCursor: "c1",
      previousCursors: [null],
      pageIndex: 1,
    });
    expect(fetcher.mock.calls[1]?.[0]).toMatchObject({ cursor: "c1", limit: 2 });

    await pager.next();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "c" }],
      nextCursor: null,
      currentCursor: "c2",
      previousCursors: [null, "c1"],
      pageIndex: 2,
    });
    expect(await pager.next()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(3);

    await pager.previous();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "b" }],
      nextCursor: "c2",
      currentCursor: "c1",
      previousCursors: [null],
      pageIndex: 1,
    });
    expect(fetcher.mock.calls[3]?.[0]).toMatchObject({ cursor: "c1" });

    await pager.previous();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "a" }],
      nextCursor: "c1",
      currentCursor: null,
      previousCursors: [],
      pageIndex: 0,
    });
    expect(fetcher.mock.calls[4]?.[0]).toMatchObject({ cursor: null });
    expect(await pager.previous()).toBe(false);
  });

  it("handles an empty/final page with a null nextCursor", async () => {
    const fetcher = vi.fn(async () => ({ items: [], nextCursor: null }));
    const pager = new CursorPager<Row, { status: string }>({
      query: { status: "none" },
      fetchPage: fetcher,
    });
    expect(await pager.loadFirst()).toBe(true);
    expect(pager.getState()).toMatchObject({
      items: [],
      nextCursor: null,
      currentCursor: null,
      previousCursors: [],
      loading: false,
      error: null,
    });
    expect(await pager.next()).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("resets history on query change and ignores a stale response after abort", async () => {
    const requests: Array<{
      request: CursorPageFetch<{ status?: string }>;
      deferred: ReturnType<typeof deferred<CursorPage<Row>>>;
    }> = [];
    const fetcher = vi.fn((request: CursorPageFetch<{ status?: string }>) => {
      const pending = deferred<CursorPage<Row>>();
      requests.push({ request, deferred: pending });
      return pending.promise;
    });
    const pager = new CursorPager<Row, { status?: string }>({ query: {}, fetchPage: fetcher });

    const first = pager.loadFirst();
    expect(pager.getState().loading).toBe(true);
    requests[0]!.deferred.resolve({ items: [{ id: "a" }], nextCursor: "next-1" });
    expect(await first).toBe(true);
    const firstNext = pager.next();
    expect(requests[1]?.request.cursor).toBe("next-1");
    requests[1]!.deferred.resolve({ items: [{ id: "b" }], nextCursor: "next-2" });
    expect(await firstNext).toBe(true);
    expect(pager.getState().previousCursors).toEqual([null]);

    const staleNext = pager.next();
    expect(requests[2]?.request.cursor).toBe("next-2");
    const changed = pager.setQuery({ status: "failed" });
    expect(requests[2]?.request.signal.aborted).toBe(true);
    expect(requests[3]?.request.cursor).toBeNull();
    expect(requests[3]?.request.query).toEqual({ status: "failed" });
    expect(pager.getState()).toMatchObject({
      query: { status: "failed" },
      items: [],
      nextCursor: null,
      previousCursors: [],
      pageIndex: 0,
      loading: true,
      error: null,
    });

    requests[2]!.deferred.resolve({ items: [{ id: "stale" }], nextCursor: "stale-next" });
    expect(await staleNext).toBe(false);
    expect(pager.getState().items).toEqual([]);
    expect(pager.getState().loading).toBe(true);

    requests[3]!.deferred.resolve({ items: [{ id: "fresh" }], nextCursor: null });
    expect(await changed).toBe(true);
    expect(pager.getState()).toMatchObject({
      items: [{ id: "fresh" }],
      nextCursor: null,
      currentCursor: null,
      previousCursors: [],
      pageIndex: 0,
      loading: false,
      refreshing: false,
      error: null,
    });
    expect(await pager.previous()).toBe(false);
  });

  it("treats an equal query (regardless of object key order) as no change", async () => {
    const fetcher = vi.fn(async (_request: CursorPageFetch<{ status: string; sort: string }>) => ({
      items: [{ id: "a" }],
      nextCursor: null,
    }));
    const pager = new CursorPager<Row, { status: string; sort: string }>({
      query: { status: "failed", sort: "newest" },
      fetchPage: fetcher,
    });
    await pager.loadFirst();
    expect(await pager.setQuery({ sort: "newest", status: "failed" })).toBe(false);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(await pager.setQuery({ sort: "relevance", status: "failed" })).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1]?.[0]).toMatchObject({
      query: { sort: "relevance", status: "failed" },
      cursor: null,
    });
  });

  it("keeps current items/history on failure and exposes loading/refreshing/error state", async () => {
    const pending = deferred<CursorPage<Row>>();
    let call = 0;
    const fetcher = vi.fn(async () => {
      call += 1;
      if (call === 1) return { items: [{ id: "a" }], nextCursor: "c1" };
      if (call === 2) return pending.promise;
      if (call === 3) throw new Error("next failed");
      return { items: [], nextCursor: null };
    });
    const pager = new CursorPager<Row, { status: string }>({
      query: { status: "all" },
      fetchPage: fetcher,
    });
    await pager.loadFirst();

    const refreshing = pager.reload();
    expect(pager.getState()).toMatchObject({
      items: [{ id: "a" }],
      nextCursor: "c1",
      loading: true,
      refreshing: true,
      error: null,
    });
    pending.resolve({ items: [{ id: "a2" }], nextCursor: "c1b" });
    expect(await refreshing).toBe(true);
    expect(pager.getState()).toMatchObject({
      items: [{ id: "a2" }],
      nextCursor: "c1b",
      loading: false,
      refreshing: false,
    });

    expect(await pager.next()).toBe(false);
    expect(pager.getState()).toMatchObject({
      items: [{ id: "a2" }],
      nextCursor: "c1b",
      currentCursor: null,
      previousCursors: [],
      loading: false,
      refreshing: false,
    });
    expect(pager.getState().error).toBeInstanceOf(Error);
    expect((pager.getState().error as Error).message).toBe("next failed");
  });

  it("loads an optional total in the same generation and ignores a stale count", async () => {
    const pageRequests: Array<ReturnType<typeof deferred<CursorPage<Row>>>> = [];
    const totalRequests: Array<ReturnType<typeof deferred<number>>> = [];
    const fetchTotal = vi.fn(
      (_request: { query: { q: string }; signal: AbortSignal }) => {
        const pending = deferred<number>();
        totalRequests.push(pending);
        return pending.promise;
      },
    );
    const pager = new CursorPager<Row, { q: string }>({
      query: { q: "a" },
      fetchPage: async () => {
        const pending = deferred<CursorPage<Row>>();
        pageRequests.push(pending);
        return pending.promise;
      },
      fetchTotal,
    });

    const first = pager.setQuery({ q: "a" });
    pageRequests[0]!.resolve({ items: [{ id: "a" }], nextCursor: null });
    totalRequests[0]!.resolve(10);
    await expect(first).resolves.toBe(true);
    expect(pager.getState().total).toBe(10);
    expect(fetchTotal).toHaveBeenCalledTimes(1);
    expect(fetchTotal.mock.calls[0]?.[0].query).toEqual({ q: "a" });

    const fresh = pager.setQuery({ q: "b" });
    const stale = pager.setQuery({ q: "c" });
    pageRequests[1]!.resolve({ items: [{ id: "stale" }], nextCursor: null });
    totalRequests[1]!.resolve(999);
    pageRequests[2]!.resolve({ items: [{ id: "fresh" }], nextCursor: null });
    totalRequests[2]!.resolve(2);

    await expect(fresh).resolves.toBe(false);
    await expect(stale).resolves.toBe(true);
    expect(pager.getState()).toMatchObject({
      query: { q: "c" },
      items: [{ id: "fresh" }],
      total: 2,
    });
  });
});
