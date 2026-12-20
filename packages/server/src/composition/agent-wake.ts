import type { AgentTaskTerminalContext } from "../domains/agent/worker";
import { enqueueWorkflowAgentWake } from "../domains/workflows/event-queue";
import { noteSwallowed } from "../platform/swallowed";

/**
 * AR-D1: the agent worker's terminal transition writes a durable wake intent to the existing
 * workflow queue. The workflow worker consumes it idempotently; if the enqueue fails, the
 * stranded-parent recovery sweep remains the safety net.
 */
export function createAgentTerminalWakeHook(): (ctx: AgentTaskTerminalContext) => Promise<void> {
  return async (ctx) => {
    try {
      await enqueueWorkflowAgentWake({
        orgId: ctx.orgId,
        childRunId: ctx.taskId,
        ...(ctx.at ? { terminalAt: ctx.at } : {}),
      });
    } catch (cause) {
      noteSwallowed("composition.agent-terminal-wake", cause);
    }
  };
}
