import { describe, expect, it, vi } from "vitest";
import { createInMemoryFlagStorage } from "./adapters/mock";
import { createFlagSummaryReader } from "./agent-summaries";

async function seed(storage: ReturnType<typeof createInMemoryFlagStorage>) {
  const alpha = await storage.create("org-1", {
    key: "alpha",
    type: "boolean",
    description: "Summer alpha",
    defaultValue: true,
    offValue: false,
    targeting: [],
  });
  await storage.create("org-1", {
    key: "beta",
    type: "boolean",
    description: "Summer beta",
    defaultValue: false,
    offValue: false,
    targeting: [],
  });
  await storage.create("org-1", {
    key: "gamma",
    type: "boolean",
    description: "Summer gamma",
    defaultValue: false,
    offValue: false,
    targeting: [],
  });
  return alpha;
}

describe("agent flag summary reader", () => {
  it("normalizes filters, truncates from the raw extra row and exposes only summary fields", async () => {
    const storage = createInMemoryFlagStorage();
    const alpha = await seed(storage);
    const listPage = vi.spyOn(storage, "listPage");
    const count = vi.spyOn(storage, "count");
    const reader = createFlagSummaryReader(storage);

    const page = await reader.summarizeFlags("org-1", {
      q: "  Summer  ",
      status: "active",
      type: "boolean",
      limit: 2,
    });

    expect(page.total).toBe(3);
    expect(page.truncated).toBe(true);
    expect(page.items.map((item) => item.key)).toEqual(["alpha", "beta"]);
    expect(page.items[0]).toEqual({
      key: "alpha",
      type: "boolean",
      description: "Summer alpha",
      status: "active",
      defaultValue: true,
      updatedAt: alpha.updatedAt.toISOString(),
    });
    expect(Object.keys(page.items[0] ?? {}).sort()).toEqual([
      "defaultValue",
      "description",
      "key",
      "status",
      "type",
      "updatedAt",
    ]);
    expect(listPage).toHaveBeenCalledWith(
      "org-1",
      { q: "Summer", status: "active", type: "boolean" },
      { limit: 2, position: null },
    );
    expect(count).toHaveBeenCalledWith("org-1", {
      q: "Summer",
      status: "active",
      type: "boolean",
    });
  });

  it("returns the full page without truncation when no extra row exists", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const listPage = vi.spyOn(storage, "listPage");
    const count = vi.spyOn(storage, "count");
    const reader = createFlagSummaryReader(storage);

    const page = await reader.summarizeFlags("org-1", { limit: 3 });

    expect(page.total).toBe(3);
    expect(page.truncated).toBe(false);
    expect(page.items.map((item) => item.key)).toEqual(["alpha", "beta", "gamma"]);
    expect(listPage).toHaveBeenCalledWith("org-1", {}, { limit: 3, position: null });
    expect(count).toHaveBeenCalledWith("org-1", {});
  });

  it("returns an empty page when no flag matches", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const reader = createFlagSummaryReader(storage);

    await expect(reader.summarizeFlags("org-1", { q: "missing", limit: 10 })).resolves.toEqual({
      items: [],
      total: 0,
      truncated: false,
    });
  });

  it("floors non-positive limits to one row", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const reader = createFlagSummaryReader(storage);

    for (const limit of [0, -5]) {
      const page = await reader.summarizeFlags("org-1", { limit });
      expect(page.items).toHaveLength(1);
      expect(page.total).toBe(3);
      expect(page.truncated).toBe(true);
    }
  });

  it("rejects non-finite limits", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const reader = createFlagSummaryReader(storage);

    for (const limit of [Number.NaN, Number.POSITIVE_INFINITY]) {
      await expect(reader.summarizeFlags("org-1", { limit })).rejects.toThrow(RangeError);
    }
  });

  it("keeps total independent from the returned page snapshot", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const count = vi.spyOn(storage, "count").mockResolvedValue(5);
    const reader = createFlagSummaryReader(storage);

    const page = await reader.summarizeFlags("org-1", { limit: 2 });

    expect(page.items).toHaveLength(2);
    expect(page.total).toBe(5);
    expect(page.truncated).toBe(true);
    expect(count).toHaveBeenCalledWith("org-1", {});
  });

  it("propagates a storage read failure", async () => {
    const storage = createInMemoryFlagStorage();
    await seed(storage);
    const failure = new Error("flag storage unavailable");
    vi.spyOn(storage, "listPage").mockRejectedValueOnce(failure);
    const reader = createFlagSummaryReader(storage);

    await expect(reader.summarizeFlags("org-1", { limit: 2 })).rejects.toBe(failure);
  });
});
