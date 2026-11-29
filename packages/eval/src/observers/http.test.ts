import { afterEach, describe, expect, it, vi } from "vitest";
import { createHttpClient } from "./http";

function client() {
  return createHttpClient({ apiBase: "http://api.test", headers: {} });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("http observer failure kinds", () => {
  it("names an HTTP status failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("nope", { status: 503 })),
    );

    const result = await client().getJson("/api/x");

    expect(result).toMatchObject({ ok: false, status: 503, kind: "http" });
  });

  it("names a timeout instead of reporting status 0 with no reason", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new DOMException("The operation timed out", "TimeoutError");
      }),
    );

    const result = await client().getJson("/api/x");

    expect(result).toMatchObject({ ok: false, kind: "timeout", status: 0 });
  });

  it("names a network failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new TypeError("fetch failed");
      }),
    );

    const result = await client().getJson("/api/x");

    expect(result).toMatchObject({ ok: false, kind: "network" });
  });

  it("names an unparseable body", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("<html>not json</html>", { status: 200 })),
    );

    const result = await client().getJson("/api/x");

    expect(result).toMatchObject({ ok: false, kind: "invalid-json" });
  });

  it("returns the body on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ data: 1 }), { status: 200 })),
    );

    expect(await client().getJson("/api/x")).toEqual({ ok: true, data: { data: 1 } });
  });
});
