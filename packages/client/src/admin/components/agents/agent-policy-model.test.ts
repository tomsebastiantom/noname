import { describe, expect, it } from "vitest";
import type { AgentBudgetStatus, AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";
import {
  agentKillState,
  agentSwitchRows,
  effectivePolicy,
  parsePolicyNumber,
  policyDraftFromForm,
  policyFormValues,
  policyHasOverride,
  policyWriteFromForm,
  tenantSwitch,
} from "./agent-policy-model";

/**
 * F4 D5 on the client: policy is a two-level merge (agent type, then field) stored in `tenant_settings.agentPolicies`,
 * and the panel must show the *resolved* numbers while editing only what the tenant overrode. These cases pin the
 * inherit-vs-override distinction and the refusal of a typo'd cap.
 */

function budget(overrides: Partial<AgentBudgetStatus> = {}): AgentBudgetStatus {
  return {
    spend: 1200,
    periodStart: new Date("2026-12-01T00:00:00.000Z"),
    state: "ok",
    policy: {
      runCeiling: 150_000,
      monthlyBudget: 5_000_000,
      warnAtPercent: 80,
      inflightOnExhaustion: "stop",
    },
    agentPolicies: {
      analyst: {
        runCeiling: 150_000,
        monthlyBudget: 50_000,
        actionsPerRun: 24,
        runsPerMinute: 2,
      },
    },
    ...overrides,
  };
}

function agent(overrides: Partial<RegisteredAgent> = {}): RegisteredAgent {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    orgId: "org-1",
    slug: "site-builder",
    label: "Site builder",
    ownerUserId: "user-1",
    zitadelAgentUserId: null,
    allowedTools: [],
    agentType: "site_builder",
    createdAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

function killSwitch(overrides: Partial<AgentKillSwitch> = {}): AgentKillSwitch {
  return {
    orgId: "org-1",
    scope: "agent",
    agentId: null,
    enabled: true,
    reason: null,
    updatedBy: "user-1",
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("policyFormValues / policyHasOverride", () => {
  it("starts blank when the tenant has no override (blank means inherit, field by field)", () => {
    expect(policyFormValues(null)).toEqual({
      runCeiling: "",
      monthlyBudget: "",
      actionsPerRun: "",
      runsPerMinute: "",
    });
    expect(policyHasOverride(null)).toBe(false);
    expect(policyHasOverride({})).toBe(false);
    expect(policyHasOverride({ runsPerMinute: 2 })).toBe(true);
  });

  it("starts from the stored override, not the resolved number", () => {
    expect(policyFormValues({ monthlyBudget: 50_000, runsPerMinute: 2 })).toEqual({
      runCeiling: "",
      monthlyBudget: "50000",
      actionsPerRun: "",
      runsPerMinute: "2",
    });
  });
});

describe("parsePolicyNumber", () => {
  it("accepts positive whole numbers only", () => {
    expect(parsePolicyNumber("42")).toBe(42);
    expect(parsePolicyNumber(" 7 ")).toBe(7);
    for (const invalid of ["", "0", "-3", "1.5", "abc", "1e3"]) {
      expect(parsePolicyNumber(invalid), invalid).toBeNull();
    }
  });
});

describe("policyDraftFromForm", () => {
  it("omits blank fields so they keep inheriting", () => {
    expect(
      policyDraftFromForm({
        runCeiling: "",
        monthlyBudget: "50000",
        actionsPerRun: "",
        runsPerMinute: "2",
      }),
    ).toEqual({ policy: { monthlyBudget: 50_000, runsPerMinute: 2 }, invalid: [] });
  });

  it("treats all-blank as a clear, not as an empty override", () => {
    expect(
      policyDraftFromForm({
        runCeiling: "",
        monthlyBudget: "",
        actionsPerRun: "",
        runsPerMinute: "",
      }),
    ).toEqual({ policy: null, invalid: [] });
  });

  it("reports the invalid fields and saves nothing", () => {
    expect(
      policyDraftFromForm({
        runCeiling: "0",
        monthlyBudget: "",
        actionsPerRun: "x",
        runsPerMinute: "",
      }),
    ).toEqual({ policy: null, invalid: ["runCeiling", "actionsPerRun"] });
  });
});

describe("policyWriteFromForm", () => {
  const BLANK = { runCeiling: "", monthlyBudget: "", actionsPerRun: "", runsPerMinute: "" };

  it("turns an override into a save command carrying the policy", () => {
    expect(policyWriteFromForm({ ...BLANK, runsPerMinute: "8" })).toEqual({
      kind: "save",
      policy: { runsPerMinute: 8 },
    });
  });

  it("turns every door to a removal into the command that has no nullable param", () => {
    // Both the Clear override button and a Save with every field blank mean "remove this type's override". A `null`
    // policy param never reaches the handler (the dispatcher drops it), which is the DEF-L37-1 no-op.
    expect(policyWriteFromForm(BLANK)).toEqual({ kind: "clear" });
  });

  it("refuses an invalid entry instead of turning it into a removal", () => {
    expect(policyWriteFromForm({ ...BLANK, runsPerMinute: "0" })).toEqual({
      kind: "invalid",
      fields: ["runsPerMinute"],
    });
  });
});

describe("effectivePolicy", () => {
  it("reads the resolved map L36 publishes, and answers null when the type has no entry", () => {
    expect(effectivePolicy(budget(), "analyst")).toEqual({
      runCeiling: 150_000,
      monthlyBudget: 50_000,
      actionsPerRun: 24,
      runsPerMinute: 2,
    });
    expect(effectivePolicy(budget(), "ops")).toBeNull();
    expect(effectivePolicy(null, "analyst")).toBeNull();
  });
});

describe("agentKillState", () => {
  it("reports the tenant switch as the widest stop", () => {
    const state = agentKillState({
      agentType: "site_builder",
      registry: [agent()],
      switches: [killSwitch({ scope: "tenant", agentId: null })],
    });
    expect(state).toBe("tenant");
  });

  it("reports a per-agent switch only for that agent's type", () => {
    const switches = [killSwitch({ scope: "agent", agentId: agent().id })];
    expect(agentKillState({ agentType: "site_builder", registry: [agent()], switches })).toBe(
      "agent",
    );
    expect(agentKillState({ agentType: "ops", registry: [agent()], switches })).toBe("off");
  });

  it("is off when nothing is switched", () => {
    expect(agentKillState({ agentType: "site_builder", registry: [agent()], switches: [] })).toBe(
      "off",
    );
    expect(
      agentKillState({
        agentType: "site_builder",
        registry: [agent()],
        switches: [killSwitch({ scope: "agent", agentId: agent().id, enabled: false })],
      }),
    ).toBe("off");
  });
});

describe("kill-switch rows", () => {
  it("finds the tenant row and labels per-agent rows from the registry, falling back to the id", () => {
    const tenant = killSwitch({ scope: "tenant", agentId: null });
    const stopped = agent();
    const orphanId = "22222222-2222-4222-8222-222222222222";
    expect(tenantSwitch([tenant])).toEqual(tenant);
    expect(tenantSwitch([])).toBeNull();
    expect(
      agentSwitchRows(
        [tenant, killSwitch({ agentId: stopped.id }), killSwitch({ agentId: orphanId })],
        [stopped],
      ).map((row) => ({ id: row.agentId, label: row.label, enabled: row.enabled })),
    ).toEqual([
      { id: stopped.id, label: "Site builder", enabled: true },
      { id: orphanId, label: orphanId, enabled: true },
    ]);
  });
});
