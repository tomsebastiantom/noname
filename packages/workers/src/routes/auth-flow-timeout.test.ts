import { HTTP_BUDGETS } from "@noname/http";
import { describe, expect, it } from "vitest";
import {
  AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS,
  AUTH_FLOW_UPSTREAM_TIMEOUT_MIN_MS,
  authFlowUpstreamTimeoutMs,
} from "./auth-flow-timeout";

describe("auth-flow upstream timeout", () => {
  it("uses the named auth-flow budget when the deployment does not configure one", () => {
    expect(authFlowUpstreamTimeoutMs({})).toBe(HTTP_BUDGETS.authFlow);
    expect(HTTP_BUDGETS.authFlow).toBeGreaterThan(HTTP_BUDGETS.default);
  });

  it("uses the configured deadline within the supported range", () => {
    expect(authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: "45000" })).toBe(45_000);
  });

  it("rejects malformed, too-short and unbounded values instead of silently changing the budget", () => {
    for (const value of [
      "not-a-number",
      "0",
      "-1",
      "30",
      String(AUTH_FLOW_UPSTREAM_TIMEOUT_MIN_MS - 1),
      String(AUTH_FLOW_UPSTREAM_TIMEOUT_MAX_MS + 1),
    ]) {
      expect(
        () => authFlowUpstreamTimeoutMs({ AUTH_FLOW_UPSTREAM_TIMEOUT_MS: value }),
        value,
      ).toThrow(RangeError);
    }
  });
});
