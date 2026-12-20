import {
  firstSliceAgentCapabilityAuthorityRegistry,
  firstSliceCapabilityNamesForAgentType,
  firstSliceCapabilityNamesForToolIds,
} from "../domains/agent/capabilities/first-slice";
import { resolveAgentPolicy, resolveBudgetPolicy } from "../domains/agent/spend";
import {
  type CapabilityRegistry,
  combineCapabilityRegistries,
} from "../domains/capabilities/registry";
import { capabilityRunAuthority } from "../domains/capabilities/run-authority";
import { createHandlerRunTree, type HandlerRunTree } from "../domains/run-tree/handler";
import type { RunAuthorityInput, RunChannel } from "../domains/run-tree/types";
import type { Database } from "../drizzle";
import type { TenantSettingsService } from "../kernel/documents/ports";

/**
 * Composition for AR-B1's handler run-tree wiring.
 *
 * One factory serves both handlers (workflow start/nested child and agent task creation), so the
 * authority derivation (the current capability catalogue ∩ real user permissions ∩ channel) and the
 * per-run envelope policy (the existing agent run ceiling, per agent type when known) have one
 * implementation. Workflows use the org ceiling; agent roots use the type-resolved ceiling.
 */
export function createCapabilityHandlerRunTree(input: {
  db: Database;
  registry: CapabilityRegistry;
  tenantSettings: Pick<TenantSettingsService, "get">;
  /**
   * AR-B2: the internal-only agent capability metadata registry. Combined with the global
   * registry to derive agent run snapshots; never passed to the HTTP/MCP routes. Workflow runs
   * keep using the global registry alone. Defaults to the first-slice internal registry.
   */
  agentCapabilities?: CapabilityRegistry;
}): HandlerRunTree {
  const agentCapabilities = input.agentCapabilities ?? firstSliceAgentCapabilityAuthorityRegistry();
  return createHandlerRunTree({
    db: input.db,
    authority: ({ permissions, channel, kind, agentType, allowedTools }) =>
      kind === "agent"
        ? agentRunAuthorityInput({
            registry: input.registry,
            agentCapabilities,
            agentType: agentType ?? null,
            ...(allowedTools !== undefined ? { allowedTools } : {}),
            permissions,
            channel,
          })
        : capabilityRunAuthority(input.registry, { permissions, channel }),
    budget: async ({ orgId, kind, agentType }) => {
      const settings = await input.tenantSettings.get(orgId);
      const orgPolicy = resolveBudgetPolicy(settings?.agentBudget ?? null);
      const tokenLimit =
        kind === "agent" && agentType
          ? resolveAgentPolicy({
              agentType,
              stored: settings?.agentPolicies ?? null,
              orgPolicy,
            }).runCeiling
          : orgPolicy.runCeiling;
      return { tokenLimit };
    },
  });
}

/**
 * The agent root-run authority input (AR-B2): the global catalogue ceiling plus the internal
 * capability names mapped from the agent type's catalogue tools, then A1's single intersection
 * (catalogue ∩ user permissions ∩ channel exposure). Without an internal registry this is the
 * AR-B1 authority unchanged — the ceiling is the current global catalogue.
 */
export function agentRunAuthorityInput(input: {
  registry: CapabilityRegistry;
  agentCapabilities?: CapabilityRegistry;
  agentType?: string | null;
  /** AR-B2: the resolved tool allowlist; when present it narrows the internal capability ceiling. */
  allowedTools?: readonly string[];
  permissions: readonly string[];
  channel: RunChannel;
}): RunAuthorityInput {
  if (!input.agentCapabilities) {
    return capabilityRunAuthority(input.registry, {
      permissions: input.permissions,
      channel: input.channel,
    });
  }
  const combined = combineCapabilityRegistries(input.registry, input.agentCapabilities);
  const internalNames =
    input.allowedTools !== undefined
      ? firstSliceCapabilityNamesForToolIds(input.allowedTools)
      : firstSliceCapabilityNamesForAgentType(input.agentType ?? null);
  return capabilityRunAuthority(combined, {
    permissions: input.permissions,
    channel: input.channel,
    grantCapabilities: [...input.registry.names(), ...internalNames],
  });
}
