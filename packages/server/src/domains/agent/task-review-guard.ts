import {
  hasPermission,
  isPlatformRole,
  PERMISSIONS,
  type PermissionKey,
  ROLE_PERMISSIONS,
} from "@noname/auth";
import type { AgentRegistryStorage } from "./adapters/registry-postgres";
import type { AgentTaskDTO } from "./ports";

export function isStoreAgentAdmin(permissions: Iterable<PermissionKey>): boolean {
  return hasPermission(permissions, PERMISSIONS.AGENT_MANAGE);
}

/**
 * The role half of the review gate: does this platform role carry `agent:manage`?
 *
 * Kept next to `isStoreAgentAdmin` so the task/draft review guard and the reviewer-notification
 * audience cannot drift into two spellings of "who may review agent work".
 */
export function roleCanReviewAgents(role: string): boolean {
  if (!isPlatformRole(role)) return false;
  return isStoreAgentAdmin(ROLE_PERMISSIONS[role]);
}

export async function isRegisteredAgentOwner(
  registry: AgentRegistryStorage,
  orgId: string,
  registeredAgentId: string | null | undefined,
  userId: string,
): Promise<boolean> {
  if (!registeredAgentId) return false;
  const agent = await registry.findById(orgId, registeredAgentId);
  return agent?.ownerUserId === userId;
}

/**
 * The one review-gate predicate for callers that already have the agent's owner id:
 * `agent:manage`, or the registered agent's owner. The async registry-backed helpers below
 * resolve the owner and then call this same predicate; the review-queue SQL projection mirrors
 * this visibility rule and is pinned by the real-DB parity assertions in the agent integration
 * tests.
 */
export function canReviewAgentWork(input: {
  permissions: Iterable<PermissionKey>;
  registeredAgentId: string | null | undefined;
  agentOwnerUserId: string | null | undefined;
  userId: string;
}): boolean {
  if (isStoreAgentAdmin(input.permissions)) return true;
  return (
    input.registeredAgentId !== null &&
    input.registeredAgentId !== undefined &&
    input.agentOwnerUserId === input.userId
  );
}

/**
 * Who may review one registered agent's work: a store agent admin, or that agent's owner.
 *
 * Shared by task review and draft review — a draft is an agent's output too, and two different answers would be a
 * way to approve work the task surface refuses.
 */
export async function canReviewAgentDraft(
  registry: AgentRegistryStorage,
  orgId: string,
  registeredAgentId: string | null | undefined,
  userId: string,
  permissions: PermissionKey[],
): Promise<boolean> {
  if (isStoreAgentAdmin(permissions)) return true;
  if (!registeredAgentId) return false;
  const agent = await registry.findById(orgId, registeredAgentId);
  return canReviewAgentWork({
    permissions,
    registeredAgentId,
    agentOwnerUserId: agent?.ownerUserId ?? null,
    userId,
  });
}

export async function canReviewAgentTask(
  registry: AgentRegistryStorage,
  orgId: string,
  task: AgentTaskDTO,
  userId: string,
  permissions: PermissionKey[],
): Promise<boolean> {
  return canReviewAgentDraft(registry, orgId, task.registeredAgentId, userId, permissions);
}
