import { HTTP_BUDGETS } from "@noname/http";
import { describe, expect, it } from "vitest";
import { AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS, authFlowUpstreamTimeoutMs } from "./auth-flow-timeout";

describe("auth-flow upstream timeout", () => {
  it("uses the named auth-flow budget when the deployment does not configure one", () => {
    expect(authFlowUpstreamTimeoutMs({})).toBe(HTTP_BUDGETS.authFlow);
    expect(HTTP_BUDGETS.authFlow).toBeGreaterThan(HTTP_BUDGETS.default);
  });

  it("uses the configured deadline within the supported range", () => {
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "45000" })).toBe(45_000);
  });

  it("falls back for malformed values and caps an unbounded value", () => {
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "not-a-number" })).toBe(
      HTTP_BUDGETS.authFlow,
    );
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "0" })).toBe(
      HTTP_BUDGETS.authFlow,
    );
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "-1" })).toBe(
      HTTP_BUDGETS.authFlow,
    );
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "120000" })).toBe(
      AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS,
    );
  });
});
