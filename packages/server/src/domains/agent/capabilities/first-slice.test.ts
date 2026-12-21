import { PERMISSIONS } from "@noname/auth";
import { AGENT_TOOL_GUARDS } from "@noname/contracts";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { agentRunAuthorityInput } from "../../../composition/run-tree";
import { capabilityEntries, createCapabilityRegistry } from "../../capabilities";
import { deriveEffectiveCapabilities } from "../../run-tree";
import { fixtureToolDeps, fixtureToolScope } from "../tool-definitions/agents/fixtures";
import { AGENT_TOOL_IMPLEMENTATIONS } from "../tool-definitions/registry";
import {
  FIRST_SLICE_AGENT_CAPABILITY_NAMES,
  FIRST_SLICE_AGENT_TOOL_IDS,
  firstSliceAgentCapabilityAuthorityRegistry,
  firstSliceCapabilityNamesForAgentType,
  firstSliceCatalogueForRun,
} from "./first-slice";

/**
 * AR-B2/AR-C2: the five first-slice tools are capability definitions with a derived neutral adapter.
 *
 * These tests hold the capability contract (one name/description/schema/metadata source) against
 * the legacy tool surface the agent catalogue still speaks, and hold the per-agent authority
 * derivation against the internal-only capability catalogue.
 */

const EXPECTED: Record<
  (typeof FIRST_SLICE_AGENT_TOOL_IDS)[number],
  {
    name: string;
    kind: "query" | "command";
    effect: "read" | "propose";
    permission: string;
    approval: "none" | "human";
  }
> = {
  readDocument: {
    name: "documents.read",
    kind: "query",
    effect: "read",
    permission: PERMISSIONS.STOREFRONT_VIEW,
    approval: "none",
  },
  readContentInventory: {
    name: "documents.content.inventory",
    kind: "query",
    effect: "read",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    approval: "none",
  },
  generateLayoutDraft: {
    name: "documents.layout.propose",
    kind: "command",
    effect: "propose",
    permission: PERMISSIONS.LAYOUT_DRAFT_WRITE,
    approval: "none",
  },
  generateContentDraft: {
    name: "documents.content.propose",
    kind: "command",
    effect: "propose",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    approval: "none",
  },
  generateTranslatedContentDraft: {
    name: "documents.content.translate",
    kind: "command",
    effect: "propose",
    permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
    approval: "none",
  },
};

describe("the capability definitions are the one contract for the five tools", () => {
  it("resolves the declared metadata, all internal-only, in the run-local registry", () => {
    const deps = fixtureToolDeps();
    const scope = fixtureToolScope({ agentType: "site_builder" });
    const catalogue = firstSliceCatalogueForRun(deps, scope);
    for (const toolId of FIRST_SLICE_AGENT_TOOL_IDS) {
      const expected = EXPECTED[toolId];
      expect(FIRST_SLICE_AGENT_CAPABILITY_NAMES[toolId], toolId).toBe(expected.name);
      const entry = catalogue.entries[toolId];
      expect(entry.capabilityName, toolId).toBe(expected.name);
      const definition = catalogue.registry.definition(expected.name);
      expect(definition, expected.name).toMatchObject({
        kind: expected.kind,
        effect: expected.effect,
        permission: expected.permission,
        approval: expected.approval,
        exposure: "internal",
      });
      expect(definition?.tool?.description, `${expected.name} description`).toBeTruthy();
      expect(definition?.tool?.inputSchema, `${expected.name} schema`).toMatchObject({
        type: "object",
      });
    }
  });

  it("derives each tool id, description and input schema from the capability definition", () => {
    const deps = fixtureToolDeps();
    for (const toolId of FIRST_SLICE_AGENT_TOOL_IDS) {
      const copy = fixtureToolScope({ agentType: "site_builder" });
      const definition = firstSliceCatalogueForRun(deps, copy).registry.definition(
        EXPECTED[toolId].name,
      );
      const tool = AGENT_TOOL_IMPLEMENTATIONS[toolId]?.(deps, copy) as
        | {
            id: string;
            description: string;
            inputSchema: z.ZodType;
            execute?: unknown;
          }
        | undefined;
      expect(tool, toolId).toBeDefined();
      // Name, description and schema come from the capability contract, not a second hand-written
      // tool definition. The definition exposes the Zod schema it validates with; converting it back proves
      // it is the same schema the capability publishes as JSON Schema.
      expect(tool!.id, toolId).toBe(toolId);
      expect(tool!.description, toolId).toBe(definition?.tool?.description);
      const derived = z.toJSONSchema(tool!.inputSchema, { io: "input" }) as Record<string, unknown>;
      delete derived.$schema;
      expect(derived, `${toolId} schema drift`).toEqual(definition?.tool?.inputSchema);
    }
  });

  it("keeps the metadata-only authority registry separate and non-invocable", async () => {
    const authority = firstSliceAgentCapabilityAuthorityRegistry();
    expect(authority.names().sort()).toEqual(
      Object.values(FIRST_SLICE_AGENT_CAPABILITY_NAMES).sort(),
    );
    for (const toolId of FIRST_SLICE_AGENT_TOOL_IDS) {
      const expected = EXPECTED[toolId];
      const definition = authority.definition(expected.name);
      expect(definition, expected.name).toMatchObject({
        kind: expected.kind,
        effect: expected.effect,
        permission: expected.permission,
        approval: expected.approval,
        exposure: "internal",
      });
      await expect(
        definition!.handler({}, { orgId: "org-1", requestId: "r", idempotencyKey: "k" }),
      ).rejects.toThrow(/not invocable/);
    }
  });

  it("pins the five capability approval values to the agent tool guard table", () => {
    const authority = firstSliceAgentCapabilityAuthorityRegistry();
    const approvalForGuard = {
      auto: "none",
      human_approval: "human",
    } as const;
    for (const toolId of FIRST_SLICE_AGENT_TOOL_IDS) {
      const guard = AGENT_TOOL_GUARDS[toolId];
      expect(guard, toolId).toBeDefined();
      expect(guard, toolId).not.toBe("denied");
      expect(authority.definition(EXPECTED[toolId].name)?.approval, toolId).toBe(
        approvalForGuard[guard as keyof typeof approvalForGuard],
      );
    }
    // AR-AA1: the three proposals are inert drafts and auto; the two reads are auto.
    expect(EXPECTED.generateLayoutDraft.approval).toBe("none");
    expect(EXPECTED.generateContentDraft.approval).toBe("none");
    expect(EXPECTED.generateTranslatedContentDraft.approval).toBe("none");
    expect(EXPECTED.readDocument.approval).toBe("none");
    expect(EXPECTED.readContentInventory.approval).toBe("none");
  });
});

describe("which agent runs get which internal capability names", () => {
  it("maps the catalogue line per agent type and all five for a legacy/untyped run", () => {
    expect(firstSliceCapabilityNamesForAgentType("site_builder").sort()).toEqual([
      "documents.content.inventory",
      "documents.content.propose",
      "documents.layout.propose",
      "documents.read",
    ]);
    expect(firstSliceCapabilityNamesForAgentType("localization").sort()).toEqual([
      "documents.content.inventory",
      "documents.content.translate",
      "documents.read",
    ]);
    // The analyst catalogue includes readDocument and nothing else from this slice.
    expect(firstSliceCapabilityNamesForAgentType("analyst")).toEqual(["documents.read"]);
    expect(firstSliceCapabilityNamesForAgentType(null).sort()).toEqual(
      Object.values(FIRST_SLICE_AGENT_CAPABILITY_NAMES).sort(),
    );
    expect(firstSliceCapabilityNamesForAgentType("not-an-agent")).toEqual([]);
  });

  it("narrows an agent root snapshot to its catalogue and the caller's real permissions", () => {
    const global = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.read": {
          kind: "query",
          permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
          handler: async () => ({}),
        },
      }),
    );
    const internal = firstSliceAgentCapabilityAuthorityRegistry();
    const permissions = [
      PERMISSIONS.STOREFRONT_VIEW,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
    ];

    const localization = deriveEffectiveCapabilities(
      agentRunAuthorityInput({
        registry: global,
        agentCapabilities: internal,
        agentType: "localization",
        permissions,
        channel: "internal",
      }),
    );
    expect(localization.ok).toBe(true);
    if (!localization.ok) return;
    expect(localization.capabilities).toContain("documents.read");
    expect(localization.capabilities).toContain("documents.content.inventory");
    expect(localization.capabilities).toContain("documents.content.translate");
    // Not in the localization catalogue, although the caller holds the layout permission.
    expect(localization.capabilities).not.toContain("documents.layout.propose");
    expect(localization.capabilities).toContain("commerce.orders.read");

    const siteBuilder = deriveEffectiveCapabilities(
      agentRunAuthorityInput({
        registry: global,
        agentCapabilities: internal,
        agentType: "site_builder",
        permissions,
        channel: "internal",
      }),
    );
    expect(siteBuilder.ok).toBe(true);
    if (!siteBuilder.ok) return;
    expect(siteBuilder.capabilities).toContain("documents.layout.propose");
    expect(siteBuilder.capabilities).not.toContain("documents.content.translate");

    // An external channel never sees an internal-only exposure, even in the authority helper.
    const external = deriveEffectiveCapabilities(
      agentRunAuthorityInput({
        registry: global,
        agentCapabilities: internal,
        agentType: "site_builder",
        permissions,
        channel: "mcp",
      }),
    );
    expect(external.ok).toBe(true);
    if (!external.ok) return;
    expect(external.capabilities).not.toContain("documents.read");
    expect(external.capabilities).not.toContain("documents.layout.propose");
    expect(external.capabilities).toContain("commerce.orders.read");
  });

  it("keeps the AR-B1 authority unchanged when no internal catalogue is wired", () => {
    const global = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.read": {
          kind: "query",
          permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
          handler: async () => ({}),
        },
      }),
    );
    const input = agentRunAuthorityInput({
      registry: global,
      permissions: [PERMISSIONS.CONTENT_DRAFT_WRITE],
      channel: "internal",
    });
    const effective = deriveEffectiveCapabilities(input);
    expect(effective).toEqual({ ok: true, capabilities: ["commerce.orders.read"] });
  });

  it("folds the resolved tool allowlist into the internal capability ceiling", () => {
    const global = createCapabilityRegistry(
      capabilityEntries({
        "commerce.orders.read": {
          kind: "query",
          permission: PERMISSIONS.CONTENT_DRAFT_WRITE,
          handler: async () => ({}),
        },
      }),
    );
    const internal = firstSliceAgentCapabilityAuthorityRegistry();
    const permissions = [
      PERMISSIONS.STOREFRONT_VIEW,
      PERMISSIONS.CONTENT_DRAFT_WRITE,
      PERMISSIONS.LAYOUT_DRAFT_WRITE,
    ];

    const narrowed = deriveEffectiveCapabilities(
      agentRunAuthorityInput({
        registry: global,
        agentCapabilities: internal,
        agentType: "localization",
        allowedTools: ["readDocument"],
        permissions,
        channel: "internal",
      }),
    );
    expect(narrowed.ok).toBe(true);
    if (!narrowed.ok) return;
    expect(narrowed.capabilities).toContain("documents.read");
    // The localization catalogue would have granted these, but the registration's allowlist
    // removed their tools; the run must not carry the capability either.
    expect(narrowed.capabilities).not.toContain("documents.content.inventory");
    expect(narrowed.capabilities).not.toContain("documents.content.translate");
    expect(narrowed.capabilities).not.toContain("documents.layout.propose");

    const empty = deriveEffectiveCapabilities(
      agentRunAuthorityInput({
        registry: global,
        agentCapabilities: internal,
        agentType: "localization",
        allowedTools: [],
        permissions,
        channel: "internal",
      }),
    );
    expect(empty.ok).toBe(true);
    if (!empty.ok) return;
    expect(empty.capabilities).not.toContain("documents.read");
    expect(empty.capabilities).not.toContain("documents.content.inventory");
    expect(empty.capabilities).toContain("commerce.orders.read");
  });
});
