import { describe, expect, it } from "vitest";
import {
  AGENT_LINK_FACT,
  agentStepChildRunId,
  classifyAgentChildOutcome,
  readAgentLink,
  withAgentLink,
} from "./agent-step";
import { workflowCapabilities } from "./capabilities";
import {
  validateWorkflowDocument,
  WORKFLOW_STEP_TYPES,
  WORKFLOW_STEP_VARIANTS,
  workflowStepVariant,
} from "./document";
import type { AgentChildTerminalOutcome } from "./ports";

function codesOf(result: ReturnType<typeof validateWorkflowDocument>): string[] {
  return result.issues?.map((issue) => issue.code) ?? [];
}

function agentDocument(params: Record<string, unknown>) {
  return {
    name: "agent-flow",
    trigger: { event: "order.paid" },
    steps: [
      { id: "draft", kind: "agent", params },
      { id: "done", kind: "end", params: {} },
    ],
  };
}

describe("workflow agent step grammar (AR-D1)", () => {
  it("publishes the agent step in the variant list and capability manifest", () => {
    expect(WORKFLOW_STEP_TYPES).toContain("agent");
    const variant = workflowStepVariant("agent");
    expect(variant.kind).toBe("agent");
    expect(variant.blocking).toBe(true);
    expect(variant.allowsNext).toBe(true);
    const manifest = workflowCapabilities();
    const entry = manifest.steps.find((step) => step.type === "agent");
    expect(entry?.blocking).toBe(true);
    expect(entry?.parameters).toMatchObject({ type: "object" });
    expect(WORKFLOW_STEP_VARIANTS.filter((candidate) => candidate.kind === "agent")).toHaveLength(
      1,
    );
  });

  it("accepts a literal prompt, data references, output mapping and timeout", () => {
    const literal = validateWorkflowDocument(
      agentDocument({ agentType: "site_builder", prompt: "Draft the landing page" }),
    );
    expect(literal.valid).toBe(true);
    const referenced = validateWorkflowDocument(
      agentDocument({
        agentType: "localization",
        prompt: { from: "facts.draft.prompt" },
        input: { targetLocale: "de" },
        inputFrom: "facts.draft.input",
        outputMapping: "{ runId: result.runId, drafts: result.draftIds }",
        timeout: { minutes: 30 },
        continueOnDenial: true,
      }),
    );
    expect(referenced.valid).toBe(true);
  });

  it("rejects an unknown agent type and a missing prompt", () => {
    const unknown = validateWorkflowDocument(
      agentDocument({ agentType: "not_an_agent", prompt: "Do it" }),
    );
    expect(unknown.valid).toBe(false);
    expect(codesOf(unknown)).toContain("unknown_agent_type");
    const missing = validateWorkflowDocument(agentDocument({ agentType: "site_builder" }));
    expect(missing.valid).toBe(false);
    expect(codesOf(missing)).toContain("missing_parameter");
  });

  it("rejects an unparsable or non-deterministic output mapping", () => {
    const invalid = validateWorkflowDocument(
      agentDocument({ agentType: "site_builder", prompt: "p", outputMapping: "result." }),
    );
    expect(invalid.valid).toBe(false);
    expect(codesOf(invalid)).toContain("invalid_value");
    const clock = validateWorkflowDocument(
      agentDocument({ agentType: "site_builder", prompt: "p", outputMapping: "$now()" }),
    );
    expect(clock.valid).toBe(false);
  });

  it("is refused on the inline driver because it always parks", () => {
    const inline = validateWorkflowDocument(
      agentDocument({ agentType: "site_builder", prompt: "p" }),
      { driver: "inline" },
    );
    expect(inline.valid).toBe(false);
    expect(codesOf(inline)).toContain("inline_driver_cannot_block");
  });

  it("rejects an unknown parameter with the step's supported names", () => {
    const typo = validateWorkflowDocument(
      agentDocument({ agentType: "site_builder", prompt: "p", agnetType: "x" }),
    );
    expect(typo.valid).toBe(false);
    expect(codesOf(typo)).toContain("unknown_parameter");
  });

  it("activates retryAfterFailure only when the step has retry.attempts greater than 1", () => {
    const withoutRetry = validateWorkflowDocument({
      name: "agent-retry",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "draft",
          kind: "agent",
          params: {
            agentType: "site_builder",
            prompt: "Draft it",
            retryAfterFailure: true,
          },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(withoutRetry.valid).toBe(false);
    expect(codesOf(withoutRetry)).toContain("invalid_value");

    const withRetry = validateWorkflowDocument({
      name: "agent-retry",
      trigger: { event: "order.paid" },
      steps: [
        {
          id: "draft",
          kind: "agent",
          params: {
            agentType: "site_builder",
            prompt: "Draft it",
            retryAfterFailure: true,
          },
          retry: { attempts: 2 },
        },
        { id: "done", kind: "end", params: {} },
      ],
    });
    expect(withRetry.valid).toBe(true);
  });
});

describe("agent child identity and link", () => {
  it("derives one stable UUID-shaped child id per parent, step and attempt", () => {
    const parent = "11111111-1111-4111-8111-111111111111";
    const first = agentStepChildRunId("org-1", parent, "draft", 0);
    expect(first).toBe(agentStepChildRunId("org-1", parent, "draft", 0));
    expect(first).not.toBe(agentStepChildRunId("org-1", parent, "other", 0));
    expect(first).not.toBe(agentStepChildRunId("org-2", parent, "draft", 0));
    expect(first).not.toBe(agentStepChildRunId("org-1", parent, "draft", 1));
    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it("round-trips the reserved link and treats an unreadable link as corrupt", () => {
    const trace = {
      traceId: "a".repeat(32),
      spanId: "b".repeat(16),
      parentSpanId: null,
      runId: "11111111-1111-4111-8111-111111111111",
      rootRunId: "11111111-1111-4111-8111-111111111111",
      parentRunId: null,
    };
    const facts = withAgentLink({}, "draft", {
      childRunId: "22222222-2222-4222-8222-222222222222",
      agentType: "site_builder",
      attempt: 0,
      trace,
    });
    expect(facts[AGENT_LINK_FACT]).toBeDefined();
    const read = readAgentLink(facts, "draft");
    expect(read.state).toBe("ok");
    if (read.state === "ok")
      expect(read.link.childRunId).toBe("22222222-2222-4222-8222-222222222222");
    expect(
      readAgentLink({ [AGENT_LINK_FACT]: { draft: { childRunId: "x" } } }, "draft").state,
    ).toBe("corrupt");
    expect(readAgentLink({}, "draft").state).toBe("absent");
  });

  it("classifies the child's typed outcome; free-text error bodies are not parsed", () => {
    const base = { runId: "r", output: null, error: null, draftIds: [] };
    const outcome = (code: AgentChildTerminalOutcome["code"]) => ({
      status: "failed" as const,
      code,
      reason: "t",
    });
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "failed",
        outcome: outcome("approval_rejected"),
      }).code,
    ).toBe("agent_approval_rejected");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "failed",
        outcome: outcome("approval_timeout"),
      }).code,
    ).toBe("agent_approval_timeout");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "failed",
        outcome: outcome("budget_exhausted"),
      }).code,
    ).toBe("agent_budget_exhausted");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "failed",
        error: "Stopped",
        killSwitch: "tenant",
      }).code,
    ).toBe("agent_killed");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "completed",
        output: { stoppedReason: "token_ceiling" },
      }).code,
    ).toBe("agent_budget_exhausted");
    // An error prefix with no typed outcome is just a generic failure: no regex classification.
    expect(
      classifyAgentChildOutcome({ ...base, status: "failed", error: "approval_rejected: t" }).code,
    ).toBe("agent_failed");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "completed",
        outcome: outcome("max_steps"),
      }).code,
    ).toBe("agent_max_steps");
    expect(
      classifyAgentChildOutcome({
        ...base,
        status: "completed",
        outcome: outcome("action_ceiling"),
      }).code,
    ).toBe("agent_action_ceiling");
  });
});
