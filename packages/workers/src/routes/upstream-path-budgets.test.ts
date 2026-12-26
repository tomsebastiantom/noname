import { describe, expect, it } from "vitest";
import {
  AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS,
  AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS,
  AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS,
  agentWriteUpstreamTimeoutMs,
  isAgentWritePath,
  isLlmProbePath,
  LLM_PROBE_UPSTREAM_TIMEOUT_DEFAULT_MS,
  LLM_PROBE_UPSTREAM_TIMEOUT_MAX_MS,
  LLM_PROBE_UPSTREAM_TIMEOUT_MIN_MS,
  llmProbeUpstreamTimeoutMs,
  upstreamPathTimeoutMs,
} from "./upstream-path-budgets";

describe("agent-write path budget (D-028)", () => {
  it("matches only the two slow POST writes", () => {
    expect(isAgentWritePath("POST", "/api/agents/runs/run-1/drafts/apply")).toBe(true);
    expect(isAgentWritePath("post", "/api/agents/runs/abc-f123/publish-page")).toBe(true);
    expect(isAgentWritePath("GET", "/api/agents/runs/run-1/drafts/apply")).toBe(false);
    expect(isAgentWritePath("POST", "/api/agents/tasks")).toBe(false);
    expect(isAgentWritePath("POST", "/api/agents/runs/run-1/request-review")).toBe(false);
    expect(isAgentWritePath("POST", "/api/documents/layout/x/publish")).toBe(false);
  });

  it("defaults, honours an in-range value, and fails closed on malformed/out-of-range env", () => {
    expect(agentWriteUpstreamTimeoutMs({})).toBe(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS);
    expect(agentWriteUpstreamTimeoutMs({ AGENT_WRITE_UPSTREAM_TIMEOUT_MS: "45000" })).toBe(45_000);
    expect(
      agentWriteUpstreamTimeoutMs({
        AGENT_WRITE_UPSTREAM_TIMEOUT_MS: String(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS),
      }),
    ).toBe(AGENT_WRITE_UPSTREAM_TIMEOUT_DEFAULT_MS);
    for (const value of [
      "not-a-number",
      "45",
      "0",
      "-1",
      "45.5",
      String(AGENT_WRITE_UPSTREAM_TIMEOUT_MIN_MS - 1),
      String(AGENT_WRITE_UPSTREAM_TIMEOUT_MAX_MS + 1),
    ]) {
      expect(() => agentWriteUpstreamTimeoutMs({ AGENT_WRITE_UPSTREAM_TIMEOUT_MS: value })).toThrow(
        RangeError,
      );
    }
  });
});

describe("LLM provider-probe path budget (D-044)", () => {
  it("matches synchronous create/rotate/test/preview on both surfaces, never the async refresh", () => {
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/credentials")).toBe(true);
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/credentials/c1/rotate")).toBe(true);
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/credentials/c1/test")).toBe(true);
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/providers/p1/models:preview")).toBe(
      true,
    );
    expect(isLlmProbePath("POST", "/api/platform/llm/credentials")).toBe(true);
    expect(isLlmProbePath("POST", "/api/platform/llm/credentials/c1/rotate")).toBe(true);
    expect(isLlmProbePath("POST", "/api/platform/llm/credentials/c1/test")).toBe(true);
    // Durable refresh POST/GET are deliberately NOT probes: they must stay on the generic budget.
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/credentials/c1/models:refresh")).toBe(
      false,
    );
    expect(isLlmProbePath("GET", "/api/integrations/acme/llm/credentials/c1/models:refresh")).toBe(
      false,
    );
    expect(isLlmProbePath("GET", "/api/integrations/acme/llm/credentials")).toBe(false);
    expect(isLlmProbePath("POST", "/api/integrations/acme/llm/providers")).toBe(false);
  });

  it("defaults to 45s, honours the 30-60s range, and fails closed otherwise", () => {
    expect(llmProbeUpstreamTimeoutMs({})).toBe(LLM_PROBE_UPSTREAM_TIMEOUT_DEFAULT_MS);
    expect(llmProbeUpstreamTimeoutMs({ LLM_PROBE_UPSTREAM_TIMEOUT_MS: "30000" })).toBe(30_000);
    expect(llmProbeUpstreamTimeoutMs({ LLM_PROBE_UPSTREAM_TIMEOUT_MS: "60000" })).toBe(60_000);
    for (const value of [
      "not-a-number",
      "45000ms",
      "0",
      "-1",
      "45000.5",
      String(LLM_PROBE_UPSTREAM_TIMEOUT_MIN_MS - 1),
      String(LLM_PROBE_UPSTREAM_TIMEOUT_MAX_MS + 1),
    ]) {
      expect(() => llmProbeUpstreamTimeoutMs({ LLM_PROBE_UPSTREAM_TIMEOUT_MS: value })).toThrow(
        RangeError,
      );
    }
  });

  it("routes each path to its own budget and leaves everything else undefined", () => {
    expect(
      upstreamPathTimeoutMs("POST", "/api/agents/runs/r1/drafts/apply", {
        AGENT_WRITE_UPSTREAM_TIMEOUT_MS: "20000",
      }),
    ).toBe(20_000);
    expect(
      upstreamPathTimeoutMs("POST", "/api/integrations/acme/llm/credentials/c1/test", {
        LLM_PROBE_UPSTREAM_TIMEOUT_MS: "50000",
      }),
    ).toBe(50_000);
    expect(
      upstreamPathTimeoutMs("POST", "/api/integrations/acme/llm/credentials/c1/models:refresh", {}),
    ).toBeUndefined();
    expect(upstreamPathTimeoutMs("GET", "/api/agents/runs/r1/drafts/apply", {})).toBeUndefined();
  });
});
