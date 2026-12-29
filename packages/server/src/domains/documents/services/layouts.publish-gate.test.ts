import { describe, expect, it, vi } from "vitest";
import { ValidationError } from "../../../kernel/errors/domain-error";
import { documentRow, ORG } from "../test-helpers";
import { createLayoutService } from "./layouts.service";

/**
 * CAT-01: `create` and `update` validated the spec, but `publish` flipped the status on whatever was stored. A layout
 * written before the gate existed — or by a path that skipped it — went live unread, and the `publishing: true` metadata
 * rule (a panel needs a shellRef) was never applied by anything.
 */
function storageWith(data: Record<string, unknown>) {
  const layout = { ...documentRow("layout-1", "layout"), key: "home", data };
  const publishDocument = vi.fn(async () => ({ ...layout, status: "published" }));
  return { findDocumentById: vi.fn(async () => layout), publishDocument };
}

describe("createLayoutService publish", () => {
  it("refuses to publish a stored spec with an unknown block type", async () => {
    const storage = storageWith({
      spec: { root: "r", elements: { r: { type: "NotARealBlock", props: {} } } },
    });
    const service = createLayoutService(storage as never);

    await expect(service.publish(ORG, "layout-1", null)).rejects.toBeInstanceOf(ValidationError);
    // The status must not flip: a refused publish leaves the previous version live.
    expect(storage.publishDocument).not.toHaveBeenCalled();
  });

  it("refuses to publish a spec whose props are invalid", async () => {
    const storage = storageWith({
      // Hero requires a title/heading the schema declares; `minColumnWidthPx` is out of range for ProductGrid.
      spec: {
        root: "r",
        elements: { r: { type: "ProductGrid", props: { minColumnWidthPx: 5 } } },
      },
    });
    const service = createLayoutService(storage as never);

    await expect(service.publish(ORG, "layout-1", null)).rejects.toBeInstanceOf(ValidationError);
    expect(storage.publishDocument).not.toHaveBeenCalled();
  });

  it("applies the publishing metadata rule", async () => {
    const storage = storageWith({
      renderAs: "panel",
      shellRef: null,
      spec: { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } },
    });
    const service = createLayoutService(storage as never);

    // A panel layout without a shellRef cannot go live; nothing called the metadata helper in publishing mode before.
    await expect(service.publish(ORG, "layout-1", null)).rejects.toThrow(/shellRef/);
    expect(storage.publishDocument).not.toHaveBeenCalled();
  });

  it("publishes a valid layout", async () => {
    const storage = storageWith({
      spec: { root: "r", elements: { r: { type: "StackBase", props: {}, children: [] } } },
    });
    const service = createLayoutService(storage as never);

    await service.publish(ORG, "layout-1", null);

    expect(storage.publishDocument).toHaveBeenCalledWith(
      ORG,
      "layout-1",
      expect.objectContaining({ topic: "layout.published" }),
      expect.objectContaining({ operation: "publish" }),
    );
  });
});
