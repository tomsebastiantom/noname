import { type AgentPolicies, DEFAULT_ACTIONS_PER_RUN } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import type { AgentKillSwitch, RegisteredAgent } from "../../../auth/agents";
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
 * F4 D5 on the client: only `actionsPerRun` remains an agent policy. Token/rate/concurrency/model
 * limits live in the `llm` policy surface; the old tenant-settings limit authority was deleted.
 * These cases pin the inherit-vs-override distinction and the refusal of a typo'd cap.
 */

function storedPolicies(overrides: AgentPolicies = {}): AgentPolicies {
  return { analyst: { actionsPerRun: 24 }, ...overrides };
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
    updatedBy: { userId: "user-1", displayName: "Ada Admin", email: "ada@example.test" },
    updatedAt: "2026-12-09T00:00:00.000Z",
    ...overrides,
  };
}

describe("policyFormValues / policyHasOverride", () => {
  it("starts blank when the tenant has no override (blank means inherit, field by field)", () => {
    expect(policyFormValues(null)).toEqual({ actionsPerRun: "" });
    expect(policyHasOverride(null)).toBe(false);
    expect(policyHasOverride({})).toBe(false);
    expect(policyHasOverride({ actionsPerRun: 2 })).toBe(true);
  });

  it("starts from the stored override, not the resolved number", () => {
    expect(policyFormValues({ actionsPerRun: 6 })).toEqual({ actionsPerRun: "6" });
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
    expect(policyDraftFromForm({ actionsPerRun: "8" })).toEqual({
      policy: { actionsPerRun: 8 },
      invalid: [],
    });
  });

  it("treats all-blank as a clear, not as an empty override", () => {
    expect(policyDraftFromForm({ actionsPerRun: "" })).toEqual({ policy: null, invalid: [] });
  });

  it("reports the invalid fields and saves nothing", () => {
    expect(policyDraftFromForm({ actionsPerRun: "x" })).toEqual({
      policy: null,
      invalid: ["actionsPerRun"],
    });
  });
});

describe("policyWriteFromForm", () => {
  const BLANK = { actionsPerRun: "" };

  it("turns an override into a save command carrying the policy", () => {
    expect(policyWriteFromForm({ ...BLANK, actionsPerRun: "8" })).toEqual({
      kind: "save",
      policy: { actionsPerRun: 8 },
    });
  });

  it("turns every door to a removal into the command that has no nullable param", () => {
    // Both the Clear override button and a Save with every field blank mean "remove this type's override". A `null`
    // policy param never reaches the handler (the dispatcher drops it), which is the DEF-L37-1 no-op.
    expect(policyWriteFromForm(BLANK)).toEqual({ kind: "clear" });
  });

  it("refuses an invalid entry instead of turning it into a removal", () => {
    expect(policyWriteFromForm({ ...BLANK, actionsPerRun: "0" })).toEqual({
      kind: "invalid",
      fields: ["actionsPerRun"],
    });
  });
});

describe("effectivePolicy", () => {
  it("resolves the stored override over the shipped default", () => {
    expect(effectivePolicy(storedPolicies(), "analyst")).toEqual({ actionsPerRun: 24 });
    expect(effectivePolicy(storedPolicies({ ops: { actionsPerRun: 6 } }), "ops")).toEqual({
      actionsPerRun: 6,
    });
    expect(effectivePolicy(null, "analyst")).toEqual({
      actionsPerRun: DEFAULT_ACTIONS_PER_RUN,
    });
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
