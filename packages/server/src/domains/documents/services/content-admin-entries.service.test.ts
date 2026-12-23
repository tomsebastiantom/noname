import { describe, expect, it } from "vitest";
import type { ContentAdminSearchStore } from "../../../kernel/documents/ports";
import { createCursorCodec, InvalidCursorError } from "../../../kernel/http/pagination";
import { adminRow, memoryContentAdminStore } from "../content-admin.test-helpers";
import {
  assertContentAdminCursorPosition,
  type ContentAdminEntriesFilter,
  contentAdminEntriesFingerprint,
  createContentAdminEntriesService,
} from "./content-admin-entries.service";

const testCodec = createCursorCodec({
  keys: [{ version: "test", secret: new Uint8Array(32).fill(7) }],
});

function filter(overrides: Partial<ContentAdminEntriesFilter> = {}): ContentAdminEntriesFilter {
  return {
    q: null,
    types: [],
    status: null,
    folderId: null,
    locale: null,
    sort: "updatedAt",
    direction: "desc",
    ...overrides,
  };
}

const ids = Array.from(
  { length: 5 },
  (_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
);

describe("admin content entries service", () => {
  it("binds every filter/search/sort input, but not type order", () => {
    const base = contentAdminEntriesFingerprint(filter());
    const same = contentAdminEntriesFingerprint(filter({ types: ["page", "product"] }));
    const reordered = contentAdminEntriesFingerprint(filter({ types: ["product", "page"] }));
    expect(reordered).toBe(same);
    const variants = [
      filter({ q: "shoes", sort: "relevance" }),
      filter({ types: ["page"] }),
      filter({ status: "published" }),
      filter({ folderId: "079fa3c8-5e77-4bd4-80dc-2a8f6a6af5d9" }),
      filter({ locale: "fr-CA" }),
      filter({ sort: "createdAt" }),
      filter({ direction: "asc" }),
    ];
    for (const variant of variants) {
      expect(contentAdminEntriesFingerprint(variant)).not.toBe(base);
      expect(variant).not.toBe(base);
    }
  });

  it("walks tied microsecond timestamps without gaps or duplicates and survives a head insert", async () => {
    // All five rows share one millisecond but have distinct Postgres microseconds: JS Date alone
    // would collapse them to one sort key. The cursor carries the exact numeric text instead.
    const tied = ids.map((id, index) =>
      adminRow({
        id,
        label: `Entry ${index}`,
        cursorUpdatedAt: `9000000000000000${String(123 + index * 111)}`,
        updatedAt: "2026-12-16T00:00:00.123Z",
      }),
    );
    const { store, rows } = memoryContentAdminStore(tied);
    const service = createContentAdminEntriesService(store, { cursorCodec: testCodec });
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let pageNumber = 0; pageNumber < 10; pageNumber += 1) {
      const page = await service.list("org-1", filter(), {
        limit: 2,
        position: null,
      });
      // The first page is created without a cursor; subsequent pages decode the service's token.
      const actual =
        cursor === null
          ? page
          : await service.list("org-1", filter(), {
              limit: 2,
              position: assertContentAdminCursorPosition(
                "updatedAt",
                testCodec.decode(cursor, {
                  kind: "content.admin.entries",
                  fingerprint: contentAdminEntriesFingerprint(filter()),
                }),
              ),
            });
      seen.push(...actual.items.map((item) => item.id));
      cursor = actual.nextCursor;
      if (cursor === null) break;
      if (pageNumber === 0) {
        // A newer entry inserted before page 2 must not shift the remaining page.
        rows.push(
          adminRow({
            id: "00000000-0000-4000-8000-000000000099",
            label: "Head insert",
            cursorUpdatedAt: "9000000000000000999",
            updatedAt: "2026-12-16T00:00:00.123Z",
          }),
        );
      }
    }
    expect(seen).toEqual([...ids].reverse());
    expect(new Set(seen).size).toBe(5);
  });

  it("continues after deleting the cursor boundary row (the position is self-contained)", async () => {
    const { store, rows } = memoryContentAdminStore(
      ids.map((id) => adminRow({ id, cursorUpdatedAt: `900000000001000000${ids.indexOf(id)}` })),
    );
    const service = createContentAdminEntriesService(store, { cursorCodec: testCodec });
    const first = await service.list("org-1", filter(), { limit: 2, position: null });
    expect(first.items.map((item) => item.id)).toEqual([ids[4], ids[3]]);
    expect(first.nextCursor).not.toBeNull();
    rows.splice(
      rows.findIndex((row) => row.id === ids[3]),
      1,
    );
    const position = assertContentAdminCursorPosition(
      "updatedAt",
      testCodec.decode(first.nextCursor as string, {
        kind: "content.admin.entries",
        fingerprint: contentAdminEntriesFingerprint(filter()),
      }),
    );
    const next = await service.list("org-1", filter(), { limit: 2, position });
    expect(next.items.map((item) => item.id)).toEqual([ids[2], ids[1]]);
  });

  it("applies AND between filters and OR within the type list, and sorts by type A-Z", async () => {
    const { store } = memoryContentAdminStore([
      adminRow({ id: ids[0], type: "product", label: "Blue shoes", status: "published" }),
      adminRow({ id: ids[1], type: "page", label: "Shoe care", status: "published" }),
      adminRow({ id: ids[2], type: "page", label: "Shoes draft", status: "draft" }),
      adminRow({ id: ids[3], type: "auth_provider", label: "Shoe provider", status: "published" }),
    ]);
    const service = createContentAdminEntriesService(store, { cursorCodec: testCodec });
    const page = await service.list(
      "org-1",
      filter({
        q: "shoe",
        types: ["page", "product"],
        status: "published",
        sort: "type",
        direction: "asc",
      }),
      { limit: 50, position: null },
    );
    expect(page.items.map((item) => [item.type, item.label])).toEqual([
      ["page", "Shoe care"],
      ["product", "Blue shoes"],
    ]);
    expect(page.nextCursor).toBeNull();
  });

  it("returns only the slim DTO fields and rejects a malformed cursor tuple", async () => {
    const { store } = memoryContentAdminStore([adminRow({ id: ids[0], label: "Slim" })]);
    const service = createContentAdminEntriesService(store, { cursorCodec: testCodec });
    const page = await service.list("org-1", filter(), { limit: 50, position: null });
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
      "collectionId",
      "createdAt",
      "id",
      "label",
      "status",
      "type",
      "updatedAt",
    ]);
    expect(() => assertContentAdminCursorPosition("updatedAt", ["not-micros", ids[0]])).toThrow(
      InvalidCursorError,
    );
    expect(() => assertContentAdminCursorPosition("updatedAt", ["123", "not-an-id"])).toThrow(
      InvalidCursorError,
    );
  });

  it("does not call the codec or require a next cursor on an empty/final page", async () => {
    const store: ContentAdminSearchStore = { listEntries: async () => [] };
    const service = createContentAdminEntriesService(store);
    await expect(service.list("org-1", filter(), { limit: 50, position: null })).resolves.toEqual({
      items: [],
      nextCursor: null,
    });
  });
});
