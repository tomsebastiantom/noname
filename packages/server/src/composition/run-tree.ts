import { resolveAgentPolicy, resolveBudgetPolicy } from "../domains/agent/spend";
import type { CapabilityRegistry } from "../domains/capabilities/registry";
import { capabilityRunAuthority } from "../domains/capabilities/run-authority";
import { createHandlerRunTree, type HandlerRunTree } from "../domains/run-tree/handler";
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
}): HandlerRunTree {
  return createHandlerRunTree({
    db: input.db,
    authority: ({ permissions, channel }) =>
      capabilityRunAuthority(input.registry, { permissions, channel }),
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
