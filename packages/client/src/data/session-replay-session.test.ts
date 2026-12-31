// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchReplayChunk } from "./session-replay";

const REFRESH_PATH = "/api/auth/session/refresh";

beforeEach(() => {
  document.cookie = "__Host-nn_csrf=replay-csrf; Path=/; Secure";
  Object.defineProperty(window.navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, work: () => Promise<unknown>) => Promise.resolve(work()),
    },
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
});

describe("session replay direct fetch session recovery", () => {
  it("refreshes once and retries the chunk read after a retryable near-expiry 401", async () => {
    const chunkUrl = "/api/analytics/replay/chunks/session-1/chunk-0";
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let chunkCalls = 0;
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === REFRESH_PATH) {
        refreshCalls += 1;
        return Response.json({ data: { refreshed: true } }, { status: 200 });
      }
      chunkCalls += 1;
      if (chunkCalls === 1) {
        return Response.json(
          { error: "Session refresh required", code: "session_refresh_required" },
          { status: 401 },
        );
      }
      return Response.json([{ type: 4, data: { href: "/" } }], { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const chunk = await fetchReplayChunk("session-1/chunk-0");

    expect(chunk).toMatchObject({ state: "loaded", storageKey: "session-1/chunk-0" });
    if (chunk.state === "loaded") {
      expect(chunk.events).toEqual([{ type: 4, data: { href: "/" } }]);
    }
    expect(calls.map((call) => call.url)).toEqual([chunkUrl, REFRESH_PATH, chunkUrl]);
    expect(refreshCalls).toBe(1);
    expect(new Headers(calls[1]?.init?.headers).get("x-csrf-token")).toBe("replay-csrf");
    for (const call of calls) {
      expect(new Headers(call.init?.headers).has("Authorization")).toBe(false);
    }
  });
});
