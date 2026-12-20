import { parseTaskNotify, taskNotifyVariables } from "../domains/agent/task-notify";
import type { AgentWorkerHooks } from "../domains/agent/worker";
import type { NotifyInput } from "../domains/notifications/ports";

/**
 * Composition for the agent worker's completion notification hook.
 *
 * Extracted from `bootstrap.ts` (SRV-C-01 ratchet): the hook is composition, not domain logic, and
 * moving it here keeps the array-of-dependencies file from growing when the terminal-wake hook was
 * added for the workflow agent step.
 */
export function createAgentTaskCompletedHook(
  notify: (orgId: string, input: NotifyInput) => Promise<unknown>,
): NonNullable<AgentWorkerHooks["onTaskCompleted"]> {
  return async ({ orgId, type, prompt, input, output }) => {
    const parsed = parseTaskNotify(input);
    if (!parsed) return;
    const templateId = parsed.templateId ?? "agent-task-complete";
    await notify(orgId, {
      trigger: templateId,
      to: parsed.to,
      userId: parsed.userId,
      variables: taskNotifyVariables(type, prompt, output, parsed),
      idempotencyKey: parsed.userId ? `agent-task:${type}:${parsed.userId}` : undefined,
    });
  };
}
