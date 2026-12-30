import { describe, expect, it, vi } from "vitest";
import { createAnalyticsSpanStore, createDefaultSpanStore } from "./clickhouse-span-store";

describe("analytics span store lifecycle", () => {
  it("registers analytics-span-store and closes the lazily loaded writer from the shutdown task", async () => {
    const write = vi.fn(async () => {});
    const close = vi.fn(async () => {});
    const tasks = new Map<string, () => Promise<void>>();
    const store = createAnalyticsSpanStore((name, task) => tasks.set(name, task), {
      load: async () => ({ write, close }),
    });

    await store.write([{} as never]);
    expect(write).toHaveBeenCalledTimes(1);
    const shutdown = tasks.get("analytics-span-store");
    expect(shutdown).toBeDefined();
    await shutdown?.();
    expect(close).toHaveBeenCalledTimes(1);
  });

  it("does not load the writer when closed before any write", async () => {
    const load = vi.fn(async () => ({ write: vi.fn(), close: vi.fn() }));
    const store = createDefaultSpanStore({ load });

    await store.close();
    expect(load).not.toHaveBeenCalled();
  });
});
