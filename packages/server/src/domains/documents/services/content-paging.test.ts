import { describe, expect, it, vi } from "vitest";
import { createCursorCodec, InvalidCursorError } from "../../../kernel/http/pagination";
import { documentRow } from "../test-helpers";
import {
  assertContentEntryCursorPosition,
  contentEntryListFingerprint,
  createContentService,
} from "./content.service";

function service(listDocuments = vi.fn(async () => [])) {
  return {
    content: createContentService({
      listDocuments,
      findContentTypeByName: vi.fn(async () => null),
    } as never),
    listDocuments,
  };
}

describe("content list paging", () => {
  it("passes an explicit limit through to storage and no offset", async () => {
    const { content, listDocuments } = service();

    await content.findByType("org-1", "page", { limit: 50 });

    expect(listDocuments).toHaveBeenCalledWith("org-1", {
      type: "page",
      limit: 50,
    });
  });

  it("does not invent a limit when the caller gives none", async () => {
    const { content, listDocuments } = service();

    await content.findByType("org-1", "page");

    // The adapter may still cap defensively, but the service must not pretend a page was requested.
    expect(listDocuments).toHaveBeenCalledWith("org-1", { type: "page" });
  });

  it("pages by an opaque cursor bound to the content type and strips the internal key", async () => {
    const codec = createCursorCodec({
      keys: [{ version: "k1", secret: "b".repeat(64) }],
    });
    const rows = [
      {
        ...documentRow("00000000-0000-4000-8000-000000000002", "page"),
        cursorCreatedAt: "9000000000000000200",
      },
      {
        ...documentRow("00000000-0000-4000-8000-000000000001", "page"),
        cursorCreatedAt: "9000000000000000100",
      },
      {
        ...documentRow("00000000-0000-4000-8000-000000000003", "page"),
        cursorCreatedAt: "9000000000000000050",
      },
    ];
    const listContentEntryRows = vi.fn(async () => rows);
    const content = createContentService(
      {
        listContentEntryRows,
        listDocuments: vi.fn(async () => []),
        findContentTypeByName: vi.fn(async () => null),
      } as never,
      undefined,
      { cursorCodec: codec },
    );

    const page = await content.listEntriesPage("org-1", "page", { limit: 2, cursor: null });
    expect(page.items.map((row) => row.id)).toEqual([
      "00000000-0000-4000-8000-000000000002",
      "00000000-0000-4000-8000-000000000001",
    ]);
    expect(page.items[0]).not.toHaveProperty("cursorCreatedAt");
    expect(page.nextCursor).not.toBeNull();
    expect(listContentEntryRows).toHaveBeenCalledWith("org-1", "page", {
      limit: 2,
      position: null,
    });

    const position = assertContentEntryCursorPosition(
      codec.decode(page.nextCursor as string, {
        kind: "documents.content.list",
        fingerprint: contentEntryListFingerprint("page"),
      }),
    );
    expect(position).toEqual(["9000000000000000100", "00000000-0000-4000-8000-000000000001"]);

    // A cursor for another content type cannot be replayed on this one.
    expect(() =>
      codec.decode(page.nextCursor as string, {
        kind: "documents.content.list",
        fingerprint: contentEntryListFingerprint("product"),
      }),
    ).toThrow();
    await expect(
      content.listEntriesPage("org-1", "product", { limit: 2, cursor: page.nextCursor }),
    ).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("passes an exact data filter to storage and binds it into the cursor", async () => {
    const codec = createCursorCodec({
      keys: [{ version: "k1", secret: "b".repeat(64) }],
    });
    const rows = [
      {
        ...documentRow("00000000-0000-4000-8000-000000000002", "editor_prefs"),
        cursorCreatedAt: "9000000000000000200",
      },
      {
        ...documentRow("00000000-0000-4000-8000-000000000001", "editor_prefs"),
        cursorCreatedAt: "9000000000000000100",
      },
    ];
    const listContentEntryRows = vi.fn(async () => rows);
    const content = createContentService(
      {
        listContentEntryRows,
        listDocuments: vi.fn(async () => []),
        findContentTypeByName: vi.fn(async () => null),
      } as never,
      undefined,
      { cursorCodec: codec },
    );
    const filter = { field: "userId", value: "user-1" };

    const page = await content.listEntriesPage("org-1", "editor_prefs", {
      limit: 1,
      cursor: null,
      filter,
    });
    expect(listContentEntryRows).toHaveBeenCalledWith("org-1", "editor_prefs", {
      limit: 1,
      position: null,
      filter,
    });
    expect(page.nextCursor).not.toBeNull();
    expect(contentEntryListFingerprint("editor_prefs", filter)).not.toBe(
      contentEntryListFingerprint("editor_prefs"),
    );

    // The same cursor with a different exact value is refused: pages are filter-bound.
    await expect(
      content.listEntriesPage("org-1", "editor_prefs", {
        limit: 1,
        cursor: page.nextCursor,
        filter: { field: "userId", value: "user-2" },
      }),
    ).rejects.toBeInstanceOf(InvalidCursorError);

    // And it pages correctly for the original filter.
    await content.listEntriesPage("org-1", "editor_prefs", {
      limit: 1,
      cursor: page.nextCursor,
      filter,
    });
    expect(listContentEntryRows).toHaveBeenLastCalledWith("org-1", "editor_prefs", {
      limit: 1,
      position: ["9000000000000000200", "00000000-0000-4000-8000-000000000002"],
      filter,
    });
  });
});
