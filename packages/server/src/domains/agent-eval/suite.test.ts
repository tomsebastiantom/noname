import { AGENT_CATALOGUE } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { FIRST_SLICE_SUITE } from "./corpus/first-slice";
import {
  AGENT_EVAL_SCHEMA_VERSION,
  type AgentEvalSuite,
  parseAgentEvalSuite,
  parseAgentEvalSuiteJson,
} from "./suite";

function errorCode(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (cause) {
    return (cause as { code?: string }).code;
  }
}

function cloneSuite(): AgentEvalSuite {
  return structuredClone(FIRST_SLICE_SUITE);
}

describe("agent eval suite/corpus format", () => {
  it("validates the first-slice corpus and covers both agents plus the chain", () => {
    const suite = parseAgentEvalSuite(FIRST_SLICE_SUITE);
    expect(suite.schemaVersion).toBe(AGENT_EVAL_SCHEMA_VERSION);
    expect(suite.suiteId).toBe("first-slice");
    expect(suite.suiteVersion).toBe("1.0.0");
    expect(new Set(suite.cases.map((entry) => entry.agentType))).toEqual(
      new Set(["site_builder", "localization"]),
    );
    expect(suite.chains?.[0]?.steps.map((step) => step.agentType)).toEqual([
      "site_builder",
      "localization",
    ]);
    for (const entry of suite.cases) {
      expect(AGENT_CATALOGUE.some((candidate) => candidate.type === entry.agentType)).toBe(true);
    }
  });

  it("round-trips the corpus through JSON without losing cases or versions", () => {
    const parsed = parseAgentEvalSuiteJson(JSON.stringify(FIRST_SLICE_SUITE));
    expect(parsed.suiteId).toBe(FIRST_SLICE_SUITE.suiteId);
    expect(parsed.suiteVersion).toBe(FIRST_SLICE_SUITE.suiteVersion);
    expect(parsed.cases.map((entry) => entry.id)).toEqual(
      FIRST_SLICE_SUITE.cases.map((entry) => entry.id),
    );
    expect(parsed.chains?.map((chain) => chain.id)).toEqual(
      FIRST_SLICE_SUITE.chains?.map((chain) => chain.id),
    );
  });

  it("rejects an unknown schema version", () => {
    const suite = cloneSuite() as unknown as Record<string, unknown>;
    suite.schemaVersion = 2;
    expect(errorCode(() => parseAgentEvalSuite(suite))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("rejects an unknown agent type", () => {
    const suite = cloneSuite();
    const first = suite.cases[0];
    if (!first) throw new Error("corpus has no cases");
    first.agentType = "made_up_agent";
    expect(errorCode(() => parseAgentEvalSuite(suite))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("rejects a duplicate case id and an unknown tenant reference", () => {
    const duplicate = cloneSuite();
    const first = duplicate.cases[0];
    if (!first) throw new Error("corpus has no cases");
    duplicate.cases.push(structuredClone(first));
    expect(errorCode(() => parseAgentEvalSuite(duplicate))).toBe("AGENT_EVAL_INVALID_SUITE");

    const unknownTenant = cloneSuite();
    const caseWithUnknownTenant = unknownTenant.cases[0];
    if (!caseWithUnknownTenant) throw new Error("corpus has no cases");
    caseWithUnknownTenant.tenantId = "no-such-tenant";
    expect(errorCode(() => parseAgentEvalSuite(unknownTenant))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("requires each case to assert at least one outcome", () => {
    const suite = cloneSuite() as unknown as Record<string, unknown>;
    const cases = suite.cases as Array<Record<string, unknown>>;
    const first = cases[0];
    if (!first) throw new Error("corpus has no cases");
    first.expectations = {};
    expect(errorCode(() => parseAgentEvalSuite(suite))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("rejects malformed JSON and non-semantic versions", () => {
    expect(errorCode(() => parseAgentEvalSuiteJson("{"))).toBe("AGENT_EVAL_INVALID_SUITE_JSON");
    const suite = cloneSuite();
    suite.suiteVersion = "1.0";
    expect(errorCode(() => parseAgentEvalSuite(suite))).toBe("AGENT_EVAL_INVALID_SUITE");
  });
});
