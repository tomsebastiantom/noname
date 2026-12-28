import { adminActionSchemas, adminComponentSchemas } from "@noname/catalog";
import { layoutEntry, validateLayoutSpec } from "@noname/layout-defaults";
import {
  adminAgentCreateSpec,
  adminAgentPolicySpec,
  adminAgentReviewSpec,
  adminAgentRunSpec,
  adminAgentsSpec,
  adminHomeSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE } from "../platform-routes";

/**
 * RFC §9 wiring invariants, checked as data instead of by reading the spec file.
 *
 * A spec-driven agent surface is reachable only if four declarations agree: the seeded admin route (URL), the
 * panel spec (which component and which mounts), the component schema (the flat props the spec authors
 * against), and the action vocabulary (every MountAction/executed action is executable). The old per-tool
 * approval component, actions and copy are asserted gone.
 */

type SpecBlock = { type: string; props: Record<string, unknown> };

function specBlocks(spec: unknown): SpecBlock[] {
  const cast = spec as
    { elements?: Record<string, { type?: unknown; props?: unknown }> } | undefined;
  return Object.values(cast?.elements ?? {}).map((element) => ({
    type: typeof element.type === "string" ? element.type : "",
    props: (element.props ?? {}) as Record<string, unknown>,
  }));
}

const AGENT_SPECS = {
  home: adminHomeSpec,
  review: adminAgentReviewSpec,
  policy: adminAgentPolicySpec,
  create: adminAgentCreateSpec,
  run: adminAgentRunSpec,
  inventory: adminAgentsSpec,
} as const;

describe("the RFC §9 agent surfaces are spec-driven seed definitions", () => {
  it("no longer declares static catalog entries for the agent admin routes", () => {
    for (const key of ["admin_agents", "admin_agents_review", "admin_agents_policy"]) {
      expect(layoutEntry(key), key).toBeUndefined();
    }
  });

  it("keeps admin URLs out of the code route table; they come from the seeded manifest", () => {
    expect(ROUTE_TABLE.some((route) => route.path.startsWith("/admin"))).toBe(false);
  });

  it("validates every agent panel's props against the catalogue schema", () => {
    for (const [key, spec] of Object.entries(AGENT_SPECS)) {
      expect(validateLayoutSpec(spec), key).toEqual({ ok: true });
    }
  });

  it("registers the new components and removes the per-tool draft panel", () => {
    for (const name of [
      "AgentLauncher",
      "AgentCreateComposer",
      "AgentRunWorkspace",
      "AgentReviewQueue",
      "AgentPolicyForm",
    ]) {
      expect(adminComponentSchemas, name).toHaveProperty(name);
    }
    expect(adminComponentSchemas).not.toHaveProperty("AgentDraftsAdmin");
    expect(specBlocks(adminAgentReviewSpec).map((block) => block.type)).toContain(
      "AgentReviewQueue",
    );
    expect(specBlocks(adminAgentCreateSpec).map((block) => block.type)).toContain(
      "AgentCreateComposer",
    );
    expect(specBlocks(adminAgentRunSpec).map((block) => block.type)).toContain("AgentRunWorkspace");
  });

  it("puts the Create with AI launcher above What needs attention on the dashboard", () => {
    const root = (adminHomeSpec as { elements: Record<string, { children?: unknown[] }> }).elements
      .panel;
    expect(root?.children).toEqual(["loadOverview", "loadAgentLauncher", "agentLauncher", "home"]);
    const launcher = specBlocks(adminHomeSpec).find((block) => block.type === "AgentLauncher");
    expect(launcher?.props.heading).toBe("Create with AI");
    expect(launcher?.props.quickActionLabel).toBe("Build a landing page");
    expect(launcher?.props.createHref).toBe("/admin/agents/create");
    expect(launcher?.props.reviewQueueHref).toBe("/admin/settings/agents/review");
    // The launcher carries its own heading, not a `title`, so the Dashboard panel chrome survives.
    expect(launcher?.props.title).toBeUndefined();
  });

  it("mounts the new queue and run reads instead of the old per-tool queues", () => {
    const mounts = [
      ...specBlocks(adminAgentReviewSpec),
      ...specBlocks(adminAgentsSpec),
      ...specBlocks(adminHomeSpec),
      ...specBlocks(adminAgentCreateSpec),
      ...specBlocks(adminAgentRunSpec),
    ]
      .filter((block) => block.type === "MountAction")
      .map((block) => String(block.props.action));
    expect(mounts).toEqual(
      expect.arrayContaining(["loadAgentReviewQueue", "loadAdminOverview", "loadAgentLauncher"]),
    );
    expect(mounts).not.toContain("loadAgentApprovalQueue");
    expect(mounts).not.toContain("loadAgentReview");
    expect(
      specBlocks(adminAgentsSpec)
        .filter((block) => block.type === "MountAction")
        .map((block) => String(block.props.action)),
    ).toContain("loadAgentReviewQueue");
  });

  it("declares every action the agent surfaces mount or execute, and removes the old per-tool actions", () => {
    const executed = [
      "loadAgentLauncher",
      "loadAgentCreate",
      "startAgentRun",
      "loadAgentRunWorkspace",
      "decideAgentApprovalRequest",
      "loadAgentReviewQueue",
      "applyAgentRunDrafts",
      "requestAgentRunReview",
      "requestAgentRunChanges",
      "publishAgentPage",
      "approveAgentDraft",
      "applyAgentDraft",
      "rejectAgentDraft",
      "saveAgentPolicy",
      "clearAgentPolicy",
      "setAgentKillSwitch",
      "registerAgent",
    ];
    for (const action of executed) {
      expect(adminActionSchemas, action).toHaveProperty(action);
    }
    for (const removed of [
      "recordAgentToolApproval",
      "recordAgentTaskToolApproval",
      "loadAgentApprovalQueue",
      "loadAgentTaskApprovals",
      "selectAgentDraft",
      "loadAgentReview",
      "nextAgentDraftsPage",
      // Old agent limit authority (LLM RFC): the budget read/write were deleted with it.
      "loadAgentBudget",
      "saveAgentBudget",
    ]) {
      expect(adminActionSchemas, removed).not.toHaveProperty(removed);
    }
  });

  it("removes the tool-approval copy from the agent component schemas", () => {
    const oldApprovalKeys = [
      "approveToolLabel",
      "rejectToolLabel",
      "approvedToolLabel",
      "rejectedToolLabel",
      "awaitingApprovalLabel",
      "approvalsSectionTitle",
    ];
    for (const [name, schema] of Object.entries(adminComponentSchemas)) {
      if (!name.startsWith("Agent")) continue;
      for (const key of oldApprovalKeys) {
        expect(schema.props.shape, `${name}.${key}`).not.toHaveProperty(key);
      }
    }
  });

  it("keeps the settings inventory focused on agent type and run history", () => {
    const block = specBlocks(adminAgentsSpec).find(
      (candidate) => candidate.type === "AgentsAdminForm",
    );
    expect(block?.props.agentTypeColumnHeader).toBe("Agent type");
    expect(block?.props.viewTaskLabel).toBe("Open run");
    expect(adminComponentSchemas.AgentsAdminForm.props.shape).not.toHaveProperty("approveLabel");
    // Old limit authority copy/inputs are gone: only actionsPerRun remains an agent policy.
    for (const key of [
      "budgetSectionTitle",
      "budgetSpendLabel",
      "budgetBudgetLabel",
      "budgetRunCeilingLabel",
      "budgetWarnLabel",
      "budgetInflightLabel",
      "budgetSaveLabel",
    ]) {
      expect(adminComponentSchemas.AgentsAdminForm.props.shape, key).not.toHaveProperty(key);
    }
    for (const key of [
      "spendSectionTitle",
      "spendLabel",
      "budgetStateLabel",
      "periodStartLabel",
      "runCeilingColumnHeader",
      "monthlyBudgetColumnHeader",
      "runsPerMinuteColumnHeader",
    ]) {
      expect(adminComponentSchemas.AgentPolicyForm.props.shape, key).not.toHaveProperty(key);
    }
  });

  it("declares the reviewer queue's sections, provenance and request-changes labels flat on the component", () => {
    const schema = adminComponentSchemas.AgentReviewQueue.props.shape;
    for (const key of [
      "needsMyReviewSectionLabel",
      "waitingOnSomeoneElseSectionLabel",
      "readyToApplySectionLabel",
      "provenanceTitle",
      "provenanceAgentLabel",
      "provenanceModelLabel",
      "provenanceSourcesLabel",
      "requestChangesLabel",
      "requestChangesHint",
    ]) {
      expect(schema, `AgentReviewQueue.${key}`).toHaveProperty(key);
    }
    const agentsLanding = specBlocks(adminAgentsSpec).find(
      (block) => block.type === "AgentsAdminForm",
    );
    expect(agentsLanding?.props.reviewPanelLinkLabel).toBe("Needs review →");
  });
});
