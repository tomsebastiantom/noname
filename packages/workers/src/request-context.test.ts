import { describe, expect, it, vi } from "vitest";
import { createRequestContext, logLine, traceIdFromTraceparent } from "./request-context";

/**
 * WRK-10: the edge had no request-lifecycle object, so every log site re-invented its message and forgot the
 * context — an incident could not be tied to a tenant, a path or a lane from the edge's own output.
 */
describe("request context", () => {
  it("parses a valid traceparent and rejects the malformed or all-zero", () => {
    expect(traceIdFromTraceparent("00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01")).toBe(
      "4bf92f3577b34da6a3ce929d0e0e4736",
    );
    expect(traceIdFromTraceparent("garbage")).toBeNull();
    expect(
      traceIdFromTraceparent("00-00000000000000000000000000000000-00f067aa0ba902b7-01"),
    ).toBeNull();
    expect(traceIdFromTraceparent(null)).toBeNull();
  });

  it("stamps an id when the caller sent none", () => {
    const first = createRequestContext("GET", "/admin", { siteId: "yogastore", lane: "assertion" });
    const second = createRequestContext("GET", "/admin");

    expect(first.requestId).toHaveLength(36);
    expect(first.requestId).not.toBe(second.requestId);
    expect(first).toMatchObject({ siteId: "yogastore", lane: "assertion", orgSource: "none" });
  });

  it("every log line carries the id, the path and the lane", () => {
    const context = createRequestContext("POST", "/api/flags", {
      traceparent: "00-4bf92f3577b34da6a3ce929d0e0e4736-00f067aa0ba902b7-01",
      siteId: "yogastore",
      orgSource: "host",
      lane: "hmac",
    });

    const recorded: string[] = [];
    const capture = (line: string) => recorded.push(line);
    vi.spyOn(console, "info").mockImplementation(capture);

    logLine(context, { level: "info", message: "request", durationMs: 12 });

    const entry = JSON.parse(recorded[0] ?? "{}") as Record<string, unknown>;
    expect(entry).toMatchObject({
      message: "request",
      requestId: context.requestId,
      traceId: "4bf92f3577b34da6a3ce929d0e0e4736",
      method: "POST",
      path: "/api/flags",
      siteId: "yogastore",
      orgSource: "host",
      lane: "hmac",
      durationMs: 12,
    });
    vi.restoreAllMocks();
  });

  it("routes the level to the matching console method", () => {
    const context = createRequestContext("GET", "/");
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);

    logLine(context, { level: "error", message: "boom", error: "exploded" });

    expect(error).toHaveBeenCalledWith(expect.stringContaining('"level":"error"'));
    vi.restoreAllMocks();
  });
});
