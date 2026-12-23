import { z } from "zod";
import type { AIPipeline } from "../../ai-generation";
import { AgentGenerationInvalidError } from "../../ai-generation";
import { assertUsableStateMachine } from "../../runtime/state-machine-definition";
import type { ArtifactCollector } from "../artifacts";
import { extractStateMachineDefinition } from "../artifacts";
import type { TokenAccumulator } from "../context";
import type { AgentDraftSink } from "../tools";
import { defineAgentTool } from "./definition";

/**
 * Proposes a state machine definition; it does not define one (F1).
 *
 * This was the RFC's named blocker: the tool called `runtime.define`, so an LLM-authored workflow was live the moment
 * the model answered. The proposal now waits for review; apply calls `define` with the reviewer's audit, and until then
 * nothing in the engine references the stateMachine.
 *
 * F4 (D4): the graph is validated before it is proposed, with the same `assertUsableStateMachine` the engine runs, and
 * one bounded retry — so a hallucinated state graph is refused at the proposal instead of at apply.
 */
export function createGenerateStateMachineDraftDefinition(
  deps: {
    aiPipeline: Pick<AIPipeline, "generateDraft">;
    artifacts: ArtifactCollector;
    tokens: TokenAccumulator;
    drafts?: AgentDraftSink;
  },
  orgId: string,
) {
  return defineAgentTool({
    id: "generateStateMachineDraft",
    effect: "propose" as const,
    description:
      "Propose a state machine definition draft from a description (requires human review before it is defined). The graph is validated before it is proposed",
    inputSchema: z.object({
      stateMachineType: z
        .string()
        .trim()
        .min(1)
        .max(64)
        .regex(/^[a-z0-9_-]+$/),
      description: z.string().trim().min(1).max(4000),
    }),
    execute: async ({ stateMachineType, description }) => {
      if (!deps.drafts) {
        return { proposed: false, reason: "draft_sink_unavailable" };
      }
      let definition: ReturnType<typeof extractStateMachineDefinition>;
      let attempts = 1;
      try {
        const generated = await deps.aiPipeline.generateDraft(orgId, "aggregate_type", {
          prompt: description,
          context: { stateMachineType },
          validate: async (candidate) => {
            try {
              // The engine's own validator: a graph that cannot be defined must not reach a reviewer.
              assertUsableStateMachine(extractStateMachineDefinition(candidate, stateMachineType));
              return { ok: true };
            } catch (error) {
              return {
                ok: false,
                problems: [error instanceof Error ? error.message : String(error)],
              };
            }
          },
        });
        attempts = generated.attempts;
        deps.tokens.add(generated.tokens);
        definition = extractStateMachineDefinition(generated.proposal, stateMachineType);
      } catch (error) {
        if (error instanceof AgentGenerationInvalidError) {
          deps.tokens.add(error.tokens);
          return {
            proposed: false,
            reason: "invalid_output",
            attempts: error.attempts,
            problems: error.problems,
          };
        }
        throw error;
      }
      const { id } = await deps.drafts({
        kind: "aggregate_type",
        summary: `Define the "${definition.name}" automation`,
        payload: definition as unknown as Record<string, unknown>,
      });

      deps.artifacts.push({
        kind: "aggregate_type",
        draftId: id,
        label: definition.name,
      });

      return {
        draftId: id,
        kind: "aggregate_type",
        stateMachineType: definition.name,
        stateCount: Object.keys(definition.states).length,
        status: "draft",
        attempts,
      };
    },
  });
}
