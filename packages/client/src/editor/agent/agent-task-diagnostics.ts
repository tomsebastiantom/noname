export type AgentTaskDiagnostics = {
  phase?: string;
  rawError?: string;
  traceId?: string;
  executor?: string;
  queue?: string;
  /** This field was guessed from the error text, not reported by the orchestrator — the UI says so from labels. */
  executorInferred?: boolean;
  queueInferred?: boolean;
};

export function parseAgentTaskDiagnostics(
  output: Record<string, unknown> | null,
): AgentTaskDiagnostics | null {
  if (!output || typeof output !== "object") return null;
  const diagnostics = output.diagnostics;
  if (!diagnostics || typeof diagnostics !== "object" || Array.isArray(diagnostics)) {
    return null;
  }
  const record = diagnostics as Record<string, unknown>;
  return {
    phase: typeof record.phase === "string" ? record.phase : undefined,
    rawError: typeof record.rawError === "string" ? record.rawError : undefined,
    traceId: typeof record.traceId === "string" ? record.traceId : undefined,
    executor: typeof record.executor === "string" ? record.executor : undefined,
    queue: typeof record.queue === "string" ? record.queue : undefined,
  };
}

export function shortTaskId(taskId: string): string {
  return taskId.length > 8 ? `${taskId.slice(0, 8)}…` : taskId;
}

/**
 * Which stage failed — a code, not a sentence.
 *
 * These used to be English strings ("LLM planner (inferred)") assembled here and rendered straight into the failure
 * panel, so the wording lived in the classifier and could not be translated or reworded. The reader's sentence now
 * comes from the label bundle (`agentFailurePhase*`), and this function only answers *which* stage.
 */
export type AgentFailurePhase =
  | "layoutCollab"
  | "llmPlanner"
  | "orchestratorDisabled"
  | "orchestrator";

export function inferFailurePhaseFromError(
  error: string | null | undefined,
): AgentFailurePhase | undefined {
  if (!error?.trim()) return undefined;
  const message = error.toLowerCase();
  if (message.includes("live collaboration") || /layout collab/i.test(message)) {
    return "layoutCollab";
  }
  if (/api key|401|403|authentication|openai|litellm/i.test(message)) {
    return "llmPlanner";
  }
  if (message.includes("orchestrate agent tasks are disabled")) {
    return "orchestratorDisabled";
  }
  return "orchestrator";
}

export function resolveAgentTaskDiagnostics(task: {
  error?: string | null;
  output: Record<string, unknown> | null;
}): AgentTaskDiagnostics {
  const parsed = parseAgentTaskDiagnostics(task.output);
  const rawError = parsed?.rawError ?? task.error ?? undefined;
  const failed = Boolean(rawError);
  return {
    phase: parsed?.phase ?? inferFailurePhaseFromError(rawError),
    rawError,
    traceId: parsed?.traceId,
    // Values only here; the "(inferred)" wording is the reader's sentence and comes from the label bundle.
    executor: parsed?.executor ?? (failed ? "native" : undefined),
    queue: parsed?.queue ?? (failed ? "agent" : undefined),
    executorInferred: failed && !parsed?.executor,
    queueInferred: failed && !parsed?.queue,
  };
}
