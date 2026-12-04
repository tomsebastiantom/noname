import { describe, expect, it, vi } from "vitest";
import { ConflictError } from "../../../kernel/errors/domain-error";
import { documentRow, ORG } from "../test-helpers";
import { createLayoutService } from "./layouts.service";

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
    const recordDocumentOp = vi.fn(async () => ({ serverVersion: 1 }));
    const storage = {
      findDocumentById: vi.fn(async () => layout),
      updateDocument: vi.fn(async () => updated),
      recordDocumentOp,
    };

    const service = createLayoutService(storage as never);
    await service.update(
      ORG,
      "layout-1",
      { spec: nextSpec },
      { audit: { actorType: "human", actorId: "user-1" } },
    );

    expect(recordDocumentOp).toHaveBeenCalledOnce();
    const call = recordDocumentOp.mock.calls[0]?.[0];
    expect(call?.operation).toBe("update");
    expect(call?.payload?.opType).toBe("patch_data");
    expect(call?.payload?.patch).toEqual([
      { op: "replace", path: "/spec/elements/r/props/title", value: "Bye" },
    ]);
  });
});
