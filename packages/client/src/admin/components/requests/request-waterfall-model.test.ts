import type { RequestSpan } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  criticalPathSpanIds,
  traceDisplayDuration,
  waterfallBar,
} from "./request-waterfall-model";

function span(
  spanId: string,
  overrides: Partial<RequestSpan> = {},
): RequestSpan {
  return {
    spanId: spanId.padEnd(16, "0"),
    parentSpanId: null,
    depth: 0,
    startOffsetMs: 0,
    durationMs: 10,
    service: "noname-server",
    kind: "internal",
    name: `span-${spanId}`,
    status: "ok",
    outcome: "ok",
    route: null,
    requestId: null,
    sessionId: null,
    attributes: {},
    ...overrides,
  };
}

describe("request waterfall model", () => {
  it("emphasizes the root-to-leaf chain with the largest sum of durations", () => {
    const spans = [
      span("root", { durationMs: 100 }),
      span("fetch", { parentSpanId: "root".padEnd(16, "0"), durationMs: 90 }),
      span("server", { parentSpanId: "fetch".padEnd(16, "0"), durationMs: 80 }),
      span("db", { parentSpanId: "server".padEnd(16, "0"), durationMs: 60 }),
      span("quick", { parentSpanId: "root".padEnd(16, "0"), durationMs: 20 }),
    ];
    expect([...criticalPathSpanIds(spans)].sort()).toEqual(
      ["root", "fetch", "server", "db"].map((id) => id.padEnd(16, "0")).sort(),
    );
  });

  it("breaks equal-weight ties toward the worse outcome", () => {
    const spans = [
      span("root", { durationMs: 50 }),
      span("ok", { parentSpanId: "root".padEnd(16, "0"), durationMs: 20, outcome: "ok" }),
      span("bad", {
        parentSpanId: "root".padEnd(16, "0"),
        durationMs: 20,
        outcome: "error",
        status: "error",
      }),
    ];
    const critical = criticalPathSpanIds(spans);
    expect(critical.has("bad".padEnd(16, "0"))).toBe(true);
    expect(critical.has("ok".padEnd(16, "0"))).toBe(false);
  });

  it("positions and sizes bars relative to the trace duration with a minimum visible width", () => {
    expect(waterfallBar({ startOffsetMs: 25, durationMs: 50 }, 100)).toEqual({
      leftPercent: 25,
      widthPercent: 50,
    });
    const tiny = waterfallBar({ startOffsetMs: 99.5, durationMs: 0.01 }, 100);
    expect(tiny.widthPercent).toBeGreaterThanOrEqual(1);
    expect(tiny.leftPercent + tiny.widthPercent).toBeLessThanOrEqual(100);
    expect(traceDisplayDuration([{ startOffsetMs: 10, durationMs: 5 }])).toBe(15);
    expect(traceDisplayDuration([])).toBe(1);
  });
});
