import { describe, expect, it } from "vitest";
import { resolveOtlpTracesEndpoint } from "./tracing";

describe("resolveOtlpTracesEndpoint", () => {
  it("uses the default collector traces endpoint when nothing is configured", () => {
    expect(resolveOtlpTracesEndpoint({})).toBe("http://localhost:4318/v1/traces");
  });

  it("appends /v1/traces to a base endpoint, with or without a trailing slash", () => {
    expect(
      resolveOtlpTracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318" }),
    ).toBe("http://collector:4318/v1/traces");
    expect(
      resolveOtlpTracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318/" }),
    ).toBe("http://collector:4318/v1/traces");
  });

  it("does not double the traces path when the base already carries it", () => {
    expect(
      resolveOtlpTracesEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318/v1/traces",
      }),
    ).toBe("http://collector:4318/v1/traces");
  });

  it("prefers the full per-signal endpoint over the base endpoint", () => {
    expect(
      resolveOtlpTracesEndpoint({
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: "http://traces.test/custom",
      }),
    ).toBe("http://traces.test/custom");
  });

  it("keeps a base path prefix", () => {
    expect(
      resolveOtlpTracesEndpoint({ OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector/otlp" }),
    ).toBe("http://collector/otlp/v1/traces");
  });
});
