import { afterEach, describe, expect, it, vi } from "vitest";
import {
  fetchWithSessionRecovery,
  refreshSessionOnce,
  shouldCoordinateSessionRecovery,
} from "./recovery";

const REFRESH_PATH = "/api/auth/session/refresh";

function stubBrowser(cookie = "__Host-nn_csrf=csrf-1") {
  const lockCalls: string[] = [];
  let lockTail: Promise<unknown> = Promise.resolve();
  vi.stubGlobal("document", { cookie });
  vi.stubGlobal("navigator", {
    locks: {
      request: (name: string, work: () => Promise<unknown>) => {
        lockCalls.push(name);
        const result = lockTail.then(() => work());
        lockTail = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  return { lockCalls };
}

function jsonResponse(status: number, body: unknown = {}): Response {
  return Response.json(body, { status });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("shared browser session recovery", () => {
  it("refreshes once under the Web Locks section and retries the original request once", async () => {
    stubBrowser();
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url === REFRESH_PATH) return jsonResponse(200, { data: { refreshed: true } });
      if (calls.filter((call) => call.url === "/api/documents/page").length === 1) {
        return jsonResponse(401, {
          error: "Session refresh required",
          code: "session_refresh_required",
        });
      }
      return jsonResponse(200, { data: { ok: true } });
    });
    const onInvalid = vi.fn();

    const response = await fetchWithSessionRecovery(
      "/api/documents/page",
      { headers: { "content-type": "application/json" } },
      { refreshPath: REFRESH_PATH, fetchImpl, onInvalid },
    );

    expect(response.status).toBe(200);
    expect(calls.map((call) => call.url)).toEqual([
      "/api/documents/page",
      REFRESH_PATH,
      "/api/documents/page",
    ]);
    const refreshInit = calls[1]?.init;
    expect(new Headers(refreshInit?.headers).get("x-csrf-token")).toBe("csrf-1");
    expect(refreshInit?.method).toBe("POST");
    expect(refreshInit?.credentials).toBe("same-origin");
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it("keeps the cookie and returns a synthetic 503 without logout for transient failures", async () => {
    for (const [status, body] of [
      [403, { error: "CSRF token missing or invalid" }],
      [429, { error: "rate limited" }],
      [500, { error: "boom" }],
      [502, { error: "bad gateway" }],
      [503, { error: "temporarily unavailable" }],
      [401, { error: "Session invalid", code: "session_invalid" }],
    ] as const) {
      stubBrowser();
      const fetchImpl = vi.fn(async (input: RequestInfo | URL) =>
        String(input) === REFRESH_PATH
          ? jsonResponse(status, body)
          : jsonResponse(401, {
              error: "Session refresh required",
              code: "session_refresh_required",
            }),
      );
      const onInvalid = vi.fn();
      const response = await fetchWithSessionRecovery(
        "/api/documents/page",
        {},
        { refreshPath: REFRESH_PATH, fetchImpl, onInvalid },
      );
      expect(response.status).toBe(503);
      expect(((await response.json()) as { code?: string }).code).toBe(
        "SESSION_REFRESH_UNAVAILABLE",
      );
      expect(onInvalid).not.toHaveBeenCalled();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });

  it("treats only an explicit 401 session_refresh_failed as invalid and does not retry", async () => {
    stubBrowser();
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === REFRESH_PATH) {
        return jsonResponse(401, {
          error: "Session could not be refreshed",
          code: "session_refresh_failed",
        });
      }
      return jsonResponse(401, { error: "Original refusal", code: "ORIGINAL" });
    });
    const onInvalid = vi.fn(async () => undefined);

    const response = await fetchWithSessionRecovery(
      "/api/documents/page",
      {},
      { refreshPath: REFRESH_PATH, fetchImpl, onInvalid },
    );

    expect(response.status).toBe(401);
    expect(((await response.json()) as { code?: string }).code).toBe("ORIGINAL");
    expect(onInvalid).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["/api/documents/page", REFRESH_PATH]);
  });

  it("invokes onInvalid but does not refresh again when the single retry still answers 401", async () => {
    stubBrowser();
    const calls: string[] = [];
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push(url);
      if (url === REFRESH_PATH) return jsonResponse(200, { data: { refreshed: true } });
      return jsonResponse(401, { error: "Still unauthorized" });
    });
    const onInvalid = vi.fn(async () => undefined);

    const response = await fetchWithSessionRecovery(
      "/api/documents/page",
      {},
      { refreshPath: REFRESH_PATH, fetchImpl, onInvalid },
    );

    expect(response.status).toBe(401);
    expect(onInvalid).toHaveBeenCalledTimes(1);
    expect(calls).toEqual(["/api/documents/page", REFRESH_PATH, "/api/documents/page"]);
  });

  it("shares one locked refresh between concurrent requests and recovers both", async () => {
    const { lockCalls } = stubBrowser();
    const attempts = new Map<string, number>();
    let refreshCalls = 0;
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === REFRESH_PATH) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return jsonResponse(200, { data: { refreshed: true } });
      }
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      if (attempt === 1) {
        return jsonResponse(401, {
          error: "Session refresh required",
          code: "session_refresh_required",
        });
      }
      return jsonResponse(200, { data: { ok: true } });
    });
    const options = { refreshPath: REFRESH_PATH, fetchImpl };

    const [first, second] = await Promise.all([
      fetchWithSessionRecovery("/api/documents/a", {}, options),
      fetchWithSessionRecovery("/api/documents/b", {}, options),
    ]);

    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(refreshCalls).toBe(1);
    expect(lockCalls).toHaveLength(1);
    expect(attempts.get("/api/documents/a")).toBe(2);
    expect(attempts.get("/api/documents/b")).toBe(2);
  });

  it("skips public credential endpoints, the refresh endpoint and requests without a session hint", async () => {
    stubBrowser();
    expect(shouldCoordinateSessionRecovery("/api/documents/page", "http://store.test")).toBe(true);
    expect(shouldCoordinateSessionRecovery("/api/auth/yogastore/login", "http://store.test")).toBe(
      false,
    );
    expect(shouldCoordinateSessionRecovery("/api/auth/logout", "http://store.test")).toBe(false);
    expect(shouldCoordinateSessionRecovery("/api/signup/status", "http://store.test")).toBe(false);
    expect(
      shouldCoordinateSessionRecovery("/api/forms/public/slug/password", "http://store.test"),
    ).toBe(false);
    expect(shouldCoordinateSessionRecovery(REFRESH_PATH, "http://store.test", REFRESH_PATH)).toBe(
      false,
    );
    expect(shouldCoordinateSessionRecovery("https://cdn.example/file", "http://store.test")).toBe(
      false,
    );

    const fetchImpl = vi.fn(async () =>
      jsonResponse(401, { error: "Invalid password", code: "BAD_PASSWORD" }),
    );
    const onInvalid = vi.fn();
    const response = await fetchWithSessionRecovery(
      "/api/auth/yogastore/login",
      { method: "POST" },
      { refreshPath: REFRESH_PATH, fetchImpl, onInvalid },
    );
    expect(response.status).toBe(401);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(onInvalid).not.toHaveBeenCalled();

    stubBrowser("");
    expect(shouldCoordinateSessionRecovery("/api/documents/page", "http://store.test")).toBe(false);
  });

  it("single-flights refreshSessionOnce concurrently keyed by the contract-derived endpoint", async () => {
    stubBrowser();
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => jsonResponse(200, { data: { refreshed: true } })),
    );
    const [first, second] = await Promise.all([
      refreshSessionOnce({ refreshPath: REFRESH_PATH }),
      refreshSessionOnce({ refreshPath: REFRESH_PATH }),
    ]);
    expect(first).toBe("refreshed");
    expect(second).toBe("refreshed");
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
  });
});
