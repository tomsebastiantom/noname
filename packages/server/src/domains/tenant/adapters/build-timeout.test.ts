import { describe, expect, it, vi } from "vitest";
import { BuildTimeoutError, withBuildTimeout } from "./build-timeout";

describe("withBuildTimeout", () => {
  it("rejects with a typed timeout and disposes the work", async () => {
    vi.useFakeTimers();
    const dispose = vi.fn(async () => undefined);
    const never = new Promise<string>(() => undefined);

    const pending = withBuildTimeout(never, dispose, 5_000);
    const assertion = expect(pending).rejects.toBeInstanceOf(BuildTimeoutError);
    await vi.advanceTimersByTimeAsync(5_000);
    await assertion;
    // Give the post-settle disposal a tick to run.
    await Promise.resolve();

    expect(dispose).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it("does not dispose or fire a timeout when the build wins", async () => {
    vi.useFakeTimers();
    const dispose = vi.fn();
    const quick = Promise.resolve("ok");

    const value = await withBuildTimeout(quick, dispose, 5_000);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(value).toBe("ok");
    expect(dispose).not.toHaveBeenCalled();
    vi.useRealTimers();
  });

  it("propagates a compile error without disposing", async () => {
    vi.useFakeTimers();
    const dispose = vi.fn();
    const failed = Promise.reject(new Error("compile error"));

    await expect(withBuildTimeout(failed, dispose, 5_000)).rejects.toThrow(/compile error/);
    expect(dispose).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});
