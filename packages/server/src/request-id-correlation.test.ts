import { type Span, trace } from "@opentelemetry/api";
import { Hono } from "hono";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runWithRequestContext } from "./kernel/http/request-context";
import { requestIdMiddleware } from "./kernel/http/request-id";
import { logLine, logRaw } from "./platform/logger";

/**
 * SRV-C-09: one id joins logs, spans and audit rows.
 *
 * The request id already existed and reached three audit rows; no log line carried it and the span knew nothing about it. These tests pin
 * the two halves: a log line inside a request carries the id, and the middleware stamps it on the active span.
 */
function captureLogs(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
    lines.push(args.map((arg) => String(arg)).join(" "));
  });
  return lines;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("request id correlation", () => {
  it("stamps requestId on a log line", () => {
    const lines = captureLogs();

    runWithRequestContext("req-123", () => logLine("info", "checkout created"));

    const line = JSON.parse(lines.join("\n")) as Record<string, unknown>;
    expect(line.requestId).toBe("req-123");
    expect(line.message).toBe("checkout created");
  });

  it("appends correlation ids to a drop-in console call", () => {
    const lines = captureLogs();

    runWithRequestContext("req-456", () => logRaw("info", "[redis-fanout] ready"));

    // The platform migration replaces the callee, so the ids ride along as one trailing object without rewriting each call.
    expect(lines.join(" ")).toContain("[redis-fanout] ready");
    expect(lines.join(" ")).toContain('"requestId":"req-456"');
  });

  /**
   * Trace/span ids on a log line are asserted indirectly: the middleware test below proves the active span receives `request.id`, and
   * `correlation()` reads `trace.getSpan(context.active())`. A synthetic span cannot prove it here — the API's no-op context carrier
   * ignores a fake span, so the assertion would test the carrier rather than the logger.
   */
  it("puts the request id on the active span", async () => {
    const setAttribute = vi.fn();
    vi.spyOn(trace, "getActiveSpan").mockReturnValue({ setAttribute } as unknown as Span);

    const app = new Hono();
    app.use("*", requestIdMiddleware);
    app.get("/", (c) => c.json({ ok: true }));

    await app.request("/", { headers: { "x-request-id": "req-from-header-01" } });

    expect(setAttribute).toHaveBeenCalledWith("request.id", "req-from-header-01");
  });

  it("generates an id when the incoming one is unsafe", async () => {
    const setAttribute = vi.fn();
    vi.spyOn(trace, "getActiveSpan").mockReturnValue({ setAttribute } as unknown as Span);

    const app = new Hono();
    app.use("*", requestIdMiddleware);
    app.get("/", (c) => c.json({ ok: true }));

    const response = await app.request("/", { headers: { "x-request-id": "spaces are not safe" } });

    const stamped = setAttribute.mock.calls[0]?.[1] as string;
    expect(stamped).not.toBe("spaces are not safe");
    expect(response.headers.get("x-request-id")).toBe(stamped);
  });
});
