import type { AgentGenerationActor, AIPipeline } from "../ai-generation/ports";

/**
 * LLM RFC §6.3: a generation tool called inside an agent run is a "tool-called run" and must inherit
 * the starter's user/org/run context — otherwise the user/member cap and the per-run ceiling could
 * be escaped by calling a generation tool instead of the loop.
 *
 * The agent run binds its actor into the `AIPipeline` it hands to its tools. `generateDraft` forwards
 * the actor to the `llm` composition, which resolves selection under the same user/agent/channel
 * scope, checks per-attempt admission, and attributes the attempt's usage to the run/task. Plain
 * HTTP generation calls keep the unbound pipeline (org-level selection, null run attribution).
 */
export function bindGenerationForRun(
  aiPipeline: AIPipeline,
  actor: () => AgentGenerationActor,
): AIPipeline {
  return {
    ...aiPipeline,
    generateDraft: (orgId, target, input) =>
      aiPipeline.generateDraft(orgId, target, input, { actor: actor() }),
  };
}
