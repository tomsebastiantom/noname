import { describe, expect, it } from "vitest";
import {
  buildContentAdminUrl,
  clearContentListFilters,
  contentEntriesPagerQuery,
  defaultContentListSort,
  hasContentListCriteria,
  parseContentAdminLocation,
  withContentEditor,
  withContentSearch,
} from "./content-admin-url";

describe("content admin URL state", () => {
  it("treats a legacy /admin/content/<type> path as a type filter and records the base type", () => {
    const location = parseContentAdminLocation("/admin/content/page", "");
    expect(location.baseType).toBe("page");
    expect(location.filters).toEqual({
      q: "",
      types: ["page"],
      status: "",
      folder: "",
      sort: "updated_desc",
      pageSize: 50,
    });
    expect(location.editor).toBeNull();
  });

  it("parses multi-type, status, folder, sort, editor and locale URL state", () => {
    const location = parseContentAdminLocation(
      "/admin/content",
      "?q=shoe&type=product,page&status=draft&folder=f1&entry=page%3Ae1&locale=fr-FR",
    );
    expect(location.filters).toEqual({
      q: "shoe",
      types: ["page", "product"],
      status: "draft",
      folder: "f1",
      sort: "relevance_desc",
      pageSize: 50,
    });
    expect(location.editor).toEqual({
      kind: "entry",
      type: "page",
      id: "e1",
      locale: "fr-FR",
    });
  });

  it("parses the new-entry target and ignores a relevance sort without a query", () => {
    const location = parseContentAdminLocation(
      "/admin/content",
      "?new=notification_email&sort=relevance_desc",
    );
    expect(location.filters.sort).toBe("updated_desc");
    expect(location.editor).toEqual({ kind: "new", type: "notification_email" });
  });

  it("round-trips legacy type filters, query and editor locale, dropping default sort from the URL", () => {
    const initial = parseContentAdminLocation("/admin/content/page", "");
    const location = withContentEditor(
      {
        ...initial,
        filters: { ...initial.filters, q: "shoe", sort: defaultContentListSort("shoe") },
      },
      { kind: "entry", type: "page", id: "e1", locale: "fr-FR" },
    );
    const url = buildContentAdminUrl(location);
    expect(url).toBe("/admin/content/page?q=shoe&entry=page%3Ae1&locale=fr-FR");
    const parsed = parseContentAdminLocation("/admin/content/page", url.slice(url.indexOf("?")));
    expect(parsed.filters).toEqual(location.filters);
    expect(parsed.editor).toEqual(location.editor);
  });

  it("leaves the legacy path when the type filter is changed or cleared", () => {
    const initial = parseContentAdminLocation("/admin/content/page", "");
    expect(
      buildContentAdminUrl({
        ...initial,
        filters: { ...initial.filters, types: ["page", "product"] },
      }),
    ).toBe("/admin/content?type=page%2Cproduct");
    expect(buildContentAdminUrl({ ...initial, filters: { ...initial.filters, types: [] } })).toBe(
      "/admin/content",
    );
  });

  it("builds the same API query the pager uses with the page size and never a cursor", () => {
    expect(
      contentEntriesPagerQuery({
        q: "shoe",
        types: ["product", "page"],
        status: "published",
        folder: "f1",
        sort: "created_asc",
        pageSize: 50,
      }),
    ).toEqual({
      q: "shoe",
      types: ["page", "product"],
      status: "published",
      folder: "f1",
      sort: "createdAt",
      direction: "asc",
      limit: 50,
    });
    expect(
      contentEntriesPagerQuery({
        q: "",
        types: [],
        status: "",
        folder: "",
        sort: "type_asc",
        pageSize: 25,
      }),
    ).toEqual({ sort: "type", direction: "asc", limit: 25 });
    expect(
      contentEntriesPagerQuery({
        q: "",
        types: [],
        status: "",
        folder: "",
        sort: "label_asc",
        pageSize: 100,
      }),
    ).toEqual({ sort: "label", direction: "asc", limit: 100 });
  });

  it("switches to relevance as the search default, keeps explicit sorts, and restores the default on clear", () => {
    const base = {
      q: "",
      types: [],
      status: "" as const,
      folder: "",
      sort: "updated_desc" as const,
      pageSize: 50 as const,
    };
    expect(withContentSearch(base, "shoe").sort).toBe("relevance_desc");
    const explicit = { ...base, sort: "created_desc" as const };
    expect(withContentSearch(explicit, "shoe")).toEqual({
      ...explicit,
      q: "shoe",
    });
    const searched = { ...base, q: "shoe", sort: "relevance_desc" as const };
    expect(withContentSearch(searched, "")).toEqual({
      ...base,
      q: "",
      sort: "updated_desc",
    });
  });

  it("separates narrowing criteria from sort and clears every filter", () => {
    const searched = {
      q: "",
      types: ["page"],
      status: "" as const,
      folder: "",
      sort: "created_asc" as const,
      pageSize: 50 as const,
    };
    expect(hasContentListCriteria(searched)).toBe(true);
    expect(hasContentListCriteria(clearContentListFilters(searched))).toBe(false);
    expect(clearContentListFilters(searched)).toEqual({
      q: "",
      types: [],
      status: "",
      folder: "",
      sort: "updated_desc",
      pageSize: 50,
    });
  });

  it("parses a valid page size, ignores an invalid one, and round-trips a non-default size", () => {
    expect(parseContentAdminLocation("/admin/content", "?limit=100").filters.pageSize).toBe(100);
    expect(parseContentAdminLocation("/admin/content", "?limit=37").filters.pageSize).toBe(50);
    const location = parseContentAdminLocation("/admin/content/page", "?limit=25&sort=label_asc");
    expect(location.filters).toMatchObject({ pageSize: 25, sort: "label_asc" });
    expect(buildContentAdminUrl(location)).toBe("/admin/content/page?sort=label_asc&limit=25");
    expect(
      buildContentAdminUrl({ ...location, filters: { ...location.filters, pageSize: 50 } }),
    ).toBe("/admin/content/page?sort=label_asc");
  });
});
