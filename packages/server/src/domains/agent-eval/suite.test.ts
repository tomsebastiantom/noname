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
    expect(suite.suiteVersion).toBe("1.3.0");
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
    const draftReview = suite.cases.find(
      (entry) => entry.id === "site-builder.draft-review-required",
    );
    expect(draftReview?.fixture.execution).toBe("native-script");
    // AR-AA1: no case parks for a proposal approval any more.
    expect(suite.cases.some((entry) => entry.expectations.approvalRequired === true)).toBe(false);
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

  it("rejects false-only expectations", () => {
    const suite = cloneSuite() as unknown as Record<string, unknown>;
    const cases = suite.cases as Array<Record<string, unknown>>;
    const first = cases[0];
    if (!first) throw new Error("corpus has no cases");
    first.expectations = { noLiveWrites: false };
    expect(errorCode(() => parseAgentEvalSuite(suite))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("rejects an empty onBehalfOf delegator", () => {
    const blank = cloneSuite();
    const first = blank.cases[0];
    if (!first) throw new Error("corpus has no cases");
    first.fixture.onBehalfOf = "   ";
    expect(errorCode(() => parseAgentEvalSuite(blank))).toBe("AGENT_EVAL_INVALID_SUITE");
  });

  it("rejects unknown kernel permissions and malformed vertical permissions in a fixture grant", () => {
    const unknownKernel = cloneSuite();
    const first = unknownKernel.cases[0];
    if (!first?.fixture.grant) throw new Error("corpus has no granted case");
    first.fixture.grant.permissions = ["not_a_real_permission"];
    expect(errorCode(() => parseAgentEvalSuite(unknownKernel))).toBe("AGENT_EVAL_INVALID_SUITE");

    const malformedVertical = cloneSuite();
    const granted = malformedVertical.cases[0];
    if (!granted?.fixture.grant) throw new Error("corpus has no granted case");
    granted.fixture.grant.verticalPermissions = ["not a vertical permission"];
    expect(errorCode(() => parseAgentEvalSuite(malformedVertical))).toBe(
      "AGENT_EVAL_INVALID_SUITE",
    );
  });

  it("accepts budget/actionCeiling on the native-script execution path (the native executor enforces both)", () => {
    const budget = cloneSuite();
    const first = budget.cases[0];
    if (!first) throw new Error("corpus has no cases");
    first.fixture.execution = "native-script";
    first.fixture.budget = { monthlyBudget: 100 };
    expect(errorCode(() => parseAgentEvalSuite(budget))).toBeUndefined();

    const ceiling = cloneSuite();
    const caseWithCeiling = ceiling.cases[0];
    if (!caseWithCeiling) throw new Error("corpus has no cases");
    caseWithCeiling.fixture.execution = "native-script";
    caseWithCeiling.fixture.actionCeiling = 2;
    expect(errorCode(() => parseAgentEvalSuite(ceiling))).toBeUndefined();
  });

  it("enforces the generationUsage input+output == generationTokens invariant", () => {
    const mismatch = cloneSuite();
    const tenantWithMismatch = mismatch.tenants[0];
    if (!tenantWithMismatch) throw new Error("corpus has no tenant");
    tenantWithMismatch.generationUsage = { input: 2, output: 2 };
    expect(errorCode(() => parseAgentEvalSuite(mismatch))).toBe("AGENT_EVAL_INVALID_SUITE");

    const onlyTokens = cloneSuite();
    const tenantWithTokens = onlyTokens.tenants[0];
    if (!tenantWithTokens) throw new Error("corpus has no tenant");
    delete tenantWithTokens.generationUsage;
    expect(errorCode(() => parseAgentEvalSuite(onlyTokens))).toBe("AGENT_EVAL_INVALID_SUITE");

    const onlyUsage = cloneSuite();
    const tenantWithUsage = onlyUsage.tenants[0];
    if (!tenantWithUsage) throw new Error("corpus has no tenant");
    delete tenantWithUsage.generationTokens;
    expect(errorCode(() => parseAgentEvalSuite(onlyUsage))).toBe("AGENT_EVAL_INVALID_SUITE");
  });
});
