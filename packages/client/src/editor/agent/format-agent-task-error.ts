import type { EditorShellLabels } from "../schemas/components";

export function formatAgentTaskError(raw: string, labels: EditorShellLabels): string {
  const message = raw.trim();
  if (!message) return labels.agentTaskFailedMessage;

  if (message.includes("Assertion failed")) {
    if (/collab|automerge|layout/i.test(message)) {
      return labels.agentTaskLayoutCollabErrorMessage;
    }
    return labels.agentTaskInternalErrorMessage;
  }

  if (/layout collab session not connected/i.test(message)) {
    return labels.agentTaskCollabDisconnectedMessage;
  }

  if (/orchestrate agent tasks are disabled/i.test(message)) {
    return labels.agentTaskOrchestrationDisabledMessage;
  }

  if (/api key|401|403|authentication/i.test(message)) {
    return labels.agentTaskLlmUnreachableMessage;
  }

  return message;
}
