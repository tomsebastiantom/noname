import { describe, expect, it } from "vitest";
import {
  adminContentRouteTable,
  contentAdminEntriesPageDtoSchema,
  contentAdminEntriesQuerySchema,
  contentAdminEntryDtoSchema,
} from "./documents";

const ENTRY = {
  id: "4f1a698b-da6a-4cc4-84eb-024fe80148b9",
  type: "product",
  label: "Blue sneakers",
  status: "draft",
  collectionId: null,
  createdAt: "2026-12-16T00:00:00.000Z",
  updatedAt: "2026-12-16T00:00:00.000Z",
};

describe("admin content entries query", () => {
  it("accepts repeated or comma-separated type values and normalises them", () => {
    const repeated = contentAdminEntriesQuerySchema.parse({
      type: ["product", "page", "product"],
    });
    const comma = contentAdminEntriesQuerySchema.parse({ type: "product, page,product" });
    expect(repeated.types).toEqual(["page", "product"]);
    expect(comma.types).toEqual(["page", "product"]);
    expect(repeated).toEqual(comma);
  });

  it("defaults to updatedAt DESC and caps a valid oversized limit", () => {
    const parsed = contentAdminEntriesQuerySchema.parse({ limit: "250" });
    expect(parsed).toMatchObject({
      q: null,
      types: [],
      status: null,
      folder: null,
      sort: "updatedAt",
      direction: "desc",
      limit: 100,
      cursor: null,
    });
    expect(contentAdminEntriesQuerySchema.parse({}).limit).toBe(50);
  });

  it("defaults a search to relevance and type sort to A-Z", () => {
    expect(contentAdminEntriesQuerySchema.parse({ q: "  blue shoes  " })).toMatchObject({
      q: "blue shoes",
      sort: "relevance",
      direction: "desc",
    });
    expect(contentAdminEntriesQuerySchema.parse({ sort: "type" })).toMatchObject({
      sort: "type",
      direction: "asc",
    });
    expect(
      contentAdminEntriesQuerySchema.parse({ q: "x", sort: "createdAt", direction: "asc" }),
    ).toMatchObject({ sort: "createdAt", direction: "asc" });
  });

  it("preserves the cursor and folder binding inputs", () => {
    const folder = "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9";
    const parsed = contentAdminEntriesQuerySchema.parse({
      q: "home",
      status: "published",
      folder,
      sort: "type",
      direction: "desc",
      cursor: "pc1.test.token",
    });
    expect(parsed).toMatchObject({
      q: "home",
      status: "published",
      folder,
      sort: "type",
      direction: "desc",
      cursor: "pc1.test.token",
    });
  });

  it("refuses relevance without q, legacy offset, bad types and malformed filters", () => {
    for (const value of [
      { sort: "relevance" },
      { offset: "50" },
      { type: "Page" },
      { type: "page,../x" },
      { status: "deleted" },
      { folder: "not-a-uuid" },
      { sort: "label" },
      { direction: "up" },
      { limit: "0" },
      { limit: "1.5" },
      { limit: "abc" },
      { cursor: "" },
      { q: "x".repeat(201) },
    ]) {
      expect(contentAdminEntriesQuerySchema.safeParse(value).success, JSON.stringify(value)).toBe(
        false,
      );
    }
  });
});

describe("admin content entries response", () => {
  it("is the strict slim page shape: no total, offset, hasMore, prevCursor or entry data", () => {
    expect(contentAdminEntriesPageDtoSchema.parse({ items: [ENTRY], nextCursor: null })).toEqual({
      items: [ENTRY],
      nextCursor: null,
    });
    for (const extra of [
      { total: 1 },
      { offset: 0 },
      { hasMore: true },
      { prevCursor: null },
      { items: [{ ...ENTRY, data: { title: "secret body" } }], nextCursor: null },
    ]) {
      expect(
        contentAdminEntriesPageDtoSchema.safeParse({ items: [ENTRY], nextCursor: null, ...extra })
          .success,
      ).toBe(false);
    }
  });

  it("pins the working admin route path and status vocabulary", () => {
    expect(adminContentRouteTable.entries.path).toBe("/api/admin/content/entries");
    for (const status of ["draft", "published", "archived"]) {
      expect(contentAdminEntryDtoSchema.parse({ ...ENTRY, status }).status).toBe(status);
    }
    expect(contentAdminEntryDtoSchema.safeParse({ ...ENTRY, status: "live" }).success).toBe(false);
  });
});
