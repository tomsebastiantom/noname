import type { AgentReviewRequestedHook } from "../domains/agent/review-notify";
import type { AgentWorkerHooks } from "../domains/agent/worker";
import type { TeamUser } from "../domains/auth/ports";
import type { NotifyInput } from "../domains/notifications/ports";
import { createAgentReviewRequestedHook } from "./agent-review-notify";
import { createAgentTaskCompletedHook } from "./agent-task-notify";
import { createAgentTerminalWakeHook } from "./agent-wake";

/**
 * The agent domain's composition-owned hooks: terminal wake, task-complete notification and the
 * AR-AA-NOTIFY reviewer notification. Keeping them together leaves `bootstrap.ts` with one call
 * instead of three hook factories, and makes one place own their shared notification/identity deps.
 */
export interface AgentHooksDeps {
  notify: (orgId: string, input: NotifyInput) => Promise<unknown>;
  listTeamUsers: (orgId: string) => Promise<TeamUser[]>;
  findRegisteredAgent: (
    orgId: string,
    registeredAgentId: string,
  ) => Promise<{ ownerUserId: string | null } | null>;
}

export function createAgentHooks(deps: AgentHooksDeps): {
  workerHooks: AgentWorkerHooks;
  onReviewRequested: AgentReviewRequestedHook;
} {
  return {
    workerHooks: {
      onTaskTerminal: createAgentTerminalWakeHook(),
      onTaskCompleted: createAgentTaskCompletedHook(deps.notify),
    },
    onReviewRequested: createAgentReviewRequestedHook({
      notify: deps.notify,
      listTeamUsers: deps.listTeamUsers,
      findRegisteredAgent: deps.findRegisteredAgent,
    }),
  };
}
