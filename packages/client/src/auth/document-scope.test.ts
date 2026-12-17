// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchScopeCollections } from "./document-scope";

vi.mock("./org", () => ({ requireStoreSlug: () => "yogastore" }));

const fetchMock = vi.fn();

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("fetchScopeCollections", () => {
  it("requests exactly one server page with q and the cursor, preserving nextCursor", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        data: {
          items: [{ id: "col-2", slug: "marketing", label: "Marketing", parentId: null }],
          nextCursor: "page-2",
        },
      }),
    );

    const page = await fetchScopeCollections({ q: "  marketing ", limit: 25, cursor: "page-1" });
    expect(page).toEqual({
      items: [{ id: "col-2", slug: "marketing", label: "Marketing", parentId: null }],
      nextCursor: "page-2",
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.pathname).toBe("/api/auth/yogastore/scope/collections");
    expect(url.searchParams.get("q")).toBe("marketing");
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.get("cursor")).toBe("page-1");
  });

  it("omits blank search text and does not chase the returned nextCursor", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: { items: [], nextCursor: "still-more" } }));

    const page = await fetchScopeCollections({ q: "   " });
    expect(page.nextCursor).toBe("still-more");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(String(fetchMock.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.searchParams.has("q")).toBe(false);
    expect(url.searchParams.has("cursor")).toBe(false);
  });
});
