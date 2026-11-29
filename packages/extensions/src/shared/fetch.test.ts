import { afterEach, describe, expect, it, vi } from "vitest";
import { EXTENSION_FETCH_TIMEOUT_MS, extensionFetch } from "./fetch";

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("extensionFetch", () => {
  it("bounds the request with a timeout signal", async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);

    await extensionFetch("/api/x");

    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("names the budget when the request times out", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      }),
    );

    await expect(extensionFetch("/api/slow")).rejects.toThrow(
      new RegExp(`timed out after ${EXTENSION_FETCH_TIMEOUT_MS}ms`),
    );
  });
});
