import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CliFetchError, cliFetch, cliFetchJson } from "./http";

/**
 * CLI2-02: seven fetch sites had three failure policies and no deadline. The client makes the policy explicit and
 * every call bounded.
 */
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("cliFetch", () => {
  it("returns the response on success", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true })),
    );

    const response = await cliFetch("http://api.test/x", {}, { policy: "fatal", what: "test" });
    expect(response?.ok).toBe(true);
  });

  it("throws a named error for a fatal failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 503 })),
    );

    await expect(
      cliFetch("http://api.test/x", {}, { policy: "fatal", what: "record gate decision" }),
    ).rejects.toThrow(/record gate decision: HTTP 503/);
  });

  it("warns and returns null for a degraded failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("", { status: 500 })),
    );

    await expect(
      cliFetch("http://api.test/x", {}, { policy: "degrade", what: "read result cache" }),
    ).resolves.toBeNull();
    expect(String(warn.mock.calls[0]?.[0])).toContain("read result cache unavailable");
  });

  it("bounds every call with a timeout", async () => {
    const fetchMock = vi.fn(
      async (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const pending = cliFetch(
      "http://api.test/slow",
      {},
      { policy: "fatal", what: "test", timeoutMs: 5 },
    );
    await expect(pending).rejects.toBeInstanceOf(CliFetchError);
    const init = fetchMock.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
  });

  it("reports invalid JSON as the named call", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("not json")),
    );

    await expect(
      cliFetchJson("http://api.test/x", {}, { policy: "fatal", what: "record gate decision" }),
    ).rejects.toThrow(/record gate decision: invalid JSON body/);
  });
});

describe("the eval command has no bare fetch left", () => {
  it("routes every request through the client", () => {
    const source = readFileSync(new URL("../commands/eval.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(/(?<![A-Za-z])fetch\(/);
    expect(source).toMatch(/cliFetch\(/);
  });
});
