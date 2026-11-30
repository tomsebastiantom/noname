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
