import { PERMISSIONS } from "@noname/auth";
import { AGENT_TOOL_EFFECTS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import {
  AGENT_TOOL_PERMISSIONS,
  agentToolPermission,
  grantHoldsPermission,
  resolveRunAuthority,
} from "./authority";

const SITE_BUILDER_TOOLS = [
  "readContentInventory",
  "generateLayoutDraft",
  "generateContentDraft",
  "readDocument",
];

const FULL_ACTOR = {
  permissions: [
    PERMISSIONS.CONTENT_DRAFT_WRITE,
    PERMISSIONS.LAYOUT_DRAFT_WRITE,
    PERMISSIONS.STOREFRONT_VIEW,
  ],
};

describe("AR-AA1 authority ceiling resolver (I1/I2)", () => {
  it("offers exactly the catalogue tools inside the actor's permissions", () => {
    const full = resolveRunAuthority({
      agentType: "site_builder",
      allowedTools: SITE_BUILDER_TOOLS,
      actor: FULL_ACTOR,
    });
    expect(full.allowedTools).toEqual(SITE_BUILDER_TOOLS);

    const noLayout = resolveRunAuthority({
      agentType: "site_builder",
      allowedTools: SITE_BUILDER_TOOLS,
      actor: { permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE, PERMISSIONS.STOREFRONT_VIEW] },
    });
    expect(noLayout.allowedTools).toEqual([
      "readContentInventory",
      "generateContentDraft",
      "readDocument",
    ]);
    expect(noLayout.refused).toContainEqual({
      tool: "generateLayoutDraft",
      reason: "actor_permission",
    });
  });

  it("never widens past the catalogue, even when the allowlist names more", () => {
    const result = resolveRunAuthority({
      agentType: "site_builder",
      allowedTools: [...SITE_BUILDER_TOOLS, "patchLayoutDraft", "publish", "nango_trigger"],
      actor: FULL_ACTOR,
    });
    expect(result.allowedTools).toEqual(SITE_BUILDER_TOOLS);
    expect(result.refused).toContainEqual({
      tool: "patchLayoutDraft",
      reason: "not_in_catalogue",
    });
    expect(result.refused).toContainEqual({ tool: "publish", reason: "denied" });
    expect(result.allowedTools).not.toContain("nango_trigger");
  });

  it("fails closed for an unknown tool, a non-internal channel and runtime refusal", () => {
    expect(
      resolveRunAuthority({
        agentType: null,
        allowedTools: ["madeUpTool"],
        actor: FULL_ACTOR,
      }).allowedTools,
    ).toEqual([]);
    expect(
      resolveRunAuthority({
        agentType: "site_builder",
        allowedTools: SITE_BUILDER_TOOLS,
        actor: FULL_ACTOR,
        channel: "mcp",
      }).allowedTools,
    ).toEqual([]);
    expect(
      resolveRunAuthority({
        agentType: "site_builder",
        allowedTools: SITE_BUILDER_TOOLS,
        actor: FULL_ACTOR,
        runtimeAllowed: false,
      }).allowedTools,
    ).toEqual([]);
  });

  it("intersects the parent/workflow grant and the store capability snapshot", () => {
    const withoutParent = resolveRunAuthority({
      agentType: "site_builder",
      allowedTools: SITE_BUILDER_TOOLS,
      actor: FULL_ACTOR,
      parentGrant: { permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE] },
    });
    expect(withoutParent.allowedTools).toEqual(["readContentInventory", "generateContentDraft"]);
    expect(withoutParent.refused).toContainEqual({
      tool: "generateLayoutDraft",
      reason: "parent_grant",
    });

    const withoutSnapshot = resolveRunAuthority({
      agentType: "site_builder",
      allowedTools: SITE_BUILDER_TOOLS,
      actor: FULL_ACTOR,
      grantedCapabilities: ["documents.read"],
    });
    // readDocument is the capability docs.read; readContentInventory/generate* are not in the snapshot.
    expect(withoutSnapshot.allowedTools).toEqual(["readDocument"]);
    expect(withoutSnapshot.refused).toContainEqual({
      tool: "generateLayoutDraft",
      reason: "not_granted",
    });
  });

  it("keeps kernel and vertical permission vocabularies apart", () => {
    expect(
      grantHoldsPermission(
        { permissions: ["commerce:orders_view"] },
        "commerce:orders_view" as never,
      ),
    ).toBe(false);
    expect(
      grantHoldsPermission(
        { permissions: [], verticalPermissions: ["commerce:orders_view"] },
        "commerce:orders_view" as never,
      ),
    ).toBe(true);
    expect(agentToolPermission("readOrders")).toBe("commerce:orders_view");
    expect(agentToolPermission("publish")).toBeNull();
    // Every catalogue tool carries a declared permission.
    for (const tool of SITE_BUILDER_TOOLS) expect(AGENT_TOOL_PERMISSIONS[tool]).toBeDefined();
  });

  it("declares a permission entry for every effect-table tool and no orphan entries", () => {
    expect(Object.keys(AGENT_TOOL_PERMISSIONS).sort()).toEqual(
      Object.keys(AGENT_TOOL_EFFECTS).sort(),
    );
  });
});
