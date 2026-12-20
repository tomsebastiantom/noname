import { PERMISSIONS } from "@noname/auth";
import { describe, expect, it } from "vitest";
import { firstSliceAgentCapabilityAuthorityRegistry } from "../domains/agent/capabilities/first-slice";
import { createCapabilityRegistry } from "../domains/capabilities/registry";
import { deriveEffectiveCapabilities } from "../domains/run-tree/authority";
import { agentRunAuthorityInput, workflowRunAuthorityInput } from "./run-tree";

const PERMITTED = [
  PERMISSIONS.RUNTIME_READ,
  PERMISSIONS.CONTENT_DRAFT_WRITE,
  PERMISSIONS.LAYOUT_DRAFT_WRITE,
  PERMISSIONS.STOREFRONT_VIEW,
];

function effective(input: {
  grantCapabilities?: readonly string[];
  parentCapabilities?: readonly string[];
  catalogueCapabilities: readonly string[];
  userPermissions: readonly string[];
  channelCapabilities: readonly string[];
  permissionOf: (capability: string) => string | null | undefined;
}): string[] {
  const result = deriveEffectiveCapabilities({
    ...(input.parentCapabilities !== undefined
      ? { parentCapabilities: input.parentCapabilities }
      : { grantCapabilities: input.grantCapabilities ?? [] }),
    catalogueCapabilities: input.catalogueCapabilities,
    userPermissions: input.userPermissions,
    channelCapabilities: input.channelCapabilities,
    permissionOf: input.permissionOf,
  });
  if (!result.ok) throw new Error(`expected effective caps, got ${result.reason}`);
  return result.capabilities;
}

describe("AR-D1 workflow authority delegation", () => {
  it("gives a workflow run the internal first-slice capability ceiling, and a child agent only its catalogue", () => {
    const global = createCapabilityRegistry([]);
    const internal = firstSliceAgentCapabilityAuthorityRegistry();
    const workflow = workflowRunAuthorityInput({
      registry: global,
      agentCapabilities: internal,
      permissions: PERMITTED,
      channel: "internal",
    });
    const workflowCaps = effective({
      grantCapabilities: workflow.grantCapabilities ?? [],
      catalogueCapabilities: workflow.catalogueCapabilities,
      userPermissions: workflow.userPermissions,
      channelCapabilities: workflow.channelCapabilities,
      permissionOf: workflow.permissionOf,
    });
    expect(workflowCaps).toEqual(
      expect.arrayContaining([
        "documents.read",
        "documents.content.inventory",
        "documents.layout.propose",
        "documents.content.propose",
        "documents.content.translate",
      ]),
    );

    const siteBuilder = agentRunAuthorityInput({
      registry: global,
      agentCapabilities: internal,
      agentType: "site_builder",
      permissions: PERMITTED,
      channel: "internal",
    });
    const siteBuilderCaps = effective({
      parentCapabilities: workflowCaps,
      catalogueCapabilities: siteBuilder.catalogueCapabilities,
      userPermissions: siteBuilder.userPermissions,
      channelCapabilities: siteBuilder.channelCapabilities,
      permissionOf: siteBuilder.permissionOf,
    });
    expect(siteBuilderCaps).toEqual(
      expect.arrayContaining([
        "documents.read",
        "documents.content.inventory",
        "documents.layout.propose",
        "documents.content.propose",
      ]),
    );
    expect(siteBuilderCaps).not.toContain("documents.content.translate");

    const localization = agentRunAuthorityInput({
      registry: global,
      agentCapabilities: internal,
      agentType: "localization",
      permissions: PERMITTED,
      channel: "internal",
    });
    const localizationCaps = effective({
      parentCapabilities: workflowCaps,
      catalogueCapabilities: localization.catalogueCapabilities,
      userPermissions: localization.userPermissions,
      channelCapabilities: localization.channelCapabilities,
      permissionOf: localization.permissionOf,
    });
    expect(localizationCaps).toEqual(
      expect.arrayContaining([
        "documents.read",
        "documents.content.inventory",
        "documents.content.translate",
      ]),
    );
    expect(localizationCaps).not.toContain("documents.layout.propose");
  });

  it("still intersects out capabilities the actor lacks permission for", () => {
    const internal = firstSliceAgentCapabilityAuthorityRegistry();
    const workflow = workflowRunAuthorityInput({
      registry: createCapabilityRegistry([]),
      agentCapabilities: internal,
      permissions: [PERMISSIONS.RUNTIME_READ],
      channel: "internal",
    });
    const workflowCaps = effective({
      grantCapabilities: workflow.grantCapabilities ?? [],
      catalogueCapabilities: workflow.catalogueCapabilities,
      userPermissions: workflow.userPermissions,
      channelCapabilities: workflow.channelCapabilities,
      permissionOf: workflow.permissionOf,
    });
    expect(workflowCaps).toEqual([]);
  });
});
