import type { AgentGenerationActor, AgentGenerationOptions, AIPipeline } from "../ai-generation";
import type { AgentRunContext } from "./context";

/**
 * The acting human (onBehalfOf on the run context) for a generation call started inside an agent run
 * (capabilities and draft tools). Without this the LLM usage row is written with user_id null and the
 * run's tokens land in the "unattributed" bucket instead of the user who started/owns the run.
 */
export function generationActorFromRunContext(
  runContext: AgentRunContext | null | undefined,
): AgentGenerationActor | undefined {
  if (!runContext) return undefined;
  const userId = runContext.onBehalfOf.trim();
  if (!userId && !runContext.agentType) return undefined;
  return {
    ...(userId ? { userId } : {}),
    ...(runContext.agentType ? { agentType: runContext.agentType } : {}),
    ...(runContext.agentSlug ? { channel: "internal" } : {}),
    runId: runContext.taskId,
    taskId: runContext.taskId,
  };
}

/** Options for `AIPipeline.generateDraft`: present only when the run carries an actor. */
export function generationOptionsFromRunContext(
  runContext: AgentRunContext | null | undefined,
): { actor: AgentGenerationActor } | undefined {
  const actor = generationActorFromRunContext(runContext);
  return actor ? { actor } : undefined;
}

/**
 * Bind a run's acting human to every generation entry point of a pipeline, for tools/capabilities
 * whose own code does not thread run context. An explicit actor on the call wins (e.g. a pinned
 * run selection); the run's onBehalfOf fills the rest, so usage lands on the user who started the
 * run (or the registered agent's owner via the worker) instead of user_id null.
 */
export function bindGenerationActor(
  aiPipeline: AIPipeline,
  runContext: AgentRunContext | null | undefined,
): AIPipeline {
  const actor = generationActorFromRunContext(runContext);
  if (!actor) return aiPipeline;
  const withActor = (options?: AgentGenerationOptions): AgentGenerationOptions => ({
    ...(options ?? {}),
    actor: options?.actor ?? actor,
  });
  return {
    ...aiPipeline,
    generateDraft: (orgId, target, input, options) =>
      aiPipeline.generateDraft(orgId, target, input, withActor(options)),
    generateLayout: (orgId, prompt, context, options) =>
      aiPipeline.generateLayout(orgId, prompt, context, withActor(options)),
    generateContent: (orgId, contentType, prompt, locale, options) =>
      aiPipeline.generateContent(orgId, contentType, prompt, locale, withActor(options)),
    generateAggregateType: (orgId, aggregateType, description, options) =>
      aiPipeline.generateAggregateType(orgId, aggregateType, description, withActor(options)),
  };
}
