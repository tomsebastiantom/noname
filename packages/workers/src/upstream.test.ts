import { describe, expect, it } from "vitest";
import { classifyUpstreamFailure, upstreamUnavailableResponse } from "./upstream";

/**
 * WRK-07: the edge had no origin-unavailable type, so each route improvised — four behaviours, two of them a 200.
 */
describe("upstream failure classification", () => {
  it("separates a timeout from a plain outage", () => {
    const abort = Object.assign(new Error("aborted"), { name: "AbortError" });
    expect(classifyUpstreamFailure(abort).code).toBe("origin_timeout");
    expect(classifyUpstreamFailure(new Error("timed out after 4000ms")).code).toBe(
      "origin_timeout",
    );
    expect(classifyUpstreamFailure(new Error("connect ECONNREFUSED")).code).toBe(
      "origin_unavailable",
    );
  });

  it("answers 503 with a Retry-After and no public cache", async () => {
    const response = upstreamUnavailableResponse({
      code: "origin_unavailable",
      retryAfterSeconds: 15,
      detail: "HTTP 503",
    });

    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("15");
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ code: "origin_unavailable" });
  });
});
