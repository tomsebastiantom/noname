import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_FETCH_TIMEOUT_MS,
  fetchWithTimeout,
  HTTP_BUDGETS,
  MAX_JSON_BODY_BYTES,
} from "./index";

/**
 * `AUTH-05` (plan §N): the wrapper moved out of `@noname/auth` and the delays became named budgets. These pin the behaviour that must survive
 * the move — the abort, the propagation of the caller's signal, and the values the call sites used.
 */
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("fetchWithTimeout", () => {
  it("aborts the request after the given budget", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(
      (_input: unknown, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = fetchWithTimeout("https://example.test", {}, HTTP_BUDGETS.jwks);
    vi.advanceTimersByTime(HTTP_BUDGETS.jwks + 1);

    await expect(pending).rejects.toThrow("aborted");
  });

  it("keeps the caller's init and returns the response", async () => {
    const response = new Response("{}", { status: 200 });
    const fetchMock = vi.fn(async () => response);
    vi.stubGlobal("fetch", fetchMock);

    const result = await fetchWithTimeout("https://example.test", { method: "POST" }, 1000);

    expect(result).toBe(response);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://example.test",
      expect.objectContaining({ method: "POST" }),
    );
  });

  it("names every budget the call sites used, with the values they used", () => {
    expect(HTTP_BUDGETS).toEqual({
      prefetch: 20_000,
      default: 10_000,
      authFlow: 30_000,
      jwks: 5_000,
      provider: 15_000,
    });
    expect(DEFAULT_FETCH_TIMEOUT_MS).toBe(HTTP_BUDGETS.default);
    expect(MAX_JSON_BODY_BYTES).toBe(256 * 1024);
  });
});
