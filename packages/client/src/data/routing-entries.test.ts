import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutListPageUrl, parseLayoutListPage } from "../documents/layout-entries";
import {
  canonicalizeRouteLocaleInput,
  formatRouteLocaleOption,
  isNewRoutePath,
  listRoutesPage,
  normalizeRoutePathInput,
  parseRouteListPage,
  routeIdFromPath,
  routeListPageUrl,
  routePreviewHref,
} from "./routing-entries";

const ROUTE_ID = "11111111-1111-4111-8111-111111111111";
const ROUTE = {
  id: ROUTE_ID,
  orgId: "org-1",
  type: "route",
  key: ROUTE_ID,
  version: 1,
  schemaVersion: 1,
  segment: "default",
  environment: "live",
  snapshotId: null,
  status: "published",
  baseVersion: null,
  data: { path: "/about", locale: "en-US", layoutRef: "home", contentRef: null },
  meta: {},
  collectionId: null,
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
};

const LAYOUT = {
  ...ROUTE,
  type: "layout",
  data: { spec: { root: "r", elements: {} } },
};

function params(url: string): URLSearchParams {
  return new URL(url, "http://noname.invalid").searchParams;
}

describe("routes/layouts admin client wire", () => {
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

  it("builds standard page URLs and omits empty filters/cursor on page one", () => {
    const first = params(
      routeListPageUrl({
        q: "  about ",
        status: "published",
        layoutRef: "home",
        locale: " fr-CA ",
      }),
    );
    expect(first.get("q")).toBe("about");
    expect(first.get("status")).toBe("published");
    expect(first.get("layoutRef")).toBe("home");
    expect(first.get("locale")).toBe("fr-CA");
    expect(first.has("cursor")).toBe(false);
    expect(first.has("offset")).toBe(false);

    const next = params(routeListPageUrl({ cursor: "pc1.test.token", limit: 25, q: "   " }));
    expect(next.get("cursor")).toBe("pc1.test.token");
    expect(next.get("limit")).toBe("25");
    expect(next.has("q")).toBe(false);

    const layout = params(
      layoutListPageUrl({
        q: " home ",
        status: "draft",
        segment: "default",
        limit: 10,
        cursor: "pc1.x",
      }),
    );
    expect(layout.get("q")).toBe("home");
    expect(layout.get("status")).toBe("draft");
    expect(layout.get("segment")).toBe("default");
    expect(layout.get("limit")).toBe("10");
    expect(layout.get("cursor")).toBe("pc1.x");
  });

  it("parses the strict page envelope and rejects the old bare arrays", () => {
    expect(parseRouteListPage({ items: [ROUTE], nextCursor: null })).toEqual({
      items: [ROUTE],
      nextCursor: null,
    });
    expect(parseLayoutListPage({ items: [LAYOUT], nextCursor: "pc1.next" })).toEqual({
      items: [LAYOUT],
      nextCursor: "pc1.next",
    });
    for (const value of [
      [ROUTE],
      { items: [ROUTE], nextCursor: null, total: 1 },
      { items: [ROUTE], nextCursor: null, hasMore: true },
      { items: [ROUTE] },
    ]) {
      expect(() => parseRouteListPage(value)).toThrow();
    }
    expect(() => parseLayoutListPage([LAYOUT])).toThrow();
  });

  it("fetches one typed page with the shared pager AbortSignal", async () => {
    const calls: Array<{ url: string; signal: AbortSignal | null | undefined }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string, init: RequestInit = {}) => {
        calls.push({ url, signal: init.signal });
        return new Response(
          JSON.stringify({ data: { items: [ROUTE], nextCursor: "pc1.test.next" } }),
          { status: 200 },
        );
      }),
    );
    const controller = new AbortController();
    const page = await listRoutesPage(
      { q: "about", status: "published", layoutRef: "home", limit: 25, cursor: "pc1.test.cursor" },
      { signal: controller.signal },
    );
    expect(page).toEqual({ items: [ROUTE], nextCursor: "pc1.test.next" });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal).toBe(controller.signal);
    const search = params(calls[0]?.url ?? "");
    expect(search.get("q")).toBe("about");
    expect(search.get("layoutRef")).toBe("home");
    expect(search.get("limit")).toBe("25");
    expect(search.get("cursor")).toBe("pc1.test.cursor");
  });

  it("normalizes paths/locales with the same rules the route API validates", () => {
    expect(normalizeRoutePathInput(" about/ ")).toBe("/about");
    expect(normalizeRoutePathInput(" /products//demo/ ")).toBe("/products/demo");
    expect(normalizeRoutePathInput("/")).toBe("/");
    expect(normalizeRoutePathInput("")).toBeNull();
    expect(normalizeRoutePathInput("/a?b=1")).toBeNull();
    expect(normalizeRoutePathInput("/a b")).toBeNull();
    expect(canonicalizeRouteLocaleInput(" en-us ")).toEqual({ ok: true, locale: "en-US" });
    expect(canonicalizeRouteLocaleInput("")).toEqual({ ok: false, reason: "required" });
    expect(canonicalizeRouteLocaleInput("not a locale")).toEqual({ ok: false, reason: "invalid" });
  });

  it("uses only the canonical /admin/routes URLs for the editor", () => {
    expect(isNewRoutePath("/admin/routes/new")).toBe(true);
    expect(isNewRoutePath("/admin/routes/new/")).toBe(true);
    expect(routeIdFromPath(`/admin/routes/${ROUTE_ID}`)).toBe(ROUTE_ID);
    expect(routeIdFromPath("/admin/routes/new")).toBe("");
    expect(routeIdFromPath(`/admin/pages/${ROUTE_ID}`)).toBe("");
  });

  it("opens a saved route in the visual editor so its draft can be previewed before publish", () => {
    expect(routePreviewHref("/about")).toBe("/about?edit=true");
    expect(routePreviewHref("products/demo")).toBe("/products/demo?edit=true");
    expect(routePreviewHref("/")).toBe("/?edit=true");
  });

  it("labels a locale with its display name and the canonical code as the secondary value", () => {
    expect(formatRouteLocaleOption("en-US")).toContain("(en-US)");
    expect(formatRouteLocaleOption("fr-FR")).toContain("(fr-FR)");
  });
});
