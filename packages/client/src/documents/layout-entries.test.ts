import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchDataParsed } = vi.hoisted(() => ({ apiFetchDataParsed: vi.fn() }));
vi.mock("../lib/api", () => ({ apiFetchDataParsed, apiFetchVoid: vi.fn() }));

import { listLayoutSummariesPage, layoutListPageUrl } from "./layout-entries";

function layout(key: string, status: "draft" | "published") {
  return {
    id: `${key}-${status}`,
    orgId: "org-1",
    type: "layout",
    key,
    segment: "default",
    environment: "live",
    version: 1,
    schemaVersion: 1,
    snapshotId: null,
    status,
    revision: 1,
    baseVersion: null,
    collectionId: null,
    data: { spec: { root: "", elements: {} }, contentRef: null },
    meta: {},
    createdAt: "2026-12-16T00:00:00.000Z",
    updatedAt: "2026-12-16T00:00:00.000Z",
  };
}

beforeEach(() => {
  apiFetchDataParsed.mockReset();
});

describe("layout selector pages", () => {
  it("keeps the server nextCursor and dedupes a template within the page (draft wins)", async () => {
    apiFetchDataParsed.mockResolvedValue({
      items: [layout("zeta", "published"), layout("alpha", "published"), layout("zeta", "draft")],
      nextCursor: "next-page",
    });

    const page = await listLayoutSummariesPage({ q: "za", limit: 25 });

    expect(page.nextCursor).toBe("next-page");
    expect(page.items.map((row) => row.templateName)).toEqual(["alpha", "zeta"]);
    expect(page.items.find((row) => row.templateName === "zeta")?.status).toBe("draft");
    expect(apiFetchDataParsed).toHaveBeenCalledTimes(1);
    const url = new URL(String(apiFetchDataParsed.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.pathname).toBe("/api/documents/layout");
    expect(url.searchParams.get("limit")).toBe("25");
    expect(url.searchParams.get("q")).toBe("za");
    expect(url.searchParams.get("cursor")).toBeNull();
  });

  it("forwards a continuation cursor and the search query to the same page endpoint", async () => {
    apiFetchDataParsed.mockResolvedValue({ items: [layout("beta", "published")], nextCursor: null });

    await listLayoutSummariesPage({ q: "be", limit: 25, cursor: "next-page" });

    const url = new URL(String(apiFetchDataParsed.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.searchParams.get("q")).toBe("be");
    expect(url.searchParams.get("cursor")).toBe("next-page");
    expect(layoutListPageUrl({ q: " be " })).toContain("q=be");
  });
});
