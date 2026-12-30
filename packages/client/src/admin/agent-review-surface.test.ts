import { adminActionSchemas, adminComponentSchemas } from "@noname/catalog";
import {
  AGENTS_ROUTE_PATHS,
  AI_ROUTE_PATHS,
  layoutEntry,
  validateLayoutSpec,
} from "@noname/layout-defaults";
import {
  adminAgentAccessSpec,
  adminAgentCreateSpec,
  adminAgentReviewSpec,
  adminAgentRunsSpec,
  adminAgentRunSpec,
  adminAgentsSpec,
  adminAiLimitsSpec,
  adminHomeSpec,
} from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE } from "../platform-routes";

/**
 * The agent surfaces are spec-driven. These invariants check the wiring that makes a panel reachable: the panel
 * spec, its component schema, its mount/action vocabulary and the URL table must agree. The old link-only
 * Agents siblings, review-queue shortcut and kill-switch panel are asserted gone.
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
  limits: adminAiLimitsSpec,
  access: adminAgentAccessSpec,
  runs: adminAgentRunsSpec,
  create: adminAgentCreateSpec,
  run: adminAgentRunSpec,
  inventory: adminAgentsSpec,
} as const;

describe("the approved agent admin surfaces are spec-driven", () => {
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

  it("registers the new workspace components and removes the per-tool draft panel", () => {
    for (const name of [
      "AgentLauncher",
      "AgentCreateComposer",
      "AgentRunWorkspace",
      "AgentReviewQueue",
      "AgentPolicyForm",
      "AgentsAdmin",
      "AgentsAdminForm",
      "AgentAccessForm",
      "AgentRunHistory",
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
    expect(specBlocks(adminAgentRunsSpec).map((block) => block.type)).toContain("AgentRunHistory");
    expect(specBlocks(adminAgentAccessSpec).map((block) => block.type)).toContain(
      "AgentAccessForm",
    );
    for (const spec of [adminAgentsSpec, adminAgentAccessSpec, adminAgentRunsSpec]) {
      expect(specBlocks(spec).map((block) => block.type)).toContain("AgentsAdmin");
    }
  });

  it("puts the compact Start card above AdminHome on the dashboard", () => {
    const root = (adminHomeSpec as { elements: Record<string, { children?: unknown[] }> }).elements
      .panel;
    expect(root?.children).toEqual(["loadOverview", "loadAgentLauncher", "agentLauncher", "home"]);
    const launcher = specBlocks(adminHomeSpec).find((block) => block.type === "AgentLauncher");
    expect(launcher?.props.heading).toBe("Start");
    expect(launcher?.props.quickActionLabel).toBe("Build a landing page");
    expect(launcher?.props.createHref).toBe("/admin/agents/create");
    expect(launcher?.props.reviewQueueHref).toBeUndefined();
    expect(launcher?.props.title).toBeUndefined();
  });

  it("mounts review history only on the review panel now that Draft reviews has its own menu", () => {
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
    ).not.toContain("loadAgentReviewQueue");
  });

  it("declares every action the agent surfaces mount or execute, and removes the old per-tool actions", () => {
    const executed = [
      "loadAgentLauncher",
      "loadAgentCreate",
      "loadAgentRunHistory",
      "startAgentRun",
      "loadAgentRunWorkspace",
      "decideAgentApprovalRequest",
      "loadAgentReviewQueue",
      "nextAgentReviewQueuePage",
      "previousAgentReviewQueuePage",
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

  it("keeps task labels and task actions out of the Agents inventory tab", () => {
    const block = specBlocks(adminAgentsSpec).find(
      (candidate) => candidate.type === "AgentsAdminForm",
    );
    expect(block?.props.agentTypeColumnHeader).toBe("Purpose");
    expect(block?.props.reviewPanelLinkLabel).toBeUndefined();
    for (const key of ["viewTaskLabel", "promptColumnHeader", "tasksSectionTitle"]) {
      expect(adminComponentSchemas.AgentsAdminForm.props.shape, key).not.toHaveProperty(key);
    }
    expect(adminComponentSchemas.AgentRunHistory.props.shape).toHaveProperty("viewTaskLabel");
    expect(adminComponentSchemas.AgentRunHistory.props.shape).toHaveProperty(
      "waitingForApprovalFilterLabel",
    );
    expect(adminComponentSchemas.AgentRunHistory.props.shape).toHaveProperty("typeColumnHeader");
    expect(adminActionSchemas).toHaveProperty("loadAgentRunHistory");
  });

  it("moves the action guard to AI Limits and removes the Agents Limits tab", () => {
    const schema = adminComponentSchemas.AgentPolicyForm.props.shape;
    for (const key of [
      "killStateColumnHeader",
      "killSwitchesSectionTitle",
      "killSwitchStateColumnHeader",
      "enableSwitchLabel",
      "clearSwitchLabel",
    ]) {
      expect(schema, key).not.toHaveProperty(key);
    }
    expect(AI_ROUTE_PATHS.limits).toBe("/admin/settings/ai/limits");
    expect(AGENTS_ROUTE_PATHS).not.toHaveProperty("limits");
    const limitsBlocks = specBlocks(adminAiLimitsSpec);
    expect(limitsBlocks.map((block) => block.type)).toContain("AgentPolicyForm");
    expect(limitsBlocks.map((block) => block.type)).toContain("LlmLimitsTabs");
    expect(
      limitsBlocks.find((block) => block.type === "AgentPolicyForm")?.props,
    ).not.toHaveProperty("stopAllRunsLabel");
    const wrapper = specBlocks(adminAgentsSpec).find((block) => block.type === "AgentsAdmin");
    expect(wrapper?.props.stopAllRunsLabel).toBe("Stop all runs");
    expect(wrapper?.props).not.toHaveProperty("limitsHref");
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
      "previousLabel",
      "nextLabel",
    ]) {
      expect(schema, `AgentReviewQueue.${key}`).toHaveProperty(key);
    }
  });
});
