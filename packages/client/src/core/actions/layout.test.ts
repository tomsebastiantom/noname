import { beforeEach, describe, expect, it, vi } from "vitest";
import { ADMIN_STATE } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  saveLayout: vi.fn(),
  publishLayout: vi.fn(),
}));

vi.mock("../../documents/layout-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../documents/layout-entries")>();
  return {
    ...actual,
    saveLayout: hoisted.saveLayout,
    publishLayout: hoisted.publishLayout,
  };
});

import { type LayoutAdminLoaded, layoutActions } from "./layout";

const SPEC_JSON = JSON.stringify({
  root: "main",
  elements: { main: { type: "StackBase", props: {}, children: [] } },
});

function loaded(status = "draft"): LayoutAdminLoaded {
  return {
    mode: "detail",
    loadedAt: 1,
    templateName: "home",
    segment: "default",
    layoutId: "layout-1",
    status,
    updatedAt: "2026-12-26T02:00:06.000Z",
    specJson: SPEC_JSON,
    contentRef: "",
    folderInput: "collection-1",
    canPublish: true,
    canManageAccess: false,
    canBrowseFolders: false,
  };
}

function savedRow(status: "draft" | "published", updatedAt: string) {
  return {
    id: "layout-1",
    key: "home",
    segment: "default",
    status,
    version: 2,
    updatedAt,
    data: { spec: JSON.parse(SPEC_JSON), contentRef: null },
  };
}

describe("layout action server response", () => {
  beforeEach(() => {
    hoisted.saveLayout.mockReset();
    hoisted.publishLayout.mockReset();
  });

  it("returns the saved DTO and mirrors its status/updatedAt into loaded state", async () => {
    const row = savedRow("published", "2026-12-26T03:00:00.000Z");
    hoisted.saveLayout.mockResolvedValue(row);
    const setState = vi.fn();
    const state = { [ADMIN_STATE.layout.loaded]: loaded("draft") };

    const result = await layoutActions.saveLayoutEntry(
      { id: "layout-1", specJson: SPEC_JSON, collectionId: "collection-1" },
      setState,
      state,
    );

    expect(result).toBe(row);
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({
        status: "published",
        updatedAt: "2026-12-26T03:00:00.000Z",
      }),
    );
  });

  it("returns the published DTO and mirrors its status into loaded state", async () => {
    const row = savedRow("published", "2026-12-26T04:00:00.000Z");
    hoisted.publishLayout.mockResolvedValue(row);
    const setState = vi.fn();
    const state = { [ADMIN_STATE.layout.loaded]: loaded("draft") };

    const result = await layoutActions.publishLayoutEntry({ id: "layout-1" }, setState, state);

    expect(result).toBe(row);
    expect(setState).toHaveBeenCalledWith(
      ADMIN_STATE.layout.loaded,
      expect.objectContaining({ status: "published" }),
    );
  });
});
