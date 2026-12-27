import { beforeEach, describe, expect, it, vi } from "vitest";
import { contentPickerStatePath } from "../admin-state";

const hoisted = vi.hoisted(() => ({
  listContentEntriesPage: vi.fn(),
  getContentEntry: vi.fn(),
  getContentType: vi.fn(),
}));

vi.mock("../../documents/content-entries", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../documents/content-entries")>();
  return {
    ...actual,
    listContentEntriesPage: hoisted.listContentEntriesPage,
    getContentEntry: hoisted.getContentEntry,
    getContentType: hoisted.getContentType,
  };
});

import { contentPickerActions, resetContentPickerStateForTests } from "./content-picker";

const ENTRY = (id: string, type: string, label: string) => ({
  id,
  type,
  label,
  status: "published" as const,
  collectionId: null,
  createdAt: "2026-12-26T00:00:00.000Z",
  updatedAt: "2026-12-26T00:00:00.000Z",
});

function harness() {
  const state: Record<string, unknown> = {};
  return {
    state,
    setState: (path: string, value: unknown) => {
      state[path] = value;
    },
  };
}

describe("content picker actions", () => {
  beforeEach(() => {
    resetContentPickerStateForTests();
    hoisted.listContentEntriesPage.mockReset();
    hoisted.getContentEntry.mockReset();
    hoisted.getContentType.mockReset();
  });

  it("loads a searchable page and follows server cursors for next and previous", async () => {
    const first = {
      items: [ENTRY("p1", "product", "Blue shoes")],
      nextCursor: "cursor-2",
    };
    const second = {
      items: [ENTRY("p2", "page", "About")],
      nextCursor: null,
    };
    hoisted.listContentEntriesPage
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(second)
      .mockResolvedValueOnce(first);
    const { state, setState } = harness();

    await contentPickerActions.loadContentPickerOptions(
      { key: "layout-detail", locale: "en-US", q: " blue " },
      setState,
    );

    expect(hoisted.listContentEntriesPage).toHaveBeenCalledWith(
      { limit: 25, locale: "en-US", q: "blue" },
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
    const optionsPath = contentPickerStatePath("layout-detail", "options");
    expect(state[optionsPath]).toMatchObject({
      items: [{ value: "product:p1", label: "Blue shoes · product" }],
      nextCursor: "cursor-2",
      previousCursors: [],
      loading: false,
      error: null,
    });

    await contentPickerActions.nextContentPickerOptionsPage({ key: "layout-detail" }, setState);
    expect(hoisted.listContentEntriesPage).toHaveBeenLastCalledWith(
      { limit: 25, locale: "en-US", q: "blue", cursor: "cursor-2" },
      expect.anything(),
    );
    expect(state[optionsPath]).toMatchObject({
      items: [{ value: "page:p2", label: "About · page" }],
      nextCursor: null,
      previousCursors: [null],
    });

    await contentPickerActions.previousContentPickerOptionsPage({ key: "layout-detail" }, setState);
    expect(hoisted.listContentEntriesPage).toHaveBeenLastCalledWith(
      { limit: 25, locale: "en-US", q: "blue" },
      expect.anything(),
    );
    expect(state[optionsPath]).toMatchObject({
      items: [{ value: "product:p1", label: "Blue shoes · product" }],
      nextCursor: "cursor-2",
      previousCursors: [],
    });
  });

  it("resolves the human label and hides an unavailable reference's internal id", async () => {
    hoisted.getContentEntry.mockResolvedValue({
      id: "p1",
      type: "product",
      key: "blue-shoes",
      data: {},
    });
    hoisted.getContentType.mockResolvedValue(null);
    const { state, setState } = harness();
    const selectedPath = contentPickerStatePath("layout-detail", "selected");

    await contentPickerActions.resolveContentPickerSelection(
      { key: "layout-detail", contentRef: "product:p1", locale: "en-US" },
      setState,
    );
    expect(state[selectedPath]).toEqual({
      value: "product:p1",
      label: "blue-shoes · product",
    });

    hoisted.getContentEntry.mockRejectedValue(new Error("not found"));
    await contentPickerActions.resolveContentPickerSelection(
      { key: "layout-detail", contentRef: "product:missing", locale: "en-US" },
      setState,
    );
    expect(state[selectedPath]).toEqual({
      value: "product:missing",
      label: "",
      unavailable: true,
    });
  });
});
