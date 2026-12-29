import { describe, expect, it, vi } from "vitest";
import { ConflictError, ValidationError } from "../../../kernel/errors/domain-error";
import { createCursorCodec } from "../../../kernel/http/pagination";
import { documentRow, ORG } from "../test-helpers";
import {
  assertLayoutCursorPosition,
  createLayoutService,
  LAYOUT_LIST_CURSOR_KIND,
  layoutListFingerprint,
} from "./layouts.service";

const testCodec = createCursorCodec({ keys: [{ version: "k1", secret: "a".repeat(64) }] });

describe("createLayoutService update If-Match", () => {
  it("throws ConflictError when If-Match updatedAt is stale (409 path for editor)", async () => {
    const layout = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      data: {
        spec: { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } },
      },
    };
    layout.updatedAt = new Date("2026-08-05T12:00:00.000Z");

    // Typed to the slice the service declares, so a wider dependency would fail here instead of being absorbed by `as never`.
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument: vi.fn(),
    } as unknown as Parameters<typeof createLayoutService>[0];

    const service = createLayoutService(storage);

    await expect(
      service.update(
        ORG,
        "layout-1",
        { spec: layout.data.spec as Record<string, unknown> },
        { ifMatchUpdatedAt: "2026-08-05T11:00:00.000Z" },
      ),
    ).rejects.toBeInstanceOf(ConflictError);

    expect(storage.updateDocument).not.toHaveBeenCalled();
  });

  it("updates when If-Match matches updatedAt", async () => {
    const layout = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      data: {
        spec: { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } },
      },
    };
    layout.updatedAt = new Date("2026-08-05T12:00:00.000Z");

    const updated = { ...layout, data: { ...layout.data, spec: { root: "r", elements: {} } } };
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument: vi.fn(async () => updated),
    };

    const service = createLayoutService(storage as never);
    const nextSpec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };

    const result = await service.update(
      ORG,
      "layout-1",
      { spec: nextSpec },
      { ifMatchUpdatedAt: layout.updatedAt.toISOString() },
    );

    expect(result).toBe(updated);
    expect(storage.updateDocument).toHaveBeenCalledOnce();
  });

  it("leaves a published layout published when its spec is saved", async () => {
    const spec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };
    const layout = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "published",
      data: { spec },
    };
    const updated = { ...layout, data: { spec } };
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument: vi.fn(async () => updated),
    };

    const service = createLayoutService(storage as never);
    const result = await service.update(ORG, "layout-1", { spec });

    expect(result.status).toBe("published");
    expect(storage.updateDocument).toHaveBeenCalledOnce();
  });

  it("passes the target collectionId through to the store on update", async () => {
    const spec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };
    const layout = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      data: { spec },
    };
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument: vi.fn(async () => layout),
    };

    const service = createLayoutService(storage as never);
    await service.update(ORG, "layout-1", { spec, collectionId: "collection-2" });

    expect(storage.updateDocument).toHaveBeenCalledWith(
      ORG,
      "layout-1",
      expect.objectContaining({ spec }),
      layout.meta,
      "collection-2",
      expect.anything(),
      expect.anything(),
    );
  });
});

describe("createLayoutService document_ops payload", () => {
  it("records JSON Patch payload on layout update", async () => {
    const previousSpec = {
      root: "r",
      elements: { r: { type: "StackBase", props: { title: "Hi" }, children: [] } },
    };
    const nextSpec = {
      root: "r",
      elements: { r: { type: "StackBase", props: { title: "Bye" }, children: [] } },
    };
    const layout = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      data: { spec: previousSpec },
    };

    const updated = { ...layout, data: { spec: nextSpec } };
    const updateDocument = vi.fn(async () => updated);
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument,
    };

    const service = createLayoutService(storage as never);
    await service.update(
      ORG,
      "layout-1",
      { spec: nextSpec },
      { audit: { actorType: "human", actorId: "user-1" } },
    );

    expect(updateDocument).toHaveBeenCalledOnce();
    const call = updateDocument.mock.calls[0]?.[6] as
      { operation?: string; payload?: { opType?: string; patch?: unknown } } | undefined;
    expect(call?.operation).toBe("update");
    expect(call?.payload?.opType).toBe("patch_data");
    expect(call?.payload?.patch).toEqual([
      { op: "replace", path: "/spec/elements/r/props/title", value: "Bye" },
    ]);
  });
});

describe("createLayoutService paged list", () => {
  function layoutRow(id: string, key: string, segment: string, status: "draft" | "published") {
    return {
      ...documentRow(id, "layout"),
      id,
      key,
      segment,
      status,
      data: { spec: { root: "r", elements: {} }, contentRef: key === "alpha" ? "page:1" : null },
      updatedAt: new Date("2026-12-16T12:00:00.000Z"),
    };
  }

  it("orders template name ASC then id ASC and emits a bound keyset cursor", async () => {
    const rows = [
      layoutRow("l-alpha-a", "alpha", "default", "published"),
      layoutRow("l-alpha-b", "alpha", "default", "draft"),
      layoutRow("l-zeta", "zeta", "default", "published"),
    ];
    const listLayoutRows = vi.fn(async (_orgId, _filters, page) => rows.slice(0, page.limit + 1));
    const service = createLayoutService({ listLayoutRows } as never, { cursorCodec: testCodec });
    const filter = { q: null, templateName: null, segment: null, status: null };
    const first = await service.list(ORG, {}, { limit: 2, position: null });

    expect(listLayoutRows).toHaveBeenCalledWith(ORG, filter, { limit: 2, position: null });
    expect(first.items.map((row) => row.id)).toEqual(["l-alpha-a", "l-alpha-b"]);
    expect(first.nextCursor).not.toBeNull();
    expect(
      testCodec.decode<readonly [string, string]>(first.nextCursor as string, {
        kind: LAYOUT_LIST_CURSOR_KIND,
        fingerprint: layoutListFingerprint(filter),
      }),
    ).toEqual(["alpha", "l-alpha-b"]);

    expect(() =>
      testCodec.decode(first.nextCursor as string, {
        kind: LAYOUT_LIST_CURSOR_KIND,
        fingerprint: layoutListFingerprint({ ...filter, status: "published" }),
      }),
    ).toThrow();
  });

  it("normalises filters and refuses malformed cursor positions", async () => {
    const listLayoutRows = vi.fn(async () => []);
    const service = createLayoutService({ listLayoutRows } as never, { cursorCodec: testCodec });
    await service.list(
      ORG,
      { q: " alpha ", templateName: "alpha", segment: "default", status: "published" },
      { limit: 50, position: null },
    );
    expect(listLayoutRows).toHaveBeenCalledWith(
      ORG,
      { q: "alpha", templateName: "alpha", segment: "default", status: "published" },
      { limit: 50, position: null },
    );

    expect(() => assertLayoutCursorPosition(["", "l-1"])).toThrow(/cursor/);
    expect(() =>
      assertLayoutCursorPosition(["alpha", "11111111-1111-4111-8111-111111111111"]),
    ).not.toThrow();
  });
});

describe("build-owned layouts are not org-owned", () => {
  // One rule (`orgMayOwnLayout`) is consulted by reader (`resolve`, tested in layouts.resolve.test.ts) and writer.
  // These pin the writer: a built-in page cannot be copied, edited or published by an org; archiving a legacy row
  // stays possible so an operator can clean up.
  const spec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };
  const productRow = {
    ...documentRow("layout-1", "layout"),
    key: "no_access",
    status: "published" as const,
    data: { spec },
  };

  it("refuses to create a copy of a built-in layout", async () => {
    const storage = { createDocument: vi.fn() } as unknown as Parameters<
      typeof createLayoutService
    >[0];
    const service = createLayoutService(storage);

    await expect(service.create(ORG, { templateName: "no_access", spec })).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(storage.createDocument).not.toHaveBeenCalled();
  });

  it("refuses to edit a leftover org row for a built-in layout", async () => {
    const storage = {
      findDocumentById: vi.fn(async () => productRow),
      updateDocument: vi.fn(),
    } as unknown as Parameters<typeof createLayoutService>[0];
    const service = createLayoutService(storage);

    await expect(service.update(ORG, "layout-1", { spec })).rejects.toBeInstanceOf(ValidationError);
    expect(storage.updateDocument).not.toHaveBeenCalled();
  });

  it("refuses to publish a leftover org row for a built-in layout", async () => {
    const storage = {
      findDocumentById: vi.fn(async () => productRow),
      publishDocument: vi.fn(),
    } as unknown as Parameters<typeof createLayoutService>[0];
    const service = createLayoutService(storage);

    await expect(service.publish(ORG, "layout-1")).rejects.toBeInstanceOf(ValidationError);
    expect(storage.publishDocument).not.toHaveBeenCalled();
  });

  it("refuses to add a variant of a built-in layout", async () => {
    const storage = { createDocument: vi.fn() } as unknown as Parameters<
      typeof createLayoutService
    >[0];
    const service = createLayoutService(storage);

    await expect(service.addVariant(ORG, "no_access", "v2", {})).rejects.toBeInstanceOf(
      ValidationError,
    );
    expect(storage.createDocument).not.toHaveBeenCalled();
  });
});

describe("archive is the cleanup path for a leftover org row", () => {
  it("archives a build-owned leftover even when it is only a draft", async () => {
    const spec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };
    const leftover = {
      ...documentRow("layout-1", "layout"),
      key: "no_access",
      status: "draft" as const,
      data: { spec },
    };
    const archived = { ...leftover, status: "archived" as const };
    const storage = {
      findDocumentById: vi.fn(async () => leftover),
      archiveDocument: vi.fn(async () => archived),
    } as unknown as Parameters<typeof createLayoutService>[0];
    const service = createLayoutService(storage);

    const result = await service.archive(ORG, "layout-1");
    expect(result).toBe(archived);
    expect(storage.archiveDocument).toHaveBeenCalledOnce();
  });
});

describe("archived layouts are read-only", () => {
  it("refuses update and publish without touching storage", async () => {
    const spec = { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } };
    const archived = {
      ...documentRow("layout-1", "layout"),
      key: "home",
      status: "archived" as const,
      data: { spec },
    };
    const storage = {
      findDocumentById: vi.fn(async () => archived),
      updateDocument: vi.fn(),
      publishDocument: vi.fn(),
    } as unknown as Parameters<typeof createLayoutService>[0];
    const service = createLayoutService(storage);

    await expect(service.update(ORG, "layout-1", { spec })).rejects.toThrow(
      "Archived documents are read-only",
    );
    await expect(service.publish(ORG, "layout-1")).rejects.toThrow(
      "Archived documents are read-only",
    );
    expect(storage.updateDocument).not.toHaveBeenCalled();
    expect(storage.publishDocument).not.toHaveBeenCalled();
  });
});
