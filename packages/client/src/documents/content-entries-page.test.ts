import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  contentEntriesPageUrl,
  listContentEntriesPage,
  parseContentEntriesPage,
} from "./content-entries";

const ENTRY = {
  id: "4f1a698b-da6a-4cc4-84eb-024fe80148b9",
  type: "product",
  label: "Blue sneakers",
  status: "published",
  collectionId: null,
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
};

const FOLDER = "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9";

function params(url: string): URLSearchParams {
  return new URL(url, "http://noname.invalid").searchParams;
}

describe("admin content entries client wire", () => {
  beforeEach(() => {
    vi.stubGlobal("document", { cookie: "" });
    vi.stubGlobal("sessionStorage", {
      getItem: () => null,
      setItem: () => undefined,
      removeItem: () => undefined,
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("builds the first-page URL with shared pagination fields and deterministic filters", () => {
    const url = contentEntriesPageUrl({
      q: "  blue shoes  ",
      types: ["product", "page", "product"],
      status: "published",
      folder: FOLDER,
      sort: "type",
      direction: "asc",
      limit: 50,
    });
    const parsed = new URL(url, "http://noname.invalid");
    expect(parsed.pathname).toBe("/api/admin/content/entries");
    const search = parsed.searchParams;
    expect(search.get("q")).toBe("blue shoes");
    expect(search.get("type")).toBe("page,product");
    expect(search.get("status")).toBe("published");
    expect(search.get("folder")).toBe(FOLDER);
    expect(search.get("sort")).toBe("type");
    expect(search.get("direction")).toBe("asc");
    expect(search.get("limit")).toBe("50");
    expect(search.has("cursor")).toBe(false);
    expect(search.has("offset")).toBe(false);
  });

  it("adds nextCursor only for a following page and omits null/empty filters", () => {
    expect(params(contentEntriesPageUrl({})).has("limit")).toBe(false);
    expect(params(contentEntriesPageUrl({ q: "   " })).has("q")).toBe(false);
    expect(params(contentEntriesPageUrl({ types: [] })).has("type")).toBe(false);
    const next = params(contentEntriesPageUrl({ cursor: "pc1.test.token", limit: 25 }));
    expect(next.get("cursor")).toBe("pc1.test.token");
    expect(next.get("limit")).toBe("25");
  });

  it("parses the strict slim page and rejects total/data/extra fields", () => {
    expect(parseContentEntriesPage({ items: [ENTRY], nextCursor: null })).toEqual({
      items: [ENTRY],
      nextCursor: null,
    });
    for (const value of [
      { items: [ENTRY], nextCursor: null, total: 1 },
      { items: [ENTRY], nextCursor: null, hasMore: true },
      { items: [{ ...ENTRY, data: { title: "not slim" } }], nextCursor: null },
    ]) {
      expect(() => parseContentEntriesPage(value)).toThrow();
    }
  });

  it("fetches and parses a typed page with the shared pager's AbortSignal", async () => {
    const calls: Array<{
      url: string;
      method: string;
      signal: AbortSignal | null | undefined;
    }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, method: (init.method ?? "GET").toUpperCase(), signal: init.signal });
        return new Response(
          JSON.stringify({ data: { items: [ENTRY], nextCursor: "pc1.test.next" } }),
          { status: 200 },
        );
      }),
    );
    const controller = new AbortController();
    const page = await listContentEntriesPage(
      {
        q: "shoe",
        types: ["page", "product"],
        locale: "fr-CA",
        limit: 25,
        cursor: "pc1.test.cursor",
      },
      { signal: controller.signal },
    );
    expect(page).toEqual({ items: [ENTRY], nextCursor: "pc1.test.next" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.method).toBe("GET");
    expect(calls[0]?.signal).toBe(controller.signal);
    const search = params(calls[0]?.url ?? "");
    expect(search.get("q")).toBe("shoe");
    expect(search.get("type")).toBe("page,product");
    expect(search.get("locale")).toBe("fr-CA");
    expect(search.get("limit")).toBe("25");
    expect(search.get("cursor")).toBe("pc1.test.cursor");
  });
});
