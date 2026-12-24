import {
  firstSliceAgentCapabilityAuthorityRegistry,
  firstSliceCapabilityNamesForAgentType,
  firstSliceCapabilityNamesForToolIds,
} from "../domains/agent/capabilities/first-slice";
import { UNCAPPED_RUN_TOKEN_LIMIT } from "../domains/agent/run-limits";
import {
  type CapabilityRegistry,
  combineCapabilityRegistries,
} from "../domains/capabilities/registry";
import { capabilityRunAuthority } from "../domains/capabilities/run-authority";
import type { LlmDomain } from "../domains/llm";
import { createHandlerRunTree, type HandlerRunTree } from "../domains/run-tree/handler";
import type { RunAuthorityInput, RunChannel } from "../domains/run-tree/types";
import type { Database } from "../drizzle";

/**
 * Composition for AR-B1's handler run-tree wiring.
 *
 * One factory serves both handlers (workflow start/nested child and agent task creation), so the
 * authority derivation (the current capability catalogue ∩ real user permissions ∩ channel) and the
 * per-run envelope policy have one implementation. The old tenant-settings policy resolution was
 * deleted with the LLM RFC; the envelope's token ceiling now comes from the `llm` per-run limit
 * (`runTokens`), while an agent run supplies the exact resolved selection ceiling (`min(user, key)`)
 * through `HandlerRunInput.tokenLimit`.
 */
export function createCapabilityHandlerRunTree(input: {
  db: Database;
  registry: CapabilityRegistry;
  llm: Pick<LlmDomain, "service">;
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
        : workflowRunAuthorityInput({
            registry: input.registry,
            agentCapabilities,
            permissions,
            channel,
          }),
    budget: async ({ orgId, kind, agentType, userId }) => {
      // Workflow runs (and agent runs that did not pass a resolved selection ceiling) take the
      // `llm` per-run token limit for their channel/agent scope. Which funding path? Platform-only
      // orgs use the platform path; BYOK orgs use the tenant-owned path (platform caps never apply
      // to BYOK); an override forcing platform selects the platform path. No usable path → no cap.
      const dto = await input.llm.service.getEffectivePolicy({
        orgId,
        userId: userId ?? null,
        ...(kind === "agent" && agentType ? { agentType } : {}),
        channel: kind === "workflow" ? "workflow" : "worker",
      });
      const path = dto.platformForced
        ? dto.platform
        : dto.byok.available
          ? dto.byok
          : dto.platform.available
            ? dto.platform
            : null;
      const runTokens = path?.limits.runTokens ?? null;
      return { tokenLimit: runTokens ?? UNCAPPED_RUN_TOKEN_LIMIT };
    },
  });
}

/**
 * AR-D1 delegation for workflow runs.
 *
 * A workflow run's snapshot is the ceiling delegated to the agent children it may start. The
 * first-slice internal capabilities are not in the global transport registry (B2 keeps them out
 * of HTTP/MCP), so a workflow root that only saw the global catalogue could never pass
 * `site_builder`/`localization` capabilities to its children — A1's child intersection would
 * subtract them. The workflow run therefore carries the internal catalogue names as an explicit
 * delegation; the agent child still intersects them with its own type allowlist, user
 * permissions and channel. The workflow runner itself never invokes a capability.
 */
export function workflowRunAuthorityInput(input: {
  registry: CapabilityRegistry;
  agentCapabilities?: CapabilityRegistry;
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
  return capabilityRunAuthority(combined, {
    permissions: input.permissions,
    channel: input.channel,
    grantCapabilities: [...input.registry.names(), ...input.agentCapabilities.names()],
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
  const base = capabilityRunAuthority(combined, {
    permissions: input.permissions,
    channel: input.channel,
    grantCapabilities: [...input.registry.names(), ...internalNames],
  });
  // The combined authority view carries every internal capability; only the names allowed for
  // this agent belong in its catalogue and channel. A child agent intersects its parent's snapshot
  // with this catalogue, so leaving the full internal catalogue here would let a child inherit
  // another agent type's capabilities from the parent.
  const allowed = new Set([...input.registry.names(), ...internalNames]);
  return {
    ...base,
    catalogueCapabilities: base.catalogueCapabilities.filter((name) => allowed.has(name)),
    channelCapabilities: base.channelCapabilities.filter((name) => allowed.has(name)),
  };
}
