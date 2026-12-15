import type { PerformanceModule, WebVitalMetric } from "../types";

type VitalCallback = (metric: WebVitalMetric) => void;

/**
 * Browser performance telemetry.
 *
 * Self-instrumentation rule: the SDK's own network requests (analytics batches, error reports, spans, replays,
 * flag evaluations) must never become `resource_timing` events. Observing the analytics POST that carries the
 * resource event creates a feedback loop — every batch creates another resource entry, another event and another
 * batch. Large RUM SDKs keep an explicit transport-URL ignore list (Sentry's request/resource span filters,
 * OpenTelemetry fetch instrumentation's `ignoreUrls`); we pass the configured telemetry endpoints in here.
 *
 * The resource observer is also registered once per SDK instance, and disposed with the SDK, so repeated soft
 * navigations or a `destroy()` cannot multiply observers or keep them alive after teardown.
 */
export function createPerformanceModule(
  trackAnalytics: (eventType: string, meta?: Record<string, unknown>) => void,
  captureWebVitals: boolean,
  captureNavigationTiming: boolean,
  captureResourceTiming: boolean,
  telemetryEndpoints: readonly string[] = [],
): PerformanceModule & { dispose(): void } {
  const callbacks: VitalCallback[] = [];
  const observers: PerformanceObserver[] = [];
  let started = false;
  let disposed = false;

  if (typeof window === "undefined") {
    return {
      report(cb) {
        callbacks.push(cb);
      },
      reportNavigation() {},
      dispose() {},
    };
  }

  let webVitals: typeof import("web-vitals") | null = null;

  async function loadWebVitals() {
    if (webVitals) return webVitals;
    webVitals = await import("web-vitals");
    return webVitals;
  }

  function isTelemetryResource(name: string): boolean {
    if (telemetryEndpoints.length === 0) return false;
    let entryUrl: URL;
    try {
      entryUrl = new URL(name, window.location.href);
    } catch {
      return false;
    }
    return telemetryEndpoints.some((endpoint) => {
      try {
        const endpointUrl = new URL(endpoint, window.location.href);
        return entryUrl.origin === endpointUrl.origin && entryUrl.pathname === endpointUrl.pathname;
      } catch {
        return false;
      }
    });
  }

  function emit(metric: WebVitalMetric) {
    if (disposed) return;
    trackAnalytics("web_vital", {
      name: metric.name,
      value: metric.value,
      rating: metric.rating,
      delta: metric.delta,
    });
    for (const cb of callbacks) cb(metric);
  }

  function startObservers() {
    if (started || disposed) return;
    started = true;

    if (captureWebVitals) {
      loadWebVitals().then((v) => {
        v.onLCP((m) =>
          emit({
            name: "LCP",
            value: m.value,
            rating: m.rating as WebVitalMetric["rating"],
            delta: m.delta,
          }),
        );
        v.onINP((m) =>
          emit({
            name: "INP",
            value: m.value,
            rating: m.rating as WebVitalMetric["rating"],
            delta: m.delta,
          }),
        );
        v.onCLS((m) =>
          emit({
            name: "CLS",
            value: m.value,
            rating: m.rating as WebVitalMetric["rating"],
            delta: m.delta,
          }),
        );
        v.onTTFB((m) =>
          emit({
            name: "TTFB",
            value: m.value,
            rating: m.rating as WebVitalMetric["rating"],
            delta: m.delta,
          }),
        );
        v.onFCP((m) =>
          emit({
            name: "FCP",
            value: m.value,
            rating: m.rating as WebVitalMetric["rating"],
            delta: m.delta,
          }),
        );
      });
    }

    if (captureNavigationTiming) {
      const observer = new PerformanceObserver((list) => {
        if (disposed) return;
        for (const entry of list.getEntries() as PerformanceNavigationTiming[]) {
          trackAnalytics("navigation_timing", {
            dns: entry.domainLookupEnd - entry.domainLookupStart,
            tcp: entry.connectEnd - entry.connectStart,
            ttfb: entry.responseStart - entry.requestStart,
            download: entry.responseEnd - entry.responseStart,
            domInteractive: entry.domInteractive - entry.fetchStart,
            domComplete: entry.domComplete - entry.fetchStart,
            loadComplete: entry.loadEventEnd - entry.fetchStart,
            transferSize: entry.transferSize,
            type: entry.type,
          });
        }
      });
      observers.push(observer);
      observer.observe({ type: "navigation", buffered: true });
    }

    if (captureResourceTiming) {
      const resourceObserver = new PerformanceObserver((list) => {
        if (disposed) return;
        const entries = list.getEntries() as PerformanceResourceTiming[];
        const batch: Record<string, unknown>[] = [];
        for (const entry of entries) {
          if (entry.transferSize === 0 && entry.decodedBodySize === 0) continue;
          if (isTelemetryResource(entry.name)) continue;
          batch.push({
            name: entry.name,
            type: entry.initiatorType,
            duration: Math.round(entry.duration),
            dns: Math.round(entry.domainLookupEnd - entry.domainLookupStart),
            tcp: Math.round(entry.connectEnd - entry.connectStart),
            ttfb: Math.round(entry.responseStart - entry.requestStart),
            download: Math.round(entry.responseEnd - entry.responseStart),
            transferSize: entry.transferSize,
            decodedBodySize: entry.decodedBodySize,
          });
        }
        if (batch.length > 0) {
          trackAnalytics("resource_timing", { resources: batch });
        }
      });
      observers.push(resourceObserver);
      resourceObserver.observe({ type: "resource", buffered: true });
    }
  }

  startObservers();

  return {
    report(cb) {
      callbacks.push(cb);
    },
    reportNavigation() {
      if (disposed) return;
      trackAnalytics("page_view", {
        url: window.location.href,
        type: "soft_navigation",
      });
    },
    dispose() {
      disposed = true;
      callbacks.length = 0;
      for (const observer of observers) {
        try {
          observer.disconnect();
        } catch {
          // The browser already tore the observer down.
        }
      }
      observers.length = 0;
    },
  };
}
