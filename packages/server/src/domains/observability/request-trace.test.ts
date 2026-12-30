import { describe, expect, it } from "vitest";
import type { StoredSpanRow } from "./read-ports";
import { layoutSpanTree, safeSpanAttributes, summarizeTraceSpans } from "./request-trace";

const TRACE = "a".repeat(32);
const BASE = Date.parse("2026-12-01T10:00:00.000Z");

function span(
  spanId: string,
  overrides: Partial<StoredSpanRow> & { startMs?: number } = {},
): StoredSpanRow {
  const { startMs = 0, ...rest } = overrides;
  return {
    traceId: TRACE,
    spanId,
    parentSpanId: null,
    service: "noname-server",
    kind: "internal",
    name: `span-${spanId}`,
    startTime: new Date(BASE + startMs),
    durationMs: 10,
    status: "ok",
    outcome: "ok",
    route: null,
    requestId: null,
    sessionId: null,
    userId: null,
    attributes: {},
    ...rest,
  };
}

describe("summarizeTraceSpans", () => {
  it("picks the null-parent root before an earlier parented span and computes duration end-to-end", () => {
    const spans = [
      span("b", { startMs: 0, parentSpanId: "c", durationMs: 100 }),
      span("c", { startMs: 20, parentSpanId: null, durationMs: 30, service: "web", name: "root" }),
      span("a", { startMs: 5, parentSpanId: "c", durationMs: 20 }),
    ];
    const summary = summarizeTraceSpans(spans);
    expect(summary).toMatchObject({
      rootSpanId: "c",
      rootName: "root",
      rootService: "web",
      spanCount: 3,
      startTime: new Date(BASE),
      durationMs: 100,
    });
  });

  it("falls back to the earliest span when no stored span has a null parent", () => {
    const spans = [
      span("b", { startMs: 10, parentSpanId: "x" }),
      span("a", { startMs: 0, parentSpanId: "y" }),
    ];
    expect(summarizeTraceSpans(spans)?.rootSpanId).toBe("a");
  });

  it("ranks outcomes error over rejected over ok and reports error status", () => {
    const spans = [
      span("a", { outcome: "ok", status: "ok" }),
      span("b", { outcome: "rejected", status: "ok" }),
      span("c", { outcome: "ok", status: "error" }),
    ];
    expect(summarizeTraceSpans(spans)).toMatchObject({
      outcome: "rejected",
      status: "error",
    });
    expect(
      summarizeTraceSpans([...spans, span("d", { outcome: "error", status: "ok" })])?.outcome,
    ).toBe("error");
  });

  it("uses the root route first and the earliest non-empty route otherwise; identity falls back in order", () => {
    const withRootRoute = summarizeTraceSpans([
      span("root", { startMs: 10, route: "/root" }),
      span("child", {
        startMs: 0,
        parentSpanId: "root",
        route: "/child",
        sessionId: "s1",
        userId: "u1",
        requestId: "r1",
      }),
    ]);
    expect(withRootRoute).toMatchObject({
      route: "/root",
      sessionId: "s1",
      userId: "u1",
      requestId: "r1",
    });
    const withoutRootRoute = summarizeTraceSpans([
      span("root", { startMs: 10 }),
      span("early", { startMs: 0, parentSpanId: "root", route: "/early" }),
      span("late", { startMs: 20, parentSpanId: "root", route: "/late" }),
    ]);
    expect(withoutRootRoute?.route).toBe("/early");
  });
});

describe("layoutSpanTree", () => {
  it("assigns depth from the root, relative offsets from the earliest start and sorts by start then id", () => {
    const spans = [
      span("child", { startMs: 30, parentSpanId: "root", durationMs: 5 }),
      span("root", { startMs: 10, durationMs: 40 }),
      span("grandchild", { startMs: 35, parentSpanId: "child", durationMs: 5 }),
      span("early", { startMs: 0, parentSpanId: null, durationMs: 1 }),
    ];
    const layout = layoutSpanTree(spans);
    expect(layout.map((entry) => entry.span.spanId)).toEqual([
      "early",
      "root",
      "child",
      "grandchild",
    ]);
    expect(layout.map((entry) => entry.depth)).toEqual([0, 0, 1, 2]);
    expect(layout.map((entry) => entry.startOffsetMs)).toEqual([0, 10, 30, 35]);
    expect(layout[2]?.parentSpanId).toBe("root");
  });

  it("treats an orphan as a root instead of dropping it or inventing a parent", () => {
    const spans = [
      span("orphan", { startMs: 5, parentSpanId: "missing" }),
      span("child", { startMs: 10, parentSpanId: "orphan" }),
    ];
    const layout = layoutSpanTree(spans);
    expect(layout.map((entry) => entry.span.spanId)).toEqual(["orphan", "child"]);
    expect(layout[0]).toMatchObject({ parentSpanId: null, depth: 0 });
    expect(layout[1]).toMatchObject({ parentSpanId: "orphan", depth: 1 });
  });

  it("breaks a parent cycle at the earliest span deterministically and keeps every span", () => {
    const spans = [
      span("b", { startMs: 20, parentSpanId: "a" }),
      span("a", { startMs: 10, parentSpanId: "b" }),
      span("c", { startMs: 30, parentSpanId: "b" }),
    ];
    const layout = layoutSpanTree(spans);
    expect(layout.map((entry) => entry.span.spanId).sort()).toEqual(["a", "b", "c"]);
    const a = layout.find((entry) => entry.span.spanId === "a");
    const b = layout.find((entry) => entry.span.spanId === "b");
    const c = layout.find((entry) => entry.span.spanId === "c");
    expect(a).toMatchObject({ parentSpanId: null, depth: 0 });
    expect(b).toMatchObject({ parentSpanId: "a", depth: 1 });
    expect(c).toMatchObject({ parentSpanId: "b", depth: 2 });
  });

  it("leaves safe attributes only: stored allowlist keys survive, others are dropped", () => {
    expect(
      safeSpanAttributes({
        "db.operation": "INSERT",
        "http.route": "/api/runtime/checkout",
        url: "https://example.com/?token=secret",
        "db.query.text": "SELECT secret",
      }),
    ).toEqual({
      "db.operation": "INSERT",
      "http.route": "/api/runtime/checkout",
    });
  });
});
