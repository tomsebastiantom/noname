import { describe, expect, it, vi } from "vitest";
import { noteSwallowed, noteSwallowedUnreachable, unreachableCode } from "./swallowed";

/**
 * Two different failures must not look the same in a boot log.
 *
 * "The edge is not up yet" is expected on every dev start (the API boots first) and receives one bounded line;
 * a bad URL, a 500 or a malformed body keeps its full cause, because that trace *is* the diagnosis.
 */
describe("noteSwallowedUnreachable", () => {
  it("classifies a refused connection as 'not answering yet' and does not log a stack", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    const consoleLog = vi.spyOn(console, "log").mockImplementation(() => {});
    try {
      // The shape Node's fetch throws: TypeError("fetch failed") with the socket error nested in `cause`.
      const fetchFailure = new TypeError("fetch failed", {
        cause: Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:8787"), {
          code: "ECONNREFUSED",
        }),
      });

      expect(noteSwallowedUnreachable("platform.edge-assertion-key", fetchFailure)).toBe(true);
      const logged = [...consoleLog.mock.calls, ...consoleError.mock.calls].flat().map(String);
      expect(logged.some((line) => line.includes("ECONNREFUSED"))).toBe(true);
      // A stack would print frames; the summary must not carry one.
      expect(logged.some((line) => line.includes("    at "))).toBe(false);
    } finally {
      consoleLog.mockRestore();
      consoleError.mockRestore();
    }
  });

  it("classifies an aborted request by its name, which is all an AbortSignal timeout leaves", () => {
    // AWS SDK / `AbortSignal.timeout()` shape: no `code`, only `name`, with a nested DOMException.
    const aborted = Object.assign(new Error("Request aborted"), {
      name: "AbortError",
      cause: Object.assign(new Error("The operation was aborted due to timeout"), {
        name: "TimeoutError",
      }),
    });

    expect(unreachableCode(aborted)).toBe("ETIMEDOUT");
    expect(noteSwallowedUnreachable("analytics.replay-storage-probe", aborted)).toBe(true);
  });

  it("leaves a real defect to the full cause", () => {
    // No code at all: a parse error, a provider 500 — the caller must fall back to noteSwallowed.
    expect(
      noteSwallowedUnreachable("platform.edge-assertion-key", new Error("bad jwks body")),
    ).toBe(false);
    expect(
      noteSwallowedUnreachable(
        "platform.edge-assertion-key",
        Object.assign(new Error("HTTP 500"), { code: "ERR_HTTP_500" }),
      ),
    ).toBe(false);
  });

  it("still counts the site so an outage is visible in metrics", () => {
    const spy = vi.fn();
    vi.spyOn(console, "log").mockImplementation(spy);
    try {
      noteSwallowed("platform.test-site", new Error("boom"));
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      vi.restoreAllMocks();
    }
  });
});
