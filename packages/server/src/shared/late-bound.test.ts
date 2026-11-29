import { describe, expect, it, vi } from "vitest";
import { createLateBoundHandler } from "./late-bound";

describe("createLateBoundHandler", () => {
  it("fails loudly when used before it is wired", async () => {
    const handler = createLateBoundHandler<[string]>("auth provider publish");

    await expect(handler.run("org-1")).rejects.toThrow(/before composition wired it/);
    expect(handler.isWired()).toBe(false);
  });

  it("forwards to the wired handler", async () => {
    const handler = createLateBoundHandler<[string, number]>("hook");
    const target = vi.fn(async () => undefined);
    handler.set(target);

    await handler.run("org-1", 2);

    expect(handler.isWired()).toBe(true);
    expect(target).toHaveBeenCalledWith("org-1", 2);
  });
});
