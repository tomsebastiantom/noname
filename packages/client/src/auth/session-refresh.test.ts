// @vitest-environment happy-dom
import {
  fetchWithSessionRecovery,
  refreshSessionOnce,
  shouldCoordinateSessionRecovery,
} from "@noname/auth/session-recovery";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  clientSessionRecoveryOptions,
  SESSION_REFRESH_ACTION_PATH,
  terminateBrowserSession,
} from "./session-refresh";
import { recordSessionIdentity, sessionUserId } from "./session";

function clearCookies() {
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
  document.cookie = "__Host-nn_session=; Path=/; Max-Age=0";
}

beforeEach(() => {
  clearCookies();
  document.cookie = "__Host-nn_csrf=csrf-1; Path=/; Secure";
  window.history.replaceState({}, "", "/login");
  Object.defineProperty(window.navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, work: () => Promise<unknown>) => Promise.resolve(work()),
    },
  });
  recordSessionIdentity({ userId: "user-1", email: "ada@example.com", displayName: "Ada" });
});

afterEach(() => {
  vi.unstubAllGlobals();
  clearCookies();
  sessionUserId();
});

describe("session recovery coordination", () => {
  it("coordinates 401 recovery for session API calls but not public auth endpoints", () => {
    expect(shouldCoordinateSessionRecovery("/api/documents/page", "http://store.test")).toBe(true);
    expect(shouldCoordinateSessionRecovery("/api/auth/yogastore/login", "http://store.test")).toBe(
      false,
    );
    expect(shouldCoordinateSessionRecovery("/api/auth/logout", "http://store.test")).toBe(false);
    expect(shouldCoordinateSessionRecovery("/api/auth/yogastore/config", "http://store.test")).toBe(
      false,
    );
    expect(shouldCoordinateSessionRecovery("/api/signup/status", "http://store.test")).toBe(false);
    expect(shouldCoordinateSessionRecovery("https://cdn.example/file", "http://store.test")).toBe(
      false,
    );
  });

  it("requires the non-sensitive session hint before refreshing", () => {
    clearCookies();
    expect(shouldCoordinateSessionRecovery("/api/documents/page", "http://store.test")).toBe(false);
  });

  it("single-flights concurrent refreshes through the dedicated endpoint with the CSRF header", async () => {
    let release!: (response: Response) => void;
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn(() => pending);
    vi.stubGlobal("fetch", fetchMock);

    const first = refreshSessionOnce({ refreshPath: SESSION_REFRESH_ACTION_PATH });
    const second = refreshSessionOnce({ refreshPath: SESSION_REFRESH_ACTION_PATH });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(SESSION_REFRESH_ACTION_PATH);
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-csrf-token")).toBe("csrf-1");

    release(new Response("{}", { status: 200 }));
    await expect(first).resolves.toBe("refreshed");
    await expect(second).resolves.toBe("refreshed");
  });

  it("treats only an explicit 401 session_refresh_failed as invalid; all other failures are transient", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        Response.json(
          { error: "Session could not be refreshed", code: "session_refresh_failed" },
          { status: 401 },
        ),
      ),
    );
    await expect(refreshSessionOnce({ refreshPath: SESSION_REFRESH_ACTION_PATH })).resolves.toBe(
      "invalid",
    );

    for (const [status, body] of [
      [401, { error: "Session invalid", code: "session_invalid" }],
      [403, { error: "CSRF token missing or invalid" }],
      [429, { error: "rate limited" }],
      [500, { error: "boom" }],
      [502, { error: "bad gateway" }],
      [503, { error: "temporarily unavailable" }],
    ] as const) {
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json(body, { status })),
      );
      await expect(refreshSessionOnce({ refreshPath: SESSION_REFRESH_ACTION_PATH })).resolves.toBe(
        "transient",
      );
    }
  });

  it("single-flights org-independent logout on localhost (no tenant slug) and clears in-memory identity", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(window.location.hostname).toBe("localhost");

    const first = terminateBrowserSession();
    const second = terminateBrowserSession();
    await expect(first).resolves.toBe(true);
    await expect(second).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/auth/logout");
    expect(init.method).toBe("POST");
    expect(new Headers(init.headers).get("x-csrf-token")).toBe("csrf-1");
    expect(sessionUserId()).toBeNull();
  });

  it("client options use the shared helper and log out once on an explicit invalid refresh", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === SESSION_REFRESH_ACTION_PATH) {
        return Response.json(
          { error: "Session could not be refreshed", code: "session_refresh_failed" },
          { status: 401 },
        );
      }
      if (url === "/api/auth/logout") return Response.json({ data: { revoked: true } });
      return Response.json({ error: "Unauthorized" }, { status: 401 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const response = await fetchWithSessionRecovery(
      "/api/documents/page",
      {},
      clientSessionRecoveryOptions(),
    );

    expect(response.status).toBe(401);
    expect(fetchMock.mock.calls.map((call) => String(call[0]))).toEqual([
      "/api/documents/page",
      SESSION_REFRESH_ACTION_PATH,
      "/api/auth/logout",
    ]);
  });
});
