import { HTTP_BUDGETS } from "@noname/http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { providerFetch } from "./provider-fetch";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("providerFetch", () => {
  it("bounds the request with an abort signal", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await providerFetch("https://api.example.com/send", { method: "POST" });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit | undefined;
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("aborts a provider that does not answer within the timeout", async () => {
    vi.useFakeTimers();
    let aborted = false;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              aborted = true;
              reject(new DOMException("aborted", "AbortError"));
            });
          }),
      ),
    );

    const pending = providerFetch("https://api.example.com/send", { method: "POST" });
    const assertion = expect(pending).rejects.toThrow(/aborted/);
    await vi.advanceTimersByTimeAsync(HTTP_BUDGETS.provider);
    await assertion;
    expect(aborted).toBe(true);
  });
});
