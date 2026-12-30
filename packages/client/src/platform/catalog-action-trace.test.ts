import { describe, expect, it, vi } from "vitest";

const hoisted = vi.hoisted(() => ({
  background: false,
  runBrowserAction: vi.fn(async (name: string, work: () => unknown) => {
    void name;
    return await work();
  }),
}));

vi.mock("./browser-observability", () => ({
  runBrowserAction: hoisted.runBrowserAction,
  isBrowserBackgroundInvocation: () => hoisted.background,
}));

const runBrowserAction = hoisted.runBrowserAction;

import { wrapCatalogActionHandlers } from "./catalog-action-trace";

describe("catalog action trace wrapper", () => {
  it("runs every handler invocation inside one named browser action", async () => {
    runBrowserAction.mockClear();
    const handlers = {
      createAudience: vi.fn(async (params: unknown, setState: unknown) => {
        void setState;
        return { params };
      }),
      metadata: 42,
    };
    const wrapped = wrapCatalogActionHandlers(handlers);
    const result = await (wrapped.createAudience as (...args: unknown[]) => unknown)(
      { key: "early" },
      "setState",
    );

    expect(runBrowserAction).toHaveBeenCalledTimes(1);
    expect(runBrowserAction.mock.calls[0]?.[0]).toBe("createAudience");
    expect(handlers.createAudience).toHaveBeenCalledWith({ key: "early" }, "setState");
    expect(result).toEqual({ params: { key: "early" } });
    expect(wrapped.metadata).toBe(42);
  });

  it("propagates a handler failure to the caller", async () => {
    runBrowserAction.mockClear();
    const wrapped = wrapCatalogActionHandlers({
      failing: vi.fn(async () => {
        throw new Error("nope");
      }),
    });
    await expect((wrapped.failing as () => Promise<unknown>)()).rejects.toThrow("nope");
  });

  it("does not open a user action for a handler invoked inside a background invocation", async () => {
    runBrowserAction.mockClear();
    hoisted.background = true;
    try {
      const handler = vi.fn((params: unknown) => ({ params }));
      const wrapped = wrapCatalogActionHandlers({ loadDashboard: handler });
      const result = (wrapped.loadDashboard as (params: unknown) => unknown)({ page: 1 });
      expect(result).toEqual({ params: { page: 1 } });
      expect(handler).toHaveBeenCalledWith({ page: 1 });
      expect(runBrowserAction).not.toHaveBeenCalled();
    } finally {
      hoisted.background = false;
    }
  });
});
