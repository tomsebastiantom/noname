import { shortTaskId } from "../../agent/agent-task-diagnostics";
import type { EditorShellLabels } from "../../schemas/components";

/**
 * Failure details: a code decides *which* row, the label bundle decides *what it says*.
 *
 * Every word in this panel used to be English written here — "Failed during", "Open in Jaeger", "Technical error" —
 * and the phase sentence was assembled by the classifier. A store or a locale cannot reword any of that, and a
 * translator cannot find it. The panel now renders `labels.*`, and an unknown phase (a string the orchestrator
 * reported, not one this client classified) is shown as-is because it is data, not copy.
 */
const PHASE_LABEL: Record<string, keyof EditorShellLabels> = {
  layoutCollab: "agentFailurePhaseLayoutCollab",
  llmPlanner: "agentFailurePhaseLlmPlanner",
  orchestratorDisabled: "agentFailurePhaseOrchestratorDisabled",
  orchestrator: "agentFailurePhaseOrchestrator",
};

function phaseText(phase: string | undefined, labels: EditorShellLabels): string | null {
  if (!phase) return null;
  const key = PHASE_LABEL[phase];
  return key ? labels[key] : phase;
}

function inferred(
  value: string,
  wasGuessed: boolean | undefined,
  labels: EditorShellLabels,
): string {
  return wasGuessed ? `${value} ${labels.agentInferredSuffix}` : value;
}

export function AgentFailureDetails({
  taskId,
  phase,
  executor,
  queue,
  executorInferred,
  queueInferred,
  model,
  traceUrl,
  rawError,
  labels,
}: Readonly<{
  taskId: string;
  phase?: string;
  executor?: string;
  queue?: string;
  executorInferred?: boolean;
  queueInferred?: boolean;
  model?: string | null;
  traceUrl?: string | null;
  rawError?: string;
  labels: EditorShellLabels;
}>) {
  const phaseSentence = phaseText(phase, labels);
  return (
    <div className="editor-agent-failure-details">
      <p className="editor-agent-failure-details-title">{labels.agentFailureDetailsLabel}</p>
      <dl className="editor-agent-failure-details-list">
        <div>
          <dt>{labels.agentFailureTaskLabel}</dt>
          <dd>{shortTaskId(taskId)}</dd>
        </div>
        {phaseSentence ? (
          <div>
            <dt>{labels.agentFailurePhaseLabel}</dt>
            <dd>{phaseSentence}</dd>
          </div>
        ) : null}
        {queue ? (
          <div>
            <dt>{labels.agentFailureQueueLabel}</dt>
            <dd>{inferred(queue, queueInferred, labels)}</dd>
          </div>
        ) : null}
        {executor ? (
          <div>
            <dt>{labels.agentFailureExecutorLabel}</dt>
            <dd>{inferred(executor, executorInferred, labels)}</dd>
          </div>
        ) : null}
        {model ? (
          <div>
            <dt>{labels.agentFailureModelLabel}</dt>
            <dd>{model}</dd>
          </div>
        ) : null}
        {traceUrl ? (
          <div>
            <dt>{labels.agentFailureTraceLabel}</dt>
            <dd>
              <a href={traceUrl} target="_blank" rel="noreferrer">
                {labels.agentFailureOpenTraceLabel}
              </a>
            </dd>
          </div>
        ) : null}
      </dl>
      {rawError ? (
        <details className="editor-agent-failure-raw">
          <summary>{labels.agentFailureRawLabel}</summary>
          <pre>{rawError}</pre>
        </details>
      ) : null}
    </div>
  );
}
