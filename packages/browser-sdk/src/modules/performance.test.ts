// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPerformanceModule } from "./performance";

type FakeObserver = {
  callback: (list: { getEntries(): unknown[] }) => void;
  options: unknown;
  disconnected: boolean;
};

let observers: FakeObserver[] = [];

class FakePerformanceObserver {
  callback: (list: { getEntries(): unknown[] }) => void;
  options: unknown = null;
  disconnected = false;

  constructor(callback: (list: { getEntries(): unknown[] }) => void) {
    this.callback = callback;
    observers.push(this as unknown as FakeObserver);
  }

  observe(options: unknown) {
    this.options = options;
  }

  disconnect() {
    this.disconnected = true;
  }
}

function resource(name: string, bytes = 100): PerformanceResourceTiming {
  return {
    name,
    initiatorType: "fetch",
    duration: 12,
    domainLookupStart: 1,
    domainLookupEnd: 2,
    connectStart: 2,
    connectEnd: 3,
    requestStart: 4,
    responseStart: 5,
    responseEnd: 6,
    transferSize: bytes,
    decodedBodySize: bytes,
  } as unknown as PerformanceResourceTiming;
}

beforeEach(() => {
  observers = [];
  vi.stubGlobal("PerformanceObserver", FakePerformanceObserver);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser performance telemetry", () => {
  it("never turns the SDK's own analytics transport into a resource_timing event", () => {
    const events: Array<{ type: string; meta?: Record<string, unknown> }> = [];
    const perf = createPerformanceModule(
      (type, meta) => events.push({ type, meta }),
      false,
      false,
      true,
      ["/api/analytics/track"],
    );
    const resourceObserver = observers.find(
      (observer) => (observer.options as { type?: string })?.type === "resource",
    );
    expect(resourceObserver).toBeDefined();

    resourceObserver?.callback({
      getEntries: () => [
        resource(`${window.location.origin}/api/analytics/track`),
        resource(`${window.location.origin}/assets/app.js`, 500),
      ],
    });

    expect(events).toHaveLength(1);
    expect(events[0]?.type).toBe("resource_timing");
    const resources = events[0]?.meta?.resources as Array<{ name: string }>;
    expect(resources).toHaveLength(1);
    expect(resources[0]?.name).toContain("/assets/app.js");
    perf.dispose();
  });

  it("registers observers once and disposes them with the SDK", () => {
    const events: Array<{ type: string }> = [];
    const perf = createPerformanceModule((type) => events.push({ type }), false, true, true);

    expect(observers).toHaveLength(2);
    perf.reportNavigation();
    expect(observers).toHaveLength(2);
    expect(events.map((event) => event.type)).toEqual(["page_view"]);

    perf.dispose();
    expect(observers.every((observer) => observer.disconnected)).toBe(true);
    perf.reportNavigation();
    expect(events.map((event) => event.type)).toEqual(["page_view"]);
  });

  it("keeps navigation and resource observers working when web vitals are off", () => {
    createPerformanceModule(() => undefined, false, true, true);

    expect(observers.map((observer) => (observer.options as { type?: string }).type)).toEqual([
      "navigation",
      "resource",
    ]);
  });
});
