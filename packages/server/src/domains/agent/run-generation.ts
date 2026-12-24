import { AgentGenerationInvalidError } from "../ai-generation/errors";
import type { AgentGenerationActor, AIPipeline } from "../ai-generation/ports";
import { fatalFromToolError, isAgentRunFatalError } from "./run-fatal";

/**
 * LLM RFC §6.3: a generation tool called inside an agent run is a "tool-called run" and must inherit
 * the starter's user/org/run context — otherwise the user/member cap and the per-run ceiling could
 * be escaped by calling a generation tool instead of the loop.
 *
 * The agent run binds its actor into the `AIPipeline` it hands to its tools (and the legacy task
 * executor does the same for direct generation task types). The actor carries the pinned
 * model/credential/funding, user/agent/channel/run/task and tokens-so-far; the `llm` composition
 * resolves selection under that scope, checks per-attempt admission and attributes usage to the run.
 *
 * I/O/accounting/policy failures are wrapped in `AgentRunFatalError` so the loop fails the run closed
 * instead of handing the model a redacted `tool_execution_failed` error and completing without the
 * usage row/tokens (review round 1 P1-3). An `AgentGenerationInvalidError` (a refused proposal) is
 * an ordinary model-visible tool refusal and is rethrown untouched for the tool to report.
 */
async function boundCall<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (cause) {
    if (isAgentRunFatalError(cause)) throw cause;
    if (cause instanceof AgentGenerationInvalidError) throw cause;
    throw fatalFromToolError(cause, { message: "The run's model call did not complete" });
  }
}

export function bindGenerationForRun(
  aiPipeline: AIPipeline,
  actor: () => AgentGenerationActor,
): AIPipeline {
  return {
    ...aiPipeline,
    generateDraft: (orgId, target, input) =>
      boundCall(() => aiPipeline.generateDraft(orgId, target, input, { actor: actor() })),
    generateLayout: (orgId, prompt, context) =>
      boundCall(() => aiPipeline.generateLayout(orgId, prompt, context, { actor: actor() })),
    generateContent: (orgId, contentType, prompt, locale) =>
      boundCall(() =>
        aiPipeline.generateContent(orgId, contentType, prompt, locale, { actor: actor() }),
      ),
    generateAggregateType: (orgId, aggregateType, description) =>
      boundCall(() =>
        aiPipeline.generateAggregateType(orgId, aggregateType, description, { actor: actor() }),
      ),
    // Form/workflow generation is HTTP/route-driven, never a tool-called run path; keep the base
    // implementation untouched (it resolves org-level under the ai_generation channel).
    generateForm: (orgId, input) => aiPipeline.generateForm(orgId, input),
    generateWorkflow: (orgId, input) => aiPipeline.generateWorkflow(orgId, input),
  };
}
