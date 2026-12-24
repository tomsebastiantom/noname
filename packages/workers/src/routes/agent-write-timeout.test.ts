import { describe, expect, it } from "vitest";
import {
  AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS,
  AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS,
  AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS,
  agentWriteUpstreamTimeoutMs,
  isAgentWritePath,
} from "./agent-write-timeout";

describe("agent-write edge budget (D-028)", () => {
  it("matches only the two slow POST run actions", () => {
    expect(isAgentWritePath("POST", "/api/agents/runs/run-1/drafts/apply")).toBe(true);
    expect(isAgentWritePath("post", "/api/agents/runs/abc-f123/publish-page")).toBe(true);
    expect(isAgentWritePath("GET", "/api/agents/runs/run-1/drafts/apply")).toBe(false);
    expect(isAgentWritePath("POST", "/api/agents/tasks")).toBe(false);
    expect(isAgentWritePath("POST", "/api/agents/runs/run-1/request-review")).toBe(false);
    expect(isAgentWritePath("POST", "/api/documents/layout/x/publish")).toBe(false);
  });

  it("defaults to 30s and accepts a configured 15–60s integer", () => {
    expect(agentWriteUpstreamTimeoutMs({})).toBe(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS);
    expect(agentWriteUpstreamTimeoutMs({ AGENT_WRITE_UPSTREAM_TIMEOUT_MS: "45000" })).toBe(45_000);
    expect(
      agentWriteUpstreamTimeoutMs({
        AGENT_WRITE_UPSTREAM_TIMEOUT_MS: String(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS),
      }),
    ).toBe(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS);
  });

  it("refuses a malformed or out-of-range value instead of silently timing everything out", () => {
    for (const value of [
      "0",
      "10",
      String(AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS - 1),
      String(AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS + 1),
      "45000ms",
      "not-a-number",
      "1.5",
    ]) {
      expect(() => agentWriteUpstreamTimeoutMs({ AGENT_WRITE_UPSTREAM_TIMEOUT_MS: value })).toThrow(
        RangeError,
      );
    }
  });
});
