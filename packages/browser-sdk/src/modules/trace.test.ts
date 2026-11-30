import { describe, expect, it } from "vitest";
import { createTraceModule } from "./trace";

/**
 * BSDK-08: trace identity lived in module scope, so a second `init()` rewrote the first SDK's trace id — two bundles, a
 * hot reload or a test produced spans with mismatched parents, and nothing could be torn down.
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
