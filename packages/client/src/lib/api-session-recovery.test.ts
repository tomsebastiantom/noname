// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiAuthError, apiFetchDataParsed, type ResponseSchema } from "./api";
import { SESSION_REFRESH_ACTION_PATH } from "../auth/session-refresh";

const schema: ResponseSchema<{ ok: boolean }> = {
  parse(value: unknown) {
    const data = value as { ok?: unknown };
    if (typeof data?.ok !== "boolean") throw new Error("bad payload");
    return { ok: data.ok };
  },
};

type Step = { status: number; body?: unknown };
type Call = { url: string; init?: RequestInit };

function scriptedFetch(steps: Step[]) {
  const calls: Call[] = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init });
    const step = steps.shift();
    if (!step) throw new Error(`unexpected fetch ${String(input)}`);
    return Response.json(step.body ?? {}, { status: step.status });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { calls, fetchMock };
}

beforeEach(() => {
  document.cookie = "__Host-nn_csrf=csrf-1; Path=/; Secure";
  let lockTail: Promise<unknown> = Promise.resolve();
  Object.defineProperty(window.navigator, "locks", {
    configurable: true,
    value: {
      request: (_name: string, work: () => Promise<unknown>) => {
        const result = lockTail.then(() => work());
        lockTail = result.then(
          () => undefined,
          () => undefined,
        );
        return result;
      },
    },
  });
  window.history.replaceState({}, "", "/login");
});

afterEach(() => {
  vi.unstubAllGlobals();
  document.cookie = "__Host-nn_csrf=; Path=/; Secure; Max-Age=0";
});

describe("client session recovery on 401", () => {
  it("refreshes once through the dedicated endpoint and retries the original request once", async () => {
    const script = scriptedFetch([
      { status: 401, body: { error: "Unauthorized", code: "UNAUTHORIZED" } },
      { status: 200, body: { data: { refreshed: true } } },
      { status: 200, body: { data: { ok: true } } },
    ]);

    const result = await apiFetchDataParsed("/api/documents/page", schema);

    expect(result).toEqual({ ok: true });
    expect(script.calls.map((call) => call.url)).toEqual([
      "/api/documents/page",
      SESSION_REFRESH_ACTION_PATH,
      "/api/documents/page",
    ]);
    expect(new Headers(script.calls[0]?.init?.headers).get("x-csrf-token")).toBe("csrf-1");
    expect(new Headers(script.calls[0]?.init?.headers).has("Authorization")).toBe(false);
    expect(script.calls[0]?.init?.credentials).toBe("same-origin");
  });

  it("logs out and does not retry the original when the refresh token is rejected", async () => {
    const script = scriptedFetch([
      { status: 401, body: { error: "Unauthorized", code: "UNAUTHORIZED" } },
      {
        status: 401,
        body: { error: "Session could not be refreshed", code: "session_refresh_failed" },
      },
      { status: 200, body: { data: { revoked: true } } },
    ]);

    await expect(apiFetchDataParsed("/api/documents/page", schema)).rejects.toBeInstanceOf(
      ApiAuthError,
    );
    expect(script.calls.map((call) => call.url)).toEqual([
      "/api/documents/page",
      SESSION_REFRESH_ACTION_PATH,
      "/api/auth/logout",
    ]);
  });

  it("logs out when the retry still answers 401 after a successful refresh", async () => {
    const script = scriptedFetch([
      { status: 401, body: { error: "Unauthorized" } },
      { status: 200, body: { data: { refreshed: true } } },
      { status: 401, body: { error: "Still unauthorized" } },
      { status: 200, body: { data: { revoked: true } } },
    ]);

    await expect(apiFetchDataParsed("/api/documents/page", schema)).rejects.toBeInstanceOf(
      ApiAuthError,
    );
    expect(script.calls.map((call) => call.url)).toEqual([
      "/api/documents/page",
      SESSION_REFRESH_ACTION_PATH,
      "/api/documents/page",
      "/api/auth/logout",
    ]);
  });

  it("keeps the cookie and does not log out on 403/429/500/502/503 refresh failures", async () => {
    for (const status of [403, 429, 500, 502, 503]) {
      const script = scriptedFetch([
        {
          status: 401,
          body: { error: "Session refresh required", code: "session_refresh_required" },
        },
        { status, body: { error: "Session refresh temporarily unavailable" } },
      ]);

      await expect(apiFetchDataParsed("/api/documents/page", schema)).rejects.toMatchObject({
        code: "SESSION_REFRESH_UNAVAILABLE",
        status: 503,
      });
      expect(script.calls.map((call) => call.url)).toEqual([
        "/api/documents/page",
        SESSION_REFRESH_ACTION_PATH,
      ]);
      expect(document.cookie).toContain("__Host-nn_csrf=csrf-1");
    }
  });

  it("does not log out when the refresh endpoint answers 401 without session_refresh_failed", async () => {
    const script = scriptedFetch([
      { status: 401, body: { error: "Unauthorized" } },
      { status: 401, body: { error: "Session invalid", code: "session_invalid" } },
    ]);

    await expect(apiFetchDataParsed("/api/documents/page", schema)).rejects.toMatchObject({
      code: "SESSION_REFRESH_UNAVAILABLE",
      status: 503,
    });
    expect(script.calls.map((call) => call.url)).toEqual([
      "/api/documents/page",
      SESSION_REFRESH_ACTION_PATH,
    ]);
  });

  it("two concurrent near-expiry requests share one locked refresh and both recover", async () => {
    const attempts = new Map<string, number>();
    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url === SESSION_REFRESH_ACTION_PATH) {
        refreshCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 10));
        return Response.json({ data: { refreshed: true } }, { status: 200 });
      }
      const attempt = (attempts.get(url) ?? 0) + 1;
      attempts.set(url, attempt);
      if (attempt === 1) {
        return Response.json(
          { error: "Session refresh required", code: "session_refresh_required" },
          { status: 401 },
        );
      }
      return Response.json({ data: { ok: true } }, { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const [first, second] = await Promise.all([
      apiFetchDataParsed("/api/documents/a", schema),
      apiFetchDataParsed("/api/documents/b", schema),
    ]);

    expect(first).toEqual({ ok: true });
    expect(second).toEqual({ ok: true });
    expect(refreshCalls).toBe(1);
    expect(attempts.get("/api/documents/a")).toBe(2);
    expect(attempts.get("/api/documents/b")).toBe(2);
  });

  it("does not coordinate refresh for a public login 401", async () => {
    const script = scriptedFetch([
      { status: 401, body: { error: "Invalid email or password", code: "INVALID_CREDENTIALS" } },
    ]);

    await expect(
      apiFetchDataParsed("/api/auth/yogastore/login", schema, { method: "POST" }),
    ).rejects.toMatchObject({ code: "INVALID_CREDENTIALS" });
    expect(script.calls.map((call) => call.url)).toEqual(["/api/auth/yogastore/login"]);
  });
});
