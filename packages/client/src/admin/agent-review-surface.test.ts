import { adminActionSchemas, adminComponentSchemas } from "@noname/catalog";
import { layoutEntry, validateLayoutSpec } from "@noname/layout-defaults";
import { adminAgentPolicySpec, adminAgentReviewSpec } from "@noname/layout-defaults/specs";
import { describe, expect, it } from "vitest";
import { ROUTE_TABLE } from "../platform-routes";

/**
 * F4 G7's wiring invariants, checked as data instead of by reading the spec file.
 *
 * A spec-driven panel is reachable only if four declarations agree: the catalogue entry (URL + nav), the panel spec
 * (which component and which mounts), the component schema (the flat props the spec authors against), and the action
 * vocabulary (every `MountAction` a spec names must be executable). Drift between any two is a panel that renders a hole
 * or a load that never runs — the failure mode D-011 recorded once already.
 */

const REVIEW_KEY = "admin_agents_review";
const POLICY_KEY = "admin_agents_policy";

function specBlocks(key: string): { type: string; props: Record<string, unknown> }[] {
  const seedSpec = key === REVIEW_KEY ? adminAgentReviewSpec : adminAgentPolicySpec;
  const spec = seedSpec as
    | { elements?: Record<string, { type?: unknown; props?: unknown }> }
    | undefined;
  return Object.values(spec?.elements ?? {}).map((element) => ({
    type: typeof element.type === "string" ? element.type : "",
    props: (element.props ?? {}) as Record<string, unknown>,
  }));
}

describe("the agent review and policy panels are spec-driven seed definitions", () => {
  it("no longer declares them as static catalogue entries or routes", () => {
    const review = layoutEntry(REVIEW_KEY);
    const policy = layoutEntry(POLICY_KEY);
    expect(review).toBeUndefined();
    expect(policy).toBeUndefined();
  });

  it("keeps admin URLs out of the code route table; they come from the seeded manifest", () => {
    expect(ROUTE_TABLE.some((route) => route.path.startsWith("/admin"))).toBe(false);
  });

  it("validates every panel's props against the catalogue schema", () => {
    for (const key of [REVIEW_KEY, POLICY_KEY]) {
      const spec = key === REVIEW_KEY ? adminAgentReviewSpec : adminAgentPolicySpec;
      const validation = validateLayoutSpec(spec);
      expect(validation, key).toEqual({ ok: true });
    }
  });

  it("renders the two components this lane registered", () => {
    expect(adminComponentSchemas).toHaveProperty("AgentDraftsAdmin");
    expect(adminComponentSchemas).toHaveProperty("AgentPolicyForm");
    expect(specBlocks(REVIEW_KEY).map((block) => block.type)).toContain("AgentDraftsAdmin");
    expect(specBlocks(POLICY_KEY).map((block) => block.type)).toContain("AgentPolicyForm");
  });

  it("labels the queue's drift column for a list read that carries no diff (DEF-WALKH-2)", () => {
    const block = specBlocks(REVIEW_KEY).find((candidate) => candidate.type === "AgentDraftsAdmin");
    // The list DTO has no `diff`, so an update row cannot be called current/drifted before opening it. The old copy
    // was "Unread" (inbox filter copy, pasted into the drift label) — a state the column never reads.
    expect(block?.props.driftUnknownLabel).toBe("Open to inspect");
    // The headers name what the cells render: the summary sentence and the proposal's created-at.
    expect(block?.props.summaryColumnHeader).toBe("Summary");
    expect(block?.props.createdColumnHeader).toBe("Created");
  });

  it("declares every action the spec mounts and the panel executes", () => {
    const mounts = [REVIEW_KEY, POLICY_KEY]
      .flatMap((key) => specBlocks(key))
      .filter((block) => block.type === "MountAction")
      .map((block) => String(block.props.action));
    expect(mounts).toEqual(["loadAgentReview", "loadAgentApprovalQueue", "loadAgentPolicy"]);
    // The decision actions the components call directly — declared so the vocabulary and the handlers cannot drift.
    const executed = [
      "selectAgentDraft",
      "approveAgentDraft",
      "applyAgentDraft",
      "rejectAgentDraft",
      "recordAgentToolApproval",
      "saveAgentPolicy",
      "clearAgentPolicy",
      "setAgentKillSwitch",
    ];
    for (const action of [...mounts, ...executed]) {
      expect(adminActionSchemas, action).toHaveProperty(action);
    }
  });
});
