import { validateLayoutSpec } from "@noname/layout-defaults";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { apiFetchDataParsed } = vi.hoisted(() => ({ apiFetchDataParsed: vi.fn() }));
vi.mock("../lib/api", () => ({ apiFetchDataParsed, apiFetchVoid: vi.fn() }));

import {
  createBlankLayoutSpec,
  createLayoutDraft,
  isValidLayoutTemplateName,
  layoutEditorPath,
  layoutListPageUrl,
  layoutSegmentFromSearch,
  listLayoutSummariesPage,
  normalizeLayoutSegment,
  normalizeLayoutTemplateName,
} from "./layout-entries";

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
    apiFetchDataParsed.mockResolvedValue({
      items: [layout("beta", "published")],
      nextCursor: null,
    });

    await listLayoutSummariesPage({ q: "be", limit: 25, cursor: "next-page" });

    const url = new URL(String(apiFetchDataParsed.mock.calls[0]?.[0]), "http://noname.invalid");
    expect(url.searchParams.get("q")).toBe("be");
    expect(url.searchParams.get("cursor")).toBe("next-page");
    expect(layoutListPageUrl({ q: " be " })).toContain("q=be");
  });
});

describe("new layout draft", () => {
  it("normalizes the template name and keeps a typed invalid name invalid", () => {
    expect(normalizeLayoutTemplateName("  Home Page ")).toBe("home-page");
    expect(isValidLayoutTemplateName("home-page")).toBe(true);
    expect(isValidLayoutTemplateName("Home Page")).toBe(false);
    expect(normalizeLayoutSegment("   ")).toBe("default");
    expect(normalizeLayoutSegment(" vip ")).toBe("vip");
  });

  it("starts with a catalogue-valid blank spec and opens the matching segment editor", () => {
    const spec = createBlankLayoutSpec();
    expect(validateLayoutSpec(spec)).toEqual({ ok: true });
    expect(layoutEditorPath("home")).toBe("/admin/layout/home");
    expect(layoutEditorPath("home", "default")).toBe("/admin/layout/home");
    expect(layoutEditorPath("home", "vip")).toBe("/admin/layout/home?segment=vip");
    expect(layoutSegmentFromSearch("?segment=vip", "default")).toBe("vip");
    expect(layoutSegmentFromSearch("", "")).toBe("default");
  });

  it("POSTs the normalized draft body and returns the created row", async () => {
    apiFetchDataParsed.mockResolvedValue(layout("home-page", "draft"));

    const created = await createLayoutDraft({ templateName: " Home Page ", segment: "  " });

    expect(created.key).toBe("home-page");
    const [url, , init] = apiFetchDataParsed.mock.calls[0] ?? [];
    expect(url).toBe("/api/documents/layout");
    expect(init.method).toBe("POST");
    expect(init.headers["Content-Type"]).toBe("application/json");
    expect(init.headers["X-Client-Id"]).toEqual(expect.any(String));
    const body = JSON.parse(String(init.body)) as {
      templateName: string;
      segment: string;
      spec: Record<string, unknown>;
    };
    expect(body.templateName).toBe("home-page");
    expect(body.segment).toBe("default");
    expect(body.spec).toEqual(createBlankLayoutSpec());
  });

  it("surfaces the typed API failure instead of pretending the draft was created", async () => {
    const failure = Object.assign(new Error("A layout already exists for home-page (default)"), {
      name: "ApiFailureError",
      code: "CONFLICT",
      status: 409,
    });
    apiFetchDataParsed.mockRejectedValue(failure);

    await expect(createLayoutDraft({ templateName: "home-page" })).rejects.toBe(failure);
    expect(failure.code).toBe("CONFLICT");
    expect(failure.status).toBe(409);
  });
});
