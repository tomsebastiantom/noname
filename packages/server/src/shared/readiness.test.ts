import { describe, expect, it } from "vitest";
import { readinessOf, registerReadinessProbe, resetReadinessProbes } from "./readiness";

/**
 * SRV-C-07: `shared/metrics.ts` imported the ClickHouse adapter to read two readiness values, so the layer everything
 * depends on depended back on a domain — and importing `metrics` loaded a ClickHouse client.
 */
describe("readiness probes", () => {
  it("reports not-ready when the owning domain has not registered", () => {
    resetReadinessProbes();
    expect(readinessOf("clickhouse")).toEqual({ ready: false, attempts: 0 });
  });

  it("reads the probe the owning domain registered", () => {
    resetReadinessProbes();
    registerReadinessProbe("clickhouse", () => ({ ready: true, attempts: 3 }));

    expect(readinessOf("clickhouse")).toEqual({ ready: true, attempts: 3 });
  });

  it("treats a throwing probe as not ready instead of failing the scrape", () => {
    resetReadinessProbes();
    registerReadinessProbe("clickhouse", () => {
      throw new Error("client not initialised");
    });

    expect(readinessOf("clickhouse")).toEqual({ ready: false, attempts: 0 });
  });
});
