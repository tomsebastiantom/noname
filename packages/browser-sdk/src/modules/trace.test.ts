import { afterEach, describe, expect, it, vi } from "vitest";
import { createTraceModule } from "./trace";

const originalFetch = () => Promise.resolve(new Response("{}"));

function stubWindow(): { fetch: typeof fetch } {
  const fake = { fetch: originalFetch as unknown as typeof fetch };
  vi.stubGlobal("window", fake);
  return fake;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("trace fetch patch teardown", () => {
  it("restores window.fetch when disposed", () => {
    const win = stubWindow();
    const trace = createTraceModule({ enabled: true, propagateFetch: true });
    expect(win.fetch).not.toBe(originalFetch);

    trace.dispose();

    // An un-restored patch outlives the SDK and instruments every later request.
    expect(win.fetch).toBe(originalFetch);
  });

  it("does not clobber a later patch that replaced ours", () => {
    const win = stubWindow();
    const trace = createTraceModule({ enabled: true, propagateFetch: true });
    const later = () => Promise.resolve(new Response("{}"));
    win.fetch = later as unknown as typeof fetch;

    trace.dispose();

    expect(win.fetch).toBe(later);
  });

  it("is a no-op when propagation was off", () => {
    const win = stubWindow();
    const trace = createTraceModule({ enabled: true, propagateFetch: false });

    trace.dispose();

    expect(win.fetch).toBe(originalFetch);
  });
});

/**
 * BSDK-08: trace identity lived in module scope, so a second `init()` rewrote the first SDK's trace id — two bundles, a
 * hot reload or a test produced spans with mismatched parents.
 */
describe("trace identity is per instance", () => {
  it("gives each module its own trace id", () => {
    const first = createTraceModule({ enabled: true, serviceName: "one" });
    const second = createTraceModule({ enabled: true, serviceName: "two" });

    expect(first.getContext().traceId).not.toBe(second.getContext().traceId);
    expect(first.getTraceHeaders().traceparent).toContain(first.getContext().traceId);
    expect(second.getTraceHeaders().traceparent).toContain(second.getContext().traceId);
  });

  it("advances its own span id without touching the other instance", () => {
    const first = createTraceModule({ enabled: true });
    const second = createTraceModule({ enabled: true });
    const secondBefore = second.getContext().spanId;

    const span = first.startSpan("first.instance.work");
    span.end();

    expect(second.getContext().spanId).toBe(secondBefore);
    expect(second.getContext().traceId).not.toBe(span.traceId);
  });

  it("keeps the traceparent well formed", () => {
    const module = createTraceModule({ enabled: true });
    const { traceId, spanId } = module.getContext();

    expect(traceId).toHaveLength(32);
    expect(spanId).toHaveLength(16);
    expect(module.getTraceHeaders().traceparent).toBe(`00-${traceId}-${spanId}-01`);
  });
});
