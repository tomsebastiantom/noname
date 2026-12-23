import { afterEach, describe, expect, it, vi } from "vitest";
import worker from "./index";
import type { Env } from "./types";

const base = { API_ORIGIN: "https://api.test/", WORKER_SERVER_SECRET: "secret" } as unknown as Env;
const context = {
  waitUntil() {},
  passThroughOnException() {},
} as unknown as ExecutionContext;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("GET /ready", () => {
  it("reports ready only when the API readiness endpoint answers 200", async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        new Response('{"ready":true}', { status: 200 }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const response = await worker.fetch(
      new Request("https://yogastore.localhost/ready"),
      base,
      context,
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ready: true });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://api.test/ready");
  });

  it("reports not ready when the API is not ready", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response('{"ready":false}', { status: 503 })),
    );

    const response = await worker.fetch(
      new Request("https://yogastore.localhost/ready"),
      base,
      context,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ready: false });
  });

  it("reports not ready when the API cannot be reached", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const response = await worker.fetch(
      new Request("https://yogastore.localhost/ready"),
      base,
      context,
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ ready: false });
  });
});
