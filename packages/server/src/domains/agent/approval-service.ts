import type { PermissionKey } from "@noname/auth";
import { agentCatalogueEntry } from "@noname/contracts";
import { parseActorGrant } from "./actor-grant";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import { agentToolPermission, grantHoldsPermission, resolveRunAuthority } from "./authority";
import type { AgentApprovalItemDTO, AgentApprovalRequestDTO, AgentTaskDTO } from "./ports";
import { resolveRunAllowedTools } from "./run-tools";
import { canReviewAgentTask } from "./task-review-guard";

/**
 * AR-AA1 approval read/decision policy (RFC §7, §8.2).
 *
 * - `canDecide` is projected per viewer: the review gate (AGENT_MANAGE or registered-agent owner;
 *   workflow children have no owner so only AGENT_MANAGE) **and** the effect permission where the
 *   tool declares one.
 * - A decision can only gate a call the starter's I1 ceiling already allows. Re-running the one
 *   authority resolver from the task's stored grant/registration is how I2 (no approval widening)
 *   is enforced at the decision boundary: an admin cannot approve an effect the starter lacks.
 */
export interface ApprovalViewer {
  userId: string;
  permissions: PermissionKey[];
}

export function effectDecisionPermission(tool: string) {
  return agentToolPermission(tool);
}

export async function canDecideApprovalItem(input: {
  registry: AgentRegistryStorage;
  orgId: string;
  task: AgentTaskDTO;
  viewer: ApprovalViewer;
  item: Pick<AgentApprovalItemDTO, "tool">;
}): Promise<boolean> {
  const review = await canReviewAgentTask(
    input.registry,
    input.orgId,
    input.task,
    input.viewer.userId,
    input.viewer.permissions,
  );
  if (!review) return false;
  const permission = effectDecisionPermission(input.item.tool);
  if (!permission) return true;
  return grantHoldsPermission({ permissions: input.viewer.permissions }, permission);
}

export interface ApprovalRequestProjection {
  dto: AgentApprovalRequestDTO & { canDecide: boolean };
  /** Item ids this viewer may decide (pending items only). */
  decidableItemIds: Set<string>;
}

export async function projectApprovalRequest(input: {
  registry: AgentRegistryStorage;
  orgId: string;
  task: AgentTaskDTO;
  viewer: ApprovalViewer;
  request: AgentApprovalRequestDTO;
}): Promise<ApprovalRequestProjection> {
  const decidableItemIds = new Set<string>();
  for (const item of input.request.items) {
    if (item.decision !== "pending") continue;
    const allowed = await canDecideApprovalItem({
      registry: input.registry,
      orgId: input.orgId,
      task: input.task,
      viewer: input.viewer,
      item,
    });
    if (allowed) decidableItemIds.add(item.id);
  }
  const pending = input.request.items.filter((item) => item.decision === "pending");
  const canDecideAll =
    pending.length > 0 &&
    (input.request.status === "pending" || input.request.status === "partially_decided") &&
    pending.every((item) => decidableItemIds.has(item.id));
  return {
    decidableItemIds,
    dto: {
      ...input.request,
      canDecide: canDecideAll,
      items: input.request.items.map((item) => ({
        ...item,
        // A decided/expired item is not decidable again; a pending one is projected per viewer.
        canDecide: item.decision === "pending" && decidableItemIds.has(item.id),
      })),
    },
  };
}

/**
 * The tools the starter's ceiling allows for this task, re-resolved from the same stored inputs
 * the executor uses. A decision may only target a tool in this set (I2).
 */
export async function resolveTaskAuthorityTools(input: {
  registry: AgentRegistryStorage;
  orgId: string;
  task: AgentTaskDTO;
}): Promise<string[]> {
  const stored = input.task.input ?? {};
  let agentType =
    typeof stored.agentType === "string" && stored.agentType.trim()
      ? stored.agentType.trim()
      : null;
  let allowedTools = Array.isArray(stored.allowedTools)
    ? stored.allowedTools.filter((tool): tool is string => typeof tool === "string")
    : null;
  if (input.task.registeredAgentId) {
    const agent = await input.registry.findById(input.orgId, input.task.registeredAgentId);
    if (agent) {
      const catalogue = agent.agentType ? agentCatalogueEntry(agent.agentType) : null;
      agentType = catalogue?.type ?? null;
      allowedTools = resolveRunAllowedTools({
        registeredTools: agent.allowedTools,
        catalogueTools: catalogue?.tools ?? null,
        catalogueType: catalogue?.type ?? null,
      });
    }
  }
  if (allowedTools === null) {
    if (!agentType) return [];
    allowedTools = agentCatalogueEntry(agentType)?.tools ?? [];
  }
  const authority = resolveRunAuthority({
    agentType,
    allowedTools,
    ...(agentType ? { catalogueTools: agentCatalogueEntry(agentType)?.tools ?? [] } : {}),
    actor: parseActorGrant(stored.actorGrant) ?? null,
    channel: "internal",
  });
  return authority.allowedTools;
}
